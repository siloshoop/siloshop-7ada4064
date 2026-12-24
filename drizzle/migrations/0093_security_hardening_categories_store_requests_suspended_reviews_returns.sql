-- Security hardening (Dec 24): category editing, self-approved store requests,
-- suspended accounts, reviews of hidden products, repeat returns, discounts on reopened orders.

-- 1. Only the platform owner edits subcategories (same as categories).
DROP POLICY IF EXISTS "Admins can manage subcategories" ON public.subcategories;

-- 2. A store request can only be created as pending and unreviewed.
ALTER POLICY seller_app_owner_insert ON public.seller_applications
  WITH CHECK (user_id = auth.uid() AND status = 'pending'::public.seller_status
              AND reviewed_by IS NULL AND reviewed_at IS NULL AND rejection_reason IS NULL);

-- 3. Seller records follow seller access: a suspended store no longer reads them.
ALTER POLICY "Sellers can view their own violations" ON public.seller_violations
  USING (auth.uid() = vendor_id AND public.is_active_seller(auth.uid()));
ALTER POLICY "Vendors view their own stock movements" ON public.stock_movements
  USING (vendor_id = auth.uid() AND public.is_active_seller(auth.uid()));

-- 4. Suspended or banned accounts cannot read chats directly.
ALTER POLICY "Users can view their conversations" ON public.conversations
  TO authenticated
  USING ((auth.uid() = customer_id OR auth.uid() = vendor_id) AND NOT public.current_account_restricted());
ALTER POLICY "Users can view messages in their conversations" ON public.messages
  TO authenticated
  USING (NOT public.current_account_restricted() AND EXISTS (
    SELECT 1 FROM public.conversations c
     WHERE c.id = messages.conversation_id AND (c.customer_id = auth.uid() OR c.vendor_id = auth.uid())));

-- 5. Reviews (and through them, replies) are public only while the caller may see the product.
ALTER POLICY "Public can view visible reviews" ON public.reviews
  USING (is_hidden = false AND EXISTS (SELECT 1 FROM public.products p WHERE p.id = reviews.product_id));

-- 6. Reopening a cancelled order takes back the coupon use and sale units it had released.
CREATE OR REPLACE FUNCTION public.order_promo_reservations()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _root uuid := COALESCE(NEW.parent_order_id, NEW.id); _st text := lower(COALESCE(NEW.status, ''));
        _old text := lower(COALESCE(OLD.status, '')); _r record;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  IF _old IN ('cancelled', 'canceled', 'rejected', 'failed') AND _st NOT IN ('cancelled', 'canceled', 'rejected', 'failed') THEN
    PERFORM set_config('app.coupon_redeem', 'on', true);
    FOR _r IN
      UPDATE public.coupon_redemptions r SET status = 'reserved', updated_at = now()
       WHERE r.order_id = _root AND r.status = 'released'
         AND (NEW.parent_order_id IS NULL OR r.vendor_id = NEW.vendor_id)
      RETURNING r.coupon_id
    LOOP
      UPDATE public.coupons SET used_count = used_count + 1 WHERE id = _r.coupon_id;
    END LOOP;
    FOR _r IN
      UPDATE public.order_items oi SET sale_released = false
       WHERE oi.order_id = _root AND oi.sale_released AND oi.sale_units > 0 AND oi.deal_id IS NOT NULL
         AND (NEW.parent_order_id IS NULL OR oi.vendor_id = NEW.vendor_id)
      RETURNING oi.deal_id, oi.sale_units
    LOOP
      UPDATE public.daily_deals SET sold_quantity = sold_quantity + _r.sale_units WHERE id = _r.deal_id;
    END LOOP;
    PERFORM set_config('app.coupon_redeem', 'off', true);
  END IF;
  IF _st IN ('cancelled', 'canceled', 'rejected', 'failed') THEN
    PERFORM set_config('app.coupon_redeem', 'on', true);
    FOR _r IN
      UPDATE public.coupon_redemptions r SET status = 'released', updated_at = now()
       WHERE r.order_id = _root AND r.status = 'reserved'
         AND (NEW.parent_order_id IS NULL OR r.vendor_id = NEW.vendor_id)
      RETURNING r.coupon_id
    LOOP
      UPDATE public.coupons SET used_count = GREATEST(used_count - 1, 0) WHERE id = _r.coupon_id;
    END LOOP;
    FOR _r IN
      UPDATE public.order_items oi SET sale_released = true
       WHERE oi.order_id = _root AND NOT oi.sale_released AND oi.sale_units > 0 AND oi.deal_id IS NOT NULL
         AND (NEW.parent_order_id IS NULL OR oi.vendor_id = NEW.vendor_id)
      RETURNING oi.deal_id, oi.sale_units
    LOOP
      UPDATE public.daily_deals SET sold_quantity = GREATEST(sold_quantity - _r.sale_units, 0) WHERE id = _r.deal_id;
    END LOOP;
    PERFORM set_config('app.coupon_redeem', 'off', true);
  ELSIF _st IN ('delivered', 'completed') THEN
    UPDATE public.coupon_redemptions r SET status = 'used', updated_at = now()
     WHERE r.order_id = _root AND r.status = 'reserved'
       AND (NEW.parent_order_id IS NULL OR r.vendor_id = NEW.vendor_id);
  END IF;
  RETURN NEW;
END $function$;

