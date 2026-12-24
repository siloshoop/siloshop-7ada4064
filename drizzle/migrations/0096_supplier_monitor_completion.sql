-- Smart Supplier Monitor: completion. Additive only; the master switch and "apply changes" stay off.

-- ============ exchange rates kept current ============
ALTER TABLE public.supplier_monitor_settings
  ADD COLUMN fx_auto_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN fx_auto_last_attempt_at timestamptz,
  ADD COLUMN fx_auto_last_result text;

-- ============ Moda Selvim: watched automatically through its public product page ============
-- Its robots.txt (read again 2026-12-24) allows identified agents to read public product pages.
ALTER TABLE public.suppliers DROP CONSTRAINT suppliers_integration_method_check;
ALTER TABLE public.suppliers ADD CONSTRAINT suppliers_integration_method_check
  CHECK (integration_method IN ('manual','official_api','official_feed','authorized_third_party','supplier_data','public_page'));
ALTER TABLE public.suppliers ADD CONSTRAINT suppliers_public_page_uses_page_reader
  CHECK (integration_method <> 'public_page' OR adapter = 'page_data');
UPDATE public.suppliers
   SET integration_method = 'public_page', adapter = 'page_data', updated_at = now(),
       notes = 'مراقبة آلية لحالة التوفر من صفحة المنتج العامة (يسمح بها ملف robots.txt للموقع). الصفحة لا تنشر المقاسات ولا السعر بالليرة التركية، فيُدخلان يدوياً.'
 WHERE code = 'modaselvim' AND page_read_enabled;

CREATE OR REPLACE FUNCTION public.supplier_monitor_apply_observation(_link_id uuid, _obs jsonb, _origin text, _source text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l public.supplier_product_links; s public.suppliers; st public.supplier_monitor_settings;
  v record; _err text; _price numeric; _avail boolean; _pub jsonb; _name text; _automatic boolean;
  _seen boolean; _want boolean; _changed boolean; _pending boolean; _flag boolean; _missing integer := 0;
  _has_options boolean; _unconfirmed integer := 0; _disabled integer := 0; _enabled integer := 0; _observed integer := 0; _skipped integer := 0; _calc jsonb;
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
  -- a source that publishes no sizes/colours at all is a known limit, not something to review after every check
  _has_options := COALESCE(jsonb_typeof(_obs->'variants') = 'array' AND jsonb_array_length(_obs->'variants') > 0, false);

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
    ELSIF _seen IS NULL THEN
      _missing := _missing + 1;
      -- the product is back but this option was not confirmed: it stays off until the owner confirms it
      IF v.disabled_by_monitor AND NOT v.is_active THEN _unconfirmed := _unconfirmed + 1; END IF;
      CONTINUE;  -- not reported: unknown, change nothing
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
         needs_review = (_missing > 0 AND _has_options) OR _unconfirmed > 0,
         review_reason = CASE WHEN _unconfirmed > 0 THEN 'option_back_unconfirmed' WHEN _missing > 0 AND _has_options THEN 'option_not_reported' END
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
    'options_observed', _observed, 'options_skipped_manual', _skipped, 'options_back_unconfirmed', _unconfirmed, 'options_not_reported', _missing, 'calculation', _calc);
END $$;

