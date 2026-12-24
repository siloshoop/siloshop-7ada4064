-- Smart Supplier Monitor: supplier product URLs become the main way to link products.
-- Additive only. Master switch and "apply changes" are not touched (both stay off).

-- ============ columns ============
-- On-demand reading of a supplier's public product page: only where the owner switched it on for that supplier.
ALTER TABLE public.suppliers
  ADD COLUMN page_read_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN page_read_basis text;
ALTER TABLE public.suppliers DROP CONSTRAINT suppliers_adapter_check;
ALTER TABLE public.suppliers ADD CONSTRAINT suppliers_adapter_check CHECK (adapter IS NULL OR adapter IN ('json_feed','page_data'));
ALTER TABLE public.suppliers ADD CONSTRAINT suppliers_page_adapter_needs_permission CHECK (adapter IS DISTINCT FROM 'page_data' OR page_read_enabled);

-- Moda Selvim's own robots.txt (read 2026-12-24) says its public product pages may be read by
-- agents that identify themselves truthfully. Trendyol's terms of use forbid copying its information
-- without written permission and Hepsiburada refuses automated access, so both stay off.
UPDATE public.suppliers
   SET page_read_enabled = true,
       page_read_basis = 'ملف robots.txt للموقع (قُرئ في 2026-12-24) يسمح بقراءة صفحات المنتجات العامة للبرامج التي تعرّف عن نفسها بصدق.'
 WHERE code = 'modaselvim';
UPDATE public.suppliers
   SET page_read_basis = 'شروط استخدام Trendyol (قُرئت في 2026-12-24) تمنع نسخ معلومات وصور الموقع دون إذن خطي مسبق؛ لذلك القراءة الآلية متوقفة.'
 WHERE code = 'trendyol';
UPDATE public.suppliers
   SET page_read_basis = 'الموقع يرفض الوصول الآلي (صفحة حماية حتى لملف robots.txt في 2026-12-24)؛ لذلك القراءة الآلية متوقفة.'
 WHERE code = 'hepsiburada';

ALTER TABLE public.supplier_product_links
  ADD COLUMN supplier_info jsonb,
  ADD COLUMN supplier_info_source text CHECK (supplier_info_source IS NULL OR supplier_info_source IN ('page_read','owner_entry')),
  ADD COLUMN supplier_info_at timestamptz,
  ADD COLUMN last_check_source text,
  ADD COLUMN price_confirmed_at timestamptz,
  ADD COLUMN last_read_at timestamptz,
  ADD COLUMN last_read_result text;

-- Which supplier link the cost is taken from. Nothing is picked automatically when several links have a price.
ALTER TABLE public.supplier_product_pricing
  ADD COLUMN cost_basis text NOT NULL DEFAULT 'unset' CHECK (cost_basis IN ('unset','link','highest','lowest')),
  ADD COLUMN cost_link_id uuid REFERENCES public.supplier_product_links(id) ON DELETE SET NULL;
CREATE INDEX supplier_product_pricing_cost_link_idx ON public.supplier_product_pricing (cost_link_id);

