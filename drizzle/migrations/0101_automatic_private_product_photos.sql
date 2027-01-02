-- Automatic mover for photos of products that are not public. Stays OFF until the
-- token 'product_photo_visibility' is added to internal_service_tokens: every
-- trigger below returns immediately without it, and the function refuses to run.
CREATE OR REPLACE FUNCTION public.product_photo_path(_url text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  -- older links write the folder separator as %2F
  SELECT regexp_replace(substring(_url from '/storage/v1/(?:object|render/image)/public/product-images/([^?#]+)'), '%2F', '/', 'gi')
$$;

-- Same access rule as before, now also matching those older links.
CREATE OR REPLACE FUNCTION public.can_view_hidden_product_photo(_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH me AS (SELECT auth.uid() AS uid)
  SELECT coalesce(_path, '') <> '' AND (SELECT uid FROM me) IS NOT NULL AND (
    split_part(_path, '/', 1) = (SELECT uid::text FROM me)
    OR public.has_any_admin_role((SELECT uid FROM me))
    -- the picture saved on an order the caller placed or sold
    OR EXISTS (
      SELECT 1 FROM public.order_items i JOIN public.orders o ON o.id = i.order_id, me
       WHERE (o.customer_id = me.uid OR i.vendor_id = me.uid)
         AND (i.product_image IN (_path, 'product-images/' || _path)
              OR public.product_photo_path(i.product_image) = _path))
    -- a picture of a product the caller sells or has ordered
    OR EXISTS (
      SELECT 1 FROM public.products p, me
       WHERE (p.vendor_id = me.uid
              OR EXISTS (SELECT 1 FROM public.order_items i JOIN public.orders o ON o.id = i.order_id
                          WHERE i.product_id = p.id AND o.customer_id = me.uid))
         AND (public.product_photo_path(p.image_url) = _path
              OR EXISTS (SELECT 1 FROM unnest(p.images) u WHERE public.product_photo_path(u) = _path)
              OR EXISTS (SELECT 1 FROM public.product_variants v
                          WHERE v.product_id = p.id AND public.product_photo_path(v.image_url) = _path)))
  );
$function$;

-- Files sitting in the wrong store. A file used by anything public stays public.
CREATE OR REPLACE FUNCTION public.product_photo_moves(_limit integer DEFAULT 200)
RETURNS TABLE(path text, hide boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH p AS MATERIALIZED (
    SELECT id, image_url, images,
      (is_active IS TRUE AND moderation_status = 'approved'
        AND (product_type <> 'platform' OR public.is_feature_enabled('platform_marketplace'))) IS TRUE AS pub
    FROM public.products
  ), links AS (
    SELECT image_url AS url, pub FROM p
    UNION ALL SELECT u, pub FROM p, unnest(p.images) u
    UNION ALL SELECT v.image_url, p.pub FROM public.product_variants v JOIN p ON p.id = v.product_id
    UNION ALL SELECT image_url, true FROM public.native_ads
    UNION ALL SELECT avatar_url, true FROM public.profiles
    UNION ALL SELECT unnest(ARRAY[logo_url, banner_url]), true FROM public.brands
    UNION ALL SELECT unnest(ARRAY[image_url, banner_url]), true FROM public.categories
    UNION ALL SELECT unnest(ARRAY[image_url, banner_url]), true FROM public.subcategories
    UNION ALL SELECT logo_url, true FROM public.partners
    UNION ALL SELECT unnest(ARRAY[logo_url, cover_image_url]), true FROM public.seller_applications
    UNION ALL SELECT unnest(ARRAY[logo_url, cover_image_url]), true FROM public.showroom_items
    UNION ALL SELECT image_url, true FROM public.reviews
  ), used AS MATERIALIZED (
    SELECT public.product_photo_path(url) AS file, bool_or(pub) AS pub
    FROM links WHERE url LIKE '%/product-images/%' GROUP BY 1
  )
  SELECT o.name, o.bucket_id = 'product-images'
  FROM storage.objects o LEFT JOIN used u ON u.file = o.name
  WHERE (o.bucket_id = 'product-images-hidden' AND u.pub)
     OR (o.bucket_id = 'product-images' AND (
          u.pub IS FALSE
          -- left behind by a deleted product or a replaced photo; a day's grace for forms still being filled in
          OR (u.file IS NULL AND o.created_at < now() - interval '1 day'
              AND o.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/')))
  ORDER BY 2, 1
  LIMIT greatest(1, least(coalesce(_limit, 200), 5000))
$$;
REVOKE ALL ON FUNCTION public.product_photo_moves(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.product_photo_moves(integer) TO service_role;
REVOKE ALL ON FUNCTION public.product_photo_path(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.product_photo_path(text) TO service_role;

CREATE OR REPLACE FUNCTION public.queue_product_photo_visibility()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE _token text; _tx text;
BEGIN
  BEGIN
    SELECT token INTO _token FROM public.internal_service_tokens WHERE name = 'product_photo_visibility';
    IF _token IS NULL THEN RETURN NULL; END IF;
    -- One request per transaction is enough: the function reads every misplaced file itself.
    _tx := pg_current_xact_id()::text;
    IF current_setting('app.product_photo_queued', true) = _tx THEN RETURN NULL; END IF;
    PERFORM net.http_post(
      url := 'https://cflrdbkvpzzilazdufmh.supabase.co/functions/v1/product-photo-visibility',
      body := '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-product-photo-token', _token),
      timeout_milliseconds := 10000
    );
    PERFORM set_config('app.product_photo_queued', _tx, true);
  EXCEPTION WHEN others THEN
    -- Never block a product change because the photo move could not be queued.
    RAISE WARNING 'queue_product_photo_visibility failed: %', SQLERRM;
  END;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_product_photo_visibility() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_product_photos_added_removed AFTER INSERT OR DELETE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.queue_product_photo_visibility();
CREATE TRIGGER trg_product_photos_changed AFTER UPDATE ON public.products
  FOR EACH ROW WHEN (
    OLD.is_active IS DISTINCT FROM NEW.is_active
    OR OLD.moderation_status IS DISTINCT FROM NEW.moderation_status
    OR OLD.product_type IS DISTINCT FROM NEW.product_type
    OR OLD.image_url IS DISTINCT FROM NEW.image_url
    OR OLD.images IS DISTINCT FROM NEW.images
  ) EXECUTE FUNCTION public.queue_product_photo_visibility();
CREATE TRIGGER trg_variant_photos_added_removed AFTER INSERT OR DELETE ON public.product_variants
  FOR EACH ROW EXECUTE FUNCTION public.queue_product_photo_visibility();
CREATE TRIGGER trg_variant_photos_changed AFTER UPDATE ON public.product_variants
  FOR EACH ROW WHEN (OLD.image_url IS DISTINCT FROM NEW.image_url)
  EXECUTE FUNCTION public.queue_product_photo_visibility();
CREATE TRIGGER trg_marketplace_photos_changed AFTER UPDATE ON public.feature_flags
  FOR EACH ROW WHEN (NEW.key = 'platform_marketplace' AND OLD.enabled IS DISTINCT FROM NEW.enabled)
  EXECUTE FUNCTION public.queue_product_photo_visibility();
