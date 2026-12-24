// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// Rules: only the owner edits subcategories, a store request starts as pending,
// suspended stores/accounts lose seller records and chat reads, reviews follow
// their product's visibility, a reopened order takes its discounts back, and a
// return cannot claim more units than were bought.
const found = readdirSync("drizzle/migrations").find((f) => f.startsWith("0093_"));
const MIGRATION = process.env.MIG_0093 ?? (found ? `drizzle/migrations/${found}` : "scripts/tmp_0093.sql");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = 1, BUYER = 2, SELLER = 3, CLOSED_SELLER = 4, SUPERVISOR = 5, BANNED = 6, NEWCOMER = 7;
const P_VISIBLE = 10, P_HIDDEN = 11, ORDER = 20, ITEM = 21, COUPON = 30, DEAL = 31;
let db: PGlite;
const asUser = (n: number) =>
  db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','${id(n)}',false); SET ROLE authenticated;`);
const asVisitor = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false); SET ROLE anon;`);
const asSystem = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false);`);
const count = async (sql: string) => Number((await db.query<{ c: number }>(`SELECT count(*)::int c FROM ${sql}`)).rows[0].c);
const one = async <T,>(sql: string) => (await db.query<T>(sql)).rows[0];

describe("Security hardening 0093 (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE TYPE app_role AS ENUM ('customer','vendor','moderator','admin','super_admin');
      CREATE TYPE seller_status AS ENUM ('pending','approved','rejected','suspended');
      CREATE TABLE user_roles(user_id uuid, role app_role);
      CREATE TABLE profiles(id uuid PRIMARY KEY, account_status text DEFAULT 'active', is_banned boolean DEFAULT false);
      CREATE TABLE seller_applications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, status seller_status NOT NULL DEFAULT 'pending',
        rejection_reason text, reviewed_at timestamptz, reviewed_by uuid);
      CREATE FUNCTION public.has_role(_u uuid, _r app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id=_u AND (role=_r OR (_r='admin' AND role='super_admin'))) $$;
      CREATE FUNCTION public.is_active_seller(_u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM seller_applications WHERE user_id=_u AND status='approved') $$;
      CREATE FUNCTION public.current_account_restricted() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM profiles p WHERE p.id=auth.uid() AND (p.is_banned OR p.account_status IN ('suspended','banned'))) $$;
      CREATE TABLE subcategories(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, is_active boolean DEFAULT true);
      CREATE TABLE seller_violations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vendor_id uuid);
      CREATE TABLE stock_movements(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vendor_id uuid);
      CREATE TABLE conversations(id uuid PRIMARY KEY, customer_id uuid, vendor_id uuid);
      CREATE TABLE messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid, body text);
      CREATE TABLE products(id uuid PRIMARY KEY, vendor_id uuid, is_active boolean, return_policy text);
      CREATE TABLE reviews(id uuid PRIMARY KEY, product_id uuid, user_id uuid, is_hidden boolean DEFAULT false);
      CREATE TABLE review_replies(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), review_id uuid, vendor_id uuid);
      CREATE TABLE orders(id uuid PRIMARY KEY, parent_order_id uuid, customer_id uuid, vendor_id uuid, status text, delivered_at timestamptz);
      CREATE TABLE order_items(id uuid PRIMARY KEY, order_id uuid, product_id uuid, vendor_id uuid, quantity int, price numeric, product_name text,
        product_image text, variant_label text, deal_id uuid, sale_units int DEFAULT 0, sale_released boolean DEFAULT false);
      CREATE TABLE coupons(id uuid PRIMARY KEY, used_count int DEFAULT 0);
      CREATE TABLE coupon_redemptions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), coupon_id uuid, order_id uuid, vendor_id uuid, status text, updated_at timestamptz);
      CREATE TABLE daily_deals(id uuid PRIMARY KEY, sold_quantity int DEFAULT 0);
      CREATE TABLE platform_settings(id int PRIMARY KEY, return_window_days int);
      CREATE TABLE return_reasons(code text, is_active boolean);
      CREATE TABLE returns(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), return_number text, order_id uuid, order_item_id uuid, customer_id uuid, vendor_id uuid,
        reason text, notes text, description text, images text[], status text, return_window_days int, refund_amount numeric);
      CREATE TABLE return_items(return_id uuid, order_item_id uuid, product_id uuid, product_name text, product_image text, variant_label text,
        quantity int, unit_price numeric, item_note text);
      CREATE TABLE return_images(return_id uuid, url text, kind text, uploaded_by uuid, uploader_role text);
      CREATE TABLE order_status_history(order_id uuid, status text, note text, changed_by uuid, changed_by_role text);
      GRANT USAGE ON SCHEMA public, auth TO authenticated, anon;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon;
      ALTER TABLE subcategories ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "Admins can manage subcategories" ON subcategories FOR ALL TO authenticated USING (has_role(auth.uid(),'admin') OR has_role(auth.uid(),'moderator')) WITH CHECK (true);
      CREATE POLICY "Platform owner manages subcategories" ON subcategories FOR ALL TO authenticated USING (has_role(auth.uid(),'super_admin')) WITH CHECK (has_role(auth.uid(),'super_admin'));
      CREATE POLICY "Anyone can view active subcategories" ON subcategories FOR SELECT USING (is_active);
      ALTER TABLE seller_applications ENABLE ROW LEVEL SECURITY;
      CREATE POLICY seller_app_owner_insert ON seller_applications FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
      CREATE POLICY seller_app_owner_select ON seller_applications FOR SELECT TO authenticated USING (user_id = auth.uid());
      ALTER TABLE seller_violations ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "Sellers can view their own violations" ON seller_violations FOR SELECT TO authenticated USING (auth.uid() = vendor_id);
      ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "Vendors view their own stock movements" ON stock_movements FOR SELECT TO authenticated USING (vendor_id = auth.uid());
      ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "Users can view their conversations" ON conversations FOR SELECT USING (auth.uid() = customer_id OR auth.uid() = vendor_id);
      ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "Users can view messages in their conversations" ON messages FOR SELECT USING (EXISTS (SELECT 1 FROM conversations c
        WHERE c.id = messages.conversation_id AND (c.customer_id = auth.uid() OR c.vendor_id = auth.uid())));
      ALTER TABLE products ENABLE ROW LEVEL SECURITY;
      CREATE POLICY p_public ON products FOR SELECT USING (is_active);
      CREATE POLICY p_own ON products FOR SELECT USING (auth.uid() = vendor_id);
      ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "Public can view visible reviews" ON reviews FOR SELECT USING (is_hidden = false);
      CREATE POLICY "Authors can view own hidden reviews" ON reviews FOR SELECT TO authenticated USING (user_id = auth.uid());
      ALTER TABLE review_replies ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "Anyone can view review replies" ON review_replies FOR SELECT USING (auth.uid() = vendor_id OR EXISTS (SELECT 1 FROM reviews r WHERE r.id = review_replies.review_id));
    `);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    await db.exec(`CREATE TRIGGER trg_order_promo_reservations AFTER UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION order_promo_reservations();
      GRANT EXECUTE ON FUNCTION create_return_request(uuid,text,text,jsonb,jsonb,text) TO authenticated;`);
  }, 120_000);
  afterAll(async () => { await db.close(); });

  beforeEach(async () => {
    await asSystem();
    await db.exec(`
      TRUNCATE user_roles, profiles, seller_applications, subcategories, seller_violations, stock_movements, conversations, messages, products, reviews,
        review_replies, orders, order_items, coupons, coupon_redemptions, daily_deals, platform_settings, return_reasons, returns, return_items, return_images, order_status_history;
      INSERT INTO user_roles VALUES ('${id(OWNER)}','super_admin'), ('${id(SUPERVISOR)}','moderator');
      INSERT INTO profiles(id, account_status) VALUES ('${id(BUYER)}','active'), ('${id(BANNED)}','suspended');
      INSERT INTO seller_applications(user_id, status) VALUES ('${id(SELLER)}','approved'), ('${id(CLOSED_SELLER)}','suspended');
      INSERT INTO subcategories(name) VALUES ('هواتف');
      INSERT INTO seller_violations(vendor_id) VALUES ('${id(SELLER)}'), ('${id(CLOSED_SELLER)}');
      INSERT INTO stock_movements(vendor_id) VALUES ('${id(SELLER)}'), ('${id(CLOSED_SELLER)}');
      INSERT INTO conversations VALUES ('${id(40)}','${id(BUYER)}','${id(SELLER)}'), ('${id(41)}','${id(BANNED)}','${id(SELLER)}');
      INSERT INTO messages(conversation_id, body) VALUES ('${id(40)}','مرحبا'), ('${id(41)}','مرحبا');
      INSERT INTO products VALUES ('${id(P_VISIBLE)}','${id(SELLER)}',true,null), ('${id(P_HIDDEN)}','${id(SELLER)}',false,null);
      INSERT INTO reviews(id, product_id, user_id) VALUES ('${id(50)}','${id(P_VISIBLE)}','${id(BUYER)}'), ('${id(51)}','${id(P_HIDDEN)}','${id(BUYER)}');
      INSERT INTO review_replies(review_id, vendor_id) VALUES ('${id(50)}','${id(SELLER)}'), ('${id(51)}','${id(SELLER)}');
      INSERT INTO orders VALUES ('${id(ORDER)}',null,'${id(BUYER)}','${id(SELLER)}','pending',now());
      INSERT INTO daily_deals VALUES ('${id(DEAL)}', 3);
      INSERT INTO coupons VALUES ('${id(COUPON)}', 1);
      INSERT INTO order_items(id, order_id, product_id, vendor_id, quantity, price, deal_id, sale_units) VALUES ('${id(ITEM)}','${id(ORDER)}','${id(P_VISIBLE)}','${id(SELLER)}',2,10,'${id(DEAL)}',2);
      INSERT INTO coupon_redemptions(coupon_id, order_id, vendor_id, status) VALUES ('${id(COUPON)}','${id(ORDER)}','${id(SELLER)}','reserved');
      INSERT INTO platform_settings VALUES (1, 7);
      INSERT INTO return_reasons VALUES ('damaged', true);
    `);
  });

  it("lets only the owner edit subcategories", async () => {
    await asUser(SUPERVISOR);
    await db.exec(`UPDATE subcategories SET name='x'`);
    await asUser(OWNER);
    expect(await count(`subcategories WHERE name='x'`)).toBe(0);
    await db.exec(`UPDATE subcategories SET name='y'`);
    expect(await count(`subcategories WHERE name='y'`)).toBe(1);
  });

  it("refuses a store request created as already approved", async () => {
    await asUser(NEWCOMER);
    await expect(db.exec(`INSERT INTO seller_applications(user_id, status) VALUES ('${id(NEWCOMER)}','approved')`)).rejects.toThrow(/row-level security/);
    await expect(db.exec(`INSERT INTO seller_applications(user_id, reviewed_by) VALUES ('${id(NEWCOMER)}','${id(NEWCOMER)}')`)).rejects.toThrow(/row-level security/);
    await db.exec(`INSERT INTO seller_applications(user_id) VALUES ('${id(NEWCOMER)}')`);
    expect((await one<{ ok: boolean }>(`SELECT is_active_seller('${id(NEWCOMER)}') ok`)).ok).toBe(false);
  });

  it("hides violation and stock records from a suspended store", async () => {
    await asUser(SELLER);
    expect(await count("seller_violations")).toBe(1);
    expect(await count("stock_movements")).toBe(1);
    await asUser(CLOSED_SELLER);
    expect(await count("seller_violations")).toBe(0);
    expect(await count("stock_movements")).toBe(0);
  });

  it("hides chats and messages from a suspended account", async () => {
    await asUser(BUYER);
    expect(await count("conversations")).toBe(1);
    expect(await count("messages")).toBe(1);
    await asUser(BANNED);
    expect(await count("conversations")).toBe(0);
    expect(await count("messages")).toBe(0);
  });

  it("shows reviews and replies only while the product is visible", async () => {
    await asVisitor();
    expect(await count("reviews")).toBe(1);
    expect(await count("review_replies")).toBe(1);
    await asUser(SELLER);
    expect(await count("reviews")).toBe(2);
    expect(await count("review_replies")).toBe(2);
    await asUser(BUYER);
    expect(await count("reviews")).toBe(2);
  });

  it("takes the coupon use and sale units back when a cancelled order is reopened", async () => {
    const state = async () => ({
      used: (await one<{ v: number }>(`SELECT used_count v FROM coupons`)).v,
      sold: (await one<{ v: number }>(`SELECT sold_quantity v FROM daily_deals`)).v,
      status: (await one<{ v: string }>(`SELECT status v FROM coupon_redemptions`)).v,
    });
    await db.exec(`UPDATE orders SET status='cancelled'`);
    expect(await state()).toEqual({ used: 0, sold: 1, status: "released" });
    await db.exec(`UPDATE orders SET status='processing'`);
    expect(await state()).toEqual({ used: 1, sold: 3, status: "reserved" });
    await db.exec(`UPDATE orders SET status='shipped'`);
    expect(await state()).toEqual({ used: 1, sold: 3, status: "reserved" });
    await db.exec(`UPDATE orders SET status='delivered'`);
    expect(await state()).toEqual({ used: 1, sold: 3, status: "used" });
  });

  it("refuses a return that repeats a line or exceeds what was bought", async () => {
    await asSystem();
    await db.exec(`UPDATE orders SET status='delivered'`);
    await asUser(BUYER);
    const request = (items: string) =>
      db.query(`SELECT create_return_request('${id(ORDER)}','damaged','وصل المنتج مكسورا تماما','${items}'::jsonb)`);
    const line = (q: number, item = id(ITEM)) => `{"order_item_id":"${item}","quantity":${q}}`;
    await expect(request(`[${line(1)},${line(1, id(ITEM).toUpperCase())}]`)).rejects.toThrow("duplicate_item");
    await expect(request(`[${line(3)}]`)).rejects.toThrow("invalid_quantity");
    await request(`[${line(1)}]`);
    await expect(request(`[${line(1)}]`)).rejects.toThrow("duplicate_return_request");
    await asSystem();
    await db.exec(`UPDATE returns SET status='completed'`);
    await asUser(BUYER);
    await expect(request(`[${line(2)}]`)).rejects.toThrow("invalid_quantity");
    await request(`[${line(1)}]`);
    await asSystem();
    expect(Number((await one<{ v: string }>(`SELECT sum(refund_amount) v FROM returns`)).v)).toBe(20);
  });
});
