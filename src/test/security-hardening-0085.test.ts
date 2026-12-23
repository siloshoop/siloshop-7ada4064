// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// Rules: suspended or banned accounts lose staff powers, listing management and
// chat attachments; former staff lose chat attachments; coupon use details,
// delivery ratings, tracking settings, future deals and raw ad rows stay with
// the people they belong to; finished orders cannot be cancelled by staff.
const MIGRATION = "drizzle/migrations/0085_security_hardening_accounts_orders_privacy.sql";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = 1, ADMIN = 2, SUSPENDED_ADMIN = 3, BUYER = 4, OTHER_BUYER = 5, SELLER = 6, SUSPENDED_SELLER = 7, EX_ADMIN = 8, SUSPENDED_BUYER = 9;
const CONV = 50, ORDER_MINE = 60, ORDER_OTHER = 61, ORDER_DONE = 62, ITEM = 70, IN_STOCK = 80, SOLD_OUT = 81;
let db: PGlite;

const asUser = (n: number) =>
  db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','${id(n)}',false); SET ROLE authenticated;`);
const asVisitor = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false); SET ROLE anon;`);
const asSystem = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false);`);
const one = async <T = any>(sql: string) => (await db.query<{ r: T }>(sql)).rows[0]?.r as T;
const count = async (sql: string) => Number(await one(`SELECT count(*) AS r FROM (${sql}) q`));

