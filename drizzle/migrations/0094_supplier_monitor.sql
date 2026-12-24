-- SiloShop Smart Supplier Monitor: owner-only supplier links, checks, pricing and history
-- for SiloShop-owned (platform) products. Additive only; everything starts switched off.

-- ============ tables ============
CREATE TABLE public.supplier_monitor_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  master_enabled boolean NOT NULL DEFAULT false,
  apply_changes boolean NOT NULL DEFAULT false,
  tick_minutes integer NOT NULL DEFAULT 15 CHECK (tick_minutes IN (15, 30, 60)),
  max_jobs_per_tick integer NOT NULL DEFAULT 200 CHECK (max_jobs_per_tick BETWEEN 1 AND 5000),
  failure_alert_threshold integer NOT NULL DEFAULT 3 CHECK (failure_alert_threshold BETWEEN 1 AND 50),
  manual_review_hours integer NOT NULL DEFAULT 24 CHECK (manual_review_hours BETWEEN 1 AND 720),
  fx_max_age_days integer NOT NULL DEFAULT 7 CHECK (fx_max_age_days BETWEEN 1 AND 365),
  last_tick_at timestamptz,
  last_tick_result jsonb,
  worker_last_seen_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO public.supplier_monitor_settings (id) VALUES (1);

CREATE TABLE public.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_]{2,40}$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  website text,
  integration_method text NOT NULL DEFAULT 'manual'
    CHECK (integration_method IN ('manual','official_api','official_feed','authorized_third_party','supplier_data')),
  adapter text CHECK (adapter IS NULL OR adapter IN ('json_feed')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  allowed_hosts text[] NOT NULL DEFAULT '{}',
  default_currency text NOT NULL DEFAULT 'TRY' CHECK (default_currency IN ('TRY','USD','SYP')),
  min_interval_minutes integer NOT NULL DEFAULT 15 CHECK (min_interval_minutes BETWEEN 15 AND 10080),
  shipping_rule_amount numeric CHECK (shipping_rule_amount IS NULL OR shipping_rule_amount >= 0),
  shipping_rule_currency text CHECK (shipping_rule_currency IS NULL OR shipping_rule_currency IN ('TRY','USD','SYP')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- automatic monitoring needs an authorized method AND a reader for it
  CONSTRAINT suppliers_manual_has_no_adapter CHECK (integration_method <> 'manual' OR adapter IS NULL)
);
INSERT INTO public.suppliers (code, name, website, allowed_hosts, default_currency, notes) VALUES
  ('trendyol', 'Trendyol', 'https://www.trendyol.com', ARRAY['trendyol.com'], 'TRY',
   'لا يوجد مصدر بيانات مصرّح به وموثوق للمشترين حتى الآن؛ المراقبة يدوية. السعر المعتمد هو سعر الموقع التركي بالليرة التركية.'),
  ('modaselvim', 'Moda Selvim', 'https://www.modaselvim.com', ARRAY['modaselvim.com','modaselvim.com.tr'], 'TRY', 'مراقبة يدوية حتى يتوفر مصدر بيانات مصرّح به.'),
  ('hepsiburada', 'Hepsiburada', 'https://www.hepsiburada.com', ARRAY['hepsiburada.com'], 'TRY', 'مراقبة يدوية حتى يتوفر مصدر بيانات مصرّح به.');

CREATE TABLE public.supplier_product_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  supplier_url text NOT NULL CHECK (supplier_url ~* '^https://' AND length(supplier_url) <= 2000),
  feed_url text CHECK (feed_url IS NULL OR (feed_url ~* '^https://' AND length(feed_url) <= 2000)),
  label text,
  monitoring_status text NOT NULL DEFAULT 'active' CHECK (monitoring_status IN ('active','paused','disabled')),
  priority integer NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 9),
  supplier_price numeric,
  supplier_currency text,
  supplier_available boolean,
  last_checked_at timestamptz,
  last_success_at timestamptz,
  next_check_at timestamptz,
  consecutive_failures integer NOT NULL DEFAULT 0,
  last_error text,
  needs_review boolean NOT NULL DEFAULT false,
  review_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  UNIQUE (product_id, supplier_url)
);
CREATE INDEX supplier_product_links_supplier_idx ON public.supplier_product_links (supplier_id);
CREATE INDEX supplier_product_links_due_idx ON public.supplier_product_links (next_check_at) WHERE monitoring_status = 'active';

CREATE TABLE public.supplier_variant_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  link_id uuid NOT NULL REFERENCES public.supplier_product_links(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL UNIQUE REFERENCES public.product_variants(id) ON DELETE CASCADE,
  supplier_option_key text NOT NULL CHECK (length(btrim(supplier_option_key)) BETWEEN 1 AND 200),
  supplier_available boolean,
  disabled_by_monitor boolean NOT NULL DEFAULT false,
  pending_apply boolean NOT NULL DEFAULT false,
  last_checked_at timestamptz
);
CREATE INDEX supplier_variant_links_link_idx ON public.supplier_variant_links (link_id);

