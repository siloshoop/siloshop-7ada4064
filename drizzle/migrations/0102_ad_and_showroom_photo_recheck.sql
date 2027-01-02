-- Ads and showroom entries may reuse a product's photo, so changing one re-checks
-- where photos belong. Still off: the function returns early without its token.
CREATE TRIGGER trg_ad_photos_added_removed AFTER INSERT OR DELETE ON public.native_ads
  FOR EACH ROW EXECUTE FUNCTION public.queue_product_photo_visibility();
CREATE TRIGGER trg_ad_photos_changed AFTER UPDATE ON public.native_ads
  FOR EACH ROW WHEN (OLD.image_url IS DISTINCT FROM NEW.image_url)
  EXECUTE FUNCTION public.queue_product_photo_visibility();
CREATE TRIGGER trg_showroom_photos_added_removed AFTER INSERT OR DELETE ON public.showroom_items
  FOR EACH ROW EXECUTE FUNCTION public.queue_product_photo_visibility();
CREATE TRIGGER trg_showroom_photos_changed AFTER UPDATE ON public.showroom_items
  FOR EACH ROW WHEN (OLD.cover_image_url IS DISTINCT FROM NEW.cover_image_url OR OLD.logo_url IS DISTINCT FROM NEW.logo_url)
  EXECUTE FUNCTION public.queue_product_photo_visibility();