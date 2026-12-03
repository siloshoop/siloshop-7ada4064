ALTER TABLE public.products ADD COLUMN IF NOT EXISTS listing_section text NOT NULL DEFAULT 'new';
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS product_condition text NOT NULL DEFAULT 'new';
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS listing_governorate text;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS wholesale_unit_price numeric;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS wholesale_tiers jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS idx_products_listing_section ON public.products(listing_section,category_id,subcategory_id) WHERE is_active;
CREATE OR REPLACE FUNCTION public.validate_listing_fields() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE t jsonb; mins integer[] := '{}'; m integer; u numeric;
BEGIN
 IF NEW.listing_section NOT IN ('new','used','wholesale') THEN RAISE EXCEPTION 'INVALID_LISTING_SECTION'; END IF;
 IF NEW.product_condition NOT IN ('new','like_new','good','fair') THEN RAISE EXCEPTION 'INVALID_PRODUCT_CONDITION'; END IF;
 IF NEW.listing_section='used' AND NEW.product_condition='new' THEN RAISE EXCEPTION 'USED_CONDITION_REQUIRED'; END IF;
 IF NEW.listing_section='new' AND NEW.product_condition<>'new' THEN RAISE EXCEPTION 'NEW_CONDITION_REQUIRED'; END IF;
 IF NEW.listing_section='wholesale' THEN
  IF NEW.wholesale_unit_price IS NULL OR NEW.wholesale_unit_price<=0 OR NEW.wholesale_unit_price>NEW.price THEN RAISE EXCEPTION 'INVALID_WHOLESALE_PRICE'; END IF;
  IF NEW.min_order_quantity IS NULL OR NEW.min_order_quantity<1 OR NEW.min_order_quantity>coalesce(NEW.max_order_quantity,2147483647) THEN RAISE EXCEPTION 'INVALID_WHOLESALE_MINIMUM'; END IF;
  IF jsonb_typeof(NEW.wholesale_tiers)<>'array' OR jsonb_array_length(NEW.wholesale_tiers)>30 THEN RAISE EXCEPTION 'INVALID_WHOLESALE_TIERS'; END IF;
  FOR t IN SELECT value FROM jsonb_array_elements(NEW.wholesale_tiers) LOOP
   IF jsonb_typeof(t)<>'object' OR jsonb_typeof(t->'min_quantity')<>'number' OR jsonb_typeof(t->'unit_price')<>'number' THEN RAISE EXCEPTION 'INVALID_WHOLESALE_TIERS'; END IF;
   IF (t->>'min_quantity')::numeric<>trunc((t->>'min_quantity')::numeric) THEN RAISE EXCEPTION 'INVALID_WHOLESALE_TIERS'; END IF;
   m:=(t->>'min_quantity')::integer; u:=(t->>'unit_price')::numeric;
   IF m<NEW.min_order_quantity OR m=ANY(mins) OR u<=0 OR u>NEW.wholesale_unit_price THEN RAISE EXCEPTION 'INVALID_WHOLESALE_TIERS'; END IF;
   mins:=array_append(mins,m);
  END LOOP;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER trg_validate_listing_fields BEFORE INSERT OR UPDATE OF listing_section,product_condition,wholesale_unit_price,wholesale_tiers,min_order_quantity,max_order_quantity,price ON public.products FOR EACH ROW EXECUTE FUNCTION public.validate_listing_fields();
CREATE OR REPLACE FUNCTION public.line_pricing(_product_id uuid,_base numeric,_qty integer,OUT deal_id uuid,OUT sale_units integer,OUT sale_unit numeric,OUT regular_unit numeric)
RETURNS record LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE _tier numeric; _list numeric; _d record; _p record; _wholesale numeric;
BEGIN
 SELECT price,listing_section,wholesale_unit_price,wholesale_tiers INTO _p FROM public.products WHERE id=_product_id;
 _list:=_p.price;
 IF _p.listing_section='wholesale' THEN
  SELECT (t->>'unit_price')::numeric INTO _wholesale FROM jsonb_array_elements(_p.wholesale_tiers) t WHERE (t->>'min_quantity')::integer<=coalesce(_qty,1) ORDER BY (t->>'min_quantity')::integer DESC LIMIT 1;
  _base:=coalesce(_wholesale,_p.wholesale_unit_price);
 END IF;
 SELECT COALESCE((SELECT q.discount_percentage FROM public.quantity_discounts q WHERE q.product_id=_product_id AND q.min_quantity<=coalesce(_qty,1) ORDER BY q.min_quantity DESC LIMIT 1),0) INTO _tier;
 regular_unit:=round(coalesce(_base,0)*(1-_tier/100.0),2);
 sale_unit:=regular_unit; sale_units:=0; deal_id:=NULL;
 SELECT d.id,d.sale_quantity,d.sold_quantity,round(coalesce(_base,0)*(1-LEAST(100,GREATEST(0,CASE WHEN d.sale_price IS NOT NULL AND coalesce(_list,0)>0 THEN (1-d.sale_price/_list)*100 ELSE coalesce(d.discount_percentage,0) END))/100.0)*(1-_tier/100.0),2) AS unit INTO _d FROM public.daily_deals d WHERE d.product_id=_product_id AND d.is_active AND d.start_date<=now() AND d.end_date>now() AND (d.sale_quantity IS NULL OR d.sold_quantity<d.sale_quantity) ORDER BY 4 ASC LIMIT 1;
 IF FOUND AND _d.unit<regular_unit THEN
  deal_id:=_d.id; sale_unit:=_d.unit; sale_units:=CASE WHEN _d.sale_quantity IS NULL THEN coalesce(_qty,0) ELSE LEAST(coalesce(_qty,0),_d.sale_quantity-_d.sold_quantity) END;
 END IF;