CREATE TABLE public.supplier_product_pricing (
  product_id uuid PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  price_mode text NOT NULL DEFAULT 'manual' CHECK (price_mode IN ('manual','automatic')),
  margin_mode text NOT NULL DEFAULT 'automatic' CHECK (margin_mode IN ('manual','automatic')),
  margin_percent numeric NOT NULL DEFAULT 0 CHECK (margin_percent >= 0 AND margin_percent <= 1000),
  manual_profit_amount numeric NOT NULL DEFAULT 0 CHECK (manual_profit_amount >= 0),
  shipping_mode text NOT NULL DEFAULT 'manual' CHECK (shipping_mode IN ('manual','automatic')),
  internal_shipping_cost numeric NOT NULL DEFAULT 0 CHECK (internal_shipping_cost >= 0),
  internal_shipping_currency text NOT NULL DEFAULT 'USD' CHECK (internal_shipping_currency IN ('TRY','USD','SYP')),
  other_costs numeric NOT NULL DEFAULT 0 CHECK (other_costs >= 0),
  other_costs_currency text NOT NULL DEFAULT 'USD' CHECK (other_costs_currency IN ('TRY','USD','SYP')),
  fx_protection_percent numeric NOT NULL DEFAULT 0 CHECK (fx_protection_percent >= 0 AND fx_protection_percent <= 100),
  last_calculation jsonb,
  last_calculated_at timestamptz,
  unprofitable boolean NOT NULL DEFAULT false,
  below_target boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- SYP always means the NEW Syrian pound here (the unit Sham Cash uses); the old unit is never accepted.
CREATE TABLE public.supplier_fx_rates (
  id bigserial PRIMARY KEY,
  base_currency text NOT NULL CHECK (base_currency IN ('TRY','USD','SYP')),
  quote_currency text NOT NULL CHECK (quote_currency IN ('TRY','USD','SYP')),
  rate numeric NOT NULL CHECK (rate > 0),
  source text NOT NULL CHECK (source IN ('manual','tcmb')),
  syp_unit text CHECK (syp_unit IS NULL OR syp_unit = 'new'),
  note text,
  effective_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (base_currency <> quote_currency),
  CHECK ((base_currency = 'SYP' OR quote_currency = 'SYP') = (syp_unit IS NOT NULL))
);
CREATE INDEX supplier_fx_rates_pair_idx ON public.supplier_fx_rates (base_currency, quote_currency, id DESC);

CREATE TABLE public.supplier_monitor_events (
  id bigserial PRIMARY KEY,
  link_id uuid REFERENCES public.supplier_product_links(id) ON DELETE SET NULL,
  product_id uuid,
  supplier_id uuid,
  variant_id uuid,
  event_type text NOT NULL,
  origin text NOT NULL CHECK (origin IN ('automatic','manual','rollback')),
  source text,
  old_value jsonb,
  new_value jsonb,
  result text NOT NULL CHECK (result IN ('applied','observed','skipped','error','refused')),
  error text,
  snapshot jsonb,
  reverts_event_id bigint,
  actor_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX supplier_monitor_events_product_idx ON public.supplier_monitor_events (product_id, id DESC);
CREATE INDEX supplier_monitor_events_link_idx ON public.supplier_monitor_events (link_id);
CREATE INDEX supplier_monitor_events_type_idx ON public.supplier_monitor_events (event_type, id DESC);
CREATE UNIQUE INDEX supplier_monitor_events_one_revert ON public.supplier_monitor_events (reverts_event_id) WHERE reverts_event_id IS NOT NULL;

CREATE TABLE public.supplier_check_jobs (
  id bigserial PRIMARY KEY,
  link_id uuid NOT NULL REFERENCES public.supplier_product_links(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  trigger text NOT NULL DEFAULT 'schedule' CHECK (trigger IN ('schedule','manual','retry')),
  queued_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  duration_ms integer,
  error text
);
-- duplicate-job protection: one open job per link
CREATE UNIQUE INDEX supplier_check_jobs_one_open ON public.supplier_check_jobs (link_id) WHERE status IN ('queued','running');
CREATE INDEX supplier_check_jobs_status_idx ON public.supplier_check_jobs (status, queued_at);
CREATE INDEX supplier_check_jobs_finished_idx ON public.supplier_check_jobs (finished_at DESC);

-- ============ access: owner reads only; every write goes through the functions below ============
GRANT SELECT ON public.supplier_monitor_settings, public.suppliers, public.supplier_product_links, public.supplier_variant_links,
  public.supplier_product_pricing, public.supplier_fx_rates, public.supplier_monitor_events, public.supplier_check_jobs TO authenticated;
GRANT ALL ON public.supplier_monitor_settings, public.suppliers, public.supplier_product_links, public.supplier_variant_links,
  public.supplier_product_pricing, public.supplier_fx_rates, public.supplier_monitor_events, public.supplier_check_jobs TO service_role;
GRANT USAGE ON SEQUENCE public.supplier_fx_rates_id_seq, public.supplier_monitor_events_id_seq, public.supplier_check_jobs_id_seq TO service_role;

ALTER TABLE public.supplier_monitor_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_product_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_variant_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_product_pricing ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_fx_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_monitor_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_check_jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Owner reads supplier monitor settings" ON public.supplier_monitor_settings FOR SELECT TO authenticated
  USING ((select public.has_role((select auth.uid()), 'super_admin'::public.app_role)));
CREATE POLICY "Owner reads suppliers" ON public.suppliers FOR SELECT TO authenticated
  USING ((select public.has_role((select auth.uid()), 'super_admin'::public.app_role)));
CREATE POLICY "Owner reads supplier links" ON public.supplier_product_links FOR SELECT TO authenticated
  USING ((select public.has_role((select auth.uid()), 'super_admin'::public.app_role)));
CREATE POLICY "Owner reads supplier option links" ON public.supplier_variant_links FOR SELECT TO authenticated
  USING ((select public.has_role((select auth.uid()), 'super_admin'::public.app_role)));
CREATE POLICY "Owner reads supplier pricing" ON public.supplier_product_pricing FOR SELECT TO authenticated
  USING ((select public.has_role((select auth.uid()), 'super_admin'::public.app_role)));
CREATE POLICY "Owner reads supplier exchange rates" ON public.supplier_fx_rates FOR SELECT TO authenticated
  USING ((select public.has_role((select auth.uid()), 'super_admin'::public.app_role)));
CREATE POLICY "Owner reads supplier history" ON public.supplier_monitor_events FOR SELECT TO authenticated
  USING ((select public.has_role((select auth.uid()), 'super_admin'::public.app_role)));
CREATE POLICY "Owner reads supplier jobs" ON public.supplier_check_jobs FOR SELECT TO authenticated
  USING ((select public.has_role((select auth.uid()), 'super_admin'::public.app_role)));

-- history and exchange rates can never be edited or deleted
CREATE FUNCTION public.supplier_monitor_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'supplier_monitor_events'
     AND (to_jsonb(NEW)->>'link_id') IS NULL AND to_jsonb(NEW) - 'link_id' = to_jsonb(OLD) - 'link_id' THEN
    RETURN NEW; -- only the link reference may be cleared when a link is removed
  END IF;
  RAISE EXCEPTION 'SUPPLIER_HISTORY_IS_PERMANENT';
END $$;
CREATE TRIGGER supplier_monitor_events_append_only BEFORE UPDATE OR DELETE ON public.supplier_monitor_events
  FOR EACH ROW EXECUTE FUNCTION public.supplier_monitor_append_only();
CREATE TRIGGER supplier_fx_rates_append_only BEFORE UPDATE OR DELETE ON public.supplier_fx_rates
  FOR EACH ROW EXECUTE FUNCTION public.supplier_monitor_append_only();

INSERT INTO public.internal_service_tokens (name, token)
VALUES ('supplier_monitor', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
ON CONFLICT DO NOTHING;

-- ============ helpers ============
-- The only ownership test: marked "platform" AND owned by an account holding the owner role.
CREATE FUNCTION public.supplier_owned_product(_product_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT p.product_type = 'platform' AND p.vendor_id IS NOT NULL
                          AND public.has_role(p.vendor_id, 'super_admin'::public.app_role)
                     FROM public.products p WHERE p.id = _product_id), false)
$$;

CREATE FUNCTION public.supplier_monitor_require_owner() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL OR NOT public.has_role(_uid, 'super_admin'::public.app_role) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED';
  END IF;
  RETURN _uid;
END $$;

CREATE FUNCTION public.supplier_publication_state(_product_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('is_active', p.is_active, 'moderation_status', p.moderation_status, 'purchase_enabled', p.purchase_enabled)
    FROM public.products p WHERE p.id = _product_id
$$;

CREATE FUNCTION public.supplier_monitor_log(
  _link uuid, _product uuid, _supplier uuid, _variant uuid, _type text, _origin text, _source text,
  _old jsonb, _new jsonb, _result text, _error text DEFAULT NULL, _reverts bigint DEFAULT NULL
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _id bigint; _snap jsonb;
BEGIN
  SELECT jsonb_build_object(
           'publication', public.supplier_publication_state(_product),
           'selling_price', p.price, 'selling_currency', p.currency,
           'customer_shipping', jsonb_build_object('free', p.platform_free_shipping, 'mode', p.shipping_mode),
           'pricing', (SELECT to_jsonb(pr) - 'last_calculation' FROM public.supplier_product_pricing pr WHERE pr.product_id = _product),
           'calculation', (SELECT pr.last_calculation FROM public.supplier_product_pricing pr WHERE pr.product_id = _product),
           'supplier_url', (SELECT l.supplier_url FROM public.supplier_product_links l WHERE l.id = _link),
           'owned', public.supplier_owned_product(_product))
    INTO _snap FROM public.products p WHERE p.id = _product;
  INSERT INTO public.supplier_monitor_events (link_id, product_id, supplier_id, variant_id, event_type, origin, source,
    old_value, new_value, result, error, snapshot, reverts_event_id, actor_id)
  VALUES (_link, _product, _supplier, _variant, _type, _origin, _source, _old, _new, _result, _error, _snap, _reverts, auth.uid())
  RETURNING id INTO _id;
  RETURN _id;
END $$;

-- Owner alert, at most once per kind, product and day.
CREATE FUNCTION public.supplier_monitor_alert(_kind text, _ref uuid, _title text, _message text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.notifications (user_id, title, message, type, related_id, staff_event_key)
  SELECT DISTINCT ur.user_id, _title, left(_message, 500), 'supplier_monitor', _ref,
         'supplier:' || _kind || ':' || COALESCE(_ref::text, 'all') || ':' || to_char(now(), 'YYYYMMDD')
    FROM public.user_roles ur
   WHERE ur.role = 'super_admin'::public.app_role AND public.has_role(ur.user_id, 'super_admin'::public.app_role)
  ON CONFLICT (user_id, staff_event_key) WHERE staff_event_key IS NOT NULL DO NOTHING
$$;

-- ============ exchange rates ============
-- Latest saved rate for a pair: direct, reversed, or through USD. NULL rate = no usable rate.
CREATE FUNCTION public.supplier_fx_lookup(_from text, _to text)
RETURNS TABLE (rate numeric, detail jsonb, problem text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.supplier_fx_rates; _max integer; a record; b record;
BEGIN
  IF _from = _to THEN RETURN QUERY SELECT 1::numeric, '[]'::jsonb, NULL::text; RETURN; END IF;
  SELECT fx_max_age_days INTO _max FROM public.supplier_monitor_settings WHERE id = 1;
  SELECT * INTO r FROM public.supplier_fx_rates f
   WHERE (f.base_currency = _from AND f.quote_currency = _to) OR (f.base_currency = _to AND f.quote_currency = _from)
   ORDER BY f.effective_at DESC, f.id DESC LIMIT 1;
  IF FOUND THEN
    IF r.effective_at < now() - make_interval(days => COALESCE(_max, 7)) THEN
      RETURN QUERY SELECT NULL::numeric, '[]'::jsonb, ('fx_rate_stale:' || _from || '/' || _to); RETURN;
    END IF;
    RETURN QUERY SELECT CASE WHEN r.base_currency = _from THEN r.rate ELSE 1 / r.rate END,
      jsonb_build_array(jsonb_build_object('rate_id', r.id, 'pair', r.base_currency || '/' || r.quote_currency, 'rate', r.rate,
        'source', r.source, 'as_of', r.effective_at, 'syp_unit', r.syp_unit, 'reversed', r.base_currency <> _from)), NULL::text;
    RETURN;
  END IF;
  IF _from <> 'USD' AND _to <> 'USD' THEN
    SELECT * INTO a FROM public.supplier_fx_lookup(_from, 'USD');
    SELECT * INTO b FROM public.supplier_fx_lookup('USD', _to);
    IF a.rate IS NOT NULL AND b.rate IS NOT NULL THEN
      RETURN QUERY SELECT a.rate * b.rate, a.detail || b.detail, NULL::text; RETURN;
    END IF;
    RETURN QUERY SELECT NULL::numeric, '[]'::jsonb, COALESCE(a.problem, b.problem, 'fx_rate_missing:' || _from || '/' || _to); RETURN;
  END IF;
  RETURN QUERY SELECT NULL::numeric, '[]'::jsonb, ('fx_rate_missing:' || _from || '/' || _to);
END $$;

-- ============ price calculation (read only) ============
-- total cost = supplier price + internal shipping + other costs, each converted to the product's own
-- selling currency; selling price = total x (1 + margin/100), or total + fixed profit. Rounded UP.
CREATE FUNCTION public.supplier_monitor_calculate(_product_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE p record; pr public.supplier_product_pricing; l record; fx record;
  _fx jsonb := '[]'::jsonb; _prot numeric; _sup numeric; _ship numeric; _other numeric;
  _ship_amt numeric; _ship_cur text; _ship_src text; _total numeric; _price numeric; _profit numeric; _scale integer; _own integer;
BEGIN
  SELECT id, price, currency, platform_free_shipping, shipping_mode INTO p FROM public.products WHERE id = _product_id;
  IF NOT FOUND OR NOT public.supplier_owned_product(_product_id) THEN RETURN jsonb_build_object('ok', false, 'error', 'ownership_not_verified'); END IF;
  SELECT * INTO pr FROM public.supplier_product_pricing WHERE product_id = _product_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'pricing_not_configured'); END IF;
  IF p.currency NOT IN ('USD','SYP') THEN RETURN jsonb_build_object('ok', false, 'error', 'selling_currency_unsupported'); END IF;
  -- cost basis: the highest verified supplier price among this product's links (never the cheapest)
  SELECT sl.supplier_price, sl.supplier_currency, sl.supplier_id, s.shipping_rule_amount, s.shipping_rule_currency, s.name
    INTO l FROM public.supplier_product_links sl JOIN public.suppliers s ON s.id = sl.supplier_id
   WHERE sl.product_id = _product_id AND sl.monitoring_status <> 'disabled' AND sl.supplier_price IS NOT NULL
   ORDER BY sl.supplier_price DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'supplier_price_not_verified'); END IF;
  IF (SELECT count(DISTINCT sl.supplier_currency) FROM public.supplier_product_links sl
       WHERE sl.product_id = _product_id AND sl.monitoring_status <> 'disabled' AND sl.supplier_price IS NOT NULL) > 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'mixed_supplier_currencies');
  END IF;
  IF pr.shipping_mode = 'automatic' THEN
    IF l.shipping_rule_amount IS NULL OR l.shipping_rule_currency IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'shipping_rule_missing');
    END IF;
    _ship_amt := l.shipping_rule_amount; _ship_cur := l.shipping_rule_currency; _ship_src := 'supplier_rule:' || l.name;
  ELSE
    _ship_amt := pr.internal_shipping_cost; _ship_cur := pr.internal_shipping_currency; _ship_src := 'manual';
  END IF;
  _prot := 1 + pr.fx_protection_percent / 100;

  SELECT * INTO fx FROM public.supplier_fx_lookup(l.supplier_currency, p.currency);
  IF fx.rate IS NULL THEN RETURN jsonb_build_object('ok', false, 'error', fx.problem); END IF;
  _sup := l.supplier_price * fx.rate * CASE WHEN l.supplier_currency = p.currency THEN 1 ELSE _prot END; _fx := _fx || fx.detail;
  SELECT * INTO fx FROM public.supplier_fx_lookup(_ship_cur, p.currency);
  IF fx.rate IS NULL AND _ship_amt > 0 THEN RETURN jsonb_build_object('ok', false, 'error', fx.problem); END IF;
  _ship := CASE WHEN _ship_amt > 0 THEN _ship_amt * fx.rate * CASE WHEN _ship_cur = p.currency THEN 1 ELSE _prot END ELSE 0 END;
  IF _ship_amt > 0 THEN _fx := _fx || fx.detail; END IF;
  SELECT * INTO fx FROM public.supplier_fx_lookup(pr.other_costs_currency, p.currency);
  IF fx.rate IS NULL AND pr.other_costs > 0 THEN RETURN jsonb_build_object('ok', false, 'error', fx.problem); END IF;
  _other := CASE WHEN pr.other_costs > 0 THEN pr.other_costs * fx.rate * CASE WHEN pr.other_costs_currency = p.currency THEN 1 ELSE _prot END ELSE 0 END;
  IF pr.other_costs > 0 THEN _fx := _fx || fx.detail; END IF;

  _scale := CASE WHEN p.currency = 'SYP' THEN 0 ELSE 2 END;
  _total := _sup + _ship + _other;
  _profit := CASE WHEN pr.margin_mode = 'automatic' THEN _total * pr.margin_percent / 100 ELSE pr.manual_profit_amount END;
  _price := ceil((_total + _profit) * power(10, _scale)) / power(10, _scale);
  SELECT count(*) INTO _own FROM public.product_variants v WHERE v.product_id = _product_id AND v.price IS NOT NULL AND v.price <> p.price;

  RETURN jsonb_build_object('ok', true,
    'selling_currency', p.currency, 'syp_unit', CASE WHEN p.currency = 'SYP' OR l.supplier_currency = 'SYP' OR _ship_cur = 'SYP' OR pr.other_costs_currency = 'SYP' THEN 'new' END,
    'supplier_price', l.supplier_price, 'supplier_currency', l.supplier_currency, 'supplier_cost', round(_sup, 4),
    'shipping', jsonb_build_object('mode', pr.shipping_mode, 'amount', _ship_amt, 'currency', _ship_cur, 'source', _ship_src, 'converted', round(_ship, 4)),
    'other', jsonb_build_object('amount', pr.other_costs, 'currency', pr.other_costs_currency, 'converted', round(_other, 4)),
    'fx', _fx, 'fx_protection_percent', pr.fx_protection_percent,
    'total_cost', round(_total, 4), 'margin_mode', pr.margin_mode, 'margin_percent', pr.margin_percent,
    'manual_profit_amount', pr.manual_profit_amount, 'target_profit', round(_profit, 4), 'selling_price', _price,
    'price_mode', pr.price_mode, 'current_price', p.price, 'current_profit', round(p.price - _total, 4),
    'current_margin_percent', CASE WHEN _total > 0 THEN round((p.price - _total) / _total * 100, 2) END,
    'unprofitable', p.price < _total, 'below_target', p.price < _price,
    'customer_shipping', jsonb_build_object('free', p.platform_free_shipping, 'mode', p.shipping_mode),
    'variants_with_own_price', _own, 'calculated_at', now());
END $$;

-- Stores the calculation, raises warnings, and (automatic price + changes allowed) updates the price.
CREATE FUNCTION public.supplier_monitor_reprice(_product_id uuid, _origin text, _source text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE pr public.supplier_product_pricing; p record; c jsonb; _apply boolean; _prev jsonb; _pub jsonb; _new numeric; _name text;
BEGIN
  IF NOT public.supplier_owned_product(_product_id) THEN RETURN jsonb_build_object('ok', false, 'error', 'ownership_not_verified'); END IF;
  SELECT * INTO pr FROM public.supplier_product_pricing WHERE product_id = _product_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'pricing_not_configured'); END IF;
  SELECT id, price, name INTO p FROM public.products WHERE id = _product_id FOR UPDATE;
  _name := p.name; _prev := pr.last_calculation;
  c := public.supplier_monitor_calculate(_product_id);
  SELECT apply_changes INTO _apply FROM public.supplier_monitor_settings WHERE id = 1;

  IF NOT (c->>'ok')::boolean THEN
    UPDATE public.supplier_product_pricing SET last_calculation = c, last_calculated_at = now() WHERE product_id = _product_id;
    IF (c->>'error') LIKE 'fx_rate_%' AND COALESCE(_prev->>'error', '') IS DISTINCT FROM (c->>'error') THEN
      PERFORM public.supplier_monitor_alert('fx', _product_id, 'سعر صرف غير متوفر', 'لم يُحدَّث سعر «' || _name || '» لعدم توفر سعر صرف موثّق.');
    END IF;
    RETURN c;
  END IF;

  _new := (c->>'selling_price')::numeric;
  IF pr.price_mode = 'automatic' AND _new IS DISTINCT FROM p.price THEN
    IF _apply THEN
      _pub := public.supplier_publication_state(_product_id);
      UPDATE public.product_variants SET price = _new WHERE product_id = _product_id AND price = p.price;
      UPDATE public.products SET price = _new WHERE id = _product_id;
      IF public.supplier_publication_state(_product_id) IS DISTINCT FROM _pub THEN RAISE EXCEPTION 'PUBLICATION_STATUS_CHANGED'; END IF;
      c := public.supplier_monitor_calculate(_product_id);
      UPDATE public.supplier_product_pricing SET last_calculation = c, last_calculated_at = now() WHERE product_id = _product_id;
      PERFORM public.supplier_monitor_log(NULL, _product_id, NULL, NULL, 'selling_price', _origin, _source,
        jsonb_build_object('price', p.price), jsonb_build_object('price', _new), 'applied');
    ELSE
      UPDATE public.supplier_product_pricing SET last_calculation = c, last_calculated_at = now() WHERE product_id = _product_id;
      IF (_prev->>'selling_price')::numeric IS DISTINCT FROM _new THEN
        PERFORM public.supplier_monitor_log(NULL, _product_id, NULL, NULL, 'selling_price', _origin, _source,
          jsonb_build_object('price', p.price), jsonb_build_object('price', _new), 'observed');
      END IF;
    END IF;
  ELSE
    UPDATE public.supplier_product_pricing SET last_calculation = c, last_calculated_at = now() WHERE product_id = _product_id;
  END IF;

  UPDATE public.supplier_product_pricing
     SET unprofitable = (c->>'unprofitable')::boolean, below_target = (c->>'below_target')::boolean
   WHERE product_id = _product_id;
  IF (c->>'unprofitable')::boolean AND NOT pr.unprofitable THEN
    PERFORM public.supplier_monitor_log(NULL, _product_id, NULL, NULL, 'unprofitable', _origin, _source,
      NULL, jsonb_build_object('total_cost', c->'total_cost', 'price', c->'current_price'), 'observed');
    PERFORM public.supplier_monitor_alert('loss', _product_id, 'منتج قد يُباع بخسارة', 'تكلفة «' || _name || '» أصبحت أعلى من سعر البيع. راجع السعر.');
  ELSIF (c->>'below_target')::boolean AND NOT pr.below_target AND NOT (c->>'unprofitable')::boolean THEN
    PERFORM public.supplier_monitor_alert('margin', _product_id, 'هامش ربح أقل من المحدد', 'ربح «' || _name || '» أصبح أقل من الهامش المحدد.');
  END IF;
  RETURN c;
END $$;

-- ============ observations ============
CREATE FUNCTION public.supplier_monitor_validate_observation(_obs jsonb, _expected_currency text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE e jsonb;
BEGIN
  IF _obs IS NULL OR jsonb_typeof(_obs) <> 'object' THEN RETURN 'incomplete_data'; END IF;
  IF jsonb_typeof(_obs->'available') IS DISTINCT FROM 'boolean' THEN RETURN 'availability_missing'; END IF;
  IF jsonb_typeof(_obs->'price') IS DISTINCT FROM 'number' OR (_obs->>'price')::numeric <= 0 OR (_obs->>'price')::numeric > 100000000 THEN RETURN 'price_missing'; END IF;
  IF COALESCE(_obs->>'currency', '') NOT IN ('TRY','USD','SYP') THEN RETURN 'currency_unsupported'; END IF;
  IF (_obs->>'currency') <> _expected_currency THEN RETURN 'currency_mismatch'; END IF;
  IF _obs ? 'variants' THEN
    IF jsonb_typeof(_obs->'variants') <> 'array' THEN RETURN 'variants_invalid'; END IF;
    FOR e IN SELECT * FROM jsonb_array_elements(_obs->'variants') LOOP
      IF jsonb_typeof(e->'key') IS DISTINCT FROM 'string' OR jsonb_typeof(e->'available') IS DISTINCT FROM 'boolean' THEN RETURN 'variants_invalid'; END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END $$;

-- A failed or unclear check is never treated as "unavailable": nothing about the product changes.
CREATE FUNCTION public.supplier_monitor_record_failure(_link_id uuid, _error text, _origin text, _source text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.supplier_product_links; st public.supplier_monitor_settings; s public.suppliers; _n integer; _wait integer; _name text;
BEGIN
  SELECT * INTO l FROM public.supplier_product_links WHERE id = _link_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LINK_NOT_FOUND'; END IF;
  SELECT * INTO st FROM public.supplier_monitor_settings WHERE id = 1;
  SELECT * INTO s FROM public.suppliers WHERE id = l.supplier_id;
  _n := l.consecutive_failures + 1;
  _wait := LEAST(GREATEST(s.min_interval_minutes, st.tick_minutes) * (2 ^ LEAST(_n, 5))::integer, 360);
  UPDATE public.supplier_product_links
     SET consecutive_failures = _n, last_error = left(_error, 500), last_checked_at = now(),
         next_check_at = now() + make_interval(mins => _wait),
         needs_review = needs_review OR _n >= st.failure_alert_threshold,
         review_reason = CASE WHEN _n >= st.failure_alert_threshold THEN 'repeated_failures' ELSE review_reason END
   WHERE id = _link_id;
  PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'check_failed', _origin, _source,
    NULL, jsonb_build_object('failures', _n, 'retry_in_minutes', _wait), 'error', left(_error, 500));
  IF _n >= st.failure_alert_threshold THEN
    SELECT name INTO _name FROM public.products WHERE id = l.product_id;
    PERFORM public.supplier_monitor_alert('failed', l.product_id, 'تعذّر فحص منتج لدى المورد',
      'فشل فحص «' || COALESCE(_name, '') || '» ' || _n || ' مرات متتالية (' || left(_error, 80) || '). لم يتغير أي شيء في المنتج.');
  END IF;
  RETURN jsonb_build_object('ok', false, 'error', _error, 'failures', _n, 'retry_in_minutes', _wait);
END $$;

CREATE FUNCTION public.supplier_monitor_apply_observation(_link_id uuid, _obs jsonb, _origin text, _source text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.supplier_product_links; s public.suppliers; st public.supplier_monitor_settings;
  v record; _err text; _price numeric; _avail boolean; _pub jsonb; _name text; _automatic boolean;
  _seen boolean; _want boolean; _changed boolean; _pending boolean; _flag boolean; _missing integer := 0;
  _disabled integer := 0; _enabled integer := 0; _observed integer := 0; _skipped integer := 0; _calc jsonb;
BEGIN
  SELECT * INTO l FROM public.supplier_product_links WHERE id = _link_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LINK_NOT_FOUND'; END IF;
  SELECT * INTO s FROM public.suppliers WHERE id = l.supplier_id;
  SELECT * INTO st FROM public.supplier_monitor_settings WHERE id = 1;
  IF NOT public.supplier_owned_product(l.product_id) THEN
    PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'check', _origin, _source, NULL, NULL, 'refused', 'ownership_not_verified');
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_not_verified');
  END IF;
  _err := public.supplier_monitor_validate_observation(_obs, s.default_currency);
  IF _err IS NOT NULL THEN RETURN public.supplier_monitor_record_failure(_link_id, _err, _origin, _source); END IF;

  SELECT name INTO _name FROM public.products WHERE id = l.product_id FOR UPDATE;
  _pub := public.supplier_publication_state(l.product_id);
  _price := (_obs->>'price')::numeric; _avail := (_obs->>'available')::boolean;
  _automatic := s.integration_method <> 'manual' AND s.adapter IS NOT NULL;

  IF l.supplier_price IS DISTINCT FROM _price OR l.supplier_currency IS DISTINCT FROM (_obs->>'currency') THEN
    PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'supplier_price', _origin, _source,
      jsonb_build_object('price', l.supplier_price, 'currency', l.supplier_currency),
      jsonb_build_object('price', _price, 'currency', _obs->>'currency'), 'applied');
    IF l.supplier_price IS NOT NULL THEN
      PERFORM public.supplier_monitor_alert('price', l.product_id, 'تغيّر سعر المورد',
        'سعر «' || _name || '» لدى ' || s.name || ' تغيّر من ' || l.supplier_price || ' إلى ' || _price || ' ' || (_obs->>'currency') || '.');
    END IF;
  END IF;
  IF l.supplier_available IS DISTINCT FROM _avail THEN
    PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'supplier_availability', _origin, _source,
      jsonb_build_object('available', l.supplier_available), jsonb_build_object('available', _avail), 'applied');
    IF l.supplier_available IS NOT NULL THEN
      PERFORM public.supplier_monitor_alert(CASE WHEN _avail THEN 'back' ELSE 'gone' END, l.product_id,
        CASE WHEN _avail THEN 'منتج عاد متوفراً لدى المورد' ELSE 'منتج غير متوفر لدى المورد' END,
        '«' || _name || '» ' || CASE WHEN _avail THEN 'عاد متوفراً' ELSE 'لم يعد متوفراً' END || ' لدى ' || s.name || '.');
    END IF;
  END IF;

  -- options: only the linked option changes; a manual switch-off is never undone
  FOR v IN
    SELECT vl.id, vl.variant_id, vl.supplier_option_key, vl.supplier_available, vl.disabled_by_monitor, vl.pending_apply, pv.is_active
      FROM public.supplier_variant_links vl JOIN public.product_variants pv ON pv.id = vl.variant_id
     WHERE vl.link_id = _link_id AND pv.product_id = l.product_id
     ORDER BY vl.id FOR UPDATE OF vl, pv
  LOOP
    SELECT (e->>'available')::boolean INTO _seen FROM jsonb_array_elements(COALESCE(_obs->'variants', '[]'::jsonb)) e
     WHERE e->>'key' = v.supplier_option_key LIMIT 1;
    IF NOT _avail THEN _want := false;
    ELSIF _seen IS NULL THEN _missing := _missing + 1; CONTINUE;  -- not reported: unknown, change nothing
    ELSE _want := _seen; END IF;
    _changed := v.supplier_available IS DISTINCT FROM _want;
    _pending := v.pending_apply; _flag := v.disabled_by_monitor AND NOT v.is_active;
    IF _changed THEN
      PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, v.variant_id, 'variant_availability', _origin, _source,
        jsonb_build_object('available', v.supplier_available, 'key', v.supplier_option_key), jsonb_build_object('available', _want), 'applied');
    END IF;
    IF _changed OR _pending THEN
      IF NOT _want AND v.is_active THEN
        IF st.apply_changes THEN
          UPDATE public.product_variants SET is_active = false WHERE id = v.variant_id;
          _flag := true; _pending := false; _disabled := _disabled + 1;
          PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, v.variant_id, 'variant_disabled', _origin, _source,
            jsonb_build_object('is_active', true), jsonb_build_object('is_active', false), 'applied');
        ELSE
          _pending := true; _observed := _observed + 1;
          IF _changed THEN PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, v.variant_id, 'variant_disabled', _origin, _source,
            jsonb_build_object('is_active', true), jsonb_build_object('is_active', false), 'observed'); END IF;
        END IF;
      ELSIF _want AND NOT v.is_active THEN
        IF NOT v.disabled_by_monitor THEN
          _pending := false; _skipped := _skipped + 1;
          IF _changed THEN PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, v.variant_id, 'variant_enabled', _origin, _source,
            jsonb_build_object('is_active', false), jsonb_build_object('is_active', false), 'skipped', 'manually_disabled'); END IF;
        ELSIF st.apply_changes THEN
          UPDATE public.product_variants SET is_active = true WHERE id = v.variant_id;
          _flag := false; _pending := false; _enabled := _enabled + 1;
          PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, v.variant_id, 'variant_enabled', _origin, _source,
            jsonb_build_object('is_active', false), jsonb_build_object('is_active', true), 'applied');
        ELSE
          _pending := true; _observed := _observed + 1;
          IF _changed THEN PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, v.variant_id, 'variant_enabled', _origin, _source,
            jsonb_build_object('is_active', false), jsonb_build_object('is_active', true), 'observed'); END IF;
        END IF;
      ELSE
        _pending := false;
      END IF;
    END IF;
    UPDATE public.supplier_variant_links
       SET supplier_available = _want, pending_apply = _pending, disabled_by_monitor = _flag, last_checked_at = now()
     WHERE id = v.id;
  END LOOP;
  IF _disabled + _enabled > 0 THEN
    PERFORM public.supplier_monitor_alert('options', l.product_id, 'تغيّر توفر مقاسات أو ألوان',
      '«' || _name || '»: أُوقف ' || _disabled || ' خيار وأُعيد تفعيل ' || _enabled || ' حسب توفر المورد.');
  END IF;

  UPDATE public.supplier_product_links
     SET supplier_price = _price, supplier_currency = _obs->>'currency', supplier_available = _avail,
         last_checked_at = now(), last_success_at = now(), consecutive_failures = 0, last_error = NULL,
         next_check_at = now() + CASE WHEN _automatic THEN make_interval(mins => GREATEST(s.min_interval_minutes, st.tick_minutes))
                                      ELSE make_interval(hours => st.manual_review_hours) END,
         needs_review = _missing > 0,
         review_reason = CASE WHEN _missing > 0 THEN 'option_not_reported' END
   WHERE id = _link_id;
  PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'check', _origin, _source, NULL,
    jsonb_build_object('price', _price, 'currency', _obs->>'currency', 'available', _avail, 'options_disabled', _disabled,
      'options_enabled', _enabled, 'options_observed', _observed, 'options_not_reported', _missing), 'applied');

  IF EXISTS (SELECT 1 FROM public.supplier_product_pricing WHERE product_id = l.product_id) THEN
    _calc := public.supplier_monitor_reprice(l.product_id, _origin, _source);
  END IF;
  -- monitoring is never allowed to move a product between draft, published or disabled
  IF public.supplier_publication_state(l.product_id) IS DISTINCT FROM _pub THEN RAISE EXCEPTION 'PUBLICATION_STATUS_CHANGED'; END IF;
  RETURN jsonb_build_object('ok', true, 'applied', st.apply_changes, 'options_disabled', _disabled, 'options_enabled', _enabled,
    'options_observed', _observed, 'options_skipped_manual', _skipped, 'options_not_reported', _missing, 'calculation', _calc);
