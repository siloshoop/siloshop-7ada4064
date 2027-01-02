-- Photos of products that are not public are to live in the private bucket
-- product-images-hidden under the same file path; saved links never change.
-- This decides who may still open one.
CREATE OR REPLACE FUNCTION public.can_view_hidden_product_photo(_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH me AS (SELECT auth.uid() AS uid),
  link AS (SELECT '/storage/v1/object/public/product-images/' || _path AS suffix)
  SELECT coalesce(_path, '') <> '' AND (SELECT uid FROM me) IS NOT NULL AND (
    split_part(_path, '/', 1) = (SELECT uid::text FROM me)
    OR public.has_any_admin_role((SELECT uid FROM me))
    -- the picture saved on an order the caller placed or sold
    OR EXISTS (
      SELECT 1 FROM public.order_items i JOIN public.orders o ON o.id = i.order_id, me, link
       WHERE (o.customer_id = me.uid OR i.vendor_id = me.uid)
         AND (i.product_image IN (_path, 'product-images/' || _path)
              OR right(i.product_image, length(link.suffix)) = link.suffix))
    -- a picture of a product the caller sells or has ordered
    OR EXISTS (
      SELECT 1 FROM public.products p, me, link
       WHERE (p.vendor_id = me.uid
              OR EXISTS (SELECT 1 FROM public.order_items i JOIN public.orders o ON o.id = i.order_id
                          WHERE i.product_id = p.id AND o.customer_id = me.uid))
         AND (right(p.image_url, length(link.suffix)) = link.suffix
              OR EXISTS (SELECT 1 FROM unnest(p.images) u WHERE right(u, length(link.suffix)) = link.suffix)
              OR EXISTS (SELECT 1 FROM public.product_variants v
                          WHERE v.product_id = p.id AND right(v.image_url, length(link.suffix)) = link.suffix)))
  );
$function$;
REVOKE ALL ON FUNCTION public.can_view_hidden_product_photo(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_hidden_product_photo(text) TO authenticated, service_role;

CREATE POLICY hidden_product_photos_read ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'product-images-hidden' AND public.can_view_hidden_product_photo(name));

-- Permanent store deletion also clears the store's private product photos.
DO $do$
DECLARE d text := pg_get_functiondef('public.prepare_seller_deletion(uuid,text)'::regprocedure);
  a text := $q$bucket_id IN ('product-images','seller-documents','store-assets')$q$;
BEGIN
  IF position(a IN d) = 0 THEN RAISE EXCEPTION 'prepare_seller_deletion changed; update this migration'; END IF;
  EXECUTE replace(d, a, $q$bucket_id IN ('product-images','product-images-hidden','seller-documents','store-assets')$q$);
END $do$;