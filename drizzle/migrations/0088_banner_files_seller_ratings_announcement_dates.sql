-- 1. The private banners store: only staff can read its files.
DROP POLICY IF EXISTS banners_read_authenticated ON storage.objects;
CREATE POLICY banners_read_staff ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'banners' AND public.has_any_admin_role(auth.uid()));

-- 2. Seller ratings are public only while the store itself is public; the
--    person who rated, the rated seller and staff always see theirs.
CREATE OR REPLACE FUNCTION public.store_is_public(_vendor_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_active_seller(_vendor_id)
      OR public.has_role(_vendor_id, 'super_admin'::public.app_role)
$$;
REVOKE ALL ON FUNCTION public.store_is_public(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.store_is_public(uuid) TO anon, authenticated;

DROP POLICY IF EXISTS "Anyone can view vendor ratings" ON public.vendor_ratings;
CREATE POLICY "Ratings of public stores are visible" ON public.vendor_ratings
  FOR SELECT TO public
  USING (
    public.store_is_public(vendor_id)
    OR user_id = auth.uid()
    OR vendor_id = auth.uid()
    OR public.has_any_admin_role(auth.uid())
  );

-- 3. Announcements: visitors read only what the bar shows; schedule dates are
--    read by staff through one function.
REVOKE SELECT ON public.announcements FROM anon, authenticated;
GRANT SELECT (id, text, icon, is_active, sort_order) ON public.announcements TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_announcements()
RETURNS SETOF public.announcements
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN RAISE EXCEPTION 'not_authorized'; END IF;
  RETURN QUERY SELECT * FROM public.announcements ORDER BY sort_order ASC, created_at ASC;
END $$;
REVOKE ALL ON FUNCTION public.admin_list_announcements() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_announcements() TO authenticated;
