-- Sham Cash manual payment verification (platform products only, SYP only).
-- A receipt or reference never confirms a payment: only the platform owner can
-- approve, after checking the money arrived. Everything is additive.

ALTER TABLE public.platform_payment_settings
  ADD COLUMN IF NOT EXISTS sham_cash_usd_to_syp_rate numeric,
  ADD COLUMN IF NOT EXISTS sham_cash_payment_window_hours integer NOT NULL DEFAULT 24;
ALTER TABLE public.platform_payment_settings
  ADD CONSTRAINT sham_cash_rate_positive
    CHECK (sham_cash_usd_to_syp_rate IS NULL OR (sham_cash_usd_to_syp_rate > 0 AND sham_cash_usd_to_syp_rate <= 10000000)),
  ADD CONSTRAINT sham_cash_window_valid
    CHECK (sham_cash_payment_window_hours BETWEEN 1 AND 168);

CREATE TABLE public.sham_cash_payment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL,
  payment_reference text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'awaiting_customer_transfer'
    CHECK (status IN ('not_started','awaiting_customer_transfer','receipt_submitted','pending_admin_verification',
                      'approved','rejected','expired','cancelled','amount_mismatch','requires_admin_review')),
  verification_source text NOT NULL DEFAULT 'manual' CHECK (verification_source IN ('manual','api')),
  order_total numeric NOT NULL,
  order_currency text NOT NULL CHECK (order_currency IN ('USD','SYP')),
  exchange_rate numeric NOT NULL CHECK (exchange_rate > 0),
  amount_syp numeric NOT NULL CHECK (amount_syp > 0),
  amount_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  amount_calculated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  receipt_path text,
  receipt_fingerprint text,
  transaction_reference text,
  transaction_reference_norm text,
  submitted_at timestamptz,
  verified_amount_syp numeric,
  reviewed_by uuid,
  reviewed_at timestamptz,
  rejection_reason text,
  admin_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sham_cash_attempts_order_idx ON public.sham_cash_payment_attempts (order_id, created_at DESC);
CREATE INDEX sham_cash_attempts_customer_idx ON public.sham_cash_payment_attempts (customer_id);
CREATE INDEX sham_cash_attempts_status_idx ON public.sham_cash_payment_attempts (status, created_at DESC);
CREATE INDEX sham_cash_attempts_ref_idx ON public.sham_cash_payment_attempts (transaction_reference_norm) WHERE transaction_reference_norm IS NOT NULL;
CREATE INDEX sham_cash_attempts_receipt_idx ON public.sham_cash_payment_attempts (receipt_fingerprint) WHERE receipt_fingerprint IS NOT NULL;
-- One live attempt per order, one approval per order, one approval per reference / receipt.
CREATE UNIQUE INDEX sham_cash_one_open_attempt ON public.sham_cash_payment_attempts (order_id)
  WHERE status IN ('awaiting_customer_transfer','receipt_submitted','pending_admin_verification','amount_mismatch','requires_admin_review');
CREATE UNIQUE INDEX sham_cash_one_approval_per_order ON public.sham_cash_payment_attempts (order_id) WHERE status = 'approved';
CREATE UNIQUE INDEX sham_cash_one_approval_per_reference ON public.sham_cash_payment_attempts (transaction_reference_norm)
  WHERE status = 'approved' AND transaction_reference_norm IS NOT NULL;
CREATE UNIQUE INDEX sham_cash_one_approval_per_receipt ON public.sham_cash_payment_attempts (receipt_fingerprint)
  WHERE status = 'approved' AND receipt_fingerprint IS NOT NULL;

CREATE TABLE public.sham_cash_payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES public.sham_cash_payment_attempts(id) ON DELETE RESTRICT,
  order_id uuid NOT NULL,
  actor_id uuid,
  actor_role text NOT NULL,
  action text NOT NULL,
  from_status text,
  to_status text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sham_cash_events_attempt_idx ON public.sham_cash_payment_events (attempt_id, created_at);