describe("Account, order and privacy hardening (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE SCHEMA storage;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
      CREATE TYPE app_role AS ENUM ('customer','vendor','moderator','admin','super_admin');
      CREATE TABLE user_roles(user_id uuid, role app_role, UNIQUE(user_id,role));
      CREATE TABLE profiles(id uuid PRIMARY KEY, is_banned boolean DEFAULT false, account_status text DEFAULT 'active');
      CREATE TABLE seller_applications(user_id uuid, status text);
      CREATE TABLE conversations(id uuid PRIMARY KEY, customer_id uuid, vendor_id uuid, admin_id uuid, is_blocked boolean DEFAULT false);
      CREATE TABLE message_attachments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid);
      CREATE TABLE message_status(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid);
      CREATE TABLE coupon_redemptions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_id uuid, vendor_id uuid);
      CREATE TABLE orders(id uuid PRIMARY KEY, customer_id uuid, vendor_id uuid, parent_order_id uuid, status text, shipment_tracking_enabled boolean DEFAULT false,
        cancellation_reason text, cancelled_at timestamptz, cancelled_by uuid, cancelled_by_role text, updated_at timestamptz);
      CREATE TABLE order_items(id uuid PRIMARY KEY, order_id uuid, vendor_id uuid);
      CREATE TABLE order_status_history(order_id uuid, status text, notes text);
      CREATE TABLE notifications(user_id uuid, title text, message text, type text, related_id uuid);
      CREATE TABLE delivery_ratings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid, user_id uuid, rating int);
      CREATE TABLE daily_deals(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid, is_active boolean, start_date timestamptz, end_date timestamptz);
      CREATE TABLE ad_analytics(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
      CREATE TABLE account_deletion_requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text, phone text, created_at timestamptz DEFAULT now());
      CREATE TABLE products(id uuid PRIMARY KEY, name text, stock_quantity int);
      CREATE TABLE favorites(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, product_id uuid);
      CREATE FUNCTION public.restore_order_stock(_order uuid, _vendor uuid) RETURNS void LANGUAGE sql AS $$ SELECT $$;
      CREATE FUNCTION public.guard_saved_item_stock() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
        BEGIN IF (SELECT stock_quantity FROM products WHERE id=NEW.product_id) <= 0 THEN RAISE EXCEPTION 'OUT_OF_STOCK'; END IF; RETURN NEW; END $$;
      CREATE FUNCTION public.enforce_deletion_request_rate_limit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE TRIGGER trg_account_deletion_requests_rate_limit BEFORE INSERT ON account_deletion_requests FOR EACH ROW EXECUTE FUNCTION enforce_deletion_request_rate_limit();
      GRANT USAGE ON SCHEMA public, auth, storage TO authenticated, anon;
      GRANT SELECT, INSERT, UPDATE, DELETE ON message_attachments, message_status, coupon_redemptions, delivery_ratings, daily_deals, ad_analytics, favorites TO authenticated;
      GRANT SELECT ON daily_deals TO anon; GRANT INSERT ON account_deletion_requests TO anon, authenticated;
      ALTER TABLE message_attachments ENABLE ROW LEVEL SECURITY; ALTER TABLE message_status ENABLE ROW LEVEL SECURITY;
      ALTER TABLE coupon_redemptions ENABLE ROW LEVEL SECURITY; ALTER TABLE delivery_ratings ENABLE ROW LEVEL SECURITY;
      ALTER TABLE daily_deals ENABLE ROW LEVEL SECURITY; ALTER TABLE ad_analytics ENABLE ROW LEVEL SECURITY; ALTER TABLE favorites ENABLE ROW LEVEL SECURITY;
      GRANT SELECT ON orders TO authenticated; ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "own orders" ON orders FOR SELECT USING (auth.uid() = customer_id);
      CREATE POLICY "own ratings" ON delivery_ratings FOR SELECT USING (auth.uid() = user_id);
      CREATE POLICY "own favorites" ON favorites FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    `);
    await db.exec(readFileSync(MIGRATION, "utf8"));
  }, 60_000);
  afterAll(async () => { await db.close(); });

  beforeEach(async () => {
    await asSystem();
    await db.exec(`
      TRUNCATE user_roles, profiles, seller_applications, conversations, message_attachments, message_status, coupon_redemptions, orders, order_items,
        order_status_history, notifications, delivery_ratings, daily_deals, ad_analytics, account_deletion_requests, products, favorites;
      INSERT INTO profiles(id) SELECT ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid FROM generate_series(1,9) g;
      UPDATE profiles SET account_status='suspended' WHERE id IN ('${id(SUSPENDED_ADMIN)}','${id(SUSPENDED_SELLER)}','${id(SUSPENDED_BUYER)}');
      INSERT INTO user_roles VALUES ('${id(OWNER)}','super_admin'),('${id(ADMIN)}','admin'),('${id(SUSPENDED_ADMIN)}','admin'),('${id(SUSPENDED_SELLER)}','vendor');
      INSERT INTO seller_applications VALUES ('${id(SELLER)}','approved'),('${id(SUSPENDED_SELLER)}','approved');
      INSERT INTO conversations VALUES ('${id(CONV)}','${id(BUYER)}','${id(SELLER)}','${id(EX_ADMIN)}',false);
      INSERT INTO message_attachments(conversation_id) VALUES ('${id(CONV)}');
      INSERT INTO coupon_redemptions(customer_id,vendor_id) VALUES ('${id(BUYER)}','${id(SELLER)}');
      INSERT INTO orders(id,customer_id,vendor_id,status,shipment_tracking_enabled) VALUES
        ('${id(ORDER_MINE)}','${id(BUYER)}','${id(SELLER)}','delivered',true),
        ('${id(ORDER_OTHER)}','${id(OTHER_BUYER)}','${id(SELLER)}','delivered',false),
        ('${id(ORDER_DONE)}','${id(BUYER)}','${id(SELLER)}','completed',false);
      INSERT INTO order_items VALUES ('${id(ITEM)}','${id(ORDER_MINE)}','${id(SELLER)}');
      INSERT INTO delivery_ratings(order_id,user_id,rating) VALUES ('${id(ORDER_MINE)}','${id(BUYER)}',5);
      INSERT INTO daily_deals(is_active,start_date,end_date) VALUES (true, now() - interval '1 hour', now() + interval '1 day'), (true, now() + interval '1 day', now() + interval '2 days');
      INSERT INTO ad_analytics(user_id) VALUES ('${id(BUYER)}');
      INSERT INTO products VALUES ('${id(IN_STOCK)}','in',3),('${id(SOLD_OUT)}','out',0);
      INSERT INTO favorites(user_id,product_id) VALUES ('${id(BUYER)}','${id(IN_STOCK)}');
    `);
  });

  it("a suspended staff account loses its staff powers; active staff keep them", async () => {
    await asSystem();
    expect(await one(`SELECT has_role('${id(ADMIN)}','admin') AS r`)).toBe(true);
    expect(await one(`SELECT has_role('${id(OWNER)}','admin') AS r`)).toBe(true);
    expect(await one(`SELECT has_role('${id(SUSPENDED_ADMIN)}','admin') AS r`)).toBe(false);
    expect(await one(`SELECT has_role('${id(SUSPENDED_ADMIN)}','moderator') AS r`)).toBe(false);
    expect(await one(`SELECT has_any_admin_role('${id(SUSPENDED_ADMIN)}') AS r`)).toBe(false);
    expect(await one(`SELECT has_any_admin_role('${id(ADMIN)}') AS r`)).toBe(true);
    await db.exec(`UPDATE profiles SET is_banned=true WHERE id='${id(OWNER)}'`);
    expect(await one(`SELECT has_role('${id(OWNER)}','super_admin') AS r`)).toBe(false);
  });

  it("a seller whose account is suspended cannot manage listings", async () => {
    await asSystem();
    expect(await one(`SELECT is_active_seller('${id(SELLER)}') AS r`)).toBe(true);
    expect(await one(`SELECT is_active_seller('${id(SUSPENDED_SELLER)}') AS r`)).toBe(false);
  });

  it("chat attachments: participants yes; suspended participants and former staff no", async () => {
    const path = `${id(CONV)}/photo.jpg`;
    await asUser(BUYER);
    expect(await count(`SELECT 1 FROM message_attachments`)).toBe(1);
    expect(await one(`SELECT can_access_conversation_file('${path}') AS r`)).toBe(true);
    await asUser(EX_ADMIN);
    expect(await count(`SELECT 1 FROM message_attachments`)).toBe(0);
    expect(await one(`SELECT can_access_conversation_file('${path}') AS r`)).toBe(false);
    await asSystem();
    await db.exec(`UPDATE profiles SET account_status='suspended' WHERE id='${id(BUYER)}'`);
    await asUser(BUYER);
    expect(await count(`SELECT 1 FROM message_attachments`)).toBe(0);
    expect(await one(`SELECT can_access_conversation_file('${path}') AS r`)).toBe(false);
    await asUser(ADMIN);
    expect(await count(`SELECT 1 FROM message_attachments`)).toBe(1);
    await asUser(SUSPENDED_ADMIN);
    expect(await count(`SELECT 1 FROM message_attachments`)).toBe(0);
  });

  it("coupon use details are read by the buyer and the owner, not the seller", async () => {
    await asUser(BUYER); expect(await count(`SELECT 1 FROM coupon_redemptions`)).toBe(1);
    await asUser(OWNER); expect(await count(`SELECT 1 FROM coupon_redemptions`)).toBe(1);
    await asUser(SELLER); expect(await count(`SELECT 1 FROM coupon_redemptions`)).toBe(0);
  });

  it("a delivery rating cannot be moved to another customer's order", async () => {
    await asUser(BUYER);
    await expect(db.query(`UPDATE delivery_ratings SET order_id='${id(ORDER_OTHER)}'`)).rejects.toThrow(/row-level security/);
    expect((await db.query(`UPDATE delivery_ratings SET rating=4`)).affectedRows).toBe(1);
    expect((await db.query(`UPDATE delivery_ratings SET order_id='${id(ORDER_DONE)}'`)).affectedRows).toBe(1);
  });

  it("the tracking setting of an order item is answered only for its buyer, seller or staff", async () => {
    await asUser(BUYER); expect(await one(`SELECT order_item_tracking_enabled('${id(ITEM)}') AS r`)).toBe(true);
    await asUser(SELLER); expect(await one(`SELECT order_item_tracking_enabled('${id(ITEM)}') AS r`)).toBe(true);
    await asUser(ADMIN); expect(await one(`SELECT order_item_tracking_enabled('${id(ITEM)}') AS r`)).toBe(true);
    await asUser(OTHER_BUYER); expect(await one(`SELECT order_item_tracking_enabled('${id(ITEM)}') AS r`)).toBe(false);
  });

  it("visitors see a deal only after its start date", async () => {
    await asVisitor();
    expect(await count(`SELECT 1 FROM daily_deals`)).toBe(1);
  });

  it("raw ad-tracking rows are read by the owner only", async () => {
    await asUser(ADMIN); expect(await count(`SELECT 1 FROM ad_analytics`)).toBe(0);
    await asUser(OWNER); expect(await count(`SELECT 1 FROM ad_analytics`)).toBe(1);
  });

  it("staff cannot cancel a completed order but can cancel an open one", async () => {
    await asSystem();
    await db.exec(`UPDATE orders SET status='confirmed' WHERE id='${id(ORDER_OTHER)}'`);
    await asUser(ADMIN);
    await expect(db.query(`SELECT admin_cancel_order('${id(ORDER_DONE)}','x')`)).rejects.toThrow(/order_not_cancellable/);
    await db.query(`SELECT admin_cancel_order('${id(ORDER_OTHER)}','x')`);
    await asSystem();
    expect(await one(`SELECT status AS r FROM orders WHERE id='${id(ORDER_DONE)}'`)).toBe("completed");
    expect(await one(`SELECT status AS r FROM orders WHERE id='${id(ORDER_OTHER)}'`)).toBe("cancelled");
  });

  it("a backdated deletion request is stored with the real time", async () => {
    await asVisitor();
    await db.query(`INSERT INTO account_deletion_requests(email, created_at) VALUES ('a@b.co', now() - interval '2 days')`);
    await asSystem();
    expect(await count(`SELECT 1 FROM account_deletion_requests WHERE created_at > now() - interval '1 minute'`)).toBe(1);
  });

  it("a saved favorite cannot be switched to a sold-out product", async () => {
    await asUser(BUYER);
    await expect(db.query(`UPDATE favorites SET product_id='${id(SOLD_OUT)}'`)).rejects.toThrow(/OUT_OF_STOCK/);
  });
});