-- ============ helpers ============
-- Automatic monitoring needs an authorized method AND a reader: a data file, or (only where page
-- reading is allowed for that supplier) the product page itself.
CREATE FUNCTION public.supplier_link_automatic(_method text, _adapter text, _feed_url text, _page_read boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT COALESCE(_method <> 'manual' AND _adapter IS NOT NULL
    AND ((_adapter = 'page_data' AND _page_read) OR (_adapter <> 'page_data' AND _feed_url IS NOT NULL)), false)
$$;

-- Keeps only the known fields of supplier information, with size limits. Never adds a value.
CREATE FUNCTION public.supplier_clean_info(_i jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = public AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'name', NULLIF(left(btrim(_i->>'name'), 300), ''),
    'description', NULLIF(left(btrim(_i->>'description'), 4000), ''),
    'brand', NULLIF(left(btrim(_i->>'brand'), 120), ''),
    'sku', NULLIF(left(btrim(_i->>'sku'), 120), ''),
    'final_url', CASE WHEN (_i->>'final_url') ~* '^https://' THEN left(_i->>'final_url', 2000) END,
    'images', (SELECT jsonb_agg(q.x ORDER BY q.o) FROM (
        SELECT t.x, t.o FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(_i->'images') = 'array' THEN _i->'images' ELSE '[]'::jsonb END) WITH ORDINALITY t(x, o)
         WHERE t.x ~* '^https://' AND length(t.x) <= 600 ORDER BY t.o LIMIT 12) q),
    'sizes', (SELECT jsonb_agg(q.x ORDER BY q.o) FROM (
        SELECT left(btrim(t.x), 60) AS x, t.o FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(_i->'sizes') = 'array' THEN _i->'sizes' ELSE '[]'::jsonb END) WITH ORDINALITY t(x, o)
         WHERE btrim(t.x) <> '' ORDER BY t.o LIMIT 60) q),
    'colors', (SELECT jsonb_agg(q.x ORDER BY q.o) FROM (
        SELECT left(btrim(t.x), 60) AS x, t.o FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(_i->'colors') = 'array' THEN _i->'colors' ELSE '[]'::jsonb END) WITH ORDINALITY t(x, o)
         WHERE btrim(t.x) <> '' ORDER BY t.o LIMIT 60) q),
    'options', (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'key', left(btrim(q.e->>'key'), 200), 'size', NULLIF(left(btrim(q.e->>'size'), 60), ''), 'color', NULLIF(left(btrim(q.e->>'color'), 60), ''),
          'price', CASE WHEN jsonb_typeof(q.e->'price') = 'number' AND (q.e->>'price')::numeric > 0 THEN q.e->'price' END))
          || jsonb_build_object('available', CASE WHEN jsonb_typeof(q.e->'available') = 'boolean' THEN q.e->'available' ELSE 'null'::jsonb END) ORDER BY q.o) FROM (
        SELECT t.e, t.o FROM jsonb_array_elements(CASE WHEN jsonb_typeof(_i->'options') = 'array' THEN _i->'options' ELSE '[]'::jsonb END) WITH ORDINALITY t(e, o)
         WHERE jsonb_typeof(t.e) = 'object' AND btrim(COALESCE(t.e->>'key', '')) <> '' ORDER BY t.o LIMIT 300) q),
    'price_seen', CASE WHEN jsonb_typeof(_i->'price_seen') = 'number' AND (_i->>'price_seen')::numeric > 0 AND (_i->>'price_seen')::numeric <= 100000000 THEN _i->'price_seen' END,
    'currency_seen', CASE WHEN jsonb_typeof(_i->'price_seen') = 'number' AND (_i->>'currency_seen') ~ '^[A-Z]{3}$' THEN _i->>'currency_seen' END,
    'availability_seen', CASE WHEN jsonb_typeof(_i->'availability_seen') = 'boolean' THEN _i->'availability_seen' END,
    'missing', (SELECT jsonb_agg(q.x ORDER BY q.o) FROM (
        SELECT left(t.x, 40) AS x, t.o FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(_i->'missing') = 'array' THEN _i->'missing' ELSE '[]'::jsonb END) WITH ORDINALITY t(x, o)
         WHERE t.x ~ '^[a-z_]{1,40}$' ORDER BY t.o LIMIT 12) q)))
$$;

-- ============ price calculation: explicit cost source ============
CREATE OR REPLACE FUNCTION public.supplier_monitor_calculate(_product_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE p record; pr public.supplier_product_pricing; l record; fx record;
  _fx jsonb := '[]'::jsonb; _prot numeric; _sup numeric; _ship numeric; _other numeric;
  _ship_amt numeric; _ship_cur text; _ship_src text; _total numeric; _price numeric; _profit numeric; _scale integer; _own integer; _n integer;
BEGIN
  SELECT id, price, currency, platform_free_shipping, shipping_mode INTO p FROM public.products WHERE id = _product_id;
  IF NOT FOUND OR NOT public.supplier_owned_product(_product_id) THEN RETURN jsonb_build_object('ok', false, 'error', 'ownership_not_verified'); END IF;
  SELECT * INTO pr FROM public.supplier_product_pricing WHERE product_id = _product_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'pricing_not_configured'); END IF;
  IF p.currency NOT IN ('USD','SYP') THEN RETURN jsonb_build_object('ok', false, 'error', 'selling_currency_unsupported'); END IF;
  -- cost source: with several priced links nothing is chosen until the owner says which (one link, highest or lowest)
  SELECT count(*) INTO _n FROM public.supplier_product_links sl
   WHERE sl.product_id = _product_id AND sl.monitoring_status <> 'disabled' AND sl.supplier_price IS NOT NULL;
  IF _n = 0 THEN RETURN jsonb_build_object('ok', false, 'error', 'supplier_price_not_verified'); END IF;
  IF pr.cost_basis = 'link' THEN
    SELECT sl.id, sl.supplier_price, sl.supplier_currency, sl.supplier_id, sl.label, s.shipping_rule_amount, s.shipping_rule_currency, s.name
      INTO l FROM public.supplier_product_links sl JOIN public.suppliers s ON s.id = sl.supplier_id
     WHERE sl.id = pr.cost_link_id AND sl.product_id = _product_id AND sl.monitoring_status <> 'disabled' AND sl.supplier_price IS NOT NULL;
    IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'error', 'cost_link_unavailable'); END IF;
  ELSIF _n > 1 AND pr.cost_basis = 'unset' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cost_source_not_chosen', 'priced_links', _n);
  ELSE
    IF _n > 1 AND (SELECT count(DISTINCT sl.supplier_currency) FROM public.supplier_product_links sl
         WHERE sl.product_id = _product_id AND sl.monitoring_status <> 'disabled' AND sl.supplier_price IS NOT NULL) > 1 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'mixed_supplier_currencies');
    END IF;
    SELECT sl.id, sl.supplier_price, sl.supplier_currency, sl.supplier_id, sl.label, s.shipping_rule_amount, s.shipping_rule_currency, s.name
      INTO l FROM public.supplier_product_links sl JOIN public.suppliers s ON s.id = sl.supplier_id
     WHERE sl.product_id = _product_id AND sl.monitoring_status <> 'disabled' AND sl.supplier_price IS NOT NULL
     ORDER BY CASE WHEN pr.cost_basis = 'lowest' THEN sl.supplier_price ELSE -sl.supplier_price END, sl.created_at, sl.id LIMIT 1;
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
    'cost_basis', CASE WHEN _n = 1 AND pr.cost_basis = 'unset' THEN 'only_link' ELSE pr.cost_basis END, 'cost_link_id', l.id, 'cost_supplier', l.name, 'cost_label', l.label, 'priced_links', _n,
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

