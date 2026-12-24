// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// URL-based supplier linking, run against an isolated PostgreSQL with SiloShop-owned test
// products and one independent seller product. The supplier answers used here are the ones a
// real read of two public Moda Selvim product pages returned on 2026-12-24.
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

describe("URL-based supplier linking (isolated PostgreSQL)", () => {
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
      UPDATE suppliers SET integration_method='manual', adapter=NULL, page_read_enabled=(code='modaselvim');
      UPDATE supplier_monitor_settings SET master_enabled=false, apply_changes=false, tick_minutes=15, last_tick_at=NULL;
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

  it("starts with page reading on only where the supplier publishes that it is allowed", async () => {
    const rows = (await (await asSystem(), db.query<{ code: string; page_read_enabled: boolean; integration_method: string }>(
      `SELECT code, page_read_enabled, integration_method FROM suppliers ORDER BY code`))).rows;
    expect(rows).toEqual([
      { code: "hepsiburada", page_read_enabled: false, integration_method: "manual" },
      { code: "modaselvim", page_read_enabled: true, integration_method: "manual" },
      { code: "trendyol", page_read_enabled: false, integration_method: "manual" },
    ]);
    expect(await sys(`SELECT master_enabled, apply_changes FROM supplier_monitor_settings`)).toEqual({ master_enabled: false, apply_changes: false });
  });

  it("links by supplier URL: refuses invalid, foreign and duplicate addresses, non-owners and products SiloShop does not own", async () => {
    await asUser(OWNER);
    for (const bad of ["http://www.modaselvim.com/x", "https://www.example.com/x", "https://modaselvim.com.evil.io/x", "not a url", ""]) {
      await expect(db.query(`SELECT supplier_monitor_link_product('${id(P1)}','${moda}','${bad}')`)).rejects.toThrow("URL_NOT_FROM_SUPPLIER");
    }
    await expect(db.query(`SELECT supplier_monitor_link_product('${id(P1)}','${trendyol}','${MS_URL}')`)).rejects.toThrow("URL_NOT_FROM_SUPPLIER");
    const a = await link(P1, moda, MS_URL);
    await expect(link(P1, moda, MS_URL)).rejects.toThrow(/duplicate key/);
    await expect(link(SELLER_PRODUCT, moda, MS_URL)).rejects.toThrow("OWNERSHIP_NOT_VERIFIED");
    for (const who of [SELLER, MODERATOR]) {
      await asUser(who);
      await expect(db.query(`SELECT supplier_monitor_update_link('${a}',NULL,'https://www.modaselvim.com/y')`)).rejects.toThrow("NOT_AUTHORIZED");
      await expect(db.query(`SELECT supplier_monitor_save_link_info('${a}','{"name":"x"}'::jsonb)`)).rejects.toThrow("NOT_AUTHORIZED");
      await expect(db.query(`SELECT supplier_monitor_set_cost_source('${id(P1)}','lowest')`)).rejects.toThrow("NOT_AUTHORIZED");
      await expect(db.query(`SELECT supplier_monitor_set_page_read('${trendyol}',true)`)).rejects.toThrow("NOT_AUTHORIZED");
      await expect(db.query(`SELECT supplier_monitor_record_page_read('${a}','{}'::jsonb,NULL,'manual')`)).rejects.toThrow(/permission denied/);
      await expect(db.query(`SELECT supplier_monitor_page_target('${a}')`)).rejects.toThrow(/permission denied/);
    }
    // even the owner cannot claim "this was read from the page": only the background function can
    await asUser(OWNER);
    await expect(db.query(`SELECT supplier_monitor_record_page_read('${a}','{}'::jsonb,NULL,'manual')`)).rejects.toThrow(/permission denied/);
    await expect(db.query(`SELECT supplier_monitor_set_cost_source('${id(SELLER_PRODUCT)}','lowest')`)).rejects.toThrow("OWNERSHIP_NOT_VERIFIED");
  });

  it("keeps several supplier links per product apart and never picks a cost on its own", async () => {
    const a = await link(P2, moda, MS_URL, "Moda Selvim");
    const b = await link(P2, trendyol, "https://www.trendyol.com/x/y-p-1", "Trendyol");
    await check(a, 1000);
    await pricing(P2, "automatic");
    await settings(false, true); // even with changes allowed
    expect((await costSource(P2, "unset")).selling_price).toBe(31.25); // one priced link: no ambiguity (1000 / 40 * 1.25)
    expect(Number((await product(P2)).price)).toBe(31.25);
    const second = await check(b, 800, false);
    expect((second.calculation as Record<string, unknown>)).toMatchObject({ ok: false, error: "cost_source_not_chosen", priced_links: 2 });
    expect(Number((await product(P2)).price)).toBe(31.25); // unchanged until the owner chooses

    const rows = (await (await asSystem(), db.query<Record<string, any>>(`SELECT label, supplier_price, supplier_currency, supplier_available FROM supplier_product_links WHERE product_id='${id(P2)}' ORDER BY label`))).rows;
    expect(rows.map((r) => [r.label, Number(r.supplier_price), r.supplier_currency, r.supplier_available])).toEqual([["Moda Selvim", 1000, "TRY", true], ["Trendyol", 800, "TRY", false]]);

    expect(await costSource(P2, "link", b)).toMatchObject({ ok: true, cost_basis: "link", cost_supplier: "Trendyol", selling_price: 25 });
    expect(await costSource(P2, "highest")).toMatchObject({ ok: true, supplier_price: 1000, selling_price: 31.25 });
    expect(await costSource(P2, "lowest")).toMatchObject({ ok: true, supplier_price: 800, selling_price: 25 });
    await expect(costSource(P1, "link", a)).rejects.toThrow("COST_LINK_NOT_IN_PRODUCT");
    // the chosen link is removed: nothing else is silently used instead
    await costSource(P2, "link", b);
    await asUser(OWNER);
    await db.query(`SELECT supplier_monitor_remove_link('${b}')`);
    expect((await sys<{ c: Record<string, unknown> }>(`SELECT supplier_monitor_calculate('${id(P2)}') AS c`)).c).toMatchObject({ ok: false, error: "cost_link_unavailable" });
    expect(await product(P2)).toMatchObject({ name: "فستان اختبار 2", is_active: true, moderation_status: "approved" });
  });

  it("edits, replaces, pauses, resumes and removes a link without touching the SiloShop product", async () => {
    const a = await link(P1, moda, MS_URL, "أحمر");
    await mapVariants(a, { [V.s]: "S", [V.m]: "M" });
    await check(a, 1200, true, { S: true, M: false });
    const before = await product(P1);
    await asUser(OWNER);
    // label only: confirmed data stays
    expect((await one<{ r: Record<string, unknown> }>(`SELECT supplier_monitor_update_link('${a}',NULL,NULL,NULL,'بوردو') AS r`)).r).toEqual({ ok: true, replaced: false });
    expect(await linkRow(a)).toMatchObject({ label: "بوردو", supplier_price: "1200", supplier_available: true });
    // a foreign address is refused and nothing changes
    await asUser(OWNER);
    await expect(db.query(`SELECT supplier_monitor_update_link('${a}',NULL,'https://www.trendyol.com/x-p-1')`)).rejects.toThrow("URL_NOT_FROM_SUPPLIER");
    // new address: what the old page said is not carried over
    const NEW = "https://www.modaselvim.com/gomlek-yakali-tunik-3055ktr750-koyu-lila";
    await asUser(OWNER);
    expect((await one<{ r: Record<string, unknown> }>(`SELECT supplier_monitor_update_link('${a}',NULL,'${NEW}') AS r`)).r).toEqual({ ok: true, replaced: true });
    expect(await linkRow(a)).toMatchObject({ supplier_url: NEW, supplier_price: null, supplier_available: null, supplier_info: null, last_success_at: null, label: "بوردو" });
    const replaced = await events(a, "link_replaced");
    expect(replaced[0].old_value).toMatchObject({ url: MS_URL, price: 1200, available: true });
    expect((await (await asSystem(), db.query<{ supplier_available: boolean | null }>(`SELECT supplier_available FROM supplier_variant_links WHERE link_id='${a}'`))).rows.every((r) => r.supplier_available === null)).toBe(true);
    // moving the link to another supplier needs an address of that supplier
    await asUser(OWNER);
    await expect(db.query(`SELECT supplier_monitor_update_link('${a}','${trendyol}')`)).rejects.toThrow("URL_NOT_FROM_SUPPLIER");
    await db.query(`SELECT supplier_monitor_update_link('${a}','${trendyol}','https://www.trendyol.com/marka/urun-p-55')`);
    expect((await linkRow(a)).supplier_id).toBe(trendyol);
    await asUser(OWNER);
    await db.query(`SELECT supplier_monitor_set_link('${a}','paused')`);
    expect((await linkRow(a)).monitoring_status).toBe("paused");
    await asUser(OWNER);
    await db.query(`SELECT supplier_monitor_set_link('${a}','active')`);
    await db.query(`SELECT supplier_monitor_remove_link('${a}')`);
    expect(await product(P1)).toEqual(before);
    expect(await variants(P1)).toEqual([true, true, true]);
  });

  it("stores hand-typed supplier information as hand-typed and never copies it into the product", async () => {
    const a = await link(P1, trendyol, "https://www.trendyol.com/marka/urun-p-1");
    const before = await product(P1);
    await asUser(OWNER);
    await db.query(`SELECT supplier_monitor_save_link_info('${a}',${q({
      name: "  Elbise  ", description: "Açıklama", images: ["https://cdn.example.com/1.jpg", "http://insecure/2.jpg", "javascript:alert(1)"],
      sizes: ["S", "M", ""], colors: ["Bordo"], price_seen: 999, currency_seen: "TRY", availability_seen: true, hacked: "x",
    })})`);
    const row = await linkRow(a);
    expect(row.supplier_info_source).toBe("owner_entry");
    expect(row.supplier_info).toEqual({ name: "Elbise", description: "Açıklama", images: ["https://cdn.example.com/1.jpg"], sizes: ["S", "M"], colors: ["Bordo"] });
    expect(row.supplier_price).toBeNull(); // information is not a check
    expect(await product(P1)).toEqual(before);
    await asUser(OWNER);
    await expect(db.query(`SELECT supplier_monitor_save_link_info('${a}','{"hacked":"x"}'::jsonb)`)).rejects.toThrow("INVALID_INFO");
  });

  it("saves a real page read as a real page read, and refuses to treat a foreign-currency price as the cost", async () => {
    const a = await link(P1, moda, MS_URL);
    const before = await product(P1);
    const r = await pageRead(a, REAL_READ);
    expect(r).toMatchObject({ ok: true, info_saved: true, check_recorded: false, reason: "currency_mismatch" });
    const row = await linkRow(a);
    expect(row).toMatchObject({ supplier_info_source: "page_read", supplier_price: null, supplier_available: null, last_read_result: "currency_mismatch", last_success_at: null });
    expect(row.supplier_info).toMatchObject({ name: REAL_READ.name, price_seen: 24.72, currency_seen: "EUR", availability_seen: false, missing: REAL_READ.missing });
    expect(row.supplier_info.images).toHaveLength(2);
    expect(await product(P1)).toEqual(before); // name, description and image of the SiloShop product untouched
    expect((await events(a, "page_read"))[0]).toMatchObject({ origin: "manual", source: "page_read", result: "applied", error: "currency_mismatch" });
    expect(await events(a, "check")).toHaveLength(0);
  });

  it("uses a page read as a check only for what it really confirmed, in safe mode and with changes allowed", async () => {
    const a = await link(P1, moda, MS_URL);
    await mapVariants(a, { [V.s]: "S", [V.m]: "M" }); // L stays unmatched
    await check(a, 1500, true, { S: true, M: true });
    const confirmedAt = (await linkRow(a)).price_confirmed_at;
    expect(confirmedAt).not.toBeNull();
    const before = await product(P1);

    // safe mode: the real "sold out" answer is recorded, the product is not touched
    const r = await pageRead(a, REAL_READ);
    expect(r).toMatchObject({ ok: true, check_recorded: true, price_confirmed: false, applied: false, options_observed: 2, options_disabled: 0 });
    let row = await linkRow(a);
    expect(row).toMatchObject({ supplier_price: "1500", supplier_currency: "TRY", supplier_available: false, last_check_source: "page_read", last_read_result: "ok_price_not_confirmed" });
    expect(row.price_confirmed_at).toEqual(confirmedAt); // the price was NOT confirmed by this read
    expect(await variants(P1)).toEqual([true, true, true]);
    expect(await events(a, "supplier_price")).toHaveLength(1); // only the owner's own entry

    // changes allowed: only the two matched options are switched off; the unmatched one and the product stay
    await settings(false, true);
    expect(await pageRead(a, REAL_READ)).toMatchObject({ ok: true, applied: true, options_disabled: 2 });
    expect(await variants(P1)).toEqual([false, false, true]);
    expect(await product(P1)).toEqual(before);
    // back in stock with a lira price: only what the monitor switched off returns, and the price is now confirmed
    await asSystem();
    await db.exec(`UPDATE product_variants SET is_active=false WHERE id='${id(V.l)}'`); // owner's own decision
    const back = await pageRead(a, { ...REAL_READ, price_seen: 1650, currency_seen: "TRY", availability_seen: true, options: [{ key: "S", available: true }, { key: "M", available: false }] });
    expect(back).toMatchObject({ ok: true, price_confirmed: true, options_enabled: 1 });
    expect(await variants(P1)).toEqual([true, false, false]);
    row = await linkRow(a);
    expect(Number(row.supplier_price)).toBe(1650);
    expect(row.price_confirmed_at).not.toEqual(confirmedAt);
    expect(await product(P1)).toEqual(before);
  });

  it("never treats a failed, blocked or unclear read as 'unavailable'", async () => {
    const a = await link(P1, moda, MS_URL);
    await mapVariants(a, { [V.s]: "S" });
    await check(a, 1500, true, { S: true });
    await settings(false, true);
    for (const problem of ["access_denied", "blocked_by_supplier", "timeout", "page_not_found_unverified", "no_product_data", "robots_disallowed"]) {
      expect(await pageRead(a, null, problem)).toMatchObject({ ok: false, error: problem, info_saved: false });
    }
    // a page that names a product but says nothing clear about stock
    expect(await pageRead(a, { ...REAL_READ, availability_seen: null })).toMatchObject({ ok: true, check_recorded: false, reason: "availability_missing" });
    expect(await pageRead(a, { description: "no name" })).toMatchObject({ ok: false, error: "no_product_data" });
    expect(await linkRow(a)).toMatchObject({ supplier_available: true, supplier_price: "1500", consecutive_failures: 0 });
    expect(await variants(P1)).toEqual([true, true, true]);
    // a supplier whose pages may not be read, and a product SiloShop does not own
    const t = await link(P1, trendyol, "https://www.trendyol.com/marka/urun-p-1");
    expect(await pageRead(t, REAL_READ)).toMatchObject({ ok: false, error: "page_read_not_enabled" });
    expect((await linkRow(t)).supplier_info).toBeNull();
    await asSystem();
    await db.exec(`UPDATE products SET product_type='seller' WHERE id='${id(P1)}'`);
    const saved = await linkRow(a);
    expect(await pageRead(a, { ...REAL_READ, name: "Another product" })).toMatchObject({ ok: false, error: "ownership_not_verified" });
    expect(await linkRow(a)).toEqual(saved);
  });

  it("marks a link automatic only when the supplier has an authorized reader, never just because it was saved", async () => {
    const a = await link(P1, moda, MS_URL);
    const t = await link(P2, trendyol, "https://www.trendyol.com/marka/urun-p-1");
    await asUser(OWNER);
    const auto = async () => Object.fromEntries((await (await asUser(OWNER), db.query<{ r: { rows: { id: string; automatic: boolean }[] } }>(`SELECT supplier_monitor_list_links() AS r`))).rows[0].r.rows.map((x) => [x.id, x.automatic]));
    expect(await auto()).toEqual({ [a]: false, [t]: false });
    // Trendyol cannot be given the page reader while reading its pages is not allowed
    await asSystem();
    await expect(db.exec(`UPDATE suppliers SET integration_method='authorized_third_party', adapter='page_data' WHERE code='trendyol'`)).rejects.toThrow(/suppliers_page_adapter_needs_permission/);
    await db.exec(`UPDATE suppliers SET integration_method='supplier_data', adapter='page_data' WHERE code='modaselvim'`);
    expect(await auto()).toEqual({ [a]: true, [t]: false });

    // background run: off = nothing; on = one job with the product address; a blocked read changes nothing
    expect((await sys<{ r: Record<string, unknown> }>(`SELECT supplier_monitor_tick() AS r`)).r).toMatchObject({ ran: false });
    await settings(true, false);
    // a page that does not publish the lira price is only watched once the owner typed that price
    expect((await sys<{ r: Record<string, unknown> }>(`SELECT supplier_monitor_tick() AS r`)).r).toMatchObject({ ran: true, queued: 0 });
    await check(a, 800);
    await asSystem();
    await db.exec(`UPDATE supplier_product_links SET next_check_at = now() - interval '1 minute' WHERE id='${a}'`);
    expect((await sys<{ r: Record<string, unknown> }>(`SELECT supplier_monitor_tick() AS r`)).r).toMatchObject({ ran: true, queued: 1 });
    const jobs = (await sys<{ r: Record<string, any>[] }>(`SELECT supplier_monitor_claim_jobs(10) AS r`)).r;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ link_id: a, adapter: "page_data", supplier_url: MS_URL, page_read: true });
    const failed = (await sys<{ r: Record<string, any> }>(`SELECT supplier_monitor_finish_page_job(${jobs[0].job_id}, NULL, 'access_denied', 120) AS r`)).r;
    expect(failed).toMatchObject({ ok: false, error: "access_denied", failures: 1 });
    expect(await linkRow(a)).toMatchObject({ supplier_available: true, consecutive_failures: 1 });
    expect((await sys<{ r: Record<string, any> }>(`SELECT supplier_monitor_finish_page_job(${jobs[0].job_id}, NULL, 'access_denied', 120) AS r`)).r).toMatchObject({ error: "job_not_running" });

    // the owner withdraws permission: the supplier is manual again
    await asUser(OWNER);
    await db.query(`SELECT supplier_monitor_set_page_read('${moda}', false)`);
    expect(await sys(`SELECT integration_method, adapter, page_read_enabled FROM suppliers WHERE code='modaselvim'`)).toEqual({ integration_method: "manual", adapter: null, page_read_enabled: false });
    expect(await auto()).toEqual({ [a]: false, [t]: false });
  });
});
