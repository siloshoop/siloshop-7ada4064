-- Returns: a seller can no longer reject a return alone, and a closed return is final.
-- 1) New waiting state: the seller asks for a rejection, staff decide.
ALTER TABLE public.returns DROP CONSTRAINT IF EXISTS returns_status_check;
ALTER TABLE public.returns ADD CONSTRAINT returns_status_check CHECK (status = ANY (ARRAY[
  'pending_review'::text, 'seller_reviewing'::text, 'waiting_customer'::text, 'rejection_review'::text,
  'approved'::text, 'rejected'::text, 'customer_shipping'::text, 'seller_inspecting'::text,
  'inspection_passed'::text, 'inspection_failed'::text, 'completed'::text, 'cancelled'::text]));

CREATE OR REPLACE FUNCTION public.return_status_label(_status text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE((jsonb_build_object(
    'pending_review','بانتظار المراجعة',
    'seller_reviewing','البائع يراجع الطلب',
    'waiting_customer','بانتظار رد المشتري',
    'rejection_review','بانتظار قرار الإدارة',
    'approved','تمت الموافقة',
    'rejected','مرفوض',
    'customer_shipping','المشتري أرسل المنتج',
    'seller_inspecting','البائع يفحص المنتج',
    'inspection_passed','نجح الفحص',
    'inspection_failed','فشل الفحص',
    'completed','مكتمل',
    'cancelled','ملغي'
  ))->>_status, _status);
$function$;

-- 2) Status changes: only through return_transition, never after the return is closed.
CREATE OR REPLACE FUNCTION public.returns_guard_status_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status OR auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;
  IF OLD.status IN ('rejected','completed','cancelled') THEN
    RAISE EXCEPTION 'return_closed';
  END IF;
  IF COALESCE(current_setting('app.return_transition', true), '') <> '1' THEN
    RAISE EXCEPTION 'return_status_change_not_allowed';
  END IF;
  RETURN NEW;
END; $function$;

DROP TRIGGER IF EXISTS trg_returns_guard_status_change ON public.returns;
CREATE TRIGGER trg_returns_guard_status_change
  BEFORE UPDATE OF status ON public.returns
  FOR EACH ROW EXECUTE FUNCTION public.returns_guard_status_change();

CREATE OR REPLACE FUNCTION public.return_transition(_return_id uuid, _to_status text, _note text DEFAULT NULL::text, _payload jsonb DEFAULT '{}'::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _r public.returns%ROWTYPE;
  _role text;
  _ok boolean := false;
  _img jsonb;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  SELECT * INTO _r FROM public.returns WHERE id = _return_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'return_not_found'; END IF;

  IF _r.customer_id = _uid THEN _role := 'customer';
  ELSIF _r.vendor_id = _uid THEN _role := 'vendor';
  ELSIF public.has_any_admin_role(_uid) THEN _role := 'admin';
  ELSE RAISE EXCEPTION 'not_authorized'; END IF;

  -- A seller never rejects alone: the request waits for a staff decision.
  IF _role = 'vendor' AND _to_status = 'rejected' THEN _to_status := 'rejection_review'; END IF;

  IF _to_status = _r.status THEN RAISE EXCEPTION 'duplicate_status'; END IF;
  -- A rejected, completed or cancelled return is final for everyone, staff included.
  IF _r.status IN ('rejected','completed','cancelled') THEN RAISE EXCEPTION 'return_closed'; END IF;

  _ok := CASE _role
    WHEN 'admin' THEN true
    WHEN 'customer' THEN
      (_to_status = 'cancelled' AND _r.status IN ('pending_review','seller_reviewing','waiting_customer','rejection_review'))
      OR (_to_status = 'pending_review' AND _r.status = 'waiting_customer')
      OR (_to_status = 'customer_shipping' AND _r.status = 'approved')
    WHEN 'vendor' THEN
      (_to_status = 'seller_reviewing' AND _r.status = 'pending_review')
      OR (_to_status IN ('approved','waiting_customer') AND _r.status IN ('pending_review','seller_reviewing','waiting_customer','rejection_review'))
      OR (_to_status = 'rejection_review' AND _r.status IN ('pending_review','seller_reviewing','waiting_customer'))
      OR (_to_status = 'seller_inspecting' AND _r.status = 'customer_shipping')
      OR (_to_status IN ('inspection_passed','inspection_failed') AND _r.status = 'seller_inspecting')
      OR (_to_status = 'completed' AND _r.status IN ('inspection_passed','inspection_failed'))
    ELSE false END;

  IF NOT _ok THEN RAISE EXCEPTION 'invalid_transition'; END IF;

  IF _to_status IN ('rejected','rejection_review') AND (_note IS NULL OR length(trim(_note)) < 5) THEN RAISE EXCEPTION 'reason_required'; END IF;
  IF _to_status = 'approved' AND _role <> 'admin' THEN
    IF COALESCE(length(trim(_payload->>'instructions')),0) < 5 THEN RAISE EXCEPTION 'instructions_required'; END IF;
    IF COALESCE(length(trim(_payload->>'address')),0) < 5 THEN RAISE EXCEPTION 'address_required'; END IF;
  END IF;
  IF _to_status = 'waiting_customer' AND (_note IS NULL OR length(trim(_note)) < 5) THEN RAISE EXCEPTION 'reason_required'; END IF;

  PERFORM set_config('app.return_actor_role', _role, true);
  PERFORM set_config('app.return_note', COALESCE(_note, ''), true);
  PERFORM set_config('app.return_transition', '1', true);

  UPDATE public.returns SET
    status = _to_status,
    last_actor_role = _role,
    review_note = COALESCE(_note, review_note),
    rejection_reason = CASE WHEN _to_status = 'rejected' THEN _note ELSE rejection_reason END,
    return_instructions = COALESCE(NULLIF(_payload->>'instructions',''), return_instructions),
    return_address = COALESCE(NULLIF(_payload->>'address',''), return_address),
    carrier = COALESCE(NULLIF(_payload->>'carrier',''), carrier),
    tracking_number = COALESCE(NULLIF(_payload->>'tracking_number',''), tracking_number),
    arrival_date = COALESCE(NULLIF(_payload->>'arrival_date','')::date, arrival_date),
    resolution_type = COALESCE(NULLIF(_payload->>'resolution_type',''), resolution_type),
    refund_amount = COALESCE(NULLIF(_payload->>'refund_amount','')::numeric, refund_amount),
    admin_note = CASE WHEN _role = 'admin' THEN COALESCE(_note, admin_note) ELSE admin_note END,
    shipped_at = CASE WHEN _to_status = 'customer_shipping' THEN now() ELSE shipped_at END,
    received_at = CASE WHEN _to_status = 'seller_inspecting' THEN now() ELSE received_at END,
    inspection_at = CASE WHEN _to_status IN ('inspection_passed','inspection_failed') THEN now() ELSE inspection_at END,
    inspection_result = CASE WHEN _to_status = 'inspection_passed' THEN COALESCE(NULLIF(_payload->>'inspection_result',''),'accepted')
                             WHEN _to_status = 'inspection_failed' THEN COALESCE(NULLIF(_payload->>'inspection_result',''),'rejected')
                             ELSE inspection_result END,
    inspection_note = CASE WHEN _to_status IN ('inspection_passed','inspection_failed') THEN COALESCE(_note, inspection_note) ELSE inspection_note END,
    resolved_at = CASE WHEN _to_status IN ('rejected','completed','cancelled') THEN now() ELSE resolved_at END,
    closed_at = CASE WHEN _to_status IN ('completed','cancelled','rejected') THEN now() ELSE closed_at END,
    updated_at = now()
  WHERE id = _return_id;

  PERFORM set_config('app.return_transition', '', true);

  FOR _img IN SELECT * FROM jsonb_array_elements(COALESCE(_payload->'images','[]'::jsonb)) LOOP
    INSERT INTO public.return_images (return_id, url, kind, uploaded_by, uploader_role)
    VALUES (_return_id, _img->>'url', COALESCE(NULLIF(_img->>'kind',''), CASE WHEN _role='vendor' THEN 'inspection' ELSE 'product' END), _uid, _role);
  END LOOP;
END; $function$;

-- 3) Staff decision: refused once the return is already closed (no second, conflicting decision).
CREATE OR REPLACE FUNCTION public.admin_resolve_return_dispute(_return_id uuid, _decision text, _note text, _ip_address text DEFAULT NULL::text, _user_agent text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _status text; _current text;
BEGIN
  IF NOT public.has_any_admin_role(auth.uid()) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF _note IS NULL OR length(trim(_note)) < 5 THEN RAISE EXCEPTION 'reason_required'; END IF;
  _status := CASE _decision
    WHEN 'approve' THEN 'approved' WHEN 'reject' THEN 'rejected'
    WHEN 'complete' THEN 'completed' WHEN 'cancel' THEN 'cancelled'
    ELSE NULL END;
  IF _status IS NULL THEN RAISE EXCEPTION 'invalid_status'; END IF;
  SELECT status INTO _current FROM public.returns WHERE id = _return_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'return_not_found'; END IF;
  IF _current IN ('rejected','completed','cancelled') THEN RAISE EXCEPTION 'return_closed'; END IF;
  PERFORM public.return_transition(_return_id, _status, 'قرار الإدارة: ' || _note, '{}'::jsonb);
  INSERT INTO public.activity_logs (user_id, action_type, action_details, ip_address, user_agent)
  VALUES (auth.uid(), 'return_dispute_resolved',
          jsonb_build_object('return_id', _return_id, 'decision', _decision, 'note', _note), _ip_address, _user_agent);
END; $function$;

-- 4) Staff are alerted when a seller asks for a rejection (only this condition changed).
CREATE OR REPLACE FUNCTION public.returns_status_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _actor uuid := auth.uid();
  _role text := COALESCE(NULLIF(current_setting('app.return_actor_role', true), ''), NEW.last_actor_role, 'system');
  _note text := NULLIF(current_setting('app.return_note', true), '');
  _label text := public.return_status_label(NEW.status);
  _msg text;
  _uid uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.return_status_history (return_id, from_status, to_status, changed_by, changed_by_role, note)
  VALUES (NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.status ELSE NULL END, NEW.status, _actor, _role, _note);

  _msg := 'طلب الإرجاع ' || COALESCE(NEW.return_number, left(NEW.id::text, 8))
       || ' — الحالة الآن: ' || _label
       || COALESCE(' — ' || _note, '');

  INSERT INTO public.notifications (user_id, title, message, type, related_id)
  VALUES (NEW.customer_id, CASE WHEN TG_OP = 'INSERT' THEN 'تم إرسال طلب الإرجاع' ELSE 'تحديث طلب الإرجاع' END, _msg, 'return_status', NEW.id);

  INSERT INTO public.notifications (user_id, title, message, type, related_id)
  VALUES (NEW.vendor_id, CASE WHEN TG_OP = 'INSERT' THEN 'طلب إرجاع جديد' ELSE 'تحديث طلب إرجاع' END, _msg,
          CASE WHEN TG_OP = 'INSERT' THEN 'return_created' ELSE 'return_status' END, NEW.id);

  IF TG_OP = 'INSERT' OR NEW.status IN ('rejected','rejection_review','completed','cancelled','inspection_failed') OR _role = 'admin' THEN
    FOR _uid IN SELECT DISTINCT ur.user_id FROM public.user_roles ur
                WHERE ur.role IN ('admin'::public.app_role,'super_admin'::public.app_role)
                  AND ur.user_id NOT IN (NEW.customer_id, NEW.vendor_id)
    LOOP
      INSERT INTO public.notifications (user_id, title, message, type, related_id)
      VALUES (_uid, 'متابعة إدارية لطلب إرجاع', _msg, 'return_status', NEW.id);
    END LOOP;
  END IF;

  -- Emails on key milestones
  IF TG_OP = 'INSERT' OR NEW.status IN ('approved','rejected','waiting_customer','inspection_passed','inspection_failed','completed','customer_shipping','seller_inspecting') THEN
    PERFORM public.return_enqueue_email(NEW.customer_id, 'تحديث طلب الإرجاع ' || COALESCE(NEW.return_number,''), _label, _msg, 'return_' || NEW.status);
    IF TG_OP = 'INSERT' OR NEW.status IN ('customer_shipping','cancelled') OR _role IN ('admin','customer') THEN
      PERFORM public.return_enqueue_email(NEW.vendor_id, 'تحديث طلب إرجاع ' || COALESCE(NEW.return_number,''), _label, _msg, 'return_' || NEW.status);
    END IF;
  END IF;

  -- COD refund coordination flag on the order
  IF NEW.status IN ('approved','inspection_passed') THEN
    UPDATE public.orders SET refund_status = 'pending', updated_at = now()
     WHERE id = NEW.order_id AND COALESCE(refund_status,'none') = 'none';
  END IF;

  INSERT INTO public.activity_logs (user_id, action_type, action_details)
  VALUES (COALESCE(_actor, NEW.customer_id),
          CASE WHEN TG_OP = 'INSERT' THEN 'return_created' ELSE 'return_status_changed' END,
          jsonb_build_object('return_id', NEW.id, 'return_number', NEW.return_number,
                             'status', NEW.status, 'role', _role, 'note', _note));

  RETURN NEW;
END; $function$;
