-- A seller may manage listings only while their store application is approved and not suspended.
CREATE OR REPLACE FUNCTION public.is_active_seller(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT _user_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.seller_applications sa WHERE sa.user_id = _user_id AND sa.status = 'approved')
     AND NOT EXISTS (SELECT 1 FROM public.seller_applications sa WHERE sa.user_id = _user_id AND sa.status = 'suspended')
$$;
REVOKE EXECUTE ON FUNCTION public.is_active_seller(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_seller(uuid) TO authenticated, service_role;

-- Products: direct writes by the owning seller
DROP POLICY IF EXISTS "Vendors can manage their own products" ON public.products;
CREATE POLICY "Vendors can manage their own products" ON public.products
FOR ALL TO authenticated
USING (
  auth.uid() = vendor_id AND product_type = 'seller'
  AND EXISTS (SELECT 1 FROM public.profiles WHERE profiles.id = auth.uid() AND profiles.role = 'vendor'::public.user_role)
  AND public.is_active_seller(auth.uid())
)
WITH CHECK (
  auth.uid() = vendor_id AND product_type = 'seller'
  AND EXISTS (SELECT 1 FROM public.profiles WHERE profiles.id = auth.uid() AND profiles.role = 'vendor'::public.user_role)
  AND public.is_active_seller(auth.uid())
);

-- Shared ownership check used by variants, archive, delete, restore and colour links
CREATE OR REPLACE FUNCTION public.product_can_manage(_product_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = _product_id
       AND (
         (p.product_type = 'seller' AND p.vendor_id = auth.uid() AND public.is_active_seller(auth.uid()))
         OR (p.product_type = 'seller' AND public.has_role(auth.uid(), 'admin'))
         OR (p.product_type = 'platform' AND public.has_role(auth.uid(), 'super_admin'))
       )
  )
$function$;

CREATE OR REPLACE FUNCTION public.seller_bulk_update_products(_ids uuid[], _price_pct numeric DEFAULT NULL::numeric, _stock integer DEFAULT NULL::integer, _is_active boolean DEFAULT NULL::boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_count integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  IF NOT public.is_active_seller(v_uid) THEN
    RAISE EXCEPTION 'not_authorized' USING ERRCODE = '42501';
  END IF;
  IF _ids IS NULL OR array_length(_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'no_products_selected';
  END IF;
  IF array_length(_ids, 1) > 200 THEN
    RAISE EXCEPTION 'too_many_products';
  END IF;
  IF _price_pct IS NOT NULL AND (_price_pct < -90 OR _price_pct > 500) THEN
    RAISE EXCEPTION 'invalid_price_percent';
  END IF;
  IF _stock IS NOT NULL AND (_stock < 0 OR _stock > 1000000) THEN
    RAISE EXCEPTION 'invalid_stock';
  END IF;
  IF _price_pct IS NULL AND _stock IS NULL AND _is_active IS NULL THEN
    RAISE EXCEPTION 'nothing_to_update';
  END IF;

  UPDATE public.products p
     SET price = CASE WHEN _price_pct IS NULL THEN p.price
                      ELSE GREATEST(1, round(p.price * (1 + _price_pct / 100.0), 2)) END,
         stock_quantity = COALESCE(_stock, p.stock_quantity),
         is_active = COALESCE(_is_active, p.is_active),
         updated_at = now()
   WHERE p.id = ANY(_ids)
     AND p.vendor_id = v_uid
     AND p.product_type <> 'platform';

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.vendor_submit_product_for_review(_product_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _p public.products%ROWTYPE;
BEGIN
  SELECT * INTO _p FROM public.products WHERE id = _product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'product_not_found'; END IF;
  IF _p.vendor_id <> auth.uid() THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF NOT public.is_active_seller(auth.uid()) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF _p.moderation_status NOT IN ('draft','rejected') THEN RAISE EXCEPTION 'invalid_status'; END IF;

  UPDATE public.products
     SET moderation_status = 'pending',
         moderation_reason = NULL,
         moderation_reason_code = NULL,
         is_active = true,
         updated_at = now()
   WHERE id = _product_id;

  INSERT INTO public.product_moderation_log (product_id, action, reason, performed_by, from_status, to_status)
  VALUES (_product_id, 'submit', NULL, auth.uid(), _p.moderation_status, 'pending');
END; $function$;

-- Deals and quantity discounts attached to the seller's listings
DROP POLICY IF EXISTS "Vendors can manage their product deals" ON public.daily_deals;
CREATE POLICY "Vendors can manage their product deals" ON public.daily_deals
FOR ALL TO authenticated
USING (public.is_active_seller(auth.uid()) AND EXISTS (SELECT 1 FROM public.products WHERE products.id = daily_deals.product_id AND products.vendor_id = auth.uid()))
WITH CHECK (public.is_active_seller(auth.uid()) AND EXISTS (SELECT 1 FROM public.products WHERE products.id = daily_deals.product_id AND products.vendor_id = auth.uid()));

DROP POLICY IF EXISTS "Vendors can manage their product discounts" ON public.quantity_discounts;
CREATE POLICY "Vendors can manage their product discounts" ON public.quantity_discounts
FOR ALL TO authenticated
USING (public.is_active_seller(auth.uid()) AND EXISTS (SELECT 1 FROM public.products WHERE products.id = quantity_discounts.product_id AND products.vendor_id = auth.uid()))
WITH CHECK (public.is_active_seller(auth.uid()) AND EXISTS (SELECT 1 FROM public.products WHERE products.id = quantity_discounts.product_id AND products.vendor_id = auth.uid()));