// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// The whole Supplier Monitor workflow in an isolated PostgreSQL: several suppliers on one SiloShop-owned
// product, automatic availability checks for Moda Selvim, manual checks for Trendyol, exchange rates kept
// current, and recovery after failed checks. The supplier answer is a real Moda Selvim page read (2026-12-24).
const MIGRATIONS = readdirSync("drizzle/migrations").filter((f) => /^\d+_(?:supplier_|fix_supplier_)/.test(f)).sort().map((f) => `drizzle/migrations/${f}`);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = 1, SELLER = 2, MODERATOR = 3;
const P1 = 11, P2 = 12, SELLER_PRODUCT = 20;
const V = { s: 101, m: 102, l: 103, sellerV: 120 };
const REAL_READ = {
  name: "Desenli Üçlü Takım 4012BG354 Bordo", brand: "B.G.S.", sku: "4012BG354-23",
  description: "Desenli Üçlü Takım Bordo Kombine Dahil Ürünler : Kap, tunik ve pantolon.",
  images: ["https://cdn.modaselvim.com/desenli-uclu-takim-4012bg354-bordo-764362-52-O.jpg", "https://cdn.modaselvim.com/desenli-uclu-takim-4012bg354-bordo-759799-52-O.jpg"],
  sizes: [], colors: [], options: [], price_seen: 24.72, currency_seen: "EUR", availability_seen: false,
  final_url: "https://www.modaselvim.com/desenli-uclu-takim-4012bg354-bordo", missing: ["sizes", "colors", "option_availability"],
};
const MS_URL = "https://www.modaselvim.com/desenli-uclu-takim-4012bg354-bordo";
let db: PGlite;
let trendyol = "", moda = "";

const asUser = (n: number) =>
  db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','${id(n)}',false); SET ROLE authenticated;`);
const asSystem = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false);`);
const one = async <T = Record<string, unknown>>(sql: string) => (await db.query<T>(sql)).rows[0];
const sys = async <T = Record<string, unknown>>(sql: string) => { await asSystem(); return one<T>(sql); };
const q = (v: unknown) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
const link = async (product: number, supplier: string, url: string, label = "") => {
  await asUser(OWNER);
  return (await one<{ l: string }>(`SELECT supplier_monitor_link_product('${id(product)}','${supplier}','${url}',NULL,'${label}') AS l`)).l;
};
const check = async (l: string, price: number, available = true, variants?: Record<string, boolean>) => {
  await asUser(OWNER);
  const o = { price, currency: "TRY", available, ...(variants ? { variants: Object.entries(variants).map(([key, a]) => ({ key, available: a })) } : {}) };
  return (await one<{ r: Record<string, unknown> }>(`SELECT supplier_monitor_manual_check('${l}',${q(o)}) AS r`)).r;
};
const pageRead = async (l: string, info: unknown, problem: string | null = null, origin = "manual") =>
  (await sys<{ r: Record<string, any> }>(`SELECT supplier_monitor_record_page_read('${l}',${info === null ? "NULL" : q(info)},${problem ? `'${problem}'` : "NULL"},'${origin}') AS r`)).r;
const linkRow = (l: string) => sys<Record<string, any>>(`SELECT * FROM supplier_product_links WHERE id='${l}'`);
const product = (n: number) => sys<Record<string, any>>(`SELECT name, description, image_url, price, is_active, moderation_status, purchase_enabled FROM products WHERE id='${id(n)}'`);
const variants = async (n: number) => (await (await asSystem(), db.query<{ id: string; is_active: boolean }>(`SELECT id, is_active FROM product_variants WHERE product_id='${id(n)}' ORDER BY id`))).rows.map((r) => r.is_active);
const settings = async (master: boolean, apply: boolean) => { await asUser(OWNER); await db.query(`SELECT supplier_monitor_update_settings(${master}, ${apply}, 15)`); };
const pricing = async (p: number, mode = "manual") => {
  await asUser(OWNER);
  return (await one<{ r: Record<string, any> }>(`SELECT supplier_monitor_save_pricing('${id(p)}','${mode}','automatic',25,0,'manual',0,'USD',0,'USD',0,NULL) AS r`)).r;
};
const costSource = async (p: number, basis: string, l?: string) => {
  await asUser(OWNER);
  return (await one<{ r: Record<string, any> }>(`SELECT supplier_monitor_set_cost_source('${id(p)}','${basis}',${l ? `'${l}'` : "NULL"}) AS r`)).r;
};
const mapVariants = async (l: string, m: Record<number, string>) => {
  await asUser(OWNER);
  await db.query(`SELECT supplier_monitor_set_variant_map('${l}',${q(Object.entries(m).map(([v, key]) => ({ variant_id: id(Number(v)), key })))})`);
};
const events = async (l: string, type: string) =>
  (await (await asSystem(), db.query<Record<string, any>>(`SELECT * FROM supplier_monitor_events WHERE link_id='${l}' AND event_type='${type}' ORDER BY id`))).rows;


const TR_URL = "https://www.trendyol.com/marka/urun-p-1";
let shipped: Record<string, any>[] = [];
const due = async (l: string) => { await asSystem(); await db.exec(`UPDATE supplier_product_links SET next_check_at = now() - interval '1 minute' WHERE id='${l}'`); };
const tick = async () => (await sys<{ r: Record<string, any> }>(`SELECT supplier_monitor_tick() AS r`)).r;
/** One background round for a link: the schedule queues it, the worker claims it and hands over what it really read. */
const background = async (l: string, info: unknown, problem: string | null = null) => {
  await due(l);
  await tick();
  const jobs = (await sys<{ r: Record<string, any>[] }>(`SELECT supplier_monitor_claim_jobs(10) AS r`)).r;
  const job = jobs.find((j) => j.link_id === l);
  if (!job) throw new Error("link was not queued");
  return (await sys<{ r: Record<string, any> }>(`SELECT supplier_monitor_finish_page_job(${job.job_id}, ${info === null ? "NULL" : q(info)}, ${problem ? `'${problem}'` : "NULL"}, 300) AS r`)).r;
};
const calc = async (p: number) => (await sys<{ r: Record<string, any> }>(`SELECT supplier_monitor_calculate('${id(p)}') AS r`)).r;
const alerts = async (title: string) => Number((await sys<{ n: number }>(`SELECT count(*)::int AS n FROM notifications WHERE title='${title}'`)).n);
const IN_STOCK = { ...REAL_READ, availability_seen: true };

describe("Supplier Monitor complete workflow (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE TYPE app_role AS ENUM ('customer','vendor','moderator','admin','super_admin');
      CREATE TABLE user_roles(user_id uuid, role app_role);
      CREATE TABLE internal_service_tokens(name text PRIMARY KEY, token text, created_at timestamptz DEFAULT now());
      CREATE TABLE notifications(id uuid DEFAULT gen_random_uuid(), user_id uuid, title text, message text, type text, related_id uuid, staff_event_key text);
      CREATE UNIQUE INDEX notifications_staff_event_unique ON notifications(user_id, staff_event_key) WHERE staff_event_key IS NOT NULL;
      CREATE TABLE products(id uuid PRIMARY KEY, vendor_id uuid, name text, sku text, image_url text, price numeric, currency text, product_type text,
        is_active boolean DEFAULT false, moderation_status text DEFAULT 'draft', purchase_enabled boolean DEFAULT true,
        platform_free_shipping boolean DEFAULT true, shipping_mode text DEFAULT 'free', description text DEFAULT 'وصف');
      CREATE TABLE product_variants(id uuid PRIMARY KEY, product_id uuid REFERENCES products(id) ON DELETE CASCADE, attributes jsonb DEFAULT '{}',
        price numeric, stock_quantity integer DEFAULT 5, is_active boolean DEFAULT true, sort_order integer DEFAULT 0);
      CREATE FUNCTION public.has_role(_u uuid, _r app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id=_u AND (role=_r OR (role='super_admin' AND _r IN ('admin','moderator')))) $$;
      GRANT USAGE ON SCHEMA public, auth TO authenticated, anon;
    `);
    for (const file of MIGRATIONS) await db.exec(readFileSync(file, "utf8"));
    shipped = (await db.query<Record<string, any>>(`SELECT code, integration_method, adapter, page_read_enabled FROM suppliers ORDER BY code`)).rows;
    trendyol = (await one<{ id: string }>(`SELECT id FROM suppliers WHERE code='trendyol'`)).id;
    moda = (await one<{ id: string }>(`SELECT id FROM suppliers WHERE code='modaselvim'`)).id;
  }, 120_000);
  afterAll(async () => { await db.close(); });

  beforeEach(async () => {
    await asSystem();
    await db.exec(`
      ALTER TABLE supplier_monitor_events DISABLE TRIGGER USER; ALTER TABLE supplier_fx_rates DISABLE TRIGGER USER;
      TRUNCATE supplier_check_jobs, supplier_monitor_events, supplier_fx_rates, supplier_variant_links, supplier_product_pricing,
        supplier_product_links, notifications, product_variants, products, user_roles CASCADE;
      ALTER TABLE supplier_monitor_events ENABLE TRIGGER USER; ALTER TABLE supplier_fx_rates ENABLE TRIGGER USER;
      UPDATE suppliers SET page_read_enabled=(code='modaselvim'), integration_method=CASE WHEN code='modaselvim' THEN 'public_page' ELSE 'manual' END,
        adapter=CASE WHEN code='modaselvim' THEN 'page_data' END;
      UPDATE supplier_monitor_settings SET master_enabled=false, apply_changes=false, tick_minutes=15, last_tick_at=NULL,
        fx_auto_enabled=true, fx_auto_last_attempt_at=NULL, fx_auto_last_result=NULL, fx_max_age_days=7;
      INSERT INTO user_roles VALUES ('${id(OWNER)}','super_admin'), ('${id(SELLER)}','vendor'), ('${id(MODERATOR)}','moderator');
      INSERT INTO products(id, vendor_id, name, price, currency, product_type, is_active, moderation_status) VALUES
        ('${id(P1)}','${id(OWNER)}','فستان اختبار 1',100,'USD','platform',false,'draft'),
        ('${id(P2)}','${id(OWNER)}','فستان اختبار 2',100,'USD','platform',true,'approved'),
        ('${id(SELLER_PRODUCT)}','${id(SELLER)}','منتج بائع',70,'USD','seller',true,'approved');
      INSERT INTO product_variants(id, product_id, attributes, price) VALUES
        ('${id(V.s)}','${id(P1)}','{"المقاس":"S"}',100), ('${id(V.m)}','${id(P1)}','{"المقاس":"M"}',100), ('${id(V.l)}','${id(P1)}','{"المقاس":"L"}',100),
        ('${id(V.sellerV)}','${id(SELLER_PRODUCT)}','{"المقاس":"M"}',70);
      INSERT INTO supplier_fx_rates(base_currency, quote_currency, rate, source) VALUES ('USD','TRY',40,'manual');
    `);
  });


  it("ships Moda Selvim as automatically watched through its public page and keeps Trendyol and Hepsiburada manual", async () => {
    expect(shipped).toEqual([
      { code: "hepsiburada", integration_method: "manual", adapter: null, page_read_enabled: false },
      { code: "modaselvim", integration_method: "public_page", adapter: "page_data", page_read_enabled: true },
      { code: "trendyol", integration_method: "manual", adapter: null, page_read_enabled: false },
    ]);
    await asSystem();
    await expect(db.exec(`UPDATE suppliers SET integration_method='public_page', adapter='page_data' WHERE code='trendyol'`)).rejects.toThrow(/suppliers_page_adapter_needs_permission/);
    await expect(db.exec(`UPDATE suppliers SET integration_method='public_page', adapter='json_feed' WHERE code='modaselvim'`)).rejects.toThrow(/suppliers_public_page_uses_page_reader/);
  });

  it("queues a check whose next time lands just after the 15-minute scheduler tick", async () => {
    const ms = await link(P1, moda, MS_URL);
    await settings(true, false);
    await check(ms, 800);
    await asSystem();
    // A real worker finishes a few seconds after the scheduler fired. This must not skip the next run.
    await db.exec(`UPDATE supplier_product_links SET next_check_at = now() + interval '5 seconds' WHERE id='${ms}'`);
    expect(await tick()).toMatchObject({ ran: true, queued: 1 });
    expect((await sys<{ n: number }>(`SELECT count(*)::int AS n FROM supplier_check_jobs WHERE link_id='${ms}' AND trigger='schedule'`)).n).toBe(1);
  });

  it("runs two suppliers on one product: Trendyol by hand, Moda Selvim in the background, one option at a time", async () => {
    const before = { seller: await product(SELLER_PRODUCT), sellerV: await variants(SELLER_PRODUCT), p1: await product(P1) };
    const ms = await link(P1, moda, MS_URL, "moda");
    const tr = await link(P1, trendyol, TR_URL, "trendyol");
    await mapVariants(ms, { [V.s]: "S" });
    await mapVariants(tr, { [V.m]: "M", [V.l]: "L" });
    await settings(true, false);

    // nothing is read in the background before the owner typed the lira price once; he is reminded instead
    expect(await tick()).toMatchObject({ ran: true, queued: 0 });
    expect(await linkRow(ms)).toMatchObject({ needs_review: true, review_reason: "manual_check_due", supplier_available: null });
    expect((await check(ms, 800)).ok).toBe(true);
    expect((await check(tr, 900, true, { M: true, L: true })).ok).toBe(true);

    // background read: availability is taken, the euro price on the page is never used as cost
    const r1 = await background(ms, IN_STOCK);
    expect(r1).toMatchObject({ ok: true, check_recorded: true, price_confirmed: false });
    expect(await linkRow(ms)).toMatchObject({ supplier_price: "800", supplier_currency: "TRY", supplier_available: true, last_check_source: "page_read", needs_review: false, consecutive_failures: 0 });
    // the manual supplier is never queued
    expect((await sys<{ n: number }>(`SELECT count(*)::int AS n FROM supplier_check_jobs WHERE link_id='${tr}'`)).n).toBe(0);

    // two priced suppliers: no price until the owner chooses the cost source
    await pricing(P1, "automatic");
    expect(await calc(P1)).toMatchObject({ ok: false, error: "cost_source_not_chosen" });
    await costSource(P1, "link", tr);
    const c = await calc(P1);
    expect(c).toMatchObject({ ok: true, supplier_price: 900, supplier_currency: "TRY", selling_currency: "USD", cost_supplier: "Trendyol" });
    expect(c.fx).toHaveLength(1);
    expect(c.fx[0]).toMatchObject({ pair: "USD/TRY", rate: 40, source: "manual" });
    expect(Number(c.selling_price)).toBeCloseTo((900 / 40) * 1.25, 1);

    // sold out at Moda Selvim, safe mode: recorded only
    const r2 = await background(ms, REAL_READ);
    expect(r2).toMatchObject({ ok: true, applied: false, options_disabled: 0, options_observed: 1 });
    expect(await variants(P1)).toEqual([true, true, true]);
    // "apply changes" on: only the option matched to that supplier is switched off
    await settings(true, true);
    const r3 = await background(ms, REAL_READ);
    expect(r3).toMatchObject({ ok: true, applied: true, options_disabled: 1 });
    expect(await variants(P1)).toEqual([false, true, true]);
    // the product is back, but the page does not say which sizes: the option stays off and the owner is asked
    const r4 = await background(ms, IN_STOCK);
    expect(r4).toMatchObject({ ok: true, options_enabled: 0, options_back_unconfirmed: 1 });
    expect(await variants(P1)).toEqual([false, true, true]);
    expect(await linkRow(ms)).toMatchObject({ supplier_available: true, needs_review: true, review_reason: "option_back_unconfirmed" });
    // the owner confirms the size by hand: only what the monitor switched off comes back
    expect(await check(ms, 800, true, { S: true })).toMatchObject({ ok: true, options_enabled: 1 });
    expect(await variants(P1)).toEqual([true, true, true]);
    expect(await linkRow(ms)).toMatchObject({ needs_review: false });

    // publication, name, description, picture untouched; the seller's product untouched
    const after = await product(P1);
    expect({ ...after, price: 0 }).toEqual({ ...before.p1, price: 0 });
    expect(await product(SELLER_PRODUCT)).toEqual(before.seller);
    expect(await variants(SELLER_PRODUCT)).toEqual(before.sellerV);
  });

  it("recovers after failed background checks without treating any failure as sold out", async () => {
    const ms = await link(P1, moda, MS_URL);
    await mapVariants(ms, { [V.s]: "S" });
    await settings(true, true);
    await check(ms, 800);
    for (const [i, problem] of ["timeout", "blocked_by_supplier", "no_product_data"].entries()) {
      const r = await background(ms, null, problem);
      expect(r).toMatchObject({ ok: false, error: problem, failures: i + 1 });
    }
    // a page that answered without a clear availability is a failure too
    expect(await background(ms, { ...REAL_READ, availability_seen: null })).toMatchObject({ ok: false, failures: 4 });
    const failing = await linkRow(ms);
    expect(failing).toMatchObject({ supplier_available: true, supplier_price: "800", consecutive_failures: 4, needs_review: true, review_reason: "repeated_failures" });
    expect(new Date(failing.next_check_at).getTime()).toBeGreaterThan(Date.now() + 60 * 60_000);
    expect(await variants(P1)).toEqual([true, true, true]);
    expect(await alerts("تعذّر فحص منتج لدى المورد")).toBe(1);

    // a worker that stopped in the middle: the next round closes the job and the link is tried again later
    await due(ms);
    await tick();
    await sys(`SELECT supplier_monitor_claim_jobs(10)`);
    await asSystem();
    await db.exec(`UPDATE supplier_check_jobs SET started_at = now() - interval '11 minutes' WHERE status='running'`);
    expect(await tick()).toMatchObject({ recovered: 1 });
    expect(await linkRow(ms)).toMatchObject({ consecutive_failures: 5, last_error: "worker_timeout", supplier_available: true });

    // the supplier answers again: everything is back to normal
    expect(await background(ms, IN_STOCK)).toMatchObject({ ok: true, check_recorded: true });
    expect(await linkRow(ms)).toMatchObject({ consecutive_failures: 0, last_error: null, supplier_available: true, needs_review: false });
    expect(await variants(P1)).toEqual([true, true, true]);
  });

  it("asks the central bank at most every six hours and keeps an unchanged rate current once a day", async () => {
    await settings(true, false);
    expect(await tick()).toMatchObject({ fx_refresh: true });
    expect(await tick()).toMatchObject({ fx_refresh: false });
    await asSystem();
    await db.exec(`UPDATE supplier_monitor_settings SET fx_auto_last_attempt_at = now() - interval '7 hours'`);
    expect(await tick()).toMatchObject({ fx_refresh: true });
    // owner switch; nobody else may touch it
    await asUser(MODERATOR);
    await expect(db.query(`SELECT supplier_monitor_set_fx_auto(false)`)).rejects.toThrow();
    await asUser(OWNER);
    await db.query(`SELECT supplier_monitor_set_fx_auto(false)`);
    await asSystem();
    await db.exec(`UPDATE supplier_monitor_settings SET fx_auto_last_attempt_at = NULL`);
    expect(await tick()).toMatchObject({ fx_refresh: false });

    const add = async (rate: number) => (await sys<{ r: Record<string, any> }>(`SELECT supplier_monitor_add_fx_rate('USD','TRY',${rate},'tcmb','TCMB',false,now()) AS r`)).r;
    const count = async () => Number((await sys<{ n: number }>(`SELECT count(*)::int AS n FROM supplier_fx_rates WHERE source='tcmb'`)).n);
    expect(await add(41.5)).toMatchObject({ changed: true });
    expect(await add(41.5)).toMatchObject({ changed: false });
    expect(await count()).toBe(1);
    await asSystem();
    await db.exec(`ALTER TABLE supplier_fx_rates DISABLE TRIGGER USER; UPDATE supplier_fx_rates SET effective_at = now() - interval '21 hours' WHERE source='tcmb'; ALTER TABLE supplier_fx_rates ENABLE TRIGGER USER;`);
    expect(await add(41.5)).toMatchObject({ changed: true });
    expect(await count()).toBe(2);
    // a published rate that doubles is refused, not saved
    await expect(add(90)).rejects.toThrow(/RATE_CHANGE_TOO_LARGE/);
  });

  it("converts lira cost to new Syrian pounds through the dollar, shows both sources, and stops on an old rate", async () => {
    await asSystem();
    await db.exec(`UPDATE products SET currency='SYP', price=5000 WHERE id='${id(P2)}'`);
    const tr = await link(P2, trendyol, TR_URL);
    await check(tr, 1000);
    await pricing(P2, "manual");
    expect(await calc(P2)).toMatchObject({ ok: false, error: "fx_rate_missing:USD/SYP" });
    await asUser(OWNER);
    await db.query(`SELECT supplier_monitor_set_fx_rate('USD','SYP',145,'سعري')`);
    const c = await calc(P2);
    expect(c).toMatchObject({ ok: true, selling_currency: "SYP", syp_unit: "new" });
    expect(c.fx.map((f: Record<string, any>) => [f.pair, Number(f.rate), f.source])).toEqual([["USD/TRY", 40, "manual"], ["USD/SYP", 145, "manual"]]);
    expect(Number(c.supplier_cost)).toBeCloseTo((1000 / 40) * 145, 0);
    expect(Number(c.selling_price)).toBeGreaterThanOrEqual((1000 / 40) * 145 * 1.25);
    expect(Number(c.selling_price)).toBeLessThan((1000 / 40) * 145 * 1.25 + 1);

    // the pound rate grows older than the limit: nothing is calculated with it and the owner is told once a day
    await asSystem();
    await db.exec(`ALTER TABLE supplier_fx_rates DISABLE TRIGGER USER; UPDATE supplier_fx_rates SET effective_at = now() - interval '8 days' WHERE quote_currency='SYP'; ALTER TABLE supplier_fx_rates ENABLE TRIGGER USER;`);
    expect(await calc(P2)).toMatchObject({ ok: false, error: "fx_rate_stale:USD/SYP" });
    await settings(true, false);
    await tick(); await tick();
    expect(await alerts("سعر صرف قديم")).toBe(1);
    expect((await product(P2)).price).toBe("5000");
  });
});