END $$;
CREATE OR REPLACE FUNCTION public.quote_listing_price(_product_id uuid,_quantity integer,_variant_id uuid DEFAULT NULL)
RETURNS TABLE(unit_price numeric,line_total numeric,currency text) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE p record; v record; lp record; b numeric;
BEGIN
 SELECT * INTO p FROM public.products WHERE id=_product_id;
 IF NOT FOUND OR NOT ((p.is_active AND p.moderation_status='approved' AND (p.product_type<>'platform' OR public.is_feature_enabled('platform_marketplace'))) OR (auth.uid() IS NOT NULL AND (p.vendor_id=auth.uid() OR public.has_any_admin_role(auth.uid())))) THEN RAISE EXCEPTION 'PRODUCT_UNAVAILABLE'; END IF;
 IF _quantity IS NULL OR _quantity<coalesce(p.min_order_quantity,1) OR _quantity>coalesce(p.max_order_quantity,2147483647) THEN RAISE EXCEPTION 'INVALID_QUANTITY'; END IF;
 b:=p.price;
 IF _variant_id IS NOT NULL THEN
  SELECT * INTO v FROM public.product_variants WHERE id=_variant_id AND product_id=p.id AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'VARIANT_UNAVAILABLE'; END IF;
  b:=coalesce(v.discount_price,v.price,p.price);
 END IF;
 SELECT * INTO lp FROM public.line_pricing(p.id,b,_quantity);
 line_total:=lp.sale_units*lp.sale_unit+(_quantity-lp.sale_units)*lp.regular_unit;
 unit_price:=line_total/_quantity; currency:=p.currency; RETURN NEXT;
END $$;
REVOKE EXECUTE ON FUNCTION public.quote_listing_price(uuid,integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.quote_listing_price(uuid,integer,uuid) TO anon,authenticated,service_role;
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS listing_section text;
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS product_condition text;
CREATE OR REPLACE FUNCTION public.snapshot_listing_section() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 SELECT p.listing_section,p.product_condition INTO NEW.listing_section,NEW.product_condition FROM public.products p WHERE p.id=NEW.product_id;
 RETURN NEW;
END $$;
CREATE TRIGGER trg_snapshot_listing_section BEFORE INSERT ON public.order_items FOR EACH ROW EXECUTE FUNCTION public.snapshot_listing_section();
CREATE OR REPLACE FUNCTION public.guard_category_tree() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE parent_cat uuid;
BEGIN
 IF NEW.parent_subcategory_id IS NOT NULL THEN
  SELECT category_id INTO parent_cat FROM public.subcategories WHERE id=NEW.parent_subcategory_id;
  IF parent_cat IS DISTINCT FROM NEW.category_id THEN RAISE EXCEPTION 'SUBCATEGORY_PARENT_WRONG_CATEGORY'; END IF;
  IF NEW.parent_subcategory_id=NEW.id OR EXISTS(WITH RECURSIVE ancestors AS (SELECT id,parent_subcategory_id FROM public.subcategories WHERE id=NEW.parent_subcategory_id UNION SELECT s.id,s.parent_subcategory_id FROM public.subcategories s JOIN ancestors a ON s.id=a.parent_subcategory_id) SELECT 1 FROM ancestors WHERE id=NEW.id) THEN RAISE EXCEPTION 'SUBCATEGORY_CYCLE'; END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM public.subcategories s WHERE s.parent_subcategory_id=NEW.id AND s.category_id<>NEW.category_id) THEN RAISE EXCEPTION 'SUBCATEGORY_CHILD_WRONG_CATEGORY'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER trg_guard_category_tree BEFORE INSERT OR UPDATE OF parent_subcategory_id,category_id ON public.subcategories FOR EACH ROW EXECUTE FUNCTION public.guard_category_tree();
CREATE OR REPLACE FUNCTION public.guard_category_deletion() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF TG_TABLE_NAME='categories' THEN
  IF EXISTS(SELECT 1 FROM public.products WHERE category_id=OLD.id) OR EXISTS(SELECT 1 FROM public.subcategories WHERE category_id=OLD.id) OR EXISTS(SELECT 1 FROM public.categories WHERE parent_id=OLD.id) THEN RAISE EXCEPTION 'CATEGORY_IN_USE'; END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM public.products WHERE subcategory_id=OLD.id) OR EXISTS(SELECT 1 FROM public.subcategories WHERE parent_subcategory_id=OLD.id) THEN RAISE EXCEPTION 'CATEGORY_IN_USE'; END IF;
 END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER trg_category_safe_delete BEFORE DELETE ON public.categories FOR EACH ROW EXECUTE FUNCTION public.guard_category_deletion();
CREATE TRIGGER trg_subcategory_safe_delete BEFORE DELETE ON public.subcategories FOR EACH ROW EXECUTE FUNCTION public.guard_category_deletion();