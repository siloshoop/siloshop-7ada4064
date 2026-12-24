-- 1. Section switches (reuses feature_flags: owner-only UPDATE policy and audit trigger already exist)
INSERT INTO public.feature_flags (key, enabled, label_ar, description) VALUES
  ('listing_new',       false, 'منتجات جديدة',    'Storefront: New Products section'),
  ('listing_used',      false, 'منتجات مستعملة',  'Storefront: Used Products section'),
  ('listing_wholesale', false, 'بيع بالجملة',     'Storefront: Wholesale section'),
  ('shop_by_category',  false, 'تسوّق حسب الفئة', 'Storefront: Shop by Category block')
ON CONFLICT (key) DO NOTHING;

-- 2. Per-category storefront switch, OFF by default (existing owner-only category policy covers it)
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS homepage_enabled boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.categories.homepage_enabled IS
  'Owner switch: show this category card on the homepage and accept new products in it. Existing products and other navigation stay visible; is_active stays the master on/off.';

-- 3. Server rule: no new product in a disabled section or category
CREATE OR REPLACE FUNCTION public.enforce_storefront_feature_gates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Owner, trusted backend jobs and direct maintenance are exempt
  IF coalesce(auth.role(), '') = 'service_role'
     OR auth.uid() IS NULL
     OR public.has_role(auth.uid(), 'super_admin'::public.app_role) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' OR NEW.listing_section IS DISTINCT FROM OLD.listing_section THEN
    IF NOT public.is_feature_enabled('listing_' || coalesce(NEW.listing_section, 'new')) THEN
      RAISE EXCEPTION 'LISTING_SECTION_DISABLED';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' OR NEW.category_id IS DISTINCT FROM OLD.category_id THEN
    IF NEW.category_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.categories c
      WHERE c.id = NEW.category_id AND c.is_active AND c.homepage_enabled
    ) THEN
      RAISE EXCEPTION 'CATEGORY_DISABLED';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_storefront_feature_gates() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_enforce_storefront_feature_gates ON public.products;
CREATE TRIGGER trg_enforce_storefront_feature_gates
  BEFORE INSERT OR UPDATE OF listing_section, category_id ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.enforce_storefront_feature_gates();