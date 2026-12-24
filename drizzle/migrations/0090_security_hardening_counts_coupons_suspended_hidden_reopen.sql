-- Security hardening after the 24 Dec deep scan: best-seller counts, coupons of
-- closed stores, suspended accounts, hidden products/reviews, reopened orders.

-- 1. sold_count is derived from orders; direct app writes can never set it.
CREATE OR REPLACE FUNCTION public.guard_product_sold_count()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  -- SECURITY INVOKER on purpose: current_user is the app role only for direct
  -- table writes; order functions run as their owner and keep counting.
  IF current_user IN ('authenticated', 'anon') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.sold_count := 0;
    ELSE
      NEW.sold_count := OLD.sold_count;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_guard_product_sold_count ON public.products;
CREATE TRIGGER trg_guard_product_sold_count
  BEFORE INSERT OR UPDATE OF sold_count ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.guard_product_sold_count();

-- 2. Only open stores (or the platform owner) create or change discount codes.
DROP POLICY IF EXISTS "Vendors can insert their own coupons" ON public.coupons;
CREATE POLICY "Vendors can insert their own coupons" ON public.coupons
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = vendor_id AND COALESCE(used_count, 0) = 0
    AND (public.is_active_seller(auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role))
  );
DROP POLICY IF EXISTS "Vendors can update their coupons" ON public.coupons;
CREATE POLICY "Vendors can update their coupons" ON public.coupons
  FOR UPDATE TO authenticated
  USING (
    auth.uid() = vendor_id
    AND (public.is_active_seller(auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role))
  )
  WITH CHECK (
    auth.uid() = vendor_id
    AND (public.is_active_seller(auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role))
  );

-- 3. Suspended or banned accounts cannot write or edit reviews.
DROP POLICY IF EXISTS "Authenticated users can create reviews" ON public.reviews;
CREATE POLICY "Authenticated users can create reviews" ON public.reviews
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id AND NOT public.current_account_restricted());
DROP POLICY IF EXISTS "Users can update their own reviews" ON public.reviews;
CREATE POLICY "Users can update their own reviews" ON public.reviews
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id AND NOT public.current_account_restricted())
  WITH CHECK (auth.uid() = user_id AND NOT public.current_account_restricted());

-- 4. A store reply is visible only where its review is.
DROP POLICY IF EXISTS "Anyone can view review replies" ON public.review_replies;
CREATE POLICY "Anyone can view review replies" ON public.review_replies
  FOR SELECT
  USING (
    auth.uid() = vendor_id
    OR EXISTS (SELECT 1 FROM public.reviews r WHERE r.id = review_replies.review_id)
  );

-- 5. A delivery rating stays on a delivered order.
DROP POLICY IF EXISTS "Users can update their delivery ratings" ON public.delivery_ratings;
CREATE POLICY "Users can update their delivery ratings" ON public.delivery_ratings
  FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.orders o
       WHERE o.id = delivery_ratings.order_id
         AND o.customer_id = auth.uid()
         AND o.status IN ('delivered', 'completed')
    )
  );

-- 6. Deals are public only while their product is.
DROP POLICY IF EXISTS "Anyone can view active deals" ON public.daily_deals;
CREATE POLICY "Anyone can view active deals" ON public.daily_deals
  FOR SELECT
  USING (
    is_active = true AND end_date > now() AND (start_date IS NULL OR start_date <= now())
    AND EXISTS (SELECT 1 FROM public.products p WHERE p.id = daily_deals.product_id)
  );

-- 7. Reviews are listed only for a product the caller may see.
CREATE OR REPLACE FUNCTION public.get_product_reviews(_product_id uuid)
RETURNS TABLE(id uuid, user_id uuid, rating integer, comment text, image_url text, created_at timestamp with time zone, reviewer_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT r.id, r.user_id, r.rating, r.comment, r.image_url, r.created_at,
         COALESCE(NULLIF(btrim(pr.full_name), ''), 'مستخدم سيلو شوب')
  FROM public.reviews r
  LEFT JOIN public.profiles pr ON pr.id = r.user_id
  WHERE r.product_id = _product_id
    AND (r.is_hidden = false OR r.user_id = auth.uid())
    AND (
      r.user_id = auth.uid()
      OR public.has_any_admin_role(auth.uid())
      OR EXISTS (
        SELECT 1 FROM public.products p
         WHERE p.id = r.product_id
           AND (
             p.vendor_id = auth.uid()
             OR (p.is_active = true AND p.moderation_status = 'approved'
                 AND (p.product_type <> 'platform' OR public.is_feature_enabled('platform_marketplace')))
           )
      )
    )
  ORDER BY r.created_at DESC;
$function$;

-- 8. Suspended or banned accounts cannot read or edit chat messages.
CREATE OR REPLACE FUNCTION public.list_chat_messages(p_conversation_id uuid, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone, p_limit integer DEFAULT 40)
RETURNS TABLE(id uuid, conversation_id uuid, sender_id uuid, sender_name text, sender_avatar text, content text, message_type text, file_url text, file_name text, reply_to_id uuid, reply_preview text, reply_sender_id uuid, forwarded_from_id uuid, edited_at timestamp with time zone, is_pinned boolean, is_deleted boolean, deleted_by_sender boolean, is_read boolean, read_at timestamp with time zone, created_at timestamp with time zone, metadata jsonb, attachments jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT m.id, m.conversation_id, m.sender_id, p.full_name, p.avatar_url,
         m.content, m.message_type, m.file_url, m.file_name,
         m.reply_to_id,
         (SELECT left(COALESCE(rm.content,''), 120) FROM public.messages rm WHERE rm.id = m.reply_to_id),
         (SELECT rm.sender_id FROM public.messages rm WHERE rm.id = m.reply_to_id),
         m.forwarded_from_id, m.edited_at, m.is_pinned,
         m.is_deleted, m.deleted_by_sender, m.is_read, m.read_at,
         m.created_at, m.metadata,
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
                     'id', a.id, 'storage_path', a.storage_path, 'file_name', a.file_name,
                     'mime_type', a.mime_type, 'size_bytes', a.size_bytes, 'kind', a.kind))
                    FROM public.message_attachments a WHERE a.message_id = m.id), '[]'::jsonb)
    FROM public.messages m
    LEFT JOIN public.profiles p ON p.id = m.sender_id
   WHERE (public.is_conversation_member(p_conversation_id, auth.uid()) OR public.has_any_admin_role(auth.uid()))
     AND NOT public.current_account_restricted()
     AND m.conversation_id = p_conversation_id
     AND (p_before IS NULL OR m.created_at < p_before)
   ORDER BY m.created_at DESC
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit,40), 100));
$function$;

CREATE OR REPLACE FUNCTION public.edit_chat_message(p_message_id uuid, p_content text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v_user uuid := auth.uid(); v_m record;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'not_authenticated' USING ERRCODE='28000'; END IF;
  IF public.current_account_restricted() THEN RAISE EXCEPTION 'account_restricted' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_m FROM public.messages WHERE id = p_message_id;
  IF v_m.id IS NULL THEN RAISE EXCEPTION 'message_not_found' USING ERRCODE='P0002'; END IF;
  IF v_m.sender_id <> v_user THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE='42501'; END IF;
  IF v_m.is_deleted OR v_m.deleted_by_sender THEN RAISE EXCEPTION 'message_deleted' USING ERRCODE='42501'; END IF;
  IF v_m.message_type <> 'text' THEN RAISE EXCEPTION 'not_editable' USING ERRCODE='42501'; END IF;
  IF v_m.created_at < now() - interval '15 minutes' THEN RAISE EXCEPTION 'edit_window_expired' USING ERRCODE='42501'; END IF;
  IF p_content IS NULL OR length(trim(p_content)) = 0 OR length(p_content) > 4000 THEN
    RAISE EXCEPTION 'invalid_content' USING ERRCODE='22023'; END IF;

  UPDATE public.messages
     SET content = trim(p_content), edited_at = now(), edit_count = edit_count + 1
   WHERE id = p_message_id;

  INSERT INTO public.chat_audit_log (conversation_id, message_id, actor_id, action)
  VALUES (v_m.conversation_id, p_message_id, v_user, 'message_edited');
END; $function$;

-- 9. Rejecting an already rejected product is refused (no repeat notices).
CREATE OR REPLACE FUNCTION public.guard_repeat_product_rejection()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.action = 'reject' AND NEW.from_status = 'rejected' THEN
    RAISE EXCEPTION 'already_rejected';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_guard_repeat_product_rejection ON public.product_moderation_log;
CREATE TRIGGER trg_guard_repeat_product_rejection
  BEFORE INSERT ON public.product_moderation_log
  FOR EACH ROW EXECUTE FUNCTION public.guard_repeat_product_rejection();

-- 10. Reopening a cancelled order reserves its stock again, once per item,
--     and is refused when the stock is no longer there.
CREATE OR REPLACE FUNCTION public.order_reserve_stock_on_reopen()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _it record; _have integer;
BEGIN
  IF public.normalize_order_status(COALESCE(OLD.status, 'pending')) <> 'cancelled'
     OR public.normalize_order_status(COALESCE(NEW.status, 'pending')) = 'cancelled' THEN
    RETURN NEW;
  END IF;

  PERFORM set_config('app.stock_reason', 'sale', true);
  FOR _it IN
    SELECT oi.id, oi.product_id, oi.variant_id, COALESCE(oi.quantity, 0) AS quantity
      FROM public.order_items oi
     WHERE oi.order_id = COALESCE(NEW.parent_order_id, NEW.id)
       AND (NEW.parent_order_id IS NULL OR oi.vendor_id = NEW.vendor_id)
       AND oi.stock_applied = true
       AND oi.stock_restored = true
     ORDER BY oi.id
     FOR UPDATE
  LOOP
    IF _it.variant_id IS NOT NULL THEN
      SELECT stock_quantity INTO _have FROM public.product_variants WHERE id = _it.variant_id FOR UPDATE;
      IF NOT FOUND OR COALESCE(_have, 0) < _it.quantity THEN RAISE EXCEPTION 'insufficient_stock_to_reopen'; END IF;
      UPDATE public.product_variants SET stock_quantity = _have - _it.quantity, updated_at = now() WHERE id = _it.variant_id;
      UPDATE public.products SET stock_quantity = GREATEST(COALESCE(stock_quantity, 0) - _it.quantity, 0), updated_at = now()
       WHERE id = _it.product_id;
    ELSE
      SELECT stock_quantity INTO _have FROM public.products WHERE id = _it.product_id FOR UPDATE;
      IF NOT FOUND OR COALESCE(_have, 0) < _it.quantity THEN RAISE EXCEPTION 'insufficient_stock_to_reopen'; END IF;
      UPDATE public.products SET stock_quantity = _have - _it.quantity, updated_at = now() WHERE id = _it.product_id;
    END IF;
    UPDATE public.order_items SET stock_restored = false WHERE id = _it.id;
  END LOOP;
  PERFORM set_config('app.stock_reason', '', true);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.order_reserve_stock_on_reopen() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_order_reserve_stock_on_reopen ON public.orders;
CREATE TRIGGER trg_order_reserve_stock_on_reopen
  AFTER UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.order_reserve_stock_on_reopen();