-- 7. A return request cannot list the same purchased line twice or exceed what was bought.
CREATE OR REPLACE FUNCTION public.create_return_request(_order_id uuid, _reason text, _description text, _items jsonb DEFAULT '[]'::jsonb, _images jsonb DEFAULT '[]'::jsonb, _customer_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _order public.orders%ROWTYPE;
  _window int;
  _vendor uuid;
  _rid uuid;
  _it jsonb; _img jsonb;
  _oi public.order_items%ROWTYPE;
  _qty int; _count int := 0; _amount numeric := 0;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;

  SELECT * INTO _order FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order_not_found'; END IF;
  IF _order.customer_id <> _uid THEN RAISE EXCEPTION 'not_order_owner'; END IF;
  IF _order.status <> 'delivered' THEN RAISE EXCEPTION 'order_not_delivered'; END IF;

  SELECT COALESCE(return_window_days, 7) INTO _window FROM public.platform_settings WHERE id = 1;
  _window := COALESCE(_window, 7);
  IF _order.delivered_at IS NULL OR _order.delivered_at < (now() - (_window || ' days')::interval) THEN
    RAISE EXCEPTION 'return_window_expired';
  END IF;

  IF _reason IS NULL OR NOT EXISTS (SELECT 1 FROM public.return_reasons WHERE code = _reason AND is_active) THEN
    RAISE EXCEPTION 'invalid_reason';
  END IF;
  IF _description IS NULL OR length(trim(_description)) < 10 THEN RAISE EXCEPTION 'description_required'; END IF;
  IF _items IS NULL OR jsonb_array_length(_items) = 0 THEN RAISE EXCEPTION 'items_required'; END IF;
  IF _images IS NOT NULL AND jsonb_array_length(_images) > 5 THEN RAISE EXCEPTION 'too_many_images'; END IF;

  -- each purchased line may appear once per request
  IF (SELECT count(*) <> count(DISTINCT (x->>'order_item_id')::uuid) FROM jsonb_array_elements(_items) x) THEN
    RAISE EXCEPTION 'duplicate_item';
  END IF;

  -- validate items, resolve vendor
  FOR _it IN SELECT * FROM jsonb_array_elements(_items) LOOP
    SELECT * INTO _oi FROM public.order_items
     WHERE id = (_it->>'order_item_id')::uuid AND order_id = _order_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'order_item_not_found'; END IF;

    IF EXISTS (SELECT 1 FROM public.products p WHERE p.id = _oi.product_id
                 AND COALESCE(p.return_policy,'') IN ('non_returnable','no_returns','none')) THEN
      RAISE EXCEPTION 'product_non_returnable';
    END IF;

    _qty := GREATEST(1, COALESCE((_it->>'quantity')::int, 1));
    -- units already returned in a completed return count against the purchased quantity
    IF _qty + COALESCE((SELECT sum(ri.quantity) FROM public.return_items ri JOIN public.returns r ON r.id = ri.return_id
                         WHERE ri.order_item_id = _oi.id AND r.status = 'completed'), 0) > _oi.quantity THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;

    IF _vendor IS NULL THEN _vendor := _oi.vendor_id;
    ELSIF _vendor <> _oi.vendor_id THEN RAISE EXCEPTION 'multiple_vendors_not_allowed'; END IF;

    IF EXISTS (SELECT 1 FROM public.return_items ri JOIN public.returns r ON r.id = ri.return_id
               WHERE ri.order_item_id = _oi.id AND r.status NOT IN ('completed','rejected','cancelled')) THEN
      RAISE EXCEPTION 'duplicate_return_request';
    END IF;

    _count := _count + 1;
    _amount := _amount + (_qty * _oi.price);
  END LOOP;

  IF _vendor IS NULL THEN RAISE EXCEPTION 'no_vendor_for_order'; END IF;

  PERFORM set_config('app.return_actor_role', 'customer', true);
  PERFORM set_config('app.return_note', 'تم إرسال طلب الإرجاع', true);

  INSERT INTO public.returns (order_id, order_item_id, customer_id, vendor_id, reason, notes, description,
                              images, status, return_window_days, refund_amount)
  VALUES (_order_id,
          CASE WHEN _count = 1 THEN ((_items->0)->>'order_item_id')::uuid ELSE NULL END,
          _uid, _vendor, _reason, _customer_note, _description,
          COALESCE((SELECT array_agg(x->>'url') FROM jsonb_array_elements(_images) x), '{}'::text[]),
          'pending_review', _window, _amount)
  RETURNING id INTO _rid;

  FOR _it IN SELECT * FROM jsonb_array_elements(_items) LOOP
    SELECT * INTO _oi FROM public.order_items WHERE id = (_it->>'order_item_id')::uuid;
    _qty := GREATEST(1, COALESCE((_it->>'quantity')::int, 1));
    INSERT INTO public.return_items (return_id, order_item_id, product_id, product_name, product_image,
                                     variant_label, quantity, unit_price, item_note)
    VALUES (_rid, _oi.id, _oi.product_id, _oi.product_name, _oi.product_image, _oi.variant_label,
            _qty, _oi.price, NULLIF(_it->>'note',''));
  END LOOP;

  FOR _img IN SELECT * FROM jsonb_array_elements(COALESCE(_images,'[]'::jsonb)) LOOP
    INSERT INTO public.return_images (return_id, url, kind, uploaded_by, uploader_role)
    VALUES (_rid, _img->>'url', COALESCE(NULLIF(_img->>'kind',''),'product'), _uid, 'customer');
  END LOOP;

  BEGIN
    INSERT INTO public.order_status_history (order_id, status, note, changed_by, changed_by_role)
    VALUES (_order_id, 'return_requested', _description, _uid, 'customer');
  EXCEPTION WHEN OTHERS THEN NULL; END;

  RETURN (SELECT to_jsonb(r) FROM (SELECT id, return_number, status FROM public.returns WHERE id = _rid) r);
END; $function$;