-- Only the owner reads these tables directly; customers go through the RPCs
-- below, and nobody writes except those RPCs.
GRANT SELECT ON public.sham_cash_payment_attempts, public.sham_cash_payment_events TO authenticated;
GRANT ALL ON public.sham_cash_payment_attempts, public.sham_cash_payment_events TO service_role;
ALTER TABLE public.sham_cash_payment_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sham_cash_payment_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owner reads Sham Cash payment attempts" ON public.sham_cash_payment_attempts
  FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'super_admin'::public.app_role)));
CREATE POLICY "Owner reads Sham Cash payment events" ON public.sham_cash_payment_events
  FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'super_admin'::public.app_role)));

-- Financial records are never deleted, the fixed amount never changes, and an
-- approved payment is final.
CREATE OR REPLACE FUNCTION public.sham_cash_guard_attempt() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'SHAM_CASH_HISTORY_IMMUTABLE'; END IF;
  IF NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
     OR NEW.payment_reference IS DISTINCT FROM OLD.payment_reference
     OR NEW.amount_syp IS DISTINCT FROM OLD.amount_syp OR NEW.exchange_rate IS DISTINCT FROM OLD.exchange_rate
     OR NEW.order_total IS DISTINCT FROM OLD.order_total OR NEW.order_currency IS DISTINCT FROM OLD.order_currency
     OR NEW.amount_calculated_at IS DISTINCT FROM OLD.amount_calculated_at THEN
    RAISE EXCEPTION 'SHAM_CASH_AMOUNT_IMMUTABLE';
  END IF;
  IF OLD.receipt_path IS NOT NULL AND NEW.receipt_path IS DISTINCT FROM OLD.receipt_path THEN
    RAISE EXCEPTION 'SHAM_CASH_RECEIPT_IMMUTABLE';
  END IF;
  IF OLD.status IN ('approved','rejected','expired','cancelled') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'SHAM_CASH_STATUS_FINAL';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER trg_sham_cash_guard_attempt BEFORE UPDATE OR DELETE ON public.sham_cash_payment_attempts
  FOR EACH ROW EXECUTE FUNCTION public.sham_cash_guard_attempt();

CREATE OR REPLACE FUNCTION public.sham_cash_guard_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN RAISE EXCEPTION 'SHAM_CASH_HISTORY_IMMUTABLE'; END $$;
CREATE TRIGGER trg_sham_cash_guard_event BEFORE UPDATE OR DELETE ON public.sham_cash_payment_events
  FOR EACH ROW EXECUTE FUNCTION public.sham_cash_guard_event();

