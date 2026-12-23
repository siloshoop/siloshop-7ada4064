-- Dollar-to-pound rate used ONLY for Sham Cash payments of platform-owned
-- orders. It never touches product prices, seller currencies or other payment
-- methods. Every change is kept with its effective date.
CREATE TABLE public.sham_cash_exchange_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usd_to_syp_rate numeric NOT NULL CHECK (usd_to_syp_rate > 0 AND usd_to_syp_rate <= 10000000),
  previous_rate numeric,
  effective_from timestamptz NOT NULL DEFAULT now(),
  set_by uuid
);
CREATE INDEX sham_cash_exchange_rates_effective_idx ON public.sham_cash_exchange_rates (effective_from DESC);
GRANT SELECT ON public.sham_cash_exchange_rates TO authenticated;
GRANT ALL ON public.sham_cash_exchange_rates TO service_role;
ALTER TABLE public.sham_cash_exchange_rates ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owner reads Sham Cash exchange rates" ON public.sham_cash_exchange_rates
  FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'super_admin'::public.app_role)));
CREATE TRIGGER trg_sham_cash_guard_rate_history BEFORE UPDATE OR DELETE ON public.sham_cash_exchange_rates
  FOR EACH ROW EXECUTE FUNCTION public.sham_cash_guard_event();

-- Whatever path changes the active rate, the change is recorded.
CREATE OR REPLACE FUNCTION public.sham_cash_log_rate_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.sham_cash_usd_to_syp_rate IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.sham_cash_usd_to_syp_rate IS DISTINCT FROM OLD.sham_cash_usd_to_syp_rate) THEN
    INSERT INTO public.sham_cash_exchange_rates (usd_to_syp_rate, previous_rate, set_by)
    VALUES (NEW.sham_cash_usd_to_syp_rate,
            CASE WHEN TG_OP = 'UPDATE' THEN OLD.sham_cash_usd_to_syp_rate END, auth.uid());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_sham_cash_log_rate_change
  AFTER INSERT OR UPDATE OF sham_cash_usd_to_syp_rate ON public.platform_payment_settings
  FOR EACH ROW EXECUTE FUNCTION public.sham_cash_log_rate_change();

-- Owner saves and activates a new rate. Existing payment attempts keep the
-- rate and amount they were created with.
CREATE OR REPLACE FUNCTION public.sham_cash_set_exchange_rate(_rate numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _uid uuid := auth.uid(); _old numeric;
BEGIN
  IF _uid IS NULL OR NOT public.has_role(_uid, 'super_admin'::public.app_role) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED';
  END IF;
  IF _rate IS NULL OR _rate <= 0 OR _rate > 10000000 THEN RAISE EXCEPTION 'INVALID_RATE'; END IF;
  SELECT sham_cash_usd_to_syp_rate INTO _old FROM public.platform_payment_settings WHERE id = 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SETTINGS_NOT_FOUND'; END IF;
  IF _old IS NOT DISTINCT FROM _rate THEN
    RETURN jsonb_build_object('ok', true, 'rate', _rate, 'changed', false);
  END IF;
  UPDATE public.platform_payment_settings SET sham_cash_usd_to_syp_rate = _rate WHERE id = 1;
  RETURN jsonb_build_object('ok', true, 'rate', _rate, 'changed', true);
END $$;

REVOKE ALL ON FUNCTION public.sham_cash_log_rate_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sham_cash_set_exchange_rate(numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sham_cash_set_exchange_rate(numeric) TO authenticated;
