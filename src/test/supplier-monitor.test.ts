// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// Rules of the Smart Supplier Monitor, run against an isolated PostgreSQL with
// five SiloShop-owned test products and one independent seller product.
// every supplier-monitor migration, in order, so these rules are always checked against the newest functions
const MIGRATIONS = readdirSync("drizzle/migrations").filter((f) => /^\d+_(?:supplier_|fix_supplier_)/.test(f)).sort().map((f) => `drizzle/migrations/${f}`);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = 1, SELLER = 2, MODERATOR = 3;
const P = [11, 12, 13, 14, 15]; // SiloShop-owned
const SELLER_PRODUCT = 20, FAKE_PLATFORM = 21;
const V = { blackS: 101, blackM: 102, blackL: 103, sellerV: 120 };
let db: PGlite;
let trendyol = "";

const asUser = (n: number) =>
  db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','${id(n)}',false); SET ROLE authenticated;`);
const asSystem = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false);`);
const one = async <T = Record<string, unknown>>(sql: string) => (await db.query<T>(sql)).rows[0];
const sys = async <T = Record<string, unknown>>(sql: string) => { await asSystem(); return one<T>(sql); };
const obs = (price: number, available = true, variants?: Record<string, boolean>, currency = "TRY") =>
  JSON.stringify({ price, currency, available, ...(variants ? { variants: Object.entries(variants).map(([key, a]) => ({ key, available: a })) } : {}) });
const link = async (product: number, url = `https://www.trendyol.com/x-p-${product}`) => {
  await asUser(OWNER);
  return (await one<{ l: string }>(`SELECT supplier_monitor_link_product('${id(product)}','${trendyol}','${url}') AS l`)).l;
};
const check = async (l: string, o: string) => {
  await asUser(OWNER);
  return (await one<{ r: Record<string, unknown> }>(`SELECT supplier_monitor_manual_check('${l}','${o}'::jsonb) AS r`)).r;
};
const settings = async (master: boolean, apply: boolean) => {
  await asUser(OWNER);
  await db.query(`SELECT supplier_monitor_update_settings(${master}, ${apply}, 15)`);
};
const pricing = async (product: number, o: Partial<Record<string, string | number | null>>) => {
  const d = { price_mode: "manual", margin_mode: "automatic", margin: 25, profit: 0, ship_mode: "manual", ship: 7, ship_cur: "USD", other: 0, other_cur: "USD", prot: 0, manual_price: null, ...o };
  await asUser(OWNER);
  return (await one<{ r: Record<string, unknown> }>(`SELECT supplier_monitor_save_pricing('${id(product)}','${d.price_mode}','${d.margin_mode}',${d.margin},${d.profit},'${d.ship_mode}',${d.ship},'${d.ship_cur}',${d.other},'${d.other_cur}',${d.prot},${d.manual_price}) AS r`)).r;
};
const rate = async (base: string, quote: string, value: number, confirm = false) => {
  await asUser(OWNER);
  await db.query(`SELECT supplier_monitor_set_fx_rate('${base}','${quote}',${value},NULL,${confirm})`);
};
const product = (n: number) => sys<{ price: string; is_active: boolean; moderation_status: string; purchase_enabled: boolean; currency: string }>(
  `SELECT price, is_active, moderation_status, purchase_enabled, currency FROM products WHERE id='${id(n)}'`);
const variantActive = async (n: number) => (await sys<{ is_active: boolean }>(`SELECT is_active FROM product_variants WHERE id='${id(n)}'`)).is_active;
const mapVariants = async (l: string, m: Record<number, string>) => {
  await asUser(OWNER);
  await db.query(`SELECT supplier_monitor_set_variant_map('${l}','${JSON.stringify(Object.entries(m).map(([v, key]) => ({ variant_id: id(Number(v)), key })))}'::jsonb)`);
};

