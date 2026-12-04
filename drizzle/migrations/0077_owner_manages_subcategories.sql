DROP POLICY IF EXISTS "Platform owner manages subcategories" ON public.subcategories;
CREATE POLICY "Platform owner manages subcategories" ON public.subcategories FOR ALL TO authenticated
  USING (public.has_role(auth.uid(),'super_admin')) WITH CHECK (public.has_role(auth.uid(),'super_admin'));
GRANT SELECT, INSERT, UPDATE, DELETE ON public.subcategories TO authenticated;