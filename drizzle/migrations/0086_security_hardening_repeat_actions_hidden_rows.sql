-- Security hardening: repeated staff actions, closed returns, hidden catalog rows,
-- private chat/connection details, best-seller counts and the push sender.

-- 1. Caller token for the push sender (generated here, never stored in code).
CREATE TABLE IF NOT EXISTS public.internal_service_tokens (
  name text PRIMARY KEY,
  token text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.internal_service_tokens FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.internal_service_tokens TO service_role;
ALTER TABLE public.internal_service_tokens ENABLE ROW LEVEL SECURITY;
INSERT INTO public.internal_service_tokens (name, token)
VALUES ('push_dispatch', replace(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
ON CONFLICT (name) DO NOTHING;

-- 2. Connection details (IP address, browser) of activity records live in a
--    table no app user can read; the activity list keeps everything else.
CREATE TABLE IF NOT EXISTS public.activity_log_connections (
  log_id uuid PRIMARY KEY,
  ip_address text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.activity_log_connections FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.activity_log_connections TO service_role;
ALTER TABLE public.activity_log_connections ENABLE ROW LEVEL SECURITY;

INSERT INTO public.activity_log_connections (log_id, ip_address, user_agent, created_at)
SELECT id, ip_address, user_agent, created_at FROM public.activity_logs
 WHERE ip_address IS NOT NULL OR user_agent IS NOT NULL
ON CONFLICT (log_id) DO NOTHING;
UPDATE public.activity_logs SET ip_address = NULL, user_agent = NULL
 WHERE ip_address IS NOT NULL OR user_agent IS NOT NULL;

CREATE OR REPLACE FUNCTION public.activity_log_detach_connection()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.ip_address IS NOT NULL OR NEW.user_agent IS NOT NULL THEN
    INSERT INTO public.activity_log_connections (log_id, ip_address, user_agent, created_at)
    VALUES (NEW.id, NEW.ip_address, NEW.user_agent, COALESCE(NEW.created_at, now()))
    ON CONFLICT (log_id) DO UPDATE SET ip_address = EXCLUDED.ip_address, user_agent = EXCLUDED.user_agent;
    NEW.ip_address := NULL;
    NEW.user_agent := NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.activity_log_detach_connection() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_activity_log_detach_connection ON public.activity_logs;
CREATE TRIGGER trg_activity_log_detach_connection
  BEFORE INSERT OR UPDATE OF ip_address, user_agent ON public.activity_logs
  FOR EACH ROW EXECUTE FUNCTION public.activity_log_detach_connection();

-- 3. Catalog rows that are switched off stay hidden from direct reads.
DROP POLICY IF EXISTS "Anyone can view categories" ON public.categories;
CREATE POLICY "Anyone can view active categories" ON public.categories
  FOR SELECT TO public
  USING (
    is_active
    OR public.has_any_admin_role(auth.uid())
    -- a seller still sees the category of their own listings
    OR EXISTS (SELECT 1 FROM public.products p WHERE p.category_id = categories.id AND p.vendor_id = auth.uid())
  );

DROP POLICY IF EXISTS "Anyone can view active subcategories" ON public.subcategories;
CREATE POLICY "Anyone can view active subcategories" ON public.subcategories
  FOR SELECT TO public
  USING (
    is_active = true
    AND EXISTS (SELECT 1 FROM public.categories c WHERE c.id = subcategories.category_id AND c.is_active)
  );

-- Values follow their option: the option's own read rule decides.
DROP POLICY IF EXISTS attr_values_public_read ON public.product_attribute_values;
CREATE POLICY attr_values_public_read ON public.product_attribute_values
  FOR SELECT TO public
  USING (EXISTS (SELECT 1 FROM public.product_attributes a WHERE a.id = product_attribute_values.attribute_id));

-- Questions follow their product: the product's own read rules decide.
DROP POLICY IF EXISTS questions_public_read ON public.product_questions;
CREATE POLICY questions_public_read ON public.product_questions
  FOR SELECT TO public
  USING (
    is_hidden = false
    AND EXISTS (SELECT 1 FROM public.products p WHERE p.id = product_questions.product_id)
  );

-- 4. Chat: each person reads only their own seat; the other side's
--    "last seen" comes from one narrow function.
DROP POLICY IF EXISTS "Members view participants" ON public.conversation_participants;
CREATE POLICY "Users view own participant row" ON public.conversation_participants
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.has_any_admin_role(auth.uid()));

CREATE OR REPLACE FUNCTION public.chat_peer_last_seen(_conversation_id uuid, _peer_id uuid)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT cp.last_seen_at
    FROM public.conversation_participants cp
   WHERE cp.conversation_id = _conversation_id
     AND cp.user_id = _peer_id
     AND auth.uid() IS NOT NULL
     AND public.is_conversation_member(_conversation_id, auth.uid())
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.chat_peer_last_seen(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_peer_last_seen(uuid, uuid) TO authenticated;

-- 5. Ad visits are always stamped with the real time.
CREATE OR REPLACE FUNCTION public.ad_analytics_attach_visitor()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  NEW.created_at := now();
  IF NEW.ad_slot LIKE 'home-carousel-%' THEN
    NEW.user_id := auth.uid();
  END IF;
  RETURN NEW;
END $$;

-- 6. Best-seller count: a cancelled order gives its units back, once per item;
--    reopening the order counts them again.
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS sold_count_reverted boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.order_sold_count_on_status()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _was boolean := public.normalize_order_status(COALESCE(OLD.status, 'pending')) = 'cancelled';
  _is boolean := public.normalize_order_status(COALESCE(NEW.status, 'pending')) = 'cancelled';
  _it record;
BEGIN
  IF _was = _is THEN RETURN NEW; END IF;
  FOR _it IN
    SELECT oi.id, oi.product_id, COALESCE(oi.quantity, 0) AS quantity
      FROM public.order_items oi
     WHERE oi.order_id = COALESCE(NEW.parent_order_id, NEW.id)
       AND (NEW.parent_order_id IS NULL OR oi.vendor_id = NEW.vendor_id)
       AND oi.sold_count_reverted = (NOT _is)
     ORDER BY oi.id
     FOR UPDATE
  LOOP
    IF _it.product_id IS NOT NULL THEN
      UPDATE public.products
         SET sold_count = GREATEST(COALESCE(sold_count, 0) + CASE WHEN _is THEN -_it.quantity ELSE _it.quantity END, 0)
       WHERE id = _it.product_id;
    END IF;
    UPDATE public.order_items SET sold_count_reverted = _is WHERE id = _it.id;
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.order_sold_count_on_status() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_order_sold_count_on_status ON public.orders;
CREATE TRIGGER trg_order_sold_count_on_status
  AFTER UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.order_sold_count_on_status();

-- 7. Staff actions cannot be repeated on a record already in that state,
--    closed returns are final, restricted accounts cannot edit their profile.
CREATE OR REPLACE FUNCTION public.admin_moderate_product(_product_id uuid, _action text, _reason text DEFAULT NULL::text, _reason_code text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _p public.products%ROWTYPE;
  _new_status text;
  _new_active boolean;
BEGIN
  IF NOT public.has_any_admin_role(auth.uid()) THEN RAISE EXCEPTION 'not_authorized'; END IF;

  IF _action IN ('suspend', 'delete') AND NOT public.has_role(auth.uid(), 'super_admin') THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  IF _action IN ('reject', 'hide', 'suspend') AND coalesce(btrim(_reason), '') = '' THEN
    RAISE EXCEPTION 'reason_required';
  END IF;

  SELECT * INTO _p FROM public.products WHERE id=_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'product_not_found'; END IF;
  IF public.actor_admin_role(auth.uid()) = 'moderator' AND (_p.product_type IS DISTINCT FROM 'seller' OR _action NOT IN ('approve', 'reject', 'hide')) THEN RAISE EXCEPTION 'not_authorized'; END IF;

  CASE _action
    WHEN 'approve'  THEN _new_status := 'approved';  _new_active := true;
    WHEN 'reject'   THEN _new_status := 'rejected';  _new_active := false;
    WHEN 'hide'     THEN _new_status := 'hidden';    _new_active := false;
    WHEN 'restore'  THEN _new_status := 'approved';  _new_active := true;
    WHEN 'suspend'  THEN _new_status := 'hidden';    _new_active := false;
    WHEN 'delete'   THEN
      INSERT INTO public.product_moderation_log (product_id,action,reason,performed_by,from_status,to_status)
      VALUES (_product_id,'delete',_reason,auth.uid(),_p.moderation_status,NULL);
      DELETE FROM public.products WHERE id=_product_id;
      IF _p.vendor_id IS NOT NULL THEN
        INSERT INTO public.notifications (user_id,title,message,type,related_id)
        VALUES (_p.vendor_id,'تم حذف منتجك',COALESCE('تم حذف منتجك: '||_reason,'تم حذف منتجك من قبل الإدارة.'),'product_deleted',_product_id);
      END IF;
      RETURN;
    ELSE RAISE EXCEPTION 'invalid_action';
  END CASE;

  IF _action = 'approve' AND _p.moderation_status = 'approved' AND _p.is_active THEN
    RAISE EXCEPTION 'already_approved';
  END IF;

  IF _action = 'suspend' AND _p.moderation_status <> 'approved' THEN
    RAISE EXCEPTION 'product_not_approved';
  END IF;

  UPDATE public.products
     SET moderation_status=_new_status,
         moderation_reason=_reason,
         moderation_reason_code = CASE WHEN _action='reject' THEN _reason_code ELSE NULL END,
         moderated_at=now(), moderated_by=auth.uid(),
         is_active=_new_active, updated_at=now()
   WHERE id=_product_id;

  INSERT INTO public.product_moderation_log (product_id,action,reason,performed_by,from_status,to_status)
  VALUES (_product_id,_action,COALESCE(_reason_code||' — ','')||COALESCE(_reason,''),auth.uid(),_p.moderation_status,_new_status);

  IF _p.vendor_id IS NOT NULL THEN
    INSERT INTO public.notifications (user_id,title,message,type,related_id)
    VALUES (
      _p.vendor_id,
      CASE _action
        WHEN 'approve' THEN 'تمت الموافقة على منتجك'
        WHEN 'reject'  THEN 'تم رفض منتجك'
        WHEN 'hide'    THEN 'تم إخفاء منتجك'
        WHEN 'restore' THEN 'تم إعادة نشر منتجك'
        WHEN 'suspend' THEN 'تم تعليق منتجك'
        ELSE 'تحديث حالة المنتج'
      END,
      _p.name || COALESCE(' — ' || _reason_code, '') || COALESCE(' — ' || _reason, ''),
      'product_'||_action,
      _product_id
    );
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.approve_seller_application(_app_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _uid uuid; _status text; BEGIN
  IF NOT public.has_any_admin_role(auth.uid()) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  SELECT user_id, status::text INTO _uid, _status FROM public.seller_applications WHERE id=_app_id FOR UPDATE;
  IF public.actor_admin_role(auth.uid()) = 'moderator' AND NOT EXISTS (SELECT 1 FROM public.seller_applications WHERE id=_app_id AND status IN ('pending', 'rejected')) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF _uid IS NULL THEN RAISE EXCEPTION 'application_not_found'; END IF;
  IF _status = 'approved' THEN RAISE EXCEPTION 'already_approved'; END IF;
  UPDATE public.seller_applications
     SET status='approved', reviewed_at=now(), reviewed_by=auth.uid(), rejection_reason=NULL
   WHERE id=_app_id;
  UPDATE public.profiles SET role='vendor'::user_role, updated_at=now() WHERE id=_uid;
  INSERT INTO public.user_roles (user_id, role) VALUES (_uid,'vendor'::app_role) ON CONFLICT DO NOTHING;
  INSERT INTO public.notifications (user_id,title,message,type,related_id)
  VALUES (_uid,'تمت الموافقة على حسابك كبائع','تمت الموافقة على طلبك، يمكنك الآن الوصول إلى لوحة البائع وإضافة المنتجات.','seller_approved',_app_id);
END; $function$;

CREATE OR REPLACE FUNCTION public.reject_seller_application(_app_id uuid, _reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _uid uuid; _status text; BEGIN
  IF NOT public.has_any_admin_role(auth.uid()) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF _reason IS NULL OR length(trim(_reason))=0 THEN RAISE EXCEPTION 'reason_required'; END IF;
  SELECT user_id, status::text INTO _uid, _status FROM public.seller_applications WHERE id=_app_id FOR UPDATE;
  IF public.actor_admin_role(auth.uid()) = 'moderator' AND NOT EXISTS (SELECT 1 FROM public.seller_applications WHERE id=_app_id AND status IN ('pending', 'rejected')) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF _uid IS NULL THEN RAISE EXCEPTION 'application_not_found'; END IF;
  -- An approved store is suspended through its own action, never re-rejected.
  IF _status = 'approved' THEN RAISE EXCEPTION 'application_already_approved'; END IF;
  UPDATE public.seller_applications
     SET status='rejected', rejection_reason=_reason, reviewed_at=now(), reviewed_by=auth.uid()
   WHERE id=_app_id;
  INSERT INTO public.notifications (user_id,title,message,type,related_id)
  VALUES (_uid,'تم رفض طلب البائع','تم رفض طلبك. السبب: '||_reason||' — يمكنك تعديل بياناتك وإعادة التقديم.','seller_rejected',_app_id);
END; $function$;

CREATE OR REPLACE FUNCTION public.admin_reopen_order(_order_id uuid, _status text, _reason text, _ip_address text DEFAULT NULL::text, _user_agent text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _o public.orders%ROWTYPE; _new text := public.normalize_order_status(_status);
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF _reason IS NULL OR length(trim(_reason)) = 0 THEN RAISE EXCEPTION 'reason_required'; END IF;
  IF NOT public.is_valid_order_status(_new) THEN RAISE EXCEPTION 'invalid_status'; END IF;
  IF _new IN ('cancelled','returned','completed') THEN RAISE EXCEPTION 'invalid_status'; END IF;

  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found'; END IF;
  IF public.normalize_order_status(_o.status) NOT IN ('cancelled','returned','completed','delivered') THEN
    RAISE EXCEPTION 'order_not_closed';
  END IF;
  IF _new = public.normalize_order_status(_o.status) THEN RAISE EXCEPTION 'duplicate_status'; END IF;

  UPDATE public.orders
     SET status = _new, cancelled_at = NULL, cancelled_by = NULL,
         cancelled_by_role = NULL, cancellation_reason = NULL, updated_at = now()
   WHERE id = _order_id;

  INSERT INTO public.order_status_history
    (order_id, status, from_status, notes, changed_by, changed_by_role, ip_address, user_agent, is_override)
  VALUES (_order_id, _new, _o.status, 'إعادة فتح الطلب: ' || _reason, auth.uid(), 'admin', _ip_address, _user_agent, true);

  INSERT INTO public.notifications (user_id, title, message, type, related_id)
  VALUES (_o.customer_id, 'تم إعادة فتح طلبك', 'السبب: ' || _reason, 'order_status', _order_id);

  INSERT INTO public.activity_logs (user_id, action_type, action_details, ip_address, user_agent)
  VALUES (auth.uid(), 'order_reopen',
          jsonb_build_object('order_id', _order_id, 'from', _o.status, 'to', _new, 'reason', _reason),
          _ip_address, _user_agent);
END; $function$;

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

  IF _to_status = _r.status THEN RAISE EXCEPTION 'duplicate_status'; END IF;
  IF _r.status IN ('completed','cancelled') THEN RAISE EXCEPTION 'return_closed'; END IF;

  _ok := CASE _role
    WHEN 'admin' THEN true
    WHEN 'customer' THEN
      (_to_status = 'cancelled' AND _r.status IN ('pending_review','seller_reviewing','waiting_customer'))
      OR (_to_status = 'pending_review' AND _r.status = 'waiting_customer')
      OR (_to_status = 'customer_shipping' AND _r.status = 'approved')
    WHEN 'vendor' THEN
      (_to_status = 'seller_reviewing' AND _r.status = 'pending_review')
      OR (_to_status IN ('approved','rejected','waiting_customer') AND _r.status IN ('pending_review','seller_reviewing','waiting_customer'))
      OR (_to_status = 'seller_inspecting' AND _r.status = 'customer_shipping')
      OR (_to_status IN ('inspection_passed','inspection_failed') AND _r.status = 'seller_inspecting')
      OR (_to_status = 'completed' AND _r.status IN ('inspection_passed','inspection_failed'))
    ELSE false END;

  IF NOT _ok THEN RAISE EXCEPTION 'invalid_transition'; END IF;

  IF _to_status = 'rejected' AND (_note IS NULL OR length(trim(_note)) < 5) THEN RAISE EXCEPTION 'reason_required'; END IF;
  IF _to_status = 'approved' AND _role <> 'admin' THEN
    IF COALESCE(length(trim(_payload->>'instructions')),0) < 5 THEN RAISE EXCEPTION 'instructions_required'; END IF;
    IF COALESCE(length(trim(_payload->>'address')),0) < 5 THEN RAISE EXCEPTION 'address_required'; END IF;
  END IF;
  IF _to_status = 'waiting_customer' AND (_note IS NULL OR length(trim(_note)) < 5) THEN RAISE EXCEPTION 'reason_required'; END IF;

  PERFORM set_config('app.return_actor_role', _role, true);
  PERFORM set_config('app.return_note', COALESCE(_note, ''), true);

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

  FOR _img IN SELECT * FROM jsonb_array_elements(COALESCE(_payload->'images','[]'::jsonb)) LOOP
    INSERT INTO public.return_images (return_id, url, kind, uploaded_by, uploader_role)
    VALUES (_return_id, _img->>'url', COALESCE(NULLIF(_img->>'kind',''), CASE WHEN _role='vendor' THEN 'inspection' ELSE 'product' END), _uid, _role);
  END LOOP;
END; $function$;

CREATE OR REPLACE FUNCTION public.update_own_profile(_full_name text DEFAULT NULL::text, _phone text DEFAULT NULL::text, _avatar_url text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF public.current_account_restricted() THEN RAISE EXCEPTION 'account_restricted'; END IF;
  UPDATE public.profiles
  SET
    full_name = COALESCE(_full_name, full_name),
    phone = COALESCE(_phone, phone),
    avatar_url = COALESCE(_avatar_url, avatar_url),
    updated_at = now()
  WHERE id = auth.uid();
END;
$function$;

-- 8. The push sender is called with the caller token.
CREATE OR REPLACE FUNCTION public.queue_notification_push()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NOT public.notification_push_eligible(NEW.type) THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.push_devices WHERE user_id = NEW.user_id) THEN
    RETURN NEW;
  END IF;
  BEGIN
    PERFORM net.http_post(
      url := 'https://cflrdbkvpzzilazdufmh.supabase.co/functions/v1/push-dispatch',
      body := jsonb_build_object('notification_id', NEW.id),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNmbHJkYmt2cHp6aWxhemR1Zm1oIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjM3NzI4NDIsImV4cCI6MjA3OTM0ODg0Mn0.ZotegN0wKuu39LZ32T-wVusfbIp5i4Mui3lPoC53gCY',
        'x-push-dispatch-token', (SELECT token FROM public.internal_service_tokens WHERE name = 'push_dispatch')
      ),
      timeout_milliseconds := 5000
    );
  EXCEPTION WHEN others THEN
    -- Never block the in-app notification because the push queue is unavailable.
    RAISE WARNING 'queue_notification_push failed: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;