END $$;

-- ============ background queue ============
CREATE FUNCTION public.supplier_monitor_kick_worker() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  IF to_regnamespace('net') IS NULL THEN RETURN; END IF;
  BEGIN
    EXECUTE $q$ SELECT net.http_post(
      url := 'https://cflrdbkvpzzilazdufmh.supabase.co/functions/v1/supplier-monitor-worker',
      body := '{"action":"run"}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json',
        'apikey', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNmbHJkYmt2cHp6aWxhemR1Zm1oIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjM3NzI4NDIsImV4cCI6MjA3OTM0ODg0Mn0.ZotegN0wKuu39LZ32T-wVusfbIp5i4Mui3lPoC53gCY',
        'x-supplier-monitor-token', (SELECT token FROM public.internal_service_tokens WHERE name = 'supplier_monitor')),
      timeout_milliseconds := 10000) $q$;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'supplier_monitor_kick_worker failed: %', SQLERRM;
  END;
END $$;

-- Runs on the schedule. Does nothing unless the master switch is on.
CREATE FUNCTION public.supplier_monitor_tick() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE st public.supplier_monitor_settings; j record; _stuck integer := 0; _queued integer := 0; _manual integer := 0; _backlog integer; _res jsonb;
BEGIN
  SELECT * INTO st FROM public.supplier_monitor_settings WHERE id = 1 FOR UPDATE;
  IF NOT st.master_enabled THEN RETURN jsonb_build_object('ran', false, 'reason', 'master_off'); END IF;

  -- recover jobs whose worker stopped
  FOR j IN SELECT id, link_id FROM public.supplier_check_jobs WHERE status = 'running' AND started_at < now() - interval '10 minutes' FOR UPDATE SKIP LOCKED LOOP
    UPDATE public.supplier_check_jobs SET status = 'failed', finished_at = now(), error = 'worker_timeout' WHERE id = j.id;
    PERFORM public.supplier_monitor_record_failure(j.link_id, 'worker_timeout', 'automatic', 'scheduler');
    _stuck := _stuck + 1;
  END LOOP;

  -- queue due checks for suppliers that have an authorized automatic source
  WITH due AS (
    SELECT l.id FROM public.supplier_product_links l JOIN public.suppliers s ON s.id = l.supplier_id
     WHERE l.monitoring_status = 'active' AND s.status = 'active' AND s.integration_method <> 'manual' AND s.adapter IS NOT NULL
       AND l.feed_url IS NOT NULL AND (l.next_check_at IS NULL OR l.next_check_at <= now())
       AND public.supplier_owned_product(l.product_id)
     ORDER BY l.priority DESC, l.next_check_at NULLS FIRST LIMIT st.max_jobs_per_tick
  ), ins AS (
    INSERT INTO public.supplier_check_jobs (link_id, trigger) SELECT id, 'schedule' FROM due
    ON CONFLICT (link_id) WHERE status IN ('queued','running') DO NOTHING RETURNING 1
  ) SELECT count(*) INTO _queued FROM ins;

  -- manual suppliers: remind the owner when a manual check is due (nothing is read automatically)
  WITH upd AS (
    UPDATE public.supplier_product_links l SET needs_review = true, review_reason = 'manual_check_due'
      FROM public.suppliers s
     WHERE s.id = l.supplier_id AND l.monitoring_status = 'active' AND (s.integration_method = 'manual' OR s.adapter IS NULL)
       AND (l.next_check_at IS NULL OR l.next_check_at <= now()) AND NOT l.needs_review
    RETURNING 1
  ) SELECT count(*) INTO _manual FROM upd;
  IF _manual > 0 THEN
    PERFORM public.supplier_monitor_alert('manual_due', NULL, 'منتجات تحتاج فحصاً يدوياً', _manual || ' منتج لدى موردين بمراقبة يدوية حان موعد فحصه.');
  END IF;

  SELECT count(*) INTO _backlog FROM public.supplier_check_jobs WHERE status = 'queued' AND queued_at < now() - make_interval(mins => st.tick_minutes * 2);
  IF _backlog > 0 THEN
    PERFORM public.supplier_monitor_alert('backlog', NULL, 'تأخر في فحوص الموردين', _backlog || ' فحص متأخر في قائمة الانتظار.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.supplier_check_jobs WHERE status = 'queued') THEN PERFORM public.supplier_monitor_kick_worker(); END IF;

  _res := jsonb_build_object('ran', true, 'queued', _queued, 'recovered', _stuck, 'manual_due', _manual, 'delayed', _backlog);
  UPDATE public.supplier_monitor_settings SET last_tick_at = now(), last_tick_result = _res WHERE id = 1;
  RETURN _res;
END $$;

CREATE FUNCTION public.supplier_monitor_claim_jobs(_limit integer DEFAULT 20) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _out jsonb;
BEGIN
  UPDATE public.supplier_monitor_settings SET worker_last_seen_at = now() WHERE id = 1;
  IF NOT (SELECT master_enabled FROM public.supplier_monitor_settings WHERE id = 1) THEN RETURN '[]'::jsonb; END IF;
  WITH picked AS (
    SELECT j.id FROM public.supplier_check_jobs j WHERE j.status = 'queued'
     ORDER BY j.queued_at LIMIT LEAST(GREATEST(_limit, 1), 100) FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE public.supplier_check_jobs j SET status = 'running', started_at = now() FROM picked WHERE j.id = picked.id
    RETURNING j.id, j.link_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('job_id', u.id, 'link_id', u.link_id, 'feed_url', l.feed_url,
           'adapter', s.adapter, 'allowed_hosts', s.allowed_hosts, 'supplier', s.code)), '[]'::jsonb)
    INTO _out FROM upd u JOIN public.supplier_product_links l ON l.id = u.link_id JOIN public.suppliers s ON s.id = l.supplier_id;
  RETURN _out;
