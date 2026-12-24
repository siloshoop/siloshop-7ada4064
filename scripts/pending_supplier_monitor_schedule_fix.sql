-- APPLIED 24 Dec 2026 with the owner's approval as drizzle/migrations/0097_fix_supplier_monitor_15_minute_schedule.sql. Kept as the reviewed source copy; do not apply again.
-- Problem: a check finishes a few seconds after the schedule fires, so its next time lands just after the next run and
-- every link was really checked every 30 minutes instead of every 15. Only the 'due' condition of the schedule changes.
CREATE OR REPLACE FUNCTION public.supplier_monitor_tick()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
       -- a check finishes a few seconds after the schedule fired, so its next time lands just after the next run;
       -- half a run of tolerance keeps the real rhythm at one check per run instead of every second run
       AND (l.next_check_at IS NULL OR l.next_check_at <= now() + make_interval(secs => st.tick_minutes * 30))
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
END $function$

;
