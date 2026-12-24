# Storefront Features Management — database change for review

**Revised after the owner's answer: category switches hide only the category cards on the homepage. Existing products stay visible.**

**APPLIED 24 Dec 2026 as migration 0098 after the owner approved it, exactly as written below. Do not apply again.**

## What I found

- An owner-only switch table already exists (`feature_flags`). Only `super_admin` can change it (RLS), every change is written to the admin audit log, and the storefront already reads it live. I will reuse it instead of building a new system.
- Categories already have an owner-only on/off (`is_active`), but switching it off also hides the category from the product pages that already use it. So I add a separate storefront switch.
- Current data: 22 categories, 244 products. **All 244 are in "New Products"** (18 visible to shoppers, 26 seller drafts/pending, 200 platform products not yet visible). There are no Used or Wholesale products.

## What the change does

1. Adds four switches, all **OFF**: New Products, Used Products, Wholesale, Shop by Category.
2. Adds one homepage-visibility switch per category, **OFF** for all 22 existing categories (and for categories created later, until you switch them on).
3. Adds a database rule: nobody except the owner can create a product in a switched-off section or category, or move a product into one. Existing products can still be edited (price, stock, images) as long as their section and category are not changed.

## Confirmed visibility scope

- Disabling a category hides **only its card in the homepage "Shop by Category" block**. It does not hide the category from other navigation, and it does not hide any existing product.
- Disabling New Products, Used Products or Wholesale hides that section's entry points and blocks new products in it; existing products remain visible and editable.
- There is deliberately **no product-visibility rule** in this database change.

No row is deleted or rewritten. No product, category, image or order is touched.

## Who can change the switches

- Section switches: existing rule, `super_admin` only. Sellers and supervisors cannot write; supervisors keep their existing read-only view of the list.
- Category switches: existing rule on categories, `super_admin` only.

## Consequence to be aware of

With everything OFF, **sellers cannot add any new product** until you switch on at least one section and one category. Their existing products are unaffected.

## SQL

```sql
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
```

## After approval (app side, no further database change)

- New owner-only page "Storefront Features Management" in the Super Admin dashboard with one switch per section, one for Shop by Category, and one per category.
- Storefront reads the switches live: the New / Used / Wholesale entry points and the homepage Shop by Category block appear or disappear without a new version. Each category switch controls only that category's homepage card; other category navigation and all existing products stay visible.
- Seller add/edit product forms only offer enabled sections and categories, with a clear message when none is enabled.
- The first release needs one publish (and one Android build for the app); after that, switching needs neither.
