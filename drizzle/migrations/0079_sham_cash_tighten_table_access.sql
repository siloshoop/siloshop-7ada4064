REVOKE ALL ON public.sham_cash_payment_attempts, public.sham_cash_payment_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.sham_cash_payment_attempts, public.sham_cash_payment_events TO authenticated;
REVOKE ALL ON FUNCTION public.sham_cash_guard_attempt() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sham_cash_guard_event() FROM PUBLIC, anon, authenticated;