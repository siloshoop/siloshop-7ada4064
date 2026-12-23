REVOKE ALL ON public.sham_cash_exchange_rates FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.sham_cash_exchange_rates TO authenticated;