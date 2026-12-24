-- Public reads of store pictures go only through store_assets_saved_brand_read
-- (the logo/cover an approved, active store has saved). The file-name rule let
-- anyone read any file merely named logo-* or cover-*, saved or not.
DROP POLICY IF EXISTS store_assets_public_read_logos ON storage.objects;