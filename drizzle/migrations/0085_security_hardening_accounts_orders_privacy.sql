-- Staff roles stop counting while the account is suspended or banned.
CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role app_role)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = _user_id
      AND (
        ur.role = _role
        OR (ur.role = 'super_admin'::app_role AND _role IN ('admin'::app_role,'moderator'::app_role))
        OR (ur.role = 'admin'::app_role AND _role = 'moderator'::app_role)
      )
      AND (
        ur.role NOT IN ('admin'::app_role,'super_admin'::app_role,'moderator'::app_role)
        OR NOT EXISTS (
          SELECT 1 FROM public.profiles p
           WHERE p.id = ur.user_id
             AND (COALESCE(p.is_banned, false) OR COALESCE(p.account_status, 'active') IN ('suspended','banned'))
        )
      )
  )
$function$;

CREATE OR REPLACE FUNCTION public.has_any_admin_role(_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id
      AND role IN ('admin'::app_role, 'super_admin'::app_role, 'moderator'::app_role)
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = _user_id
       AND (COALESCE(p.is_banned, false) OR COALESCE(p.account_status, 'active') IN ('suspended','banned'))
  );
$function$;

-- Whether the signed-in account itself is suspended or banned (no argument, so
-- nobody can look up another person's standing).
CREATE OR REPLACE FUNCTION public.current_account_restricted()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = auth.uid()
       AND (COALESCE(p.is_banned, false) OR COALESCE(p.account_status, 'active') IN ('suspended','banned'))
  )
$function$;
REVOKE ALL ON FUNCTION public.current_account_restricted() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_account_restricted() TO authenticated, service_role;

-- Sellers: an approved store whose account is suspended cannot manage listings.
CREATE OR REPLACE FUNCTION public.is_active_seller(_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT _user_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.seller_applications sa WHERE sa.user_id = _user_id AND sa.status = 'approved')
     AND NOT EXISTS (SELECT 1 FROM public.seller_applications sa WHERE sa.user_id = _user_id AND sa.status = 'suspended')
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = _user_id
          AND (COALESCE(p.is_banned, false) OR COALESCE(p.account_status, 'active') IN ('suspended','banned'))
     )
$function$;

-- Chat: the staff seat in a conversation only counts while the person is still staff.
CREATE OR REPLACE FUNCTION public.is_conversation_member(_conversation_id uuid, _user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.conversations c
     WHERE c.id = _conversation_id
       AND (c.customer_id = _user_id OR c.vendor_id = _user_id
            OR (c.admin_id = _user_id AND public.has_any_admin_role(_user_id)))
  );
$function$;

CREATE OR REPLACE FUNCTION public.can_access_conversation_file(_path text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_folder TEXT := (storage.foldername(_path))[1];
  v_conv UUID;
BEGIN
  IF v_folder IS NULL OR v_folder !~ '^[0-9a-fA-F-]{36}$' THEN
    RETURN FALSE;
  END IF;
  IF public.current_account_restricted() THEN
    RETURN FALSE;
  END IF;
  v_conv := v_folder::uuid;
  IF public.has_any_admin_role(auth.uid()) THEN
    RETURN EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = v_conv);
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.conversations c
    WHERE c.id = v_conv
      AND (c.customer_id = auth.uid() OR c.vendor_id = auth.uid())
      AND c.is_blocked = FALSE
  );
END;
$function$;

DROP POLICY IF EXISTS "Members view attachments" ON public.message_attachments;
CREATE POLICY "Members view attachments" ON public.message_attachments
  FOR SELECT TO authenticated
  USING ((public.is_conversation_member(conversation_id, auth.uid()) AND NOT public.current_account_restricted())
         OR public.has_any_admin_role(auth.uid()));

DROP POLICY IF EXISTS "Members view message status" ON public.message_status;
CREATE POLICY "Members view message status" ON public.message_status
  FOR SELECT TO authenticated
  USING ((public.is_conversation_member(conversation_id, auth.uid()) AND NOT public.current_account_restricted())
         OR public.has_any_admin_role(auth.uid()));

-- Coupon use details: the buyer and the owner only. Sellers keep seller_coupon_stats().
DROP POLICY IF EXISTS "Redemptions visible to buyer, seller and admins" ON public.coupon_redemptions;
CREATE POLICY "Redemptions visible to buyer and owner" ON public.coupon_redemptions
  FOR SELECT TO authenticated
  USING (customer_id = auth.uid() OR public.has_role(auth.uid(), 'super_admin'::app_role));