-- ============ checks: remember where each check came from ============
CREATE OR REPLACE FUNCTION public.supplier_monitor_apply_observation(_link_id uuid, _obs jsonb, _origin text, _source text) RETURNS jsonb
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
  _automatic := public.supplier_link_automatic(s.integration_method, s.adapter, l.feed_url, s.page_read_enabled);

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
         last_checked_at = now(), last_success_at = now(), consecutive_failures = 0, last_error = NULL, last_check_source = _source,
         price_confirmed_at = CASE WHEN COALESCE((_obs->>'price_confirmed')::boolean, true) THEN now() ELSE price_confirmed_at END,
         next_check_at = now() + CASE WHEN _automatic THEN make_interval(mins => GREATEST(s.min_interval_minutes, st.tick_minutes))
                                      ELSE make_interval(hours => st.manual_review_hours) END,
         needs_review = _missing > 0,
         review_reason = CASE WHEN _missing > 0 THEN 'option_not_reported' END
   WHERE id = _link_id;
  PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'check', _origin, _source, NULL,
    jsonb_build_object('price', _price, 'currency', _obs->>'currency', 'available', _avail, 'options_disabled', _disabled,
      'options_enabled', _enabled, 'options_observed', _observed, 'options_not_reported', _missing,
      'price_confirmed', COALESCE((_obs->>'price_confirmed')::boolean, true)), 'applied');

  IF EXISTS (SELECT 1 FROM public.supplier_product_pricing WHERE product_id = l.product_id) THEN
    _calc := public.supplier_monitor_reprice(l.product_id, _origin, _source);
  END IF;
  -- monitoring is never allowed to move a product between draft, published or disabled
  IF public.supplier_publication_state(l.product_id) IS DISTINCT FROM _pub THEN RAISE EXCEPTION 'PUBLICATION_STATUS_CHANGED'; END IF;
  RETURN jsonb_build_object('ok', true, 'applied', st.apply_changes, 'options_disabled', _disabled, 'options_enabled', _enabled,
    'options_observed', _observed, 'options_skipped_manual', _skipped, 'options_not_reported', _missing, 'calculation', _calc);
END $$;

CREATE OR REPLACE FUNCTION public.supplier_monitor_tick() RETURNS jsonb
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
     WHERE l.monitoring_status = 'active' AND s.status = 'active' AND public.supplier_link_automatic(s.integration_method, s.adapter, l.feed_url, s.page_read_enabled)
       AND (l.next_check_at IS NULL OR l.next_check_at <= now())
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
     WHERE s.id = l.supplier_id AND l.monitoring_status = 'active' AND NOT public.supplier_link_automatic(s.integration_method, s.adapter, l.feed_url, s.page_read_enabled)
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

CREATE OR REPLACE FUNCTION public.supplier_monitor_claim_jobs(_limit integer DEFAULT 20) RETURNS jsonb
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
           'adapter', s.adapter, 'allowed_hosts', s.allowed_hosts, 'supplier', s.code,
           'supplier_url', l.supplier_url, 'page_read', s.page_read_enabled)), '[]'::jsonb)
    INTO _out FROM upd u JOIN public.supplier_product_links l ON l.id = u.link_id JOIN public.suppliers s ON s.id = l.supplier_id;
  RETURN _out;
