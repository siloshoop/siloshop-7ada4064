// Background worker of the SiloShop Smart Supplier Monitor.
// - "run": reads queued checks for suppliers that gave SiloShop an authorized
//   data file and hands every answer to the database, which alone decides what
//   changes. It never reads supplier web pages, logs in, or works around blocks.
// - "fx_tcmb": saves today's USD/TRY rate published by the Turkish central bank.
// Callers: the database scheduler (internal token) or the signed-in owner.
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { feedUrlAllowed, parseJsonFeed, parseTcmbUsdTry, responseProblem } from "./feed.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

interface Job { job_id: number; link_id: string; feed_url: string | null; adapter: string | null; allowed_hosts: string[]; supplier: string }

const MAX_BYTES = 1_000_000;

const readFeed = async (job: Job): Promise<{ observation?: unknown; error?: string }> => {
  if (job.adapter !== "json_feed") return { error: "no_reader_for_supplier" };
  if (!feedUrlAllowed(job.feed_url, job.allowed_hosts ?? [])) return { error: "feed_url_not_allowed" };
  let res: Response;
  try {
    res = await fetch(job.feed_url!, {
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
      headers: { Accept: "application/json", "User-Agent": "SiloShopSupplierMonitor/1.0 (+https://www.siloshop.net)" },
    });
  } catch (e) {
    return { error: (e as Error)?.name === "TimeoutError" ? "timeout" : "connection_failed" };
  }
  const problem = responseProblem(res.status, res.headers.get("content-type"));
  if (problem) {
    await res.body?.cancel().catch(() => {});
    return { error: problem };
  }
  const text = await res.text();
  if (text.length > MAX_BYTES) return { error: "response_too_large" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: "unexpected_content" };
  }
  const result = parseJsonFeed(parsed);
  return result.ok ? { observation: result.observation } : { error: result.error };
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  let action: unknown;
  try {
    action = (await req.json())?.action;
  } catch {
    return json({ error: "invalid_body" }, 400);
  }
  if (action !== "run" && action !== "fx_tcmb") return json({ error: "invalid_action" }, 400);

  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  // who is calling: the scheduler's token, or the owner's own session
  const token = req.headers.get("x-supplier-monitor-token");
  let allowed = false;
  if (token) {
    const { data: secret, error } = await admin.from("internal_service_tokens").select("token").eq("name", "supplier_monitor").maybeSingle();
    if (error || !secret?.token) {
      console.error("caller token unavailable", error);
      return json({ error: "not_configured" }, 503);
    }
    allowed = token === secret.token;
  } else {
    const authHeader = req.headers.get("Authorization") ?? "";
    if (authHeader.startsWith("Bearer ")) {
      const userClient = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
        global: { headers: { Authorization: authHeader } },
        auth: { persistSession: false },
      });
      const { data: userData } = await userClient.auth.getUser();
      if (userData?.user) {
        const { data: isOwner } = await userClient.rpc("has_role", { _user_id: userData.user.id, _role: "super_admin" });
        allowed = isOwner === true;
      }
    }
  }
  if (!allowed) return json({ error: "unauthorized" }, 401);

  if (action === "fx_tcmb") {
    let xml: string;
    try {
      const res = await fetch("https://www.tcmb.gov.tr/kurlar/today.xml", { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return json({ error: "source_unavailable", status: res.status }, 502);
      }
      xml = await res.text();
    } catch {
      return json({ error: "source_unavailable" }, 502);
    }
    const parsed = parseTcmbUsdTry(xml);
    if (!parsed) return json({ error: "source_unreadable" }, 502);
    const { data, error } = await admin.rpc("supplier_monitor_add_fx_rate", {
      _base: "USD", _quote: "TRY", _rate: parsed.rate, _source: "tcmb",
      _note: `TCMB ForexSelling ${parsed.date}`, _confirm: false, _as_of: new Date().toISOString(),
    });
    if (error) {
      console.error("saving central bank rate failed", error);
      return json({ error: error.message.includes("RATE_CHANGE_TOO_LARGE") ? "rate_change_too_large" : "save_failed" }, 409);
    }
    return json({ ok: true, rate: parsed.rate, date: parsed.date, result: data });
  }

  // action === "run"
  let processed = 0, succeeded = 0, failed = 0;
  const started = Date.now();
  while (Date.now() - started < 100_000) {
    const { data: jobs, error } = await admin.rpc("supplier_monitor_claim_jobs", { _limit: 10 });
    if (error) {
      console.error("claiming jobs failed", error);
      return json({ error: "claim_failed", processed }, 500);
    }
    const batch = (jobs ?? []) as Job[];
    if (batch.length === 0) break;
    await Promise.all(batch.map(async (job) => {
      const t0 = Date.now();
      const { observation, error: readError } = await readFeed(job);
      const { data: result, error: finishError } = await admin.rpc("supplier_monitor_finish_job", {
        _job_id: job.job_id, _obs: observation ?? null, _error: readError ?? null, _duration_ms: Date.now() - t0,
      });
      processed += 1;
      if (finishError) {
        // the job stays "running" and the scheduler closes it as failed; nothing about the product changed
        console.error("finishing job failed", job.job_id, finishError);
        failed += 1;
      } else if ((result as { ok?: boolean })?.ok) succeeded += 1;
      else failed += 1;
    }));
  }
  return json({ ok: true, processed, succeeded, failed });
});