-- A delivery rating stays on one of the customer's own orders.
DROP POLICY IF EXISTS "Users can update their delivery ratings" ON public.delivery_ratings;
CREATE POLICY "Users can update their delivery ratings" ON public.delivery_ratings
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id AND EXISTS (
    SELECT 1 FROM public.orders o WHERE o.id = delivery_ratings.order_id AND o.customer_id = auth.uid()));

-- Tracking setting of an order item: buyer, its seller, staff or the system only.
CREATE OR REPLACE FUNCTION public.order_item_tracking_enabled(_item_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.order_items it JOIN public.orders o ON o.id = it.order_id
    WHERE it.id = _item_id
      AND (auth.uid() IS NULL OR o.customer_id = auth.uid() OR it.vendor_id = auth.uid()
           OR public.has_any_admin_role(auth.uid()))
      AND (
      o.shipment_tracking_enabled
      OR EXISTS (SELECT 1 FROM public.orders c WHERE c.parent_order_id = o.id
                 AND c.vendor_id = it.vendor_id AND c.shipment_tracking_enabled)))
$function$;

-- Deals are public only once they have started.
DROP POLICY IF EXISTS "Anyone can view active deals" ON public.daily_deals;
CREATE POLICY "Anyone can view active deals" ON public.daily_deals
  FOR SELECT
  USING (is_active = true AND end_date > now() AND (start_date IS NULL OR start_date <= now()));

-- Raw ad-tracking rows: owner only (matches the owner-only visitor report).
DROP POLICY IF EXISTS "Admins can view ad analytics" ON public.ad_analytics;
CREATE POLICY "Owner can view ad analytics" ON public.ad_analytics
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::app_role));

-- Finished orders cannot be cancelled by staff.
CREATE OR REPLACE FUNCTION public.admin_cancel_order(_order_id uuid, _reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _o public.orders%ROWTYPE;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF _reason IS NULL OR length(trim(_reason)) = 0 THEN RAISE EXCEPTION 'reason_required'; END IF;

  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found'; END IF;
  IF _o.status IN ('delivered','cancelled','completed','returned','refunded') THEN RAISE EXCEPTION 'order_not_cancellable'; END IF;

  PERFORM public.restore_order_stock(COALESCE(_o.parent_order_id, _order_id), _o.vendor_id);

  UPDATE public.orders
     SET status = 'cancelled',
         cancellation_reason = _reason,
         cancelled_at = now(),
         cancelled_by = auth.uid(),
         cancelled_by_role = 'admin',
         updated_at = now()
   WHERE id = _order_id;

  INSERT INTO public.order_status_history (order_id, status, notes)
  VALUES (_order_id, 'cancelled', _reason);

  INSERT INTO public.notifications (user_id, title, message, type, related_id)
  VALUES (_o.customer_id, 'تم إلغاء طلبك من قبل الإدارة',
          'السبب: ' || _reason, 'order_cancelled', _order_id);
END;
$function$;

-- Deletion requests always carry the real time, so the hourly limit cannot be dodged.
CREATE OR REPLACE FUNCTION public.enforce_deletion_request_rate_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _recent integer;
BEGIN
  NEW.email := btrim(NEW.email);
  NEW.phone := NULLIF(btrim(COALESCE(NEW.phone, '')), '');
  NEW.created_at := now();

  SELECT count(*) INTO _recent
    FROM public.account_deletion_requests r
   WHERE lower(r.email) = lower(NEW.email)
     AND r.created_at > now() - interval '1 hour';

  IF _recent >= 3 THEN
    RAISE EXCEPTION 'deletion_request_rate_limited';
  END IF;

  RETURN NEW;
END;
$function$;

-- The contact form limit is recorded by the contact_messages trigger itself;
-- callers can no longer record entries for an address they choose.
CREATE OR REPLACE FUNCTION public.record_contact_rate_limit(_email_hash text, _ip_hash text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN;
END;
$function$;

-- A saved favorite cannot be switched to a sold-out product.
DROP TRIGGER IF EXISTS guard_favorite_stock ON public.favorites;
CREATE TRIGGER guard_favorite_stock BEFORE INSERT OR UPDATE OF product_id ON public.favorites
  FOR EACH ROW EXECUTE FUNCTION public.guard_saved_item_stock();