END $$;

CREATE OR REPLACE FUNCTION public.supplier_monitor_queue_check(_link_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.supplier_product_links; s public.suppliers; _new integer;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  SELECT * INTO l FROM public.supplier_product_links WHERE id = _link_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'LINK_NOT_FOUND'; END IF;
  IF NOT public.supplier_owned_product(l.product_id) THEN RAISE EXCEPTION 'OWNERSHIP_NOT_VERIFIED'; END IF;
  SELECT * INTO s FROM public.suppliers WHERE id = l.supplier_id;
  IF NOT public.supplier_link_automatic(s.integration_method, s.adapter, l.feed_url, s.page_read_enabled) THEN RAISE EXCEPTION 'MANUAL_MONITORING_ONLY'; END IF;
  IF NOT (SELECT master_enabled FROM public.supplier_monitor_settings WHERE id = 1) THEN RAISE EXCEPTION 'MONITOR_IS_OFF'; END IF;
  WITH ins AS (
    INSERT INTO public.supplier_check_jobs (link_id, trigger)
    VALUES (_link_id, CASE WHEN l.consecutive_failures > 0 THEN 'retry' ELSE 'manual' END)
    ON CONFLICT (link_id) WHERE status IN ('queued','running') DO NOTHING RETURNING 1
  ) SELECT count(*) INTO _new FROM ins;
  PERFORM public.supplier_monitor_kick_worker();
  RETURN jsonb_build_object('ok', true, 'queued', _new > 0, 'already_waiting', _new = 0);
END $$;

CREATE OR REPLACE FUNCTION public.supplier_monitor_list_links(_search text DEFAULT NULL, _filter text DEFAULT 'all', _limit integer DEFAULT 25, _offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE _rows jsonb; _total integer;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  WITH base AS (
    SELECT l.*, p.name AS product_name, p.price AS selling_price, p.currency AS selling_currency, p.platform_free_shipping, p.shipping_mode AS customer_shipping_mode,
           public.supplier_publication_state(p.id) AS publication, public.supplier_owned_product(p.id) AS owned,
           s.name AS supplier_name, s.integration_method, public.supplier_link_automatic(s.integration_method, s.adapter, l.feed_url, s.page_read_enabled) AS automatic, s.page_read_enabled, s.default_currency,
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

CREATE OR REPLACE FUNCTION public.supplier_monitor_product_detail(_product_id uuid) RETURNS jsonb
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
        'automatic', public.supplier_link_automatic(s.integration_method, s.adapter, l.feed_url, s.page_read_enabled), 'page_read_enabled', s.page_read_enabled, 'allowed_hosts', s.allowed_hosts) ORDER BY l.created_at), '[]'::jsonb)
        FROM public.supplier_product_links l JOIN public.suppliers s ON s.id = l.supplier_id WHERE l.product_id = _product_id),
    'variants', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', v.id, 'attributes', v.attributes, 'is_active', v.is_active, 'stock', v.stock_quantity,
        'link_id', vl.link_id, 'key', vl.supplier_option_key, 'supplier_available', vl.supplier_available,
        'disabled_by_monitor', vl.disabled_by_monitor, 'pending_apply', vl.pending_apply) ORDER BY v.sort_order, v.id), '[]'::jsonb)
        FROM public.product_variants v LEFT JOIN public.supplier_variant_links vl ON vl.variant_id = v.id WHERE v.product_id = _product_id),
    'events', (SELECT COALESCE(jsonb_agg(to_jsonb(e) - 'snapshot' || jsonb_build_object('undone',
        EXISTS (SELECT 1 FROM public.supplier_monitor_events x WHERE x.reverts_event_id = e.id)) ORDER BY e.id DESC), '[]'::jsonb)
        FROM (SELECT * FROM public.supplier_monitor_events WHERE product_id = _product_id ORDER BY id DESC LIMIT 100) e));
END $$;

CREATE OR REPLACE FUNCTION public.supplier_monitor_overview() RETURNS jsonb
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
        'automatic', count(*) FILTER (WHERE public.supplier_link_automatic(s.integration_method, s.adapter, l.feed_url, s.page_read_enabled)),
        'manual', count(*) FILTER (WHERE NOT public.supplier_link_automatic(s.integration_method, s.adapter, l.feed_url, s.page_read_enabled)),
        'read_from_page', count(*) FILTER (WHERE l.supplier_info_source = 'page_read'), 'entered_by_hand', count(*) FILTER (WHERE l.supplier_info_source = 'owner_entry'),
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


