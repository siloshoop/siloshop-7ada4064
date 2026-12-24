// Background worker of the SiloShop Smart Supplier Monitor.
// - "run": reads queued checks for suppliers that gave SiloShop an authorized
//   data file and hands every answer to the database, which alone decides what
//   changes. It never reads supplier web pages, logs in, or works around blocks.
//   For a supplier the owner marked as allowing it, the product page itself is read (reader.ts):
//   robots.txt is obeyed, the request says who it is, and a block is reported, never worked around.
// - "fx_tcmb": saves today's USD/TRY rate published by the Turkish central bank.
// - "preview_url": reads one supplier product address for the owner and saves nothing.
// - "read_link": reads the address of one saved link for the owner; the database decides what is kept.
// Callers: the database scheduler (internal token, "run" and "fx_tcmb" only) or the signed-in owner.
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@3";
import { feedUrlAllowed, parseJsonFeed, parseTcmbUsdTry, responseProblem } from "./feed.ts";
import { readProductPage } from "./reader.ts";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("run") }),
  z.object({ action: z.literal("fx_tcmb") }),
  z.object({ action: z.literal("preview_url"), supplier_id: z.string().uuid(), url: z.string().trim().min(1).max(2000) }),
  z.object({ action: z.literal("read_link"), link_id: z.string().uuid() }),
]);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

