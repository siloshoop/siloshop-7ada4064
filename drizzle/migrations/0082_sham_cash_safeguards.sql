-- Extra Sham Cash safeguards requested by the owner before activation.
CREATE OR REPLACE FUNCTION public.sham_cash_start_payment(_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _uid uuid := auth.uid();
  _o public.orders%ROWTYPE;
  _a public.sham_cash_payment_attempts%ROWTYPE;
  _s public.platform_payment_settings%ROWTYPE;
  _rate numeric;
  _amount numeric;
  _id uuid;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'NOT_AUTHENTICATED'; END IF;
  SELECT * INTO _o FROM public.orders WHERE id = _order_id FOR UPDATE;
  IF NOT FOUND OR _o.customer_id <> _uid THEN RAISE EXCEPTION 'ORDER_NOT_FOUND'; END IF;
  -- Platform-owned orders only: seller orders can never reach Sham Cash.
  IF _o.parent_order_id IS NOT NULL OR _o.order_kind IS DISTINCT FROM 'platform'
     OR _o.payment_method IS DISTINCT FROM 'sham_cash' THEN
    RAISE EXCEPTION 'NOT_A_SHAM_CASH_ORDER';
  END IF;

  PERFORM public.sham_cash_expire_stale(_order_id);

  SELECT * INTO _a FROM public.sham_cash_payment_attempts
   WHERE order_id = _order_id AND status = 'approved' LIMIT 1;
  IF FOUND THEN RETURN public.sham_cash_attempt_view(_a.id); END IF;

  SELECT * INTO _a FROM public.sham_cash_payment_attempts
   WHERE order_id = _order_id
     AND status IN ('awaiting_customer_transfer','receipt_submitted','pending_admin_verification','amount_mismatch','requires_admin_review')
   FOR UPDATE;
  IF FOUND THEN
    IF _a.order_total = _o.total_amount AND _a.order_currency = _o.currency AND lower(_o.status) <> 'cancelled' THEN
      RETURN public.sham_cash_attempt_view(_a.id);
    END IF;
    -- The order changed after the amount was fixed: the old attempt is retired, never edited.
    IF _a.status = 'awaiting_customer_transfer' THEN
      UPDATE public.sham_cash_payment_attempts SET status = 'cancelled' WHERE id = _a.id;
      PERFORM public.sham_cash_log(_a.id, _order_id, 'system', 'order_changed', _a.status, 'cancelled',
        jsonb_build_object('order_total', _o.total_amount, 'order_status', _o.status));
    ELSE
      IF _a.status <> 'requires_admin_review' THEN
        UPDATE public.sham_cash_payment_attempts SET status = 'requires_admin_review' WHERE id = _a.id;
        PERFORM public.sham_cash_log(_a.id, _order_id, 'system', 'order_changed', _a.status, 'requires_admin_review',
          jsonb_build_object('order_total', _o.total_amount, 'order_status', _o.status));
      END IF;
      RETURN public.sham_cash_attempt_view(_a.id);
    END IF;
  END IF;

  IF lower(_o.status) = 'cancelled' THEN RAISE EXCEPTION 'ORDER_CANCELLED'; END IF;
  IF _o.payment_status IN ('paid','refunded') THEN RAISE EXCEPTION 'ORDER_ALREADY_PAID'; END IF;

  SELECT * INTO _s FROM public.platform_payment_settings WHERE id = 1;
  IF NOT public.is_feature_enabled('sham_cash_payments') OR NOT COALESCE(_s.is_active, false)
     OR NOT COALESCE(_s.sham_cash_enabled, false) THEN
    RAISE EXCEPTION 'SHAM_CASH_DISABLED';
  END IF;
  IF btrim(COALESCE(_s.sham_cash_account_name, '')) = '' OR btrim(COALESCE(_s.sham_cash_account_number, '')) = '' THEN
    RAISE EXCEPTION 'SHAM_CASH_NOT_CONFIGURED';
  END IF;
  IF (SELECT count(*) FROM public.sham_cash_payment_attempts WHERE order_id = _order_id) >= 5 THEN
    RAISE EXCEPTION 'TOO_MANY_ATTEMPTS';
  END IF;

  -- The amount is built from the saved order only, and the order must add up:
  -- lines (price x quantity) = subtotal, and subtotal + shipping + fees - discount
  -- = total, so shipping and discounts are each counted exactly once.
  IF _o.total_amount IS DISTINCT FROM GREATEST(
       COALESCE(_o.subtotal_amount, 0) + COALESCE(_o.shipping_amount, 0) + COALESCE(_o.tax_amount, 0)
       - COALESCE(_o.discount_amount, 0), 0)
     OR COALESCE(_o.subtotal_amount, 0) IS DISTINCT FROM COALESCE(
       (SELECT sum(oi.subtotal) FROM public.order_items oi WHERE oi.order_id = _order_id), 0) THEN
    RAISE EXCEPTION 'ORDER_TOTAL_INCONSISTENT';
  END IF;

  -- Only dollar-priced platform orders are converted, at the owner's rate of
  -- NEW Syrian pounds per dollar. Pound-priced orders are refused: lira prices
  -- saved in the store do not say whether they are new or previous pounds, so
  -- charging them as-is could be wrong by a factor of 100.
  IF _o.currency = 'USD' THEN
    _rate := _s.sham_cash_usd_to_syp_rate;
    IF _rate IS NULL THEN RAISE EXCEPTION 'SHAM_CASH_RATE_NOT_SET'; END IF;
  ELSIF _o.currency = 'SYP' THEN RAISE EXCEPTION 'SHAM_CASH_SYP_PRICE_UNCONFIRMED';
  ELSE RAISE EXCEPTION 'UNSUPPORTED_CURRENCY';
  END IF;
  -- Whole pounds, rounded up so the fixed amount never falls short of the order.
  _amount := ceil(_o.total_amount * _rate);
  IF _amount IS NULL OR _amount <= 0 THEN RAISE EXCEPTION 'INVALID_AMOUNT'; END IF;

  INSERT INTO public.sham_cash_payment_attempts
    (order_id, customer_id, payment_reference, order_total, order_currency, exchange_rate, amount_syp,
     amount_snapshot, expires_at)
  VALUES
    (_order_id, _uid, 'SC-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)),
     _o.total_amount, _o.currency, _rate, _amount,
     jsonb_build_object('subtotal', _o.subtotal_amount, 'shipping', _o.shipping_amount, 'tax', _o.tax_amount,
                        'discount', _o.discount_amount, 'total', _o.total_amount, 'currency', _o.currency,
                        'rate', _rate, 'amount_syp', _amount),
     now() + make_interval(hours => COALESCE(_s.sham_cash_payment_window_hours, 24)))
  RETURNING id INTO _id;
  PERFORM public.sham_cash_log(_id, _order_id, 'customer', 'created', NULL, 'awaiting_customer_transfer',
    jsonb_build_object('amount_syp', _amount, 'rate', _rate));
  RETURN public.sham_cash_attempt_view(_id);
END $$;

-- A rate that jumps or drops tenfold or more is almost always a denomination
-- slip (x100 / /100): it is refused unless the owner confirms it explicitly.
DROP FUNCTION IF EXISTS public.sham_cash_set_exchange_rate(numeric);
CREATE OR REPLACE FUNCTION public.sham_cash_set_exchange_rate(_rate numeric, _confirm_large_change boolean DEFAULT false)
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
  IF _old IS NOT NULL AND (_rate >= _old * 10 OR _rate <= _old / 10) AND NOT COALESCE(_confirm_large_change, false) THEN
    RAISE EXCEPTION 'RATE_CHANGE_TOO_LARGE';
  END IF;
  UPDATE public.platform_payment_settings SET sham_cash_usd_to_syp_rate = _rate WHERE id = 1;
  RETURN jsonb_build_object('ok', true, 'rate', _rate, 'changed', true);
END $$;
REVOKE ALL ON FUNCTION public.sham_cash_set_exchange_rate(numeric, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sham_cash_set_exchange_rate(numeric, boolean) TO authenticated;

-- Manual verification is the only way a Sham Cash order becomes paid: no code
-- path (including the future provider webhook) can mark it paid unless the
-- owner has approved a payment attempt for that order.
CREATE OR REPLACE FUNCTION public.sham_cash_require_manual_approval() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _order uuid; _status text; _old_status text;
BEGIN
  IF NEW.payment_method IS DISTINCT FROM 'sham_cash' THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'orders' THEN _order := NEW.id; ELSE _order := NEW.order_id; END IF;
  _status := NEW.payment_status;
  _old_status := CASE WHEN TG_OP = 'UPDATE' THEN OLD.payment_status END;
  IF _status IN ('paid', 'completed') AND _old_status IS DISTINCT FROM _status
     AND NOT EXISTS (SELECT 1 FROM public.sham_cash_payment_attempts a
                      WHERE a.order_id = _order AND a.status = 'approved') THEN
    RAISE EXCEPTION 'SHAM_CASH_MANUAL_APPROVAL_REQUIRED';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.sham_cash_require_manual_approval() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_sham_cash_manual_only_orders BEFORE INSERT OR UPDATE OF payment_status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.sham_cash_require_manual_approval();
CREATE TRIGGER trg_sham_cash_manual_only_payments BEFORE INSERT OR UPDATE OF payment_status ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.sham_cash_require_manual_approval();