CREATE OR REPLACE FUNCTION public.supplier_monitor_add_fx_rate(_base text, _quote text, _rate numeric, _source text, _note text, _confirm boolean, _as_of timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _old numeric; _old_at timestamptz; _id bigint; r record; _n integer := 0;
BEGIN
  IF _rate IS NULL OR _rate <= 0 THEN RAISE EXCEPTION 'INVALID_RATE'; END IF;
  SELECT f.rate, f.effective_at INTO _old, _old_at FROM public.supplier_fx_rates f WHERE f.base_currency = _base AND f.quote_currency = _quote ORDER BY f.effective_at DESC, f.id DESC LIMIT 1;
  IF _old IS NOT NULL AND (_rate >= _old * 2 OR _rate <= _old / 2) AND NOT COALESCE(_confirm, false) THEN RAISE EXCEPTION 'RATE_CHANGE_TOO_LARGE'; END IF;
  -- an unchanged published rate is saved again once a day, so the saved rate shows it is still current
  IF _old IS NOT DISTINCT FROM _rate AND _source <> 'manual' AND _old_at > now() - interval '20 hours' THEN RETURN jsonb_build_object('ok', true, 'changed', false); END IF;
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

CREATE FUNCTION public.supplier_monitor_kick_worker_action(_action text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  IF _action NOT IN ('run','fx_tcmb') THEN RAISE EXCEPTION 'INVALID_ACTION'; END IF;
  IF to_regnamespace('net') IS NULL THEN RETURN; END IF;
  BEGIN
    EXECUTE $q$ SELECT net.http_post(
      url := 'https://cflrdbkvpzzilazdufmh.supabase.co/functions/v1/supplier-monitor-worker',
      body := $1,
      headers := jsonb_build_object('Content-Type', 'application/json',
        'apikey', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNmbHJkYmt2cHp6aWxhemR1Zm1oIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjM3NzI4NDIsImV4cCI6MjA3OTM0ODg0Mn0.ZotegN0wKuu39LZ32T-wVusfbIp5i4Mui3lPoC53gCY',
        'x-supplier-monitor-token', (SELECT token FROM public.internal_service_tokens WHERE name = 'supplier_monitor')),
      timeout_milliseconds := 10000) $q$ USING jsonb_build_object('action', _action);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'supplier_monitor_kick_worker failed: %', SQLERRM;
  END;
END $$;

CREATE OR REPLACE FUNCTION public.supplier_monitor_tick() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE st public.supplier_monitor_settings; j record; _stuck integer := 0; _queued integer := 0; _manual integer := 0; _backlog integer; _res jsonb; r record; _fx boolean := false;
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
       -- a page that does not publish the cost currency can only be watched once the owner typed the price
       AND (s.adapter IS DISTINCT FROM 'page_data' OR l.supplier_price IS NOT NULL)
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
     WHERE s.id = l.supplier_id AND l.monitoring_status = 'active' AND (NOT public.supplier_link_automatic(s.integration_method, s.adapter, l.feed_url, s.page_read_enabled) OR (s.adapter = 'page_data' AND l.supplier_price IS NULL))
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

  -- exchange rates: ask the Turkish central bank for today's USD/TRY at most every 6 hours
  IF st.fx_auto_enabled AND (st.fx_auto_last_attempt_at IS NULL OR st.fx_auto_last_attempt_at < now() - interval '6 hours') THEN
    UPDATE public.supplier_monitor_settings SET fx_auto_last_attempt_at = now() WHERE id = 1;
    PERFORM public.supplier_monitor_kick_worker_action('fx_tcmb');
    _fx := true;
  END IF;
  -- a saved rate that became too old is never used; tell the owner once a day
  FOR r IN SELECT DISTINCT ON (f.base_currency, f.quote_currency) f.base_currency b, f.quote_currency q, f.effective_at
             FROM public.supplier_fx_rates f ORDER BY f.base_currency, f.quote_currency, f.effective_at DESC, f.id DESC LOOP
    IF r.effective_at < now() - make_interval(days => st.fx_max_age_days) THEN
      PERFORM public.supplier_monitor_alert('fx_stale:' || r.b || r.q, NULL, 'سعر صرف قديم',
        'سعر ' || r.b || '/' || r.q || ' أقدم من ' || st.fx_max_age_days || ' أيام، فتوقف حساب الأسعار التي تعتمد عليه حتى تحديثه.');
    END IF;
  END LOOP;

  _res := jsonb_build_object('fx_refresh', _fx, 'ran', true, 'queued', _queued, 'recovered', _stuck, 'manual_due', _manual, 'delayed', _backlog);
  UPDATE public.supplier_monitor_settings SET last_tick_at = now(), last_tick_result = _res WHERE id = 1;
  RETURN _res;
END $$;

CREATE FUNCTION public.supplier_monitor_set_fx_auto(_enabled boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _old boolean;
BEGIN
  PERFORM public.supplier_monitor_require_owner();
  IF _enabled IS NULL THEN RAISE EXCEPTION 'INVALID_VALUE'; END IF;
  SELECT fx_auto_enabled INTO _old FROM public.supplier_monitor_settings WHERE id = 1 FOR UPDATE;
  UPDATE public.supplier_monitor_settings SET fx_auto_enabled = _enabled, updated_at = now(), updated_by = auth.uid() WHERE id = 1;
  PERFORM public.supplier_monitor_log(NULL, NULL, NULL, NULL, 'settings', 'manual', 'owner',
    jsonb_build_object('fx_auto_enabled', _old), jsonb_build_object('fx_auto_enabled', _enabled), 'applied');
END $$;

-- What the last request to the central bank answered (written by the background function).
CREATE FUNCTION public.supplier_monitor_fx_auto_result(_result text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.supplier_monitor_settings SET fx_auto_last_attempt_at = now(), fx_auto_last_result = left(_result, 200) WHERE id = 1
$$;

REVOKE ALL ON FUNCTION public.supplier_monitor_kick_worker_action(text), public.supplier_monitor_fx_auto_result(text),
  public.supplier_monitor_set_fx_auto(boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.supplier_monitor_fx_auto_result(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.supplier_monitor_set_fx_auto(boolean) TO authenticated;