interface Job {
  job_id: number; link_id: string; feed_url: string | null; adapter: string | null; allowed_hosts: string[]; supplier: string;
  supplier_url?: string; page_read?: boolean;
}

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

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return json({ error: "invalid_body" }, 400);
  }
  const parsed = Body.safeParse(raw);
  if (!parsed.success) return json({ error: "invalid_action", details: parsed.error.flatten().fieldErrors }, 400);
  const body = parsed.data;
  const action = body.action;

  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  // who is calling: the scheduler's token, or the owner's own session
  const token = req.headers.get("x-supplier-monitor-token");
  let allowed = false;
  if (token) {
    // the scheduler never reads a page on request: that is the owner's own action
    if (action !== "run" && action !== "fx_tcmb") return json({ error: "unauthorized" }, 401);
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

  if (body.action === "preview_url") {
    const { data: supplier, error } = await admin.from("suppliers")
      .select("name, allowed_hosts, page_read_enabled, default_currency").eq("id", body.supplier_id).maybeSingle();
    if (error) {
      console.error("supplier lookup failed", error);
      return json({ error: "lookup_failed" }, 500);
    }
    if (!supplier) return json({ ok: false, error: "supplier_not_found" });
    if (!feedUrlAllowed(body.url, supplier.allowed_hosts ?? [])) return json({ ok: false, error: "URL_NOT_FROM_SUPPLIER" });
    if (!supplier.page_read_enabled) return json({ ok: false, error: "page_read_not_enabled" });
    const result = await readProductPage(body.url, supplier.allowed_hosts ?? []);
    if (!result.ok) return json({ ok: false, error: result.error });
    return json({ ok: true, info: result.info, expected_currency: supplier.default_currency, read_at: new Date().toISOString() });
  }

  if (body.action === "read_link") {
    const { data: target, error } = await admin.rpc("supplier_monitor_page_target", { _link_id: body.link_id });
    if (error) {
      console.error("link lookup failed", error);
      return json({ error: "lookup_failed" }, 500);
    }
    const t = target as { url: string; allowed_hosts: string[]; page_read: boolean; owned: boolean } | null;
    if (!t) return json({ ok: false, error: "LINK_NOT_FOUND" });
    if (!t.owned) return json({ ok: false, error: "ownership_not_verified" });
    if (!t.page_read) return json({ ok: false, error: "page_read_not_enabled" });
    const result = await readProductPage(t.url, t.allowed_hosts ?? []);
    const { data, error: saveError } = await admin.rpc("supplier_monitor_record_page_read", {
      _link_id: body.link_id, _info: result.ok ? result.info : null, _problem: result.ok ? null : result.error, _origin: "manual",
    });
    if (saveError) {
      console.error("saving page read failed", saveError);
      return json({ error: "save_failed" }, 500);
    }
    return json(data);
  }

  if (action === "fx_tcmb") {
    // what the central bank really answered is kept, so the rates screen never shows a guess
    const note = async (result: string) => {
      const { error } = await admin.rpc("supplier_monitor_fx_auto_result", { _result: result });
      if (error) console.error("saving rate request result failed", error);
    };
    let xml: string;
    try {
      const res = await fetch("https://www.tcmb.gov.tr/kurlar/today.xml", { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        await note(`source_unavailable:${res.status}`);
        return json({ error: "source_unavailable", status: res.status }, 502);
      }
      xml = await res.text();
    } catch {
      await note("source_unavailable");
      return json({ error: "source_unavailable" }, 502);
    }
    const parsed = parseTcmbUsdTry(xml);
    if (!parsed) {
      await note("source_unreadable");
      return json({ error: "source_unreadable" }, 502);
    }
    const { data, error } = await admin.rpc("supplier_monitor_add_fx_rate", {
      _base: "USD", _quote: "TRY", _rate: parsed.rate, _source: "tcmb",
      _note: `TCMB ForexSelling ${parsed.date}`, _confirm: false, _as_of: new Date().toISOString(),
    });
    if (error) {
      console.error("saving central bank rate failed", error);
      await note(error.message.includes("RATE_CHANGE_TOO_LARGE") ? "rate_change_too_large" : "save_failed");
      return json({ error: error.message.includes("RATE_CHANGE_TOO_LARGE") ? "rate_change_too_large" : "save_failed" }, 409);
    }
    await note(`ok:${parsed.rate}:${parsed.date}`);
    return json({ ok: true, rate: parsed.rate, date: parsed.date, result: data });
  }

  // action === "run"
  let processed = 0, succeeded = 0, failed = 0;
  const started = Date.now();
  const robotsCache = new Map<string, string | null>();
  while (Date.now() - started < 100_000) {
    const { data: jobs, error } = await admin.rpc("supplier_monitor_claim_jobs", { _limit: 10 });
    if (error) {
      console.error("claiming jobs failed", error);
      return json({ error: "claim_failed", processed }, 500);
    }
    const batch = (jobs ?? []) as Job[];
    if (batch.length === 0) break;
    const count = (result: unknown, finishError: unknown, jobId: number) => {
      processed += 1;
      if (finishError) {
        // the job stays "running" and the scheduler closes it as failed; nothing about the product changed
        console.error("finishing job failed", jobId, finishError);
        failed += 1;
      } else if ((result as { ok?: boolean })?.ok) succeeded += 1;
      else failed += 1;
    };
    const pageJobs = batch.filter((j) => j.adapter === "page_data");
    await Promise.all(batch.filter((j) => j.adapter !== "page_data").map(async (job) => {
      const t0 = Date.now();
      const { observation, error: readError } = await readFeed(job);
      const { data: result, error: finishError } = await admin.rpc("supplier_monitor_finish_job", {
        _job_id: job.job_id, _obs: observation ?? null, _error: readError ?? null, _duration_ms: Date.now() - t0,
      });
      count(result, finishError, job.job_id);
    }));
    // supplier pages are read one at a time with a pause, so a supplier's site is never loaded by SiloShop
    for (const job of pageJobs) {
      const t0 = Date.now();
      const read = job.page_read && job.supplier_url
        ? await readProductPage(job.supplier_url, job.allowed_hosts ?? [], fetch, robotsCache)
        : { ok: false as const, error: "page_read_not_enabled" };
      const { data: result, error: finishError } = await admin.rpc("supplier_monitor_finish_page_job", {
        _job_id: job.job_id, _info: read.ok ? read.info : null, _problem: read.ok ? null : read.error, _duration_ms: Date.now() - t0,
      });
      count(result, finishError, job.job_id);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  return json({ ok: true, processed, succeeded, failed });
});