END $$;

-- Idempotent: a job can be finished once.
CREATE FUNCTION public.supplier_monitor_finish_job(_job_id bigint, _obs jsonb, _error text, _duration_ms integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE j public.supplier_check_jobs; _res jsonb;
BEGIN
  SELECT * INTO j FROM public.supplier_check_jobs WHERE id = _job_id FOR UPDATE;
  IF NOT FOUND OR j.status <> 'running' THEN RETURN jsonb_build_object('ok', false, 'error', 'job_not_running'); END IF;
  IF _error IS NOT NULL THEN
    _res := public.supplier_monitor_record_failure(j.link_id, _error, 'automatic', 'worker');
  ELSE
    _res := public.supplier_monitor_apply_observation(j.link_id, _obs, 'automatic', 'worker');
  END IF;
  UPDATE public.supplier_check_jobs
     SET status = CASE WHEN (_res->>'ok')::boolean THEN 'done' ELSE 'failed' END, finished_at = now(),
         duration_ms = _duration_ms, error = _res->>'error'
   WHERE id = _job_id;
  RETURN _res;
END $$;

-- The schedule exists only while the master switch is on, so an idle monitor costs nothing.
CREATE FUNCTION public.supplier_monitor_sync_schedule() RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE st public.supplier_monitor_settings; _expr text;
BEGIN
  SELECT * INTO st FROM public.supplier_monitor_settings WHERE id = 1;
  IF to_regnamespace('cron') IS NULL THEN RETURN 'scheduler_unavailable'; END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'cron' AND c.relname = 'job') THEN
    EXECUTE $q$ SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'supplier-monitor-tick' $q$;
  END IF;
  IF NOT st.master_enabled THEN RETURN 'off'; END IF;
  _expr := CASE st.tick_minutes WHEN 15 THEN '4-59/15 * * * *' WHEN 30 THEN '4-59/30 * * * *' ELSE '34 * * * *' END;
  EXECUTE format($q$ SELECT cron.schedule('supplier-monitor-tick', %L, 'SELECT public.supplier_monitor_tick()') $q$, _expr);
  RETURN _expr;