CREATE OR REPLACE FUNCTION public.sham_cash_log(_attempt uuid, _order uuid, _role text, _action text, _from text, _to text, _details jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.sham_cash_payment_events (attempt_id, order_id, actor_id, actor_role, action, from_status, to_status, details)
  VALUES (_attempt, _order, auth.uid(), _role, _action, _from, _to, COALESCE(_details, '{}'::jsonb));
$$;

-- Lazy expiry (no scheduled job): unpaid attempts past their window expire the
-- next time anyone looks. Attempts already submitted wait for the owner.
CREATE OR REPLACE FUNCTION public.sham_cash_expire_stale(_order_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _a record;
BEGIN
  FOR _a IN
    SELECT id, order_id FROM public.sham_cash_payment_attempts
     WHERE status = 'awaiting_customer_transfer' AND expires_at < now()
       AND (_order_id IS NULL OR order_id = _order_id)
     FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.sham_cash_payment_attempts SET status = 'expired' WHERE id = _a.id;
    PERFORM public.sham_cash_log(_a.id, _a.order_id, 'system', 'expired', 'awaiting_customer_transfer', 'expired', NULL);
  END LOOP;
END $$;

-- What the customer may see about their own attempt (no admin notes).
CREATE OR REPLACE FUNCTION public.sham_cash_attempt_view(_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'ok', true,
    'id', a.id, 'order_id', a.order_id, 'order_number', o.order_number,
    'payment_reference', a.payment_reference, 'status', a.status,
    'amount_syp', a.amount_syp, 'order_total', a.order_total, 'order_currency', a.order_currency,
    'exchange_rate', a.exchange_rate, 'amount_calculated_at', a.amount_calculated_at,
    'expires_at', a.expires_at, 'has_receipt', a.receipt_path IS NOT NULL,
    'transaction_reference', a.transaction_reference, 'submitted_at', a.submitted_at,
    'rejection_reason', a.rejection_reason, 'reviewed_at', a.reviewed_at,
    'account_name', s.sham_cash_account_name, 'account_number', s.sham_cash_account_number,
    'instructions', s.instructions)
  FROM public.sham_cash_payment_attempts a
  JOIN public.orders o ON o.id = a.order_id
  LEFT JOIN public.platform_payment_settings s ON s.id = 1
  WHERE a.id = _id;
$$;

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

  IF _o.currency = 'SYP' THEN _rate := 1;
  ELSIF _o.currency = 'USD' THEN
    _rate := _s.sham_cash_usd_to_syp_rate;
    IF _rate IS NULL THEN RAISE EXCEPTION 'SHAM_CASH_RATE_NOT_SET'; END IF;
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

CREATE OR REPLACE FUNCTION public.sham_cash_get_payment(_order_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _uid uuid := auth.uid(); _id uuid;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'NOT_AUTHENTICATED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.orders WHERE id = _order_id AND customer_id = _uid) THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND';
  END IF;
  PERFORM public.sham_cash_expire_stale(_order_id);
  SELECT id INTO _id FROM public.sham_cash_payment_attempts
   WHERE order_id = _order_id ORDER BY (status = 'approved') DESC, created_at DESC LIMIT 1;
  IF _id IS NULL THEN RETURN NULL; END IF;
  RETURN public.sham_cash_attempt_view(_id);
END $$;

-- Submitting a receipt only queues the payment for the owner. It never marks
-- anything as paid.
CREATE OR REPLACE FUNCTION public.sham_cash_submit_receipt(_attempt_id uuid, _receipt_path text, _transaction_reference text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _uid uuid := auth.uid();
  _a public.sham_cash_payment_attempts%ROWTYPE;
  _o public.orders%ROWTYPE;
  _meta jsonb;
  _fp text;
  _ref text := NULLIF(btrim(COALESCE(_transaction_reference, '')), '');
  _norm text;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'NOT_AUTHENTICATED'; END IF;
  SELECT * INTO _a FROM public.sham_cash_payment_attempts WHERE id = _attempt_id FOR UPDATE;
  IF NOT FOUND OR _a.customer_id <> _uid THEN RAISE EXCEPTION 'PAYMENT_NOT_FOUND'; END IF;

  -- Repeated taps / retries after a dropped connection: report what is saved.
  IF _a.status IN ('receipt_submitted','pending_admin_verification') THEN
    RETURN public.sham_cash_attempt_view(_a.id);
  END IF;
  IF _a.status <> 'awaiting_customer_transfer' THEN RAISE EXCEPTION 'PAYMENT_NOT_OPEN'; END IF;
  IF _a.expires_at < now() THEN
    UPDATE public.sham_cash_payment_attempts SET status = 'expired' WHERE id = _a.id;
    PERFORM public.sham_cash_log(_a.id, _a.order_id, 'system', 'expired', _a.status, 'expired', NULL);
    RETURN public.sham_cash_attempt_view(_a.id) || jsonb_build_object('ok', false, 'error', 'PAYMENT_EXPIRED');
  END IF;

  SELECT * INTO _o FROM public.orders WHERE id = _a.order_id FOR UPDATE;
  IF lower(_o.status) = 'cancelled' OR _o.total_amount <> _a.order_total OR _o.currency <> _a.order_currency THEN
    UPDATE public.sham_cash_payment_attempts SET status = 'cancelled' WHERE id = _a.id;
    PERFORM public.sham_cash_log(_a.id, _a.order_id, 'system', 'order_changed', _a.status, 'cancelled',
      jsonb_build_object('order_total', _o.total_amount, 'order_status', _o.status));
    RETURN public.sham_cash_attempt_view(_a.id) || jsonb_build_object('ok', false, 'error', 'ORDER_CHANGED');
  END IF;

  IF _receipt_path IS NULL OR _receipt_path NOT LIKE _uid::text || '/' || _a.id::text || '/%'
     OR length(_receipt_path) > 300 THEN
    RAISE EXCEPTION 'INVALID_RECEIPT';
  END IF;
  SELECT metadata INTO _meta FROM storage.objects
   WHERE bucket_id = 'sham-cash-receipts' AND name = _receipt_path;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_NOT_UPLOADED'; END IF;
  -- Content fingerprint computed by storage, not by the customer's device.
  _fp := NULLIF(btrim(COALESCE(_meta->>'eTag', ''), '"'), '');
  IF _fp IS NOT NULL THEN _fp := _fp || ':' || COALESCE(_meta->>'size', ''); END IF;

  IF _ref IS NOT NULL THEN
    IF length(_ref) > 100 THEN RAISE EXCEPTION 'INVALID_REFERENCE'; END IF;
    _norm := upper(regexp_replace(translate(_ref, '٠١٢٣٤٥٦٧٨٩', '0123456789'), '[^A-Za-z0-9]', '', 'g'));
    IF length(_norm) < 4 THEN RAISE EXCEPTION 'INVALID_REFERENCE'; END IF;
    PERFORM pg_advisory_xact_lock(hashtext('sham_cash_ref:' || _norm));
    IF EXISTS (SELECT 1 FROM public.sham_cash_payment_attempts
                WHERE transaction_reference_norm = _norm AND order_id <> _a.order_id) THEN
      PERFORM public.sham_cash_log(_a.id, _a.order_id, 'customer', 'duplicate_reference_blocked', _a.status, _a.status,
        jsonb_build_object('reference', _ref));
      RETURN public.sham_cash_attempt_view(_a.id) || jsonb_build_object('ok', false, 'error', 'DUPLICATE_REFERENCE');
    END IF;
  END IF;
  IF _fp IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('sham_cash_receipt:' || _fp));
    IF EXISTS (SELECT 1 FROM public.sham_cash_payment_attempts
                WHERE receipt_fingerprint = _fp AND order_id <> _a.order_id) THEN
      PERFORM public.sham_cash_log(_a.id, _a.order_id, 'customer', 'duplicate_receipt_blocked', _a.status, _a.status,
        jsonb_build_object('receipt_path', _receipt_path));
      RETURN public.sham_cash_attempt_view(_a.id) || jsonb_build_object('ok', false, 'error', 'DUPLICATE_RECEIPT');
    END IF;
  END IF;

  UPDATE public.sham_cash_payment_attempts
     SET receipt_path = _receipt_path, receipt_fingerprint = _fp,
         transaction_reference = _ref, transaction_reference_norm = _norm,
         submitted_at = now(), status = 'pending_admin_verification'
   WHERE id = _a.id;
  PERFORM public.sham_cash_log(_a.id, _a.order_id, 'customer', 'receipt_submitted', _a.status, 'pending_admin_verification',
    jsonb_build_object('receipt_path', _receipt_path, 'reference', _ref));

  INSERT INTO public.notifications (user_id, title, message, type, related_id)
  VALUES (_uid, 'الدفع قيد التحقق',
          'استلمنا إيصال الدفع للطلب ' || COALESCE(_o.order_number, '') || '. لم يُؤكَّد الدفع بعد وسنعلمك بعد تحقق الإدارة من وصول المبلغ.',
          'payment_pending_review', _a.order_id);
  INSERT INTO public.notifications (user_id, title, message, type, related_id, staff_event_key)
  SELECT DISTINCT ur.user_id, 'دفعة شام كاش بانتظار التحقق',
         'الطلب ' || COALESCE(_o.order_number, '') || ' — المبلغ المطلوب ' || _a.amount_syp::text || ' ل.س',
         'staff_sham_cash_review', _a.order_id, 'sham_cash_review:' || _a.id::text
    FROM public.user_roles ur WHERE ur.role = 'super_admin'::public.app_role
  ON CONFLICT (user_id, staff_event_key) WHERE staff_event_key IS NOT NULL DO NOTHING;

  RETURN public.sham_cash_attempt_view(_a.id);
END $$;

-- Owner decision. Approval needs the exact amount the owner saw arrive.
CREATE OR REPLACE FUNCTION public.sham_cash_review_payment(
  _attempt_id uuid, _decision text, _verified_amount numeric, _reason text, _notes text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _uid uuid := auth.uid();
  _a public.sham_cash_payment_attempts%ROWTYPE;
  _o public.orders%ROWTYPE;
  _why text := NULLIF(btrim(COALESCE(_reason, '')), '');
  _note text := NULLIF(btrim(COALESCE(_notes, '')), '');
  _to text;
BEGIN
  IF _uid IS NULL OR NOT public.has_role(_uid, 'super_admin'::public.app_role) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED';
  END IF;
  IF _decision NOT IN ('approve','reject','amount_mismatch','needs_review') THEN
    RAISE EXCEPTION 'INVALID_DECISION';
  END IF;
  SELECT * INTO _a FROM public.sham_cash_payment_attempts WHERE id = _attempt_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAYMENT_NOT_FOUND'; END IF;

  -- A second click on "approve" changes nothing.
  IF _a.status = 'approved' AND _decision = 'approve' THEN
    RETURN jsonb_build_object('ok', true, 'status', 'approved', 'already', true);
  END IF;
  IF _a.status NOT IN ('receipt_submitted','pending_admin_verification','amount_mismatch','requires_admin_review') THEN
    RAISE EXCEPTION 'PAYMENT_NOT_REVIEWABLE';
  END IF;
  SELECT * INTO _o FROM public.orders WHERE id = _a.order_id FOR UPDATE;

  IF _decision = 'approve' THEN
    IF _a.receipt_path IS NULL THEN RAISE EXCEPTION 'RECEIPT_REQUIRED'; END IF;
    IF _verified_amount IS NULL THEN RAISE EXCEPTION 'VERIFIED_AMOUNT_REQUIRED'; END IF;
    IF _verified_amount < _a.amount_syp THEN RAISE EXCEPTION 'UNDERPAYMENT'; END IF;
    IF _verified_amount > _a.amount_syp THEN RAISE EXCEPTION 'OVERPAYMENT'; END IF;
    IF lower(_o.status) = 'cancelled' THEN RAISE EXCEPTION 'ORDER_CANCELLED'; END IF;
    IF _o.total_amount <> _a.order_total OR _o.currency <> _a.order_currency THEN
      RAISE EXCEPTION 'ORDER_AMOUNT_CHANGED';
    END IF;
    IF _o.payment_status IN ('paid','refunded') THEN RAISE EXCEPTION 'ORDER_ALREADY_PAID'; END IF;

    BEGIN
      UPDATE public.sham_cash_payment_attempts
         SET status = 'approved', verified_amount_syp = _verified_amount,
             reviewed_by = _uid, reviewed_at = now(), admin_notes = COALESCE(_note, admin_notes)
       WHERE id = _a.id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'DUPLICATE_PAYMENT_EVIDENCE';
    END;

    UPDATE public.payments
       SET payment_status = 'paid',
           provider_reference = _a.payment_reference,
           failure_reason = NULL,
           payment_details = COALESCE(payment_details, '{}'::jsonb) || jsonb_build_object(
             'settled_at', now(), 'provider', 'sham_cash', 'verification', 'manual',
             'attempt_id', _a.id, 'amount_syp', _a.amount_syp, 'exchange_rate', _a.exchange_rate),
           updated_at = now()
     WHERE order_id = _a.order_id AND payment_status NOT IN ('paid','refunded');

    UPDATE public.orders
       SET payment_status = 'paid',
           status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END,
           updated_at = now()
     WHERE id = _a.order_id;

    IF _o.status = 'pending' THEN
      INSERT INTO public.order_status_history (order_id, status, from_status, notes, changed_by_role, is_override)
      VALUES (_a.order_id, 'confirmed', _o.status, 'تم تأكيد الدفع عبر شام كاش', 'admin', false);
    END IF;

    PERFORM public.sham_cash_log(_a.id, _a.order_id, 'owner', 'approved', _a.status, 'approved',
      jsonb_build_object('verified_amount_syp', _verified_amount, 'notes', _note));
    INSERT INTO public.notifications (user_id, title, message, type, related_id)
    VALUES (_a.customer_id, 'تم تأكيد الدفع',
            'تم التحقق من وصول دفعة شام كاش للطلب ' || COALESCE(_o.order_number, '') || ' وتأكيدها.',
            'payment_paid', _a.order_id);
    RETURN jsonb_build_object('ok', true, 'status', 'approved');
  END IF;

  IF _decision = 'reject' THEN
    IF _why IS NULL THEN RAISE EXCEPTION 'REASON_REQUIRED'; END IF;
    _to := 'rejected';
  ELSIF _decision = 'amount_mismatch' THEN
    IF _verified_amount IS NULL OR _verified_amount < 0 OR _verified_amount = _a.amount_syp THEN
      RAISE EXCEPTION 'MISMATCH_AMOUNT_REQUIRED';
    END IF;
    _to := 'amount_mismatch';
  ELSE
    IF _note IS NULL THEN RAISE EXCEPTION 'NOTES_REQUIRED'; END IF;
    _to := 'requires_admin_review';
  END IF;

  UPDATE public.sham_cash_payment_attempts
     SET status = _to,
         verified_amount_syp = CASE WHEN _decision = 'amount_mismatch' THEN _verified_amount ELSE verified_amount_syp END,
         rejection_reason = CASE WHEN _decision = 'reject' THEN _why ELSE rejection_reason END,
         admin_notes = COALESCE(_note, admin_notes),
         reviewed_by = _uid, reviewed_at = now()
   WHERE id = _a.id;
  PERFORM public.sham_cash_log(_a.id, _a.order_id, 'owner', _decision, _a.status, _to,
    jsonb_build_object('verified_amount_syp', _verified_amount, 'reason', _why, 'notes', _note));

  IF _decision = 'reject' THEN
    INSERT INTO public.notifications (user_id, title, message, type, related_id)
    VALUES (_a.customer_id, 'تم رفض الدفع',
            'لم يتم قبول دفعة شام كاش للطلب ' || COALESCE(_o.order_number, '') || '. السبب: ' || _why || '. يمكنك المحاولة مجدداً من صفحة الطلب.',
            'payment_rejected', _a.order_id);
  ELSIF _decision = 'amount_mismatch' THEN
    INSERT INTO public.notifications (user_id, title, message, type, related_id)
    VALUES (_a.customer_id, 'فرق في مبلغ الدفع',
            'المبلغ الواصل للطلب ' || COALESCE(_o.order_number, '') || ' لا يطابق المبلغ المطلوب. الدفع لم يُؤكَّد وسيتواصل معك فريق المنصة.',
            'payment_amount_mismatch', _a.order_id);
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', _to);
END $$;

-- Cancelling an order or changing its total never deletes payment history:
-- unpaid attempts are retired, submitted ones go to the owner for review.
CREATE OR REPLACE FUNCTION public.sham_cash_on_order_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _a record; _to text;
BEGIN
  IF NEW.payment_method IS DISTINCT FROM 'sham_cash' THEN RETURN NEW; END IF;
  IF NOT ((lower(NEW.status) = 'cancelled' AND lower(COALESCE(OLD.status, '')) <> 'cancelled')
          OR NEW.total_amount IS DISTINCT FROM OLD.total_amount
          OR NEW.currency IS DISTINCT FROM OLD.currency) THEN
    RETURN NEW;
  END IF;
  FOR _a IN
    SELECT id, status FROM public.sham_cash_payment_attempts
     WHERE order_id = NEW.id
       AND status IN ('awaiting_customer_transfer','receipt_submitted','pending_admin_verification','amount_mismatch')
     FOR UPDATE
  LOOP
    _to := CASE WHEN _a.status = 'awaiting_customer_transfer' THEN 'cancelled' ELSE 'requires_admin_review' END;
    UPDATE public.sham_cash_payment_attempts SET status = _to WHERE id = _a.id;
    PERFORM public.sham_cash_log(_a.id, NEW.id, 'system', 'order_changed', _a.status, _to,
      jsonb_build_object('order_status', NEW.status, 'order_total', NEW.total_amount));
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_sham_cash_on_order_change AFTER UPDATE OF status, total_amount, currency ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.sham_cash_on_order_change();

CREATE OR REPLACE FUNCTION public.admin_list_sham_cash_payments(_status text, _limit integer, _offset integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _uid uuid := auth.uid(); _rows jsonb; _total bigint;
BEGIN
  IF _uid IS NULL OR NOT public.has_role(_uid, 'super_admin'::public.app_role) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED';
  END IF;
  PERFORM public.sham_cash_expire_stale(NULL);
  SELECT count(*) INTO _total FROM public.sham_cash_payment_attempts a
   WHERE _status IS NULL OR a.status = _status
      OR (_status = 'needs_action' AND a.status IN ('receipt_submitted','pending_admin_verification','amount_mismatch','requires_admin_review'));
  SELECT COALESCE(jsonb_agg(r ORDER BY r.sort_at DESC), '[]'::jsonb) INTO _rows FROM (
    SELECT a.id, a.order_id, o.order_number, o.status AS order_status, o.payment_status AS order_payment_status,
           o.phone AS customer_phone, p.full_name AS customer_name,
           a.payment_reference, a.status, a.amount_syp, a.order_total, a.order_currency, a.exchange_rate,
           a.amount_calculated_at, a.expires_at, a.receipt_path, a.transaction_reference, a.submitted_at,
           a.verified_amount_syp, a.reviewed_at, a.rejection_reason, a.admin_notes, a.created_at,
           rp.full_name AS reviewed_by_name,
           COALESCE(a.submitted_at, a.created_at) AS sort_at
      FROM public.sham_cash_payment_attempts a
      JOIN public.orders o ON o.id = a.order_id
      LEFT JOIN public.profiles p ON p.id = a.customer_id
      LEFT JOIN public.profiles rp ON rp.id = a.reviewed_by
     WHERE _status IS NULL OR a.status = _status
        OR (_status = 'needs_action' AND a.status IN ('receipt_submitted','pending_admin_verification','amount_mismatch','requires_admin_review'))
     ORDER BY COALESCE(a.submitted_at, a.created_at) DESC, a.id
     LIMIT LEAST(GREATEST(COALESCE(_limit, 30), 1), 100) OFFSET GREATEST(COALESCE(_offset, 0), 0)
  ) r;
  RETURN jsonb_build_object('rows', _rows, 'total', _total);
END $$;

REVOKE ALL ON FUNCTION public.sham_cash_log(uuid, uuid, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sham_cash_expire_stale(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sham_cash_attempt_view(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sham_cash_on_order_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sham_cash_start_payment(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sham_cash_get_payment(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sham_cash_submit_receipt(uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sham_cash_review_payment(uuid, text, numeric, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_list_sham_cash_payments(text, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sham_cash_start_payment(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sham_cash_get_payment(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sham_cash_submit_receipt(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sham_cash_review_payment(uuid, text, numeric, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_sham_cash_payments(text, integer, integer) TO authenticated;

-- Receipts: private bucket. Customers add files only under their own folder
-- and can never replace or remove them; only the customer and the owner read.
CREATE POLICY "Sham Cash receipts: customers upload their own" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'sham-cash-receipts' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
CREATE POLICY "Sham Cash receipts: customer and owner read" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'sham-cash-receipts'
         AND ((storage.foldername(name))[1] = (SELECT auth.uid())::text
              OR (SELECT public.has_role((SELECT auth.uid()), 'super_admin'::public.app_role))));