describe("Smart Supplier Monitor (isolated PostgreSQL)", () => {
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
  }, 120_000);
  afterAll(async () => { await db.close(); });

  beforeEach(async () => {
    await asSystem();
    await db.exec(`
      DROP TRIGGER IF EXISTS flip ON products;
      ALTER TABLE supplier_monitor_events DISABLE TRIGGER USER; ALTER TABLE supplier_fx_rates DISABLE TRIGGER USER;
      TRUNCATE supplier_check_jobs, supplier_monitor_events, supplier_fx_rates, supplier_variant_links, supplier_product_pricing,
        supplier_product_links, notifications, product_variants, products, user_roles CASCADE;
      ALTER TABLE supplier_monitor_events ENABLE TRIGGER USER; ALTER TABLE supplier_fx_rates ENABLE TRIGGER USER;
      DELETE FROM suppliers WHERE code NOT IN ('trendyol','modaselvim','hepsiburada');
      UPDATE supplier_monitor_settings SET master_enabled=false, apply_changes=false, tick_minutes=15, last_tick_at=NULL;
      INSERT INTO user_roles VALUES ('${id(OWNER)}','super_admin'), ('${id(SELLER)}','vendor'), ('${id(MODERATOR)}','moderator');
      INSERT INTO products(id, vendor_id, name, price, currency, product_type, is_active, moderation_status) VALUES
        ('${id(P[0])}','${id(OWNER)}','فستان اختبار 1',100,'USD','platform',false,'draft'),
        ('${id(P[1])}','${id(OWNER)}','فستان اختبار 2',100,'USD','platform',true,'approved'),
        ('${id(P[2])}','${id(OWNER)}','فستان اختبار 3',50000,'SYP','platform',false,'pending'),
        ('${id(P[3])}','${id(OWNER)}','فستان اختبار 4',100,'USD','platform',false,'approved'),
        ('${id(P[4])}','${id(OWNER)}','فستان اختبار 5',100,'USD','platform',true,'approved'),
        ('${id(SELLER_PRODUCT)}','${id(SELLER)}','منتج بائع',70,'USD','seller',true,'approved'),
        ('${id(FAKE_PLATFORM)}','${id(SELLER)}','منتج بلا مالك موثّق',70,'USD','platform',true,'approved');
      INSERT INTO product_variants(id, product_id, attributes, price) VALUES
        ('${id(V.blackS)}','${id(P[0])}','{"اللون":"أسود","المقاس":"S"}',100),
        ('${id(V.blackM)}','${id(P[0])}','{"اللون":"أسود","المقاس":"M"}',100),
        ('${id(V.blackL)}','${id(P[0])}','{"اللون":"أسود","المقاس":"L"}',120),
        ('${id(V.sellerV)}','${id(SELLER_PRODUCT)}','{"المقاس":"M"}',70);
    `);
  });

  it("is owner-only and refuses every product SiloShop does not own", async () => {
    for (const who of [SELLER, MODERATOR]) {
      await asUser(who);
      await expect(db.query(`SELECT supplier_monitor_link_product('${id(P[0])}','${trendyol}','https://www.trendyol.com/a')`)).rejects.toThrow("NOT_AUTHORIZED");
      await expect(db.query(`SELECT supplier_monitor_overview()`)).rejects.toThrow("NOT_AUTHORIZED");
      await expect(db.query(`SELECT supplier_monitor_update_settings(true,true,15)`)).rejects.toThrow("NOT_AUTHORIZED");
      await expect(db.query(`SELECT supplier_monitor_set_fx_rate('USD','SYP',1)`)).rejects.toThrow("NOT_AUTHORIZED");
      expect((await db.query(`SELECT 1 FROM suppliers`)).rows.length).toBe(0); // hidden by row rules
      await expect(db.query(`SELECT supplier_monitor_tick()`)).rejects.toThrow(/permission denied/);
      await expect(db.query(`SELECT supplier_monitor_apply_observation('${id(1)}','{}'::jsonb,'manual','x')`)).rejects.toThrow(/permission denied/);
      await expect(db.query(`UPDATE supplier_monitor_settings SET master_enabled=true`)).rejects.toThrow(/permission denied/);
    }
    await asUser(OWNER);
    for (const p of [SELLER_PRODUCT, FAKE_PLATFORM]) {
      await expect(db.query(`SELECT supplier_monitor_link_product('${id(p)}','${trendyol}','https://www.trendyol.com/a')`)).rejects.toThrow("OWNERSHIP_NOT_VERIFIED");
      await expect(pricing(p, {})).rejects.toThrow("OWNERSHIP_NOT_VERIFIED");
    }
    await expect(db.query(`SELECT supplier_monitor_link_product('${id(P[0])}','${trendyol}','https://evil.example.com/a')`)).rejects.toThrow("URL_NOT_FROM_SUPPLIER");
    await expect(db.query(`SELECT supplier_monitor_link_product('${id(P[0])}','${trendyol}','https://www.trendyol.com/a','https://www.trendyol.com/feed')`)).rejects.toThrow("SUPPLIER_HAS_NO_AUTOMATIC_SOURCE");
  });

  it("stops if a linked product later stops being SiloShop-owned", async () => {
    const l = await link(P[0]);
    await mapVariants(l, { [V.blackS]: "S" });
    await settings(true, true);
    await asSystem();
    await db.exec(`UPDATE products SET product_type='seller', vendor_id='${id(SELLER)}' WHERE id='${id(P[0])}'`);
    const r = await check(l, obs(500, false));
    expect(r.error).toBe("ownership_not_verified");
    expect(await variantActive(V.blackS)).toBe(true);
    expect((await sys<{ n: number }>(`SELECT count(*)::int n FROM supplier_monitor_events WHERE result='refused'`)).n).toBe(1);
  });

  it("calculates the owner's example exactly: 1,000 TRY + 7 USD at 25% = 108,500 SYP", async () => {
    await rate("TRY", "SYP", 2.8); await rate("USD", "SYP", 12000);
    const l = await link(P[2]);
    await check(l, obs(1000));
    const c = await pricing(P[2], { margin: 25, ship: 7, ship_cur: "USD" });
    expect(c).toMatchObject({ ok: true, selling_currency: "SYP", syp_unit: "new", supplier_cost: 2800, total_cost: 86800, target_profit: 21700, selling_price: 108500 });
    expect((c.shipping as { converted: number }).converted).toBe(84000);
    expect((c.fx as { source: string }[]).every((f) => f.source === "manual")).toBe(true);
    // manual price mode: the selling price is never overwritten, but the loss is flagged
    expect((await product(P[2])).price).toBe("50000");
    expect(c.unprofitable).toBe(true);
    expect((await sys<{ n: number }>(`SELECT count(*)::int n FROM notifications WHERE staff_event_key LIKE 'supplier:loss:%'`)).n).toBe(1);
  });

  it("converts TRY costs to a USD price through a reversed rate and rounds up to the cent", async () => {
    await rate("USD", "TRY", 43); // 1 USD = 43 TRY
    const l = await link(P[0]);
    await check(l, obs(1000));
    const c = await pricing(P[0], { margin: 30, ship: 5, ship_cur: "USD", other: 86, other_cur: "TRY" });
    // 1000/43 + 5 + 86/43 = 30.2558...; x1.3 = 39.3325... -> 39.34
    expect(c.selling_price).toBe(39.34);
    expect((c.fx as { reversed: boolean }[])[0].reversed).toBe(true);
    // a fixed profit instead of a percentage
    expect((await pricing(P[0], { margin_mode: "manual", profit: 10, ship: 5, other: 86, other_cur: "TRY" })).selling_price).toBe(40.26);
    // protection margin applies to converted costs only
    expect((await pricing(P[0], { margin: 0, ship: 5, other: 0, prot: 10 })).selling_price).toBe(30.59);
  });

  it("never prices from a missing, stale or old-unit exchange rate", async () => {
    const l = await link(P[0]);
    await settings(false, true);
    await check(l, obs(1000));
    const c = await pricing(P[0], { price_mode: "automatic" });
    expect(c).toMatchObject({ ok: false, error: "fx_rate_missing:TRY/USD" });
    expect((await product(P[0])).price).toBe("100");
    await asSystem();
    await db.exec(`INSERT INTO supplier_fx_rates(base_currency, quote_currency, rate, source, effective_at) VALUES ('USD','TRY',43,'manual', now() - interval '30 days')`);
    expect((await pricing(P[0], { price_mode: "automatic" })).error).toBe("fx_rate_stale:TRY/USD");
    expect((await product(P[0])).price).toBe("100");
    await expect(db.exec(`INSERT INTO supplier_fx_rates(base_currency, quote_currency, rate, source, syp_unit) VALUES ('USD','SYP',14500,'manual','old')`)).rejects.toThrow();
    await expect(db.exec(`INSERT INTO supplier_fx_rates(base_currency, quote_currency, rate, source) VALUES ('USD','SYP',145,'manual')`)).rejects.toThrow();
    await rate("USD", "SYP", 145);
    await expect(rate("USD", "SYP", 14500)).rejects.toThrow("RATE_CHANGE_TOO_LARGE");
    await asSystem();
    await expect(db.exec(`UPDATE supplier_fx_rates SET rate=1`)).rejects.toThrow("SUPPLIER_HISTORY_IS_PERMANENT");
    await expect(db.exec(`DELETE FROM supplier_monitor_events`)).rejects.toThrow("SUPPLIER_HISTORY_IS_PERMANENT");
  });

  it("only watches in safe mode, then switches off just the unavailable option", async () => {
    const l = await link(P[0]);
    await mapVariants(l, { [V.blackS]: "S", [V.blackM]: "M", [V.blackL]: "L" });
    const before = await product(P[0]);
    const r1 = await check(l, obs(900, true, { S: true, M: false, L: true }));
    expect(r1).toMatchObject({ ok: true, applied: false, options_disabled: 0, options_observed: 1 });
    expect(await variantActive(V.blackM)).toBe(true);
    expect((await sys<{ result: string }>(`SELECT result FROM supplier_monitor_events WHERE event_type='variant_disabled'`)).result).toBe("observed");

    await settings(false, true);
    const r2 = await check(l, obs(900, true, { S: true, M: false, L: true }));
    expect(r2).toMatchObject({ options_disabled: 1 });
    expect([await variantActive(V.blackS), await variantActive(V.blackM), await variantActive(V.blackL)]).toEqual([true, false, true]);
    expect(await variantActive(V.sellerV)).toBe(true);
    expect(await product(P[0])).toEqual(before); // price and draft status untouched
    // same answer again changes nothing and logs no second switch-off
    await check(l, obs(900, true, { S: true, M: false, L: true }));
    expect((await sys<{ n: number }>(`SELECT count(*)::int n FROM supplier_monitor_events WHERE event_type='variant_disabled' AND result='applied'`)).n).toBe(1);
  });

  it("restores only options it switched off itself and keeps manual decisions", async () => {
    const l = await link(P[0]);
    await mapVariants(l, { [V.blackS]: "S", [V.blackM]: "M" });
    await settings(false, true);
    await check(l, obs(900, true, { S: true, M: false }));
    await asSystem();
    await db.exec(`UPDATE product_variants SET is_active=false WHERE id='${id(V.blackS)}'`); // the owner's own switch-off
    await check(l, obs(900, true, { S: false, M: false }));
    const r = await check(l, obs(900, true, { S: true, M: true }));
    expect(r).toMatchObject({ options_enabled: 1, options_skipped_manual: 1 });
    expect([await variantActive(V.blackS), await variantActive(V.blackM)]).toEqual([false, true]);
    // owner switches an option back on while the supplier still has none: the monitor leaves it on
    await check(l, obs(900, true, { S: true, M: false }));
    await asSystem();
    await db.exec(`UPDATE product_variants SET is_active=true WHERE id='${id(V.blackM)}'`);
    await check(l, obs(900, true, { S: true, M: false }));
    expect(await variantActive(V.blackM)).toBe(true);
  });

  it("treats an option the supplier did not report as unknown, and a whole unavailable product as sold out without unpublishing", async () => {
    const l = await link(P[1]);
    await asSystem();
    await db.exec(`INSERT INTO product_variants(id, product_id, attributes, price) VALUES ('${id(131)}','${id(P[1])}','{"المقاس":"S"}',100), ('${id(132)}','${id(P[1])}','{"المقاس":"M"}',100)`);
    await mapVariants(l, { 131: "S", 132: "M" });
    await settings(false, true);
    const r = await check(l, obs(900, true, { S: true }));
    expect(r).toMatchObject({ options_not_reported: 1, options_disabled: 0 });
    expect(await variantActive(132)).toBe(true);
    expect((await sys<{ needs_review: boolean }>(`SELECT needs_review FROM supplier_product_links`)).needs_review).toBe(true);
    await check(l, obs(900, false));
    expect([await variantActive(131), await variantActive(132)]).toEqual([false, false]);
    expect(await product(P[1])).toMatchObject({ is_active: true, moderation_status: "approved", purchase_enabled: true, price: "100" });
  });

  it("never reads a failed or unclear check as out of stock", async () => {
    const l = await link(P[0]);
    await mapVariants(l, { [V.blackS]: "S" });
    await settings(false, true);
    await check(l, obs(900, true, { S: true }));
    for (const bad of [obs(37.58, true, { S: false }, "EUR"), `{"available":false}`, `{"price":"captcha","currency":"TRY","available":false}`,
      `{"price":900,"currency":"TRY"}`, `{"price":900,"currency":"TRY","available":true,"variants":[{"key":"S"}]}`]) {
      expect((await check(l, bad)).ok).toBe(false);
    }
    expect(await variantActive(V.blackS)).toBe(true);
    const row = await sys<{ supplier_price: string; supplier_available: boolean; consecutive_failures: number; needs_review: boolean; late: boolean }>(
      `SELECT supplier_price, supplier_available, consecutive_failures, needs_review, next_check_at > now() + interval '1 hour' AS late FROM supplier_product_links`);
    expect(row).toMatchObject({ supplier_price: "900", supplier_available: true, consecutive_failures: 5, needs_review: true, late: true });
    // one alert a day, not one per failure
    expect((await sys<{ n: number }>(`SELECT count(*)::int n FROM notifications WHERE staff_event_key LIKE 'supplier:failed:%'`)).n).toBe(1);
    // recovery
    await check(l, obs(900, true, { S: true }));
    expect((await sys<{ consecutive_failures: number; last_error: string | null }>(`SELECT consecutive_failures, last_error FROM supplier_product_links`))).toMatchObject({ consecutive_failures: 0, last_error: null });
  });

  it("updates an automatic price only when changes are allowed, and can undo it", async () => {
    await rate("USD", "TRY", 40);
    const l = await link(P[0]);
    await check(l, obs(1000));
    await pricing(P[0], { price_mode: "automatic", margin: 20, ship: 5 }); // (25+5)*1.2 = 36, observe only
    expect((await product(P[0])).price).toBe("100");
    expect((await sys<{ result: string }>(`SELECT result FROM supplier_monitor_events WHERE event_type='selling_price'`)).result).toBe("observed");

    await settings(false, true);
    await check(l, obs(1200)); // (30+5)*1.2 = 42
    expect(await product(P[0])).toMatchObject({ price: "42", is_active: false, moderation_status: "draft", currency: "USD" });
    const variants = (await db.query<{ price: string }>(`SELECT price FROM product_variants WHERE product_id='${id(P[0])}' ORDER BY id`)).rows.map((x) => x.price);
    expect(variants).toEqual(["42", "42", "120"]); // an option with its own price keeps it
    const ev = await sys<{ id: number; old_value: { price: number }; snapshot: { owned: boolean; calculation: { fx: unknown[] } } }>(
      `SELECT id, old_value, snapshot FROM supplier_monitor_events WHERE event_type='selling_price' AND result='applied'`);
    expect(ev.old_value.price).toBe(100);
    expect(ev.snapshot.owned).toBe(true);

    await asUser(OWNER);
    await db.query(`SELECT supplier_monitor_rollback(${ev.id})`);
    expect((await product(P[0])).price).toBe("100");
    expect((await sys<{ price_mode: string }>(`SELECT price_mode FROM supplier_product_pricing`)).price_mode).toBe("manual");
    await asUser(OWNER);
    await expect(db.query(`SELECT supplier_monitor_rollback(${ev.id})`)).rejects.toThrow("ALREADY_UNDONE");
    await check(l, obs(1500)); // manual now: the price stays
    expect((await product(P[0])).price).toBe("100");
  });

  it("keeps the three manual/automatic switches independent", async () => {
    await rate("USD", "TRY", 40);
    const l = await link(P[3]);
    await asUser(OWNER);
    await db.query(`SELECT supplier_monitor_save_supplier('${trendyol}','trendyol','Trendyol','https://www.trendyol.com','manual',NULL,'active',ARRAY['trendyol.com'],'TRY',15,120,'TRY',NULL)`);
    await check(l, obs(1000));
    for (const price_mode of ["manual", "automatic"]) for (const ship_mode of ["manual", "automatic"]) for (const margin_mode of ["manual", "automatic"]) {
      const c = await pricing(P[3], { price_mode, ship_mode, margin_mode, margin: 20, profit: 9, ship: 5 });
      const cost = 25 + (ship_mode === "automatic" ? 3 : 5);
      expect(c).toMatchObject({ ok: true, total_cost: cost, selling_price: margin_mode === "automatic" ? cost * 1.2 : cost + 9, price_mode });
      const saved = await sys<Record<string, string>>(`SELECT price_mode, shipping_mode, margin_mode FROM supplier_product_pricing`);
      expect(saved).toEqual({ price_mode, shipping_mode: ship_mode, margin_mode });
    }
    expect((await product(P[3])).price).toBe("100"); // safe mode throughout
    // the internal cost never becomes a customer fee
    expect(await sys(`SELECT platform_free_shipping, shipping_mode FROM products WHERE id='${id(P[3])}'`)).toEqual({ platform_free_shipping: true, shipping_mode: "free" });
    // an exact owner price is saved only in manual mode
    await expect(pricing(P[3], { price_mode: "automatic", manual_price: 60 })).rejects.toThrow("MANUAL_PRICE_NEEDS_MANUAL_MODE");
    await pricing(P[3], { price_mode: "manual", manual_price: 60 });
    expect((await product(P[3])).price).toBe("60");
  });

  it("refuses any change that would move a product's publication status", async () => {
    await rate("USD", "TRY", 40);
    const l = await link(P[4]);
    await check(l, obs(1000));
    await pricing(P[4], { price_mode: "automatic", margin: 20, ship: 5 });
    await settings(false, true);
    await asSystem();
    await db.exec(`
      CREATE OR REPLACE FUNCTION flip() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.price <> OLD.price THEN NEW.is_active := false; END IF; RETURN NEW; END $$;
      CREATE TRIGGER flip BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION flip();`);
    await expect(check(l, obs(1200))).rejects.toThrow("PUBLICATION_STATUS_CHANGED");
    expect(await product(P[4])).toMatchObject({ price: "100", is_active: true });
    expect((await sys<{ supplier_price: string }>(`SELECT supplier_price FROM supplier_product_links`)).supplier_price).toBe("1000");
  });

  it("runs in the background only when switched on, without duplicate jobs, and recovers stuck ones", async () => {
    await asUser(OWNER);
    const feedSupplier = (await one<{ s: string }>(`SELECT supplier_monitor_save_supplier(NULL,'feed_test','مورد بملف بيانات','https://shop.example.com','official_feed','json_feed','active',ARRAY['shop.example.com'],'TRY',15,NULL,NULL,NULL) AS s`)).s;
    const auto = (await one<{ l: string }>(`SELECT supplier_monitor_link_product('${id(P[0])}','${feedSupplier}','https://shop.example.com/p/1','https://feeds.shop.example.com/p/1.json') AS l`)).l;
    const manual = await link(P[1]);
    await expect(db.query(`SELECT supplier_monitor_queue_check('${manual}')`)).rejects.toThrow("MANUAL_MONITORING_ONLY");
    await expect(db.query(`SELECT supplier_monitor_queue_check('${auto}')`)).rejects.toThrow("MONITOR_IS_OFF");

    expect((await sys<{ r: { ran: boolean } }>(`SELECT supplier_monitor_tick() AS r`)).r.ran).toBe(false);
    expect((await sys<{ n: number }>(`SELECT count(*)::int n FROM supplier_check_jobs`)).n).toBe(0);

    await settings(true, false);
    expect((await sys<{ r: Record<string, number> }>(`SELECT supplier_monitor_tick() AS r`)).r).toMatchObject({ ran: true, queued: 1, manual_due: 1 });
    expect((await sys<{ r: Record<string, number> }>(`SELECT supplier_monitor_tick() AS r`)).r).toMatchObject({ queued: 0, manual_due: 0 });
    await asUser(OWNER);
    expect((await one<{ r: { already_waiting: boolean } }>(`SELECT supplier_monitor_queue_check('${auto}') AS r`)).r.already_waiting).toBe(true);
    expect((await sys<{ n: number }>(`SELECT count(*)::int n FROM supplier_check_jobs`)).n).toBe(1);
    await expect(db.exec(`INSERT INTO supplier_check_jobs(link_id) VALUES ('${auto}')`)).rejects.toThrow(/duplicate key/);

    const jobs = (await one<{ j: { job_id: number; feed_url: string; adapter: string }[] }>(`SELECT supplier_monitor_claim_jobs(10) AS j`)).j;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ adapter: "json_feed", feed_url: "https://feeds.shop.example.com/p/1.json" });
    expect((await one<{ j: unknown[] }>(`SELECT supplier_monitor_claim_jobs(10) AS j`)).j).toHaveLength(0);
    expect((await one<{ r: { ok: boolean } }>(`SELECT supplier_monitor_finish_job(${jobs[0].job_id}, '${obs(800)}'::jsonb, NULL, 420) AS r`)).r.ok).toBe(true);
    expect((await one<{ r: { error: string } }>(`SELECT supplier_monitor_finish_job(${jobs[0].job_id}, '${obs(1)}'::jsonb, NULL, 1) AS r`)).r.error).toBe("job_not_running");
    expect(await one(`SELECT supplier_price, origin FROM supplier_product_links l JOIN supplier_monitor_events e ON e.link_id=l.id AND e.event_type='check' WHERE l.id='${auto}'`))
      .toEqual({ supplier_price: "800", origin: "automatic" });

    // a worker that dies mid-check: the job is closed as failed and nothing about the product changes
    await db.exec(`UPDATE supplier_product_links SET next_check_at = now() - interval '1 minute' WHERE id='${auto}'`);
    await db.query(`SELECT supplier_monitor_tick()`);
    await db.query(`SELECT supplier_monitor_claim_jobs(10)`);
    await db.exec(`UPDATE supplier_check_jobs SET started_at = now() - interval '20 minutes' WHERE status='running'`);
    expect((await one<{ r: { recovered: number } }>(`SELECT supplier_monitor_tick() AS r`)).r.recovered).toBe(1);
    expect(await one(`SELECT supplier_price, supplier_available, last_error FROM supplier_product_links WHERE id='${auto}'`))
      .toEqual({ supplier_price: "800", supplier_available: true, last_error: "worker_timeout" });

    // paused links and a switched-off monitor queue nothing
    await asUser(OWNER);
    await db.query(`SELECT supplier_monitor_set_link('${auto}','paused')`);
    await asSystem();
    await db.exec(`UPDATE supplier_product_links SET next_check_at = now() - interval '1 minute'`);
    expect((await one<{ r: { queued: number } }>(`SELECT supplier_monitor_tick() AS r`)).r.queued).toBe(0);
  });

  it("removing a link keeps the product, and the history stays", async () => {
    const l = await link(P[0]);
    await check(l, obs(900));
    await asUser(OWNER);
    await db.query(`SELECT supplier_monitor_remove_link('${l}')`);
    expect((await sys<{ n: number }>(`SELECT count(*)::int n FROM products WHERE id='${id(P[0])}'`)).n).toBe(1);
    expect((await sys<{ n: number }>(`SELECT count(*)::int n FROM supplier_monitor_events WHERE product_id='${id(P[0])}' AND link_id IS NULL`)).n).toBeGreaterThan(2);
    const seller = await sys(`SELECT price, is_active, moderation_status FROM products WHERE id='${id(SELLER_PRODUCT)}'`);
    expect(seller).toEqual({ price: "70", is_active: true, moderation_status: "approved" });
  });
});