END $$;

-- ============ owner actions ============
CREATE FUNCTION public.supplier_monitor_update_settings(_master boolean, _apply boolean, _tick_minutes integer,
  _manual_review_hours integer DEFAULT NULL, _failure_alert_threshold integer DEFAULT NULL, _fx_max_age_days integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _uid uuid := public.supplier_monitor_require_owner(); o public.supplier_monitor_settings; _sched text;
BEGIN
  SELECT * INTO o FROM public.supplier_monitor_settings WHERE id = 1 FOR UPDATE;
  UPDATE public.supplier_monitor_settings
     SET master_enabled = COALESCE(_master, master_enabled), apply_changes = COALESCE(_apply, apply_changes),
         tick_minutes = COALESCE(_tick_minutes, tick_minutes), manual_review_hours = COALESCE(_manual_review_hours, manual_review_hours),
         failure_alert_threshold = COALESCE(_failure_alert_threshold, failure_alert_threshold),
         fx_max_age_days = COALESCE(_fx_max_age_days, fx_max_age_days), updated_at = now(), updated_by = _uid
   WHERE id = 1;
  _sched := public.supplier_monitor_sync_schedule();
  PERFORM public.supplier_monitor_log(NULL, NULL, NULL, NULL, 'settings', 'manual', 'owner',
    jsonb_build_object('master_enabled', o.master_enabled, 'apply_changes', o.apply_changes, 'tick_minutes', o.tick_minutes),
    (SELECT jsonb_build_object('master_enabled', master_enabled, 'apply_changes', apply_changes, 'tick_minutes', tick_minutes, 'schedule', _sched)
       FROM public.supplier_monitor_settings WHERE id = 1), 'applied');
  RETURN jsonb_build_object('ok', true, 'schedule', _sched);
END $$;

CREATE FUNCTION public.supplier_monitor_save_supplier(_id uuid, _code text, _name text, _website text, _method text, _adapter text,
  _status text, _hosts text[], _currency text, _min_interval integer, _ship_amount numeric, _ship_currency text, _notes text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _rid uuid;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  IF (_ship_amount IS NULL) <> (_ship_currency IS NULL) THEN RAISE EXCEPTION 'SHIPPING_RULE_INCOMPLETE'; END IF;
  IF _id IS NULL THEN
    INSERT INTO public.suppliers (code, name, website, integration_method, adapter, status, allowed_hosts, default_currency,
      min_interval_minutes, shipping_rule_amount, shipping_rule_currency, notes)
    VALUES (lower(btrim(_code)), btrim(_name), NULLIF(btrim(_website), ''), _method, NULLIF(_adapter, ''), COALESCE(_status, 'active'),
      COALESCE(_hosts, '{}'), _currency, COALESCE(_min_interval, 15), _ship_amount, _ship_currency, NULLIF(btrim(_notes), ''))
    RETURNING id INTO _rid;
  ELSE
    UPDATE public.suppliers SET name = btrim(_name), website = NULLIF(btrim(_website), ''), integration_method = _method,
      adapter = NULLIF(_adapter, ''), status = COALESCE(_status, status), allowed_hosts = COALESCE(_hosts, '{}'), default_currency = _currency,
      min_interval_minutes = COALESCE(_min_interval, min_interval_minutes), shipping_rule_amount = _ship_amount,
      shipping_rule_currency = _ship_currency, notes = NULLIF(btrim(_notes), ''), updated_at = now()
    WHERE id = _id RETURNING id INTO _rid;
    IF _rid IS NULL THEN RAISE EXCEPTION 'SUPPLIER_NOT_FOUND'; END IF;
  END IF;
  PERFORM public.supplier_monitor_log(NULL, NULL, _rid, NULL, 'supplier_saved', 'manual', 'owner', NULL,
    jsonb_build_object('method', _method, 'adapter', _adapter, 'status', _status, 'currency', _currency), 'applied');
  RETURN _rid;
END $$;

CREATE FUNCTION public.supplier_url_host_allowed(_url text, _hosts text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT _url ~* '^https://[a-z0-9.-]+(:443)?(/|$)' AND (
    COALESCE(array_length(_hosts, 1), 0) = 0 OR EXISTS (
      SELECT 1 FROM unnest(_hosts) h
       WHERE lower(substring(_url from '^https://([^/:]+)')) = lower(h)
          OR lower(substring(_url from '^https://([^/:]+)')) LIKE '%.' || lower(h)))
$$;

CREATE FUNCTION public.supplier_monitor_link_product(_product_id uuid, _supplier_id uuid, _url text, _feed_url text DEFAULT NULL, _label text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _uid uuid := public.supplier_monitor_require_owner(); s public.suppliers; _id uuid;
BEGIN
  IF NOT public.supplier_owned_product(_product_id) THEN RAISE EXCEPTION 'OWNERSHIP_NOT_VERIFIED'; END IF;
  SELECT * INTO s FROM public.suppliers WHERE id = _supplier_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLIER_NOT_FOUND'; END IF;
  IF NOT public.supplier_url_host_allowed(btrim(_url), s.allowed_hosts) THEN RAISE EXCEPTION 'URL_NOT_FROM_SUPPLIER'; END IF;
  IF NULLIF(btrim(_feed_url), '') IS NOT NULL THEN
    IF s.integration_method = 'manual' OR s.adapter IS NULL THEN RAISE EXCEPTION 'SUPPLIER_HAS_NO_AUTOMATIC_SOURCE'; END IF;
    IF COALESCE(array_length(s.allowed_hosts, 1), 0) = 0 OR NOT public.supplier_url_host_allowed(btrim(_feed_url), s.allowed_hosts) THEN
      RAISE EXCEPTION 'FEED_URL_NOT_FROM_SUPPLIER';
    END IF;
  END IF;
  INSERT INTO public.supplier_product_links (product_id, supplier_id, supplier_url, feed_url, label, created_by, next_check_at)
  VALUES (_product_id, _supplier_id, btrim(_url), NULLIF(btrim(_feed_url), ''), NULLIF(btrim(_label), ''), _uid, now())
  RETURNING id INTO _id;
  INSERT INTO public.supplier_product_pricing (product_id) VALUES (_product_id) ON CONFLICT DO NOTHING;
  PERFORM public.supplier_monitor_log(_id, _product_id, _supplier_id, NULL, 'link_created', 'manual', 'owner', NULL,
    jsonb_build_object('url', btrim(_url), 'feed_url', NULLIF(btrim(_feed_url), '')), 'applied');
  RETURN _id;
END $$;

CREATE FUNCTION public.supplier_monitor_set_link(_link_id uuid, _status text DEFAULT NULL, _priority integer DEFAULT NULL, _clear_review boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.supplier_product_links;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  SELECT * INTO l FROM public.supplier_product_links WHERE id = _link_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LINK_NOT_FOUND'; END IF;
  IF NOT public.supplier_owned_product(l.product_id) THEN RAISE EXCEPTION 'OWNERSHIP_NOT_VERIFIED'; END IF;
  UPDATE public.supplier_product_links
     SET monitoring_status = COALESCE(_status, monitoring_status), priority = COALESCE(_priority, priority),
         needs_review = CASE WHEN _clear_review THEN false ELSE needs_review END,
         review_reason = CASE WHEN _clear_review THEN NULL ELSE review_reason END,
         next_check_at = CASE WHEN _status = 'active' AND l.monitoring_status <> 'active' THEN now() ELSE next_check_at END
   WHERE id = _link_id;
  PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'link_updated', 'manual', 'owner',
    jsonb_build_object('status', l.monitoring_status, 'priority', l.priority),
    jsonb_build_object('status', COALESCE(_status, l.monitoring_status), 'priority', COALESCE(_priority, l.priority), 'review_cleared', _clear_review), 'applied');
END $$;

-- Removes the link only; the SiloShop product and its options stay exactly as they are.
CREATE FUNCTION public.supplier_monitor_remove_link(_link_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.supplier_product_links;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  SELECT * INTO l FROM public.supplier_product_links WHERE id = _link_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LINK_NOT_FOUND'; END IF;
  PERFORM public.supplier_monitor_log(NULL, l.product_id, l.supplier_id, NULL, 'link_removed', 'manual', 'owner',
    jsonb_build_object('url', l.supplier_url, 'options_left_disabled',
      (SELECT count(*) FROM public.supplier_variant_links WHERE link_id = _link_id AND disabled_by_monitor)), NULL, 'applied');
  DELETE FROM public.supplier_product_links WHERE id = _link_id;
END $$;

-- Replaces the option mapping of one link: [{ "variant_id": "...", "key": "supplier option name" }]
CREATE FUNCTION public.supplier_monitor_set_variant_map(_link_id uuid, _map jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.supplier_product_links; e jsonb; _n integer := 0; _vid uuid; _key text;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  SELECT * INTO l FROM public.supplier_product_links WHERE id = _link_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LINK_NOT_FOUND'; END IF;
  IF NOT public.supplier_owned_product(l.product_id) THEN RAISE EXCEPTION 'OWNERSHIP_NOT_VERIFIED'; END IF;
  IF jsonb_typeof(_map) <> 'array' THEN RAISE EXCEPTION 'INVALID_MAP'; END IF;
  DELETE FROM public.supplier_variant_links vl WHERE vl.link_id = _link_id
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(_map) m WHERE (m->>'variant_id')::uuid = vl.variant_id AND btrim(m->>'key') <> '');
  FOR e IN SELECT * FROM jsonb_array_elements(_map) LOOP
    _vid := (e->>'variant_id')::uuid; _key := btrim(COALESCE(e->>'key', ''));
    IF _key = '' THEN CONTINUE; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.product_variants v WHERE v.id = _vid AND v.product_id = l.product_id) THEN
      RAISE EXCEPTION 'OPTION_NOT_IN_PRODUCT';
    END IF;
    INSERT INTO public.supplier_variant_links (link_id, variant_id, supplier_option_key) VALUES (_link_id, _vid, _key)
    ON CONFLICT (variant_id) DO UPDATE SET supplier_option_key = EXCLUDED.supplier_option_key, link_id = EXCLUDED.link_id
      WHERE supplier_variant_links.link_id = _link_id
         OR (SELECT sl.product_id FROM public.supplier_product_links sl WHERE sl.id = supplier_variant_links.link_id) = l.product_id;
    _n := _n + 1;
  END LOOP;
  PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'options_mapped', 'manual', 'owner', NULL, jsonb_build_object('count', _n), 'applied');
  RETURN _n;
END $$;

-- Owner types in what the supplier page shows (manual monitoring).
CREATE FUNCTION public.supplier_monitor_manual_check(_link_id uuid, _obs jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  RETURN public.supplier_monitor_apply_observation(_link_id, _obs, 'manual', 'owner_entry');
END $$;

-- Queues an immediate automatic check (only for suppliers with an authorized source).
CREATE FUNCTION public.supplier_monitor_queue_check(_link_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.supplier_product_links; s public.suppliers; _new integer;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  SELECT * INTO l FROM public.supplier_product_links WHERE id = _link_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'LINK_NOT_FOUND'; END IF;
  IF NOT public.supplier_owned_product(l.product_id) THEN RAISE EXCEPTION 'OWNERSHIP_NOT_VERIFIED'; END IF;
  SELECT * INTO s FROM public.suppliers WHERE id = l.supplier_id;
  IF s.integration_method = 'manual' OR s.adapter IS NULL OR l.feed_url IS NULL THEN RAISE EXCEPTION 'MANUAL_MONITORING_ONLY'; END IF;
  IF NOT (SELECT master_enabled FROM public.supplier_monitor_settings WHERE id = 1) THEN RAISE EXCEPTION 'MONITOR_IS_OFF'; END IF;
  WITH ins AS (
    INSERT INTO public.supplier_check_jobs (link_id, trigger)
    VALUES (_link_id, CASE WHEN l.consecutive_failures > 0 THEN 'retry' ELSE 'manual' END)
    ON CONFLICT (link_id) WHERE status IN ('queued','running') DO NOTHING RETURNING 1
  ) SELECT count(*) INTO _new FROM ins;
  PERFORM public.supplier_monitor_kick_worker();
  RETURN jsonb_build_object('ok', true, 'queued', _new > 0, 'already_waiting', _new = 0);
END $$;

CREATE FUNCTION public.supplier_monitor_save_pricing(_product_id uuid, _price_mode text, _margin_mode text, _margin_percent numeric,
  _manual_profit_amount numeric, _shipping_mode text, _internal_shipping_cost numeric, _internal_shipping_currency text,
  _other_costs numeric, _other_costs_currency text, _fx_protection_percent numeric, _manual_price numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE o public.supplier_product_pricing; p record; _pub jsonb;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  IF NOT public.supplier_owned_product(_product_id) THEN RAISE EXCEPTION 'OWNERSHIP_NOT_VERIFIED'; END IF;
  INSERT INTO public.supplier_product_pricing (product_id) VALUES (_product_id) ON CONFLICT DO NOTHING;
  SELECT * INTO o FROM public.supplier_product_pricing WHERE product_id = _product_id FOR UPDATE;
  UPDATE public.supplier_product_pricing SET
    price_mode = COALESCE(_price_mode, price_mode), margin_mode = COALESCE(_margin_mode, margin_mode),
    margin_percent = COALESCE(_margin_percent, margin_percent), manual_profit_amount = COALESCE(_manual_profit_amount, manual_profit_amount),
    shipping_mode = COALESCE(_shipping_mode, shipping_mode), internal_shipping_cost = COALESCE(_internal_shipping_cost, internal_shipping_cost),
    internal_shipping_currency = COALESCE(_internal_shipping_currency, internal_shipping_currency),
    other_costs = COALESCE(_other_costs, other_costs), other_costs_currency = COALESCE(_other_costs_currency, other_costs_currency),
    fx_protection_percent = COALESCE(_fx_protection_percent, fx_protection_percent), updated_at = now()
  WHERE product_id = _product_id;
  PERFORM public.supplier_monitor_log(NULL, _product_id, NULL, NULL, 'pricing_settings', 'manual', 'owner',
    to_jsonb(o) - 'last_calculation', (SELECT to_jsonb(n) - 'last_calculation' FROM public.supplier_product_pricing n WHERE n.product_id = _product_id), 'applied');
  -- an exact price typed by the owner is the owner's own edit; it only applies in manual price mode
  IF _manual_price IS NOT NULL THEN
    IF COALESCE(_price_mode, o.price_mode) <> 'manual' THEN RAISE EXCEPTION 'MANUAL_PRICE_NEEDS_MANUAL_MODE'; END IF;
    IF _manual_price <= 0 THEN RAISE EXCEPTION 'INVALID_PRICE'; END IF;
    SELECT id, price INTO p FROM public.products WHERE id = _product_id FOR UPDATE;
    IF p.price IS DISTINCT FROM _manual_price THEN
      _pub := public.supplier_publication_state(_product_id);
      UPDATE public.product_variants SET price = _manual_price WHERE product_id = _product_id AND price = p.price;
      UPDATE public.products SET price = _manual_price WHERE id = _product_id;
      IF public.supplier_publication_state(_product_id) IS DISTINCT FROM _pub THEN RAISE EXCEPTION 'PUBLICATION_STATUS_CHANGED'; END IF;
      PERFORM public.supplier_monitor_log(NULL, _product_id, NULL, NULL, 'selling_price', 'manual', 'owner',
        jsonb_build_object('price', p.price), jsonb_build_object('price', _manual_price), 'applied');
    END IF;
  END IF;
  RETURN public.supplier_monitor_reprice(_product_id, 'manual', 'owner');
END $$;

CREATE FUNCTION public.supplier_monitor_add_fx_rate(_base text, _quote text, _rate numeric, _source text, _note text, _confirm boolean, _as_of timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _old numeric; _id bigint; r record; _n integer := 0;
BEGIN
  IF _rate IS NULL OR _rate <= 0 THEN RAISE EXCEPTION 'INVALID_RATE'; END IF;
  SELECT f.rate INTO _old FROM public.supplier_fx_rates f WHERE f.base_currency = _base AND f.quote_currency = _quote ORDER BY f.effective_at DESC, f.id DESC LIMIT 1;
  IF _old IS NOT NULL AND (_rate >= _old * 2 OR _rate <= _old / 2) AND NOT COALESCE(_confirm, false) THEN RAISE EXCEPTION 'RATE_CHANGE_TOO_LARGE'; END IF;
  IF _old IS NOT DISTINCT FROM _rate AND _source <> 'manual' THEN RETURN jsonb_build_object('ok', true, 'changed', false); END IF;
  INSERT INTO public.supplier_fx_rates (base_currency, quote_currency, rate, source, syp_unit, note, effective_at, created_by)
  VALUES (_base, _quote, _rate, _source, CASE WHEN 'SYP' IN (_base, _quote) THEN 'new' END, NULLIF(btrim(_note), ''), COALESCE(_as_of, now()), auth.uid())
  RETURNING id INTO _id;
  PERFORM public.supplier_monitor_log(NULL, NULL, NULL, NULL, 'fx_rate', CASE WHEN _source = 'manual' THEN 'manual' ELSE 'automatic' END, _source,
    jsonb_build_object('pair', _base || '/' || _quote, 'rate', _old), jsonb_build_object('pair', _base || '/' || _quote, 'rate', _rate, 'rate_id', _id), 'applied');
  IF _old IS NOT NULL AND abs(_rate - _old) / _old >= 0.05 THEN
    PERFORM public.supplier_monitor_alert('fx_change', NULL, 'تغيّر كبير في سعر الصرف', _base || '/' || _quote || ' تغيّر من ' || _old || ' إلى ' || _rate || '.');
  END IF;
  FOR r IN SELECT product_id FROM public.supplier_product_pricing ORDER BY product_id LOOP
    PERFORM public.supplier_monitor_reprice(r.product_id, CASE WHEN _source = 'manual' THEN 'manual' ELSE 'automatic' END, 'fx:' || _source);
    _n := _n + 1;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'changed', true, 'rate_id', _id, 'recalculated', _n);
END $$;

CREATE FUNCTION public.supplier_monitor_set_fx_rate(_base text, _quote text, _rate numeric, _note text DEFAULT NULL, _confirm_large_change boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  RETURN public.supplier_monitor_add_fx_rate(_base, _quote, _rate, 'manual', _note, _confirm_large_change, now());
END $$;

-- Undo one applied change. The current value must still be the one the monitor wrote.
CREATE FUNCTION public.supplier_monitor_rollback(_event_id bigint) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e public.supplier_monitor_events; _pub jsonb; _cur numeric; _active boolean;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  SELECT * INTO e FROM public.supplier_monitor_events WHERE id = _event_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'EVENT_NOT_FOUND'; END IF;
  IF e.result <> 'applied' OR e.event_type NOT IN ('selling_price','variant_disabled','variant_enabled') THEN RAISE EXCEPTION 'EVENT_CANNOT_BE_UNDONE'; END IF;
  IF EXISTS (SELECT 1 FROM public.supplier_monitor_events x WHERE x.reverts_event_id = _event_id) THEN RAISE EXCEPTION 'ALREADY_UNDONE'; END IF;
  IF NOT public.supplier_owned_product(e.product_id) THEN RAISE EXCEPTION 'OWNERSHIP_NOT_VERIFIED'; END IF;
  _pub := public.supplier_publication_state(e.product_id);
  IF e.event_type = 'selling_price' THEN
    SELECT price INTO _cur FROM public.products WHERE id = e.product_id FOR UPDATE;
    IF _cur IS DISTINCT FROM (e.new_value->>'price')::numeric THEN RAISE EXCEPTION 'VALUE_CHANGED_SINCE'; END IF;
    -- the price stays where the owner put it: switch to manual so the next check does not redo the change
    UPDATE public.supplier_product_pricing SET price_mode = 'manual', updated_at = now() WHERE product_id = e.product_id;
    UPDATE public.product_variants SET price = (e.old_value->>'price')::numeric WHERE product_id = e.product_id AND price = _cur;
    UPDATE public.products SET price = (e.old_value->>'price')::numeric WHERE id = e.product_id;
  ELSE
    SELECT is_active INTO _active FROM public.product_variants WHERE id = e.variant_id AND product_id = e.product_id FOR UPDATE;
    IF NOT FOUND OR _active IS DISTINCT FROM (e.new_value->>'is_active')::boolean THEN RAISE EXCEPTION 'VALUE_CHANGED_SINCE'; END IF;
    UPDATE public.product_variants SET is_active = (e.old_value->>'is_active')::boolean WHERE id = e.variant_id;
    UPDATE public.supplier_variant_links SET disabled_by_monitor = false, pending_apply = false WHERE variant_id = e.variant_id;
  END IF;
  IF public.supplier_publication_state(e.product_id) IS DISTINCT FROM _pub THEN RAISE EXCEPTION 'PUBLICATION_STATUS_CHANGED'; END IF;
  PERFORM public.supplier_monitor_log(e.link_id, e.product_id, e.supplier_id, e.variant_id, e.event_type, 'rollback', 'owner', e.new_value, e.old_value, 'applied', NULL, _event_id);
  IF e.event_type = 'selling_price' THEN PERFORM public.supplier_monitor_reprice(e.product_id, 'rollback', 'owner'); END IF;
  RETURN jsonb_build_object('ok', true);
END $$;

-- ============ owner reads ============
CREATE FUNCTION public.supplier_monitor_search_products(_q text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  RETURN (SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) FROM (
    SELECT p.id, p.name, p.price, p.currency, p.image_url FROM public.products p
     WHERE public.supplier_owned_product(p.id) AND (COALESCE(btrim(_q), '') = '' OR p.name ILIKE '%' || btrim(_q) || '%' OR p.sku ILIKE '%' || btrim(_q) || '%')
     ORDER BY p.name, p.id LIMIT 20) x);
END $$;

CREATE FUNCTION public.supplier_monitor_list_links(_search text DEFAULT NULL, _filter text DEFAULT 'all', _limit integer DEFAULT 25, _offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE _rows jsonb; _total integer;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  WITH base AS (
    SELECT l.*, p.name AS product_name, p.price AS selling_price, p.currency AS selling_currency, p.platform_free_shipping, p.shipping_mode AS customer_shipping_mode,
           public.supplier_publication_state(p.id) AS publication, public.supplier_owned_product(p.id) AS owned,
           s.name AS supplier_name, s.integration_method, (s.integration_method <> 'manual' AND s.adapter IS NOT NULL AND l.feed_url IS NOT NULL) AS automatic,
           pr.price_mode, pr.margin_mode, pr.margin_percent, pr.manual_profit_amount, pr.shipping_mode, pr.internal_shipping_cost, pr.internal_shipping_currency,
           pr.unprofitable, pr.below_target, pr.last_calculation,
           (SELECT count(*) FROM public.supplier_variant_links vl WHERE vl.link_id = l.id) AS mapped_options,
           (SELECT count(*) FROM public.supplier_variant_links vl WHERE vl.link_id = l.id AND vl.supplier_available = false) AS unavailable_options
      FROM public.supplier_product_links l JOIN public.products p ON p.id = l.product_id JOIN public.suppliers s ON s.id = l.supplier_id
      LEFT JOIN public.supplier_product_pricing pr ON pr.product_id = l.product_id
     WHERE (COALESCE(btrim(_search), '') = '' OR p.name ILIKE '%' || btrim(_search) || '%' OR l.supplier_url ILIKE '%' || btrim(_search) || '%')
       AND CASE COALESCE(_filter, 'all')
             WHEN 'review' THEN l.needs_review WHEN 'failed' THEN l.consecutive_failures > 0 WHEN 'paused' THEN l.monitoring_status <> 'active'
             WHEN 'unavailable' THEN l.supplier_available = false WHEN 'loss' THEN COALESCE(pr.unprofitable, false) ELSE true END
  )
  SELECT (SELECT count(*) FROM base), COALESCE((SELECT jsonb_agg(to_jsonb(b) ORDER BY b.created_at DESC, b.id) FROM
    (SELECT * FROM base ORDER BY created_at DESC, id LIMIT LEAST(GREATEST(_limit, 1), 100) OFFSET GREATEST(_offset, 0)) b), '[]'::jsonb)
    INTO _total, _rows;
  RETURN jsonb_build_object('total', _total, 'rows', _rows);
END $$;

CREATE FUNCTION public.supplier_monitor_product_detail(_product_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  IF NOT public.supplier_owned_product(_product_id) THEN RAISE EXCEPTION 'OWNERSHIP_NOT_VERIFIED'; END IF;
  RETURN jsonb_build_object(
    'product', (SELECT jsonb_build_object('id', p.id, 'name', p.name, 'price', p.price, 'currency', p.currency,
        'free_shipping', p.platform_free_shipping, 'customer_shipping_mode', p.shipping_mode, 'publication', public.supplier_publication_state(p.id))
        FROM public.products p WHERE p.id = _product_id),
    'pricing', (SELECT to_jsonb(pr) - 'last_calculation' FROM public.supplier_product_pricing pr WHERE pr.product_id = _product_id),
    'calculation', public.supplier_monitor_calculate(_product_id),
    'links', (SELECT COALESCE(jsonb_agg(to_jsonb(l) || jsonb_build_object('supplier_name', s.name, 'default_currency', s.default_currency,
        'automatic', s.integration_method <> 'manual' AND s.adapter IS NOT NULL AND l.feed_url IS NOT NULL) ORDER BY l.created_at), '[]'::jsonb)
        FROM public.supplier_product_links l JOIN public.suppliers s ON s.id = l.supplier_id WHERE l.product_id = _product_id),
    'variants', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', v.id, 'attributes', v.attributes, 'is_active', v.is_active, 'stock', v.stock_quantity,
        'link_id', vl.link_id, 'key', vl.supplier_option_key, 'supplier_available', vl.supplier_available,
        'disabled_by_monitor', vl.disabled_by_monitor, 'pending_apply', vl.pending_apply) ORDER BY v.sort_order, v.id), '[]'::jsonb)
        FROM public.product_variants v LEFT JOIN public.supplier_variant_links vl ON vl.variant_id = v.id WHERE v.product_id = _product_id),
    'events', (SELECT COALESCE(jsonb_agg(to_jsonb(e) - 'snapshot' || jsonb_build_object('undone',
        EXISTS (SELECT 1 FROM public.supplier_monitor_events x WHERE x.reverts_event_id = e.id)) ORDER BY e.id DESC), '[]'::jsonb)
        FROM (SELECT * FROM public.supplier_monitor_events WHERE product_id = _product_id ORDER BY id DESC LIMIT 100) e));
END $$;

-- Real figures only: counts come from the saved rows and the scheduler's own records.
CREATE FUNCTION public.supplier_monitor_overview() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE _cron jsonb := NULL; _runs jsonb := NULL;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  IF to_regnamespace('cron') IS NOT NULL THEN
    EXECUTE $q$ SELECT to_jsonb(j) FROM (SELECT jobid, schedule, active FROM cron.job WHERE jobname = 'supplier-monitor-tick') j $q$ INTO _cron;
    IF _cron IS NOT NULL THEN
      EXECUTE $q$ SELECT jsonb_build_object('last_start', max(d.start_time), 'last_status', (array_agg(d.status ORDER BY d.start_time DESC))[1],
          'runs_24h', count(*) FILTER (WHERE d.start_time > now() - interval '24 hours'),
          'failed_24h', count(*) FILTER (WHERE d.start_time > now() - interval '24 hours' AND d.status = 'failed'))
        FROM cron.job_run_details d WHERE d.jobid = $1 $q$ INTO _runs USING (_cron->>'jobid')::bigint;
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'settings', (SELECT to_jsonb(s) FROM public.supplier_monitor_settings s WHERE s.id = 1),
    'scheduler', jsonb_build_object('job', _cron, 'runs', _runs),
    'links', (SELECT jsonb_build_object('total', count(*), 'products', count(DISTINCT l.product_id),
        'automatic', count(*) FILTER (WHERE s.integration_method <> 'manual' AND s.adapter IS NOT NULL AND l.feed_url IS NOT NULL),
        'manual', count(*) FILTER (WHERE NOT (s.integration_method <> 'manual' AND s.adapter IS NOT NULL AND l.feed_url IS NOT NULL)),
        'paused', count(*) FILTER (WHERE l.monitoring_status <> 'active'),
        'never_checked', count(*) FILTER (WHERE l.last_success_at IS NULL),
        'due', count(*) FILTER (WHERE l.monitoring_status = 'active' AND (l.next_check_at IS NULL OR l.next_check_at <= now())),
        'failing', count(*) FILTER (WHERE l.consecutive_failures > 0),
        'needs_review', count(*) FILTER (WHERE l.needs_review),
        'unavailable', count(*) FILTER (WHERE l.supplier_available = false),
        'last_success', max(l.last_success_at))
        FROM public.supplier_product_links l JOIN public.suppliers s ON s.id = l.supplier_id),
    'options', (SELECT jsonb_build_object('mapped', count(*), 'unavailable', count(*) FILTER (WHERE supplier_available = false),
        'disabled_by_monitor', count(*) FILTER (WHERE disabled_by_monitor), 'waiting_to_apply', count(*) FILTER (WHERE pending_apply))
        FROM public.supplier_variant_links),
    'pricing', (SELECT jsonb_build_object('unprofitable', count(*) FILTER (WHERE unprofitable), 'below_target', count(*) FILTER (WHERE below_target AND NOT unprofitable),
        'automatic_price', count(*) FILTER (WHERE price_mode = 'automatic')) FROM public.supplier_product_pricing),
    'events_24h', (SELECT jsonb_build_object(
        'successful_checks', count(*) FILTER (WHERE event_type = 'check' AND result = 'applied'),
        'failed_checks', count(*) FILTER (WHERE event_type = 'check_failed'),
        'price_changes', count(*) FILTER (WHERE event_type = 'supplier_price' AND old_value->>'price' IS NOT NULL),
        'options_disabled', count(*) FILTER (WHERE event_type = 'variant_disabled' AND result = 'applied' AND origin <> 'rollback'),
        'options_restored', count(*) FILTER (WHERE event_type = 'variant_enabled' AND result = 'applied' AND origin <> 'rollback'))
        FROM public.supplier_monitor_events WHERE created_at > now() - interval '24 hours'),
    'jobs', (SELECT jsonb_build_object('queued', count(*) FILTER (WHERE status = 'queued'), 'running', count(*) FILTER (WHERE status = 'running'),
        'done_24h', count(*) FILTER (WHERE status = 'done' AND finished_at > now() - interval '24 hours'),
        'failed_24h', count(*) FILTER (WHERE status = 'failed' AND finished_at > now() - interval '24 hours'),
        'avg_ms_24h', round(avg(duration_ms) FILTER (WHERE finished_at > now() - interval '24 hours')),
        'oldest_queued', min(queued_at) FILTER (WHERE status = 'queued'),
        'delayed', count(*) FILTER (WHERE status = 'queued' AND queued_at < now() - interval '30 minutes'))
        FROM public.supplier_check_jobs));
END $$;

-- ============ who may call what ============
REVOKE ALL ON FUNCTION
  public.supplier_monitor_log(uuid, uuid, uuid, uuid, text, text, text, jsonb, jsonb, text, text, bigint),
  public.supplier_monitor_alert(text, uuid, text, text),
  public.supplier_fx_lookup(text, text),
  public.supplier_monitor_calculate(uuid),
  public.supplier_monitor_reprice(uuid, text, text),
  public.supplier_monitor_record_failure(uuid, text, text, text),
  public.supplier_monitor_apply_observation(uuid, jsonb, text, text),
  public.supplier_monitor_kick_worker(),
  public.supplier_monitor_tick(),
  public.supplier_monitor_claim_jobs(integer),
  public.supplier_monitor_finish_job(bigint, jsonb, text, integer),
  public.supplier_monitor_sync_schedule(),
  public.supplier_monitor_add_fx_rate(text, text, numeric, text, text, boolean, timestamptz),
  public.supplier_publication_state(uuid),
  public.supplier_monitor_require_owner()
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.supplier_monitor_claim_jobs(integer),
  public.supplier_monitor_finish_job(bigint, jsonb, text, integer),
  public.supplier_monitor_add_fx_rate(text, text, numeric, text, text, boolean, timestamptz)
TO service_role;

REVOKE ALL ON FUNCTION
  public.supplier_monitor_update_settings(boolean, boolean, integer, integer, integer, integer),
  public.supplier_monitor_save_supplier(uuid, text, text, text, text, text, text, text[], text, integer, numeric, text, text),
  public.supplier_monitor_link_product(uuid, uuid, text, text, text),
  public.supplier_monitor_set_link(uuid, text, integer, boolean),
  public.supplier_monitor_remove_link(uuid),
  public.supplier_monitor_set_variant_map(uuid, jsonb),
  public.supplier_monitor_manual_check(uuid, jsonb),
  public.supplier_monitor_queue_check(uuid),
  public.supplier_monitor_save_pricing(uuid, text, text, numeric, numeric, text, numeric, text, numeric, text, numeric, numeric),
  public.supplier_monitor_set_fx_rate(text, text, numeric, text, boolean),
  public.supplier_monitor_rollback(bigint),
  public.supplier_monitor_search_products(text),
  public.supplier_monitor_list_links(text, text, integer, integer),
  public.supplier_monitor_product_detail(uuid),
  public.supplier_monitor_overview(),
  public.supplier_owned_product(uuid)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.supplier_monitor_update_settings(boolean, boolean, integer, integer, integer, integer),
  public.supplier_monitor_save_supplier(uuid, text, text, text, text, text, text, text[], text, integer, numeric, text, text),
  public.supplier_monitor_link_product(uuid, uuid, text, text, text),
  public.supplier_monitor_set_link(uuid, text, integer, boolean),
  public.supplier_monitor_remove_link(uuid),
  public.supplier_monitor_set_variant_map(uuid, jsonb),
  public.supplier_monitor_manual_check(uuid, jsonb),
  public.supplier_monitor_queue_check(uuid),
  public.supplier_monitor_save_pricing(uuid, text, text, numeric, numeric, text, numeric, text, numeric, text, numeric, numeric),
  public.supplier_monitor_set_fx_rate(text, text, numeric, text, boolean),
  public.supplier_monitor_rollback(bigint),
  public.supplier_monitor_search_products(text),
  public.supplier_monitor_list_links(text, text, integer, integer),
  public.supplier_monitor_product_detail(uuid),
  public.supplier_monitor_overview(),
  public.supplier_owned_product(uuid)
TO authenticated, service_role;