-- ============ link management ============
-- Edit or replace a supplier link without touching the SiloShop product. A new address (or supplier)
-- starts unconfirmed: the old price, availability and supplier information are cleared, not carried over.
CREATE FUNCTION public.supplier_monitor_update_link(_link_id uuid, _supplier_id uuid DEFAULT NULL, _url text DEFAULT NULL, _feed_url text DEFAULT NULL, _label text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.supplier_product_links; s public.suppliers; _new_url text; _new_feed text; _replaced boolean;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  SELECT * INTO l FROM public.supplier_product_links WHERE id = _link_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LINK_NOT_FOUND'; END IF;
  IF NOT public.supplier_owned_product(l.product_id) THEN RAISE EXCEPTION 'OWNERSHIP_NOT_VERIFIED'; END IF;
  SELECT * INTO s FROM public.suppliers WHERE id = COALESCE(_supplier_id, l.supplier_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLIER_NOT_FOUND'; END IF;
  _new_url := btrim(COALESCE(_url, l.supplier_url));
  IF length(_new_url) > 2000 OR NOT public.supplier_url_host_allowed(_new_url, s.allowed_hosts) THEN RAISE EXCEPTION 'URL_NOT_FROM_SUPPLIER'; END IF;
  _new_feed := CASE WHEN _feed_url IS NULL THEN l.feed_url ELSE NULLIF(btrim(_feed_url), '') END;
  IF s.id <> l.supplier_id AND _feed_url IS NULL THEN _new_feed := NULL; END IF;
  IF _new_feed IS NOT NULL THEN
    IF s.integration_method = 'manual' OR s.adapter IS NULL OR s.adapter = 'page_data' THEN RAISE EXCEPTION 'SUPPLIER_HAS_NO_AUTOMATIC_SOURCE'; END IF;
    IF COALESCE(array_length(s.allowed_hosts, 1), 0) = 0 OR NOT public.supplier_url_host_allowed(_new_feed, s.allowed_hosts) THEN
      RAISE EXCEPTION 'FEED_URL_NOT_FROM_SUPPLIER';
    END IF;
  END IF;
  _replaced := _new_url <> l.supplier_url OR s.id <> l.supplier_id;
  UPDATE public.supplier_product_links SET
    supplier_id = s.id, supplier_url = _new_url, feed_url = _new_feed,
    label = CASE WHEN _label IS NULL THEN label ELSE NULLIF(btrim(_label), '') END,
    supplier_price = CASE WHEN _replaced THEN NULL ELSE supplier_price END,
    supplier_currency = CASE WHEN _replaced THEN NULL ELSE supplier_currency END,
    supplier_available = CASE WHEN _replaced THEN NULL ELSE supplier_available END,
    last_success_at = CASE WHEN _replaced THEN NULL ELSE last_success_at END,
    last_checked_at = CASE WHEN _replaced THEN NULL ELSE last_checked_at END,
    last_check_source = CASE WHEN _replaced THEN NULL ELSE last_check_source END,
    price_confirmed_at = CASE WHEN _replaced THEN NULL ELSE price_confirmed_at END,
    supplier_info = CASE WHEN _replaced THEN NULL ELSE supplier_info END,
    supplier_info_source = CASE WHEN _replaced THEN NULL ELSE supplier_info_source END,
    supplier_info_at = CASE WHEN _replaced THEN NULL ELSE supplier_info_at END,
    last_read_at = CASE WHEN _replaced THEN NULL ELSE last_read_at END,
    last_read_result = CASE WHEN _replaced THEN NULL ELSE last_read_result END,
    consecutive_failures = CASE WHEN _replaced THEN 0 ELSE consecutive_failures END,
    last_error = CASE WHEN _replaced THEN NULL ELSE last_error END,
    needs_review = CASE WHEN _replaced THEN false ELSE needs_review END,
    review_reason = CASE WHEN _replaced THEN NULL ELSE review_reason END,
    next_check_at = CASE WHEN _replaced THEN now() ELSE next_check_at END
  WHERE id = _link_id;
  IF _replaced THEN
    -- what the old address said about each option is no longer known; options the monitor switched off stay marked as its own
    UPDATE public.supplier_variant_links SET supplier_available = NULL, pending_apply = false WHERE link_id = _link_id;
  END IF;
  PERFORM public.supplier_monitor_log(_link_id, l.product_id, s.id, NULL, CASE WHEN _replaced THEN 'link_replaced' ELSE 'link_updated' END, 'manual', 'owner',
    jsonb_build_object('url', l.supplier_url, 'supplier_id', l.supplier_id, 'label', l.label, 'price', l.supplier_price, 'currency', l.supplier_currency, 'available', l.supplier_available),
    jsonb_build_object('url', _new_url, 'supplier_id', s.id, 'label', CASE WHEN _label IS NULL THEN l.label ELSE NULLIF(btrim(_label), '') END), 'applied');
  IF _replaced AND EXISTS (SELECT 1 FROM public.supplier_product_pricing WHERE product_id = l.product_id) THEN
    PERFORM public.supplier_monitor_reprice(l.product_id, 'manual', 'owner');
  END IF;
  RETURN jsonb_build_object('ok', true, 'replaced', _replaced);
END $$;

-- Supplier information typed by the owner (name, description, image addresses, sizes, colors). Kept apart from
-- information read from the supplier page: the source is always saved with it.
CREATE FUNCTION public.supplier_monitor_save_link_info(_link_id uuid, _info jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.supplier_product_links; _clean jsonb;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  SELECT * INTO l FROM public.supplier_product_links WHERE id = _link_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LINK_NOT_FOUND'; END IF;
  IF NOT public.supplier_owned_product(l.product_id) THEN RAISE EXCEPTION 'OWNERSHIP_NOT_VERIFIED'; END IF;
  IF _info IS NULL OR jsonb_typeof(_info) <> 'object' THEN RAISE EXCEPTION 'INVALID_INFO'; END IF;
  _clean := public.supplier_clean_info(_info - 'price_seen' - 'currency_seen' - 'availability_seen' - 'missing' - 'final_url');
  IF _clean = '{}'::jsonb THEN RAISE EXCEPTION 'INVALID_INFO'; END IF;
  UPDATE public.supplier_product_links SET supplier_info = _clean, supplier_info_source = 'owner_entry', supplier_info_at = now() WHERE id = _link_id;
  PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'supplier_info', 'manual', 'owner_entry',
    jsonb_build_object('source', l.supplier_info_source, 'name', l.supplier_info->>'name'),
    jsonb_build_object('source', 'owner_entry', 'name', _clean->>'name', 'sizes', jsonb_array_length(COALESCE(_clean->'sizes', '[]'::jsonb)),
      'colors', jsonb_array_length(COALESCE(_clean->'colors', '[]'::jsonb)), 'images', jsonb_array_length(COALESCE(_clean->'images', '[]'::jsonb))), 'applied');
  RETURN jsonb_build_object('ok', true);
END $$;

-- The owner says which supplier link the cost comes from (or highest / lowest). 'unset' = decide later.
CREATE FUNCTION public.supplier_monitor_set_cost_source(_product_id uuid, _basis text, _link_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE o public.supplier_product_pricing;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  IF NOT public.supplier_owned_product(_product_id) THEN RAISE EXCEPTION 'OWNERSHIP_NOT_VERIFIED'; END IF;
  IF _basis NOT IN ('unset','link','highest','lowest') THEN RAISE EXCEPTION 'INVALID_COST_SOURCE'; END IF;
  IF _basis = 'link' AND NOT EXISTS (SELECT 1 FROM public.supplier_product_links WHERE id = _link_id AND product_id = _product_id) THEN
    RAISE EXCEPTION 'COST_LINK_NOT_IN_PRODUCT';
  END IF;
  INSERT INTO public.supplier_product_pricing (product_id) VALUES (_product_id) ON CONFLICT DO NOTHING;
  SELECT * INTO o FROM public.supplier_product_pricing WHERE product_id = _product_id FOR UPDATE;
  UPDATE public.supplier_product_pricing
     SET cost_basis = _basis, cost_link_id = CASE WHEN _basis = 'link' THEN _link_id END, updated_at = now()
   WHERE product_id = _product_id;
  PERFORM public.supplier_monitor_log(CASE WHEN _basis = 'link' THEN _link_id END, _product_id, NULL, NULL, 'cost_source', 'manual', 'owner',
    jsonb_build_object('basis', o.cost_basis, 'link_id', o.cost_link_id), jsonb_build_object('basis', _basis, 'link_id', CASE WHEN _basis = 'link' THEN _link_id END), 'applied');
  RETURN public.supplier_monitor_reprice(_product_id, 'manual', 'owner');
END $$;

-- Owner switch: may this supplier's public product page be read when the owner asks for it?
CREATE FUNCTION public.supplier_monitor_set_page_read(_supplier_id uuid, _enabled boolean, _basis text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s public.suppliers;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  SELECT * INTO s FROM public.suppliers WHERE id = _supplier_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SUPPLIER_NOT_FOUND'; END IF;
  IF _enabled AND COALESCE(array_length(s.allowed_hosts, 1), 0) = 0 THEN RAISE EXCEPTION 'PAGE_READ_NEEDS_HOSTS'; END IF;
  UPDATE public.suppliers
     SET page_read_enabled = _enabled, page_read_basis = COALESCE(NULLIF(btrim(_basis), ''), page_read_basis),
         adapter = CASE WHEN NOT _enabled AND adapter = 'page_data' THEN NULL ELSE adapter END,
         integration_method = CASE WHEN NOT _enabled AND adapter = 'page_data' THEN 'manual' ELSE integration_method END, updated_at = now()
   WHERE id = _supplier_id;
  PERFORM public.supplier_monitor_log(NULL, NULL, _supplier_id, NULL, 'supplier_saved', 'manual', 'owner',
    jsonb_build_object('page_read_enabled', s.page_read_enabled), jsonb_build_object('page_read_enabled', _enabled), 'applied');
END $$;

-- ============ reading the supplier page ============
-- Called only by the background function after it really read the page (or really failed to).
-- _problem set = nothing usable came back: nothing changes, and it is never treated as "unavailable".
CREATE FUNCTION public.supplier_monitor_record_page_read(_link_id uuid, _info jsonb, _problem text, _origin text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.supplier_product_links; s public.suppliers; _clean jsonb; _obs jsonb; _why text; _confirmed boolean; _price numeric; _variants jsonb; r jsonb;
BEGIN
  IF _origin NOT IN ('manual','automatic') THEN RAISE EXCEPTION 'INVALID_ORIGIN'; END IF;
  SELECT * INTO l FROM public.supplier_product_links WHERE id = _link_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LINK_NOT_FOUND'; END IF;
  SELECT * INTO s FROM public.suppliers WHERE id = l.supplier_id;
  IF NOT public.supplier_owned_product(l.product_id) THEN
    PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'page_read', _origin, 'page_read', NULL, NULL, 'refused', 'ownership_not_verified');
    RETURN jsonb_build_object('ok', false, 'error', 'ownership_not_verified');
  END IF;
  IF NOT s.page_read_enabled THEN
    PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'page_read', _origin, 'page_read', NULL, NULL, 'refused', 'page_read_not_enabled');
    RETURN jsonb_build_object('ok', false, 'error', 'page_read_not_enabled');
  END IF;

  IF _problem IS NOT NULL OR _info IS NULL OR jsonb_typeof(_info) <> 'object' THEN
    _why := left(COALESCE(_problem, 'incomplete_data'), 200);
    UPDATE public.supplier_product_links SET last_read_at = now(), last_read_result = _why WHERE id = _link_id;
    IF _origin = 'automatic' THEN RETURN public.supplier_monitor_record_failure(_link_id, _why, 'automatic', 'page_read'); END IF;
    PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'page_read', 'manual', 'page_read', NULL, NULL, 'error', _why);
    RETURN jsonb_build_object('ok', false, 'error', _why, 'info_saved', false);
  END IF;

  _clean := public.supplier_clean_info(_info);
  IF _clean->>'name' IS NULL THEN
    UPDATE public.supplier_product_links SET last_read_at = now(), last_read_result = 'no_product_data' WHERE id = _link_id;
    IF _origin = 'automatic' THEN RETURN public.supplier_monitor_record_failure(_link_id, 'no_product_data', 'automatic', 'page_read'); END IF;
    PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'page_read', 'manual', 'page_read', NULL, NULL, 'error', 'no_product_data');
    RETURN jsonb_build_object('ok', false, 'error', 'no_product_data', 'info_saved', false);
  END IF;

  -- can this read also serve as a check? only with a clear availability and a usable price
  _confirmed := (_clean->>'price_seen') IS NOT NULL AND (_clean->>'currency_seen') = s.default_currency;
  IF (_clean->>'availability_seen') IS NULL THEN _why := 'availability_missing';
  ELSIF _confirmed THEN _price := (_clean->>'price_seen')::numeric;
  ELSIF l.supplier_price IS NOT NULL AND l.supplier_currency = s.default_currency THEN _price := l.supplier_price; -- price stays as last confirmed
  ELSE _why := CASE WHEN (_clean->>'price_seen') IS NULL THEN 'price_missing' ELSE 'currency_mismatch' END;
  END IF;

  UPDATE public.supplier_product_links
     SET supplier_info = _clean, supplier_info_source = 'page_read', supplier_info_at = now(), last_read_at = now(),
         last_read_result = COALESCE(_why, CASE WHEN _confirmed THEN 'ok' ELSE 'ok_price_not_confirmed' END)
   WHERE id = _link_id;
  PERFORM public.supplier_monitor_log(_link_id, l.product_id, l.supplier_id, NULL, 'page_read', _origin, 'page_read',
    jsonb_build_object('source', l.supplier_info_source),
    jsonb_build_object('name', _clean->>'name', 'price_seen', _clean->'price_seen', 'currency_seen', _clean->>'currency_seen',
      'availability_seen', _clean->'availability_seen', 'options', jsonb_array_length(COALESCE(_clean->'options', '[]'::jsonb)),
      'price_confirmed', _confirmed, 'missing', _clean->'missing'), 'applied', _why);

  IF _why IS NOT NULL THEN
    -- information saved, but no check recorded: the owner completes it by hand (automatic links count it as a failed check)
    IF _origin = 'automatic' THEN
      r := public.supplier_monitor_record_failure(_link_id, _why, 'automatic', 'page_read');
      RETURN r || jsonb_build_object('info_saved', true, 'check_recorded', false);
    END IF;
    RETURN jsonb_build_object('ok', true, 'info_saved', true, 'check_recorded', false, 'reason', _why, 'info', _clean);
  END IF;

  SELECT jsonb_agg(jsonb_build_object('key', e->>'key', 'available', e->'available')) INTO _variants
    FROM jsonb_array_elements(COALESCE(_clean->'options', '[]'::jsonb)) e WHERE jsonb_typeof(e->'available') = 'boolean';
  _obs := jsonb_build_object('price', _price, 'currency', s.default_currency, 'available', _clean->'availability_seen', 'price_confirmed', _confirmed)
          || CASE WHEN _variants IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('variants', _variants) END;
  r := public.supplier_monitor_apply_observation(_link_id, _obs, _origin, 'page_read');
  RETURN r || jsonb_build_object('info_saved', true, 'check_recorded', COALESCE((r->>'ok')::boolean, false), 'price_confirmed', _confirmed, 'info', _clean);
END $$;

-- Background job for a link whose supplier allows automatic page reading. Idempotent like supplier_monitor_finish_job.
CREATE FUNCTION public.supplier_monitor_finish_page_job(_job_id bigint, _info jsonb, _problem text, _duration_ms integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE j public.supplier_check_jobs; _res jsonb;
BEGIN
  SELECT * INTO j FROM public.supplier_check_jobs WHERE id = _job_id FOR UPDATE;
  IF NOT FOUND OR j.status <> 'running' THEN RETURN jsonb_build_object('ok', false, 'error', 'job_not_running'); END IF;
  _res := public.supplier_monitor_record_page_read(j.link_id, _info, _problem, 'automatic');
  UPDATE public.supplier_check_jobs
     SET status = CASE WHEN (_res->>'ok')::boolean THEN 'done' ELSE 'failed' END, finished_at = now(),
         duration_ms = _duration_ms, error = _res->>'error'
   WHERE id = _job_id;
  RETURN _res;
END $$;

-- What the background function needs before reading one link's page for the owner.
CREATE FUNCTION public.supplier_monitor_page_target(_link_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('url', l.supplier_url, 'allowed_hosts', s.allowed_hosts, 'page_read', s.page_read_enabled,
           'owned', public.supplier_owned_product(l.product_id), 'supplier', s.name, 'currency', s.default_currency)
    FROM public.supplier_product_links l JOIN public.suppliers s ON s.id = l.supplier_id WHERE l.id = _link_id
$$;

-- ============ who may call what ============
REVOKE ALL ON FUNCTION
  public.supplier_link_automatic(text, text, text, boolean),
  public.supplier_clean_info(jsonb),
  public.supplier_monitor_record_page_read(uuid, jsonb, text, text),
  public.supplier_monitor_finish_page_job(bigint, jsonb, text, integer),
  public.supplier_monitor_page_target(uuid)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.supplier_monitor_record_page_read(uuid, jsonb, text, text),
  public.supplier_monitor_finish_page_job(bigint, jsonb, text, integer),
  public.supplier_monitor_page_target(uuid)
TO service_role;

REVOKE ALL ON FUNCTION
  public.supplier_monitor_update_link(uuid, uuid, text, text, text),
  public.supplier_monitor_save_link_info(uuid, jsonb),
  public.supplier_monitor_set_cost_source(uuid, text, uuid),
  public.supplier_monitor_set_page_read(uuid, boolean, text)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.supplier_monitor_update_link(uuid, uuid, text, text, text),
  public.supplier_monitor_save_link_info(uuid, jsonb),
  public.supplier_monitor_set_cost_source(uuid, text, uuid),
  public.supplier_monitor_set_page_read(uuid, boolean, text)
TO authenticated, service_role;
