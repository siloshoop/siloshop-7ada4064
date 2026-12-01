CREATE OR REPLACE FUNCTION public.enforce_platform_sham_cash_only()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.product_type = 'platform' THEN
    NEW.platform_cod_enabled := false;
    NEW.platform_sham_cash_enabled := true;
    NEW.platform_electronic_payment_enabled := false;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_platform_sham_cash_only ON public.products;
CREATE TRIGGER trg_platform_sham_cash_only BEFORE INSERT OR UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.enforce_platform_sham_cash_only();
UPDATE public.products SET platform_cod_enabled = false, platform_sham_cash_enabled = true, platform_electronic_payment_enabled = false
 WHERE product_type = 'platform';