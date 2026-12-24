// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// Rules: best-seller counts come from orders only; closed stores and suspended
// accounts cannot keep writing; hidden products hide their deals, reviews and
// replies; a reopened cancelled order reserves its stock again or is refused.
const found = readdirSync("drizzle/migrations").find((f) => f.startsWith("0090_"));
const MIGRATION = process.env.MIG_0090 ?? (found ? `drizzle/migrations/${found}` : "scripts/tmp_0090.sql");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = 1, BUYER = 2, SELLER = 3, CLOSED_SELLER = 4, SUSPENDED = 5;
const P1 = 10, P_HIDDEN = 11, P_VAR = 12, VARIANT = 13, ORDER = 20, ORDER2 = 21, CHILD = 22, ITEM = 30, ITEM_VAR = 31, R_OK = 40, R_HIDDEN = 41, R_HP = 42, CONV = 50, MSG = 51;
let db: PGlite;
const asUser = (n: number) =>
  db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','${id(n)}',false); SET ROLE authenticated;`);
const asVisitor = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false); SET ROLE anon;`);
const asSystem = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false);`);
const count = async (sql: string) => Number((await db.query<{ r: number }>(`SELECT count(*) AS r FROM (${sql}) q`)).rows[0].r);
const one = async <T,>(sql: string) => (await db.query<{ r: T }>(sql)).rows[0]?.r;

describe("Security hardening 0090 (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE TYPE app_role AS ENUM ('customer','vendor','moderator','admin','super_admin');
      CREATE TABLE user_roles(user_id uuid, role app_role);
      CREATE TABLE profiles(id uuid PRIMARY KEY, full_name text, avatar_url text, account_status text DEFAULT 'active');
      CREATE TABLE sellers(user_id uuid);
      CREATE TABLE products(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vendor_id uuid, is_active boolean DEFAULT true, moderation_status text DEFAULT 'approved',
        product_type text DEFAULT 'seller', sold_count int DEFAULT 0, stock_quantity int DEFAULT 0, updated_at timestamptz);
      CREATE TABLE product_variants(id uuid PRIMARY KEY, product_id uuid, stock_quantity int, updated_at timestamptz);
      CREATE TABLE product_moderation_log(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid, action text, from_status text, to_status text);
      CREATE TABLE coupons(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vendor_id uuid, code text, used_count int DEFAULT 0, is_active boolean DEFAULT true);
      CREATE TABLE reviews(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid, user_id uuid, rating int, comment text, image_url text, is_hidden boolean DEFAULT false, created_at timestamptz DEFAULT now());
      CREATE TABLE review_replies(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), review_id uuid, vendor_id uuid, reply text);
      CREATE TABLE orders(id uuid PRIMARY KEY, customer_id uuid, vendor_id uuid, parent_order_id uuid, status text);
      CREATE TABLE order_items(id uuid PRIMARY KEY, order_id uuid, vendor_id uuid, product_id uuid, variant_id uuid, quantity int, stock_applied boolean DEFAULT true, stock_restored boolean DEFAULT false);
      CREATE TABLE delivery_ratings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid, user_id uuid, rating int);
      CREATE TABLE daily_deals(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid, is_active boolean DEFAULT true, start_date timestamptz, end_date timestamptz);
      CREATE TABLE conversations(id uuid PRIMARY KEY, customer_id uuid, vendor_id uuid);
      CREATE TABLE messages(id uuid PRIMARY KEY, conversation_id uuid, sender_id uuid, content text, message_type text DEFAULT 'text', file_url text, file_name text,
        reply_to_id uuid, forwarded_from_id uuid, edited_at timestamptz, edit_count int DEFAULT 0, is_pinned boolean DEFAULT false, is_deleted boolean DEFAULT false,
        deleted_by_sender boolean DEFAULT false, is_read boolean DEFAULT false, read_at timestamptz, created_at timestamptz DEFAULT now(), metadata jsonb);
      CREATE TABLE message_attachments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), message_id uuid, storage_path text, file_name text, mime_type text, size_bytes int, kind text);
      CREATE TABLE chat_audit_log(conversation_id uuid, message_id uuid, actor_id uuid, action text);
      CREATE FUNCTION public.has_role(_u uuid, _r app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id=_u AND (role=_r OR (role='super_admin' AND _r='admin'))) $$;
      CREATE FUNCTION public.has_any_admin_role(_u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id=_u AND role IN ('admin','super_admin','moderator')) $$;
      CREATE FUNCTION public.is_active_seller(_u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS (SELECT 1 FROM sellers WHERE user_id=_u) $$;
      CREATE FUNCTION public.current_account_restricted() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM profiles WHERE id=auth.uid() AND account_status IN ('suspended','banned')) $$;
      CREATE FUNCTION public.is_conversation_member(_c uuid, _u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM conversations WHERE id=_c AND (customer_id=_u OR vendor_id=_u)) $$;
      CREATE FUNCTION public.is_feature_enabled(_k text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
      CREATE FUNCTION public.normalize_order_status(_s text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT lower(_s) $$;
      CREATE FUNCTION public.count_sale(_p uuid, _q int) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ UPDATE products SET sold_count = sold_count + _q WHERE id = _p $$;
      CREATE FUNCTION public.guard_non_negative_stock() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.stock_quantity < 0 THEN RAISE EXCEPTION 'NEGATIVE_STOCK'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER t_neg BEFORE UPDATE OF stock_quantity ON products FOR EACH ROW EXECUTE FUNCTION guard_non_negative_stock();
      CREATE FUNCTION public.normalize_variant_product_stock() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
        IF EXISTS (SELECT 1 FROM product_variants WHERE product_id = NEW.id) THEN
          SELECT COALESCE(sum(stock_quantity),0)::int INTO NEW.stock_quantity FROM product_variants WHERE product_id = NEW.id; END IF; RETURN NEW; END $$;
      CREATE TRIGGER zz_norm BEFORE UPDATE OF stock_quantity ON products FOR EACH ROW EXECUTE FUNCTION normalize_variant_product_stock();
      GRANT USAGE ON SCHEMA public, auth TO anon, authenticated;
      GRANT SELECT ON products, reviews, review_replies, daily_deals TO anon, authenticated;
      GRANT INSERT, UPDATE, DELETE ON products, coupons, reviews, review_replies, delivery_ratings TO authenticated;
      GRANT SELECT ON coupons, delivery_ratings, orders TO authenticated;
      ALTER TABLE products ENABLE ROW LEVEL SECURITY; ALTER TABLE coupons ENABLE ROW LEVEL SECURITY; ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;
      ALTER TABLE review_replies ENABLE ROW LEVEL SECURITY; ALTER TABLE delivery_ratings ENABLE ROW LEVEL SECURITY; ALTER TABLE daily_deals ENABLE ROW LEVEL SECURITY;
      CREATE POLICY p_public ON products FOR SELECT USING (is_active AND moderation_status='approved');
      CREATE POLICY p_own_read ON products FOR SELECT USING (auth.uid() = vendor_id);
      CREATE POLICY p_own ON products FOR ALL TO authenticated USING (auth.uid() = vendor_id) WITH CHECK (auth.uid() = vendor_id);
      CREATE POLICY "Vendors can view their own coupons" ON coupons FOR SELECT TO authenticated USING (auth.uid() = vendor_id);
      CREATE POLICY "Vendors can insert their own coupons" ON coupons FOR INSERT TO authenticated WITH CHECK (auth.uid() = vendor_id AND COALESCE(used_count,0)=0);
      CREATE POLICY "Vendors can update their coupons" ON coupons FOR UPDATE TO authenticated USING (auth.uid() = vendor_id) WITH CHECK (auth.uid() = vendor_id);
      CREATE POLICY "Public can view visible reviews" ON reviews FOR SELECT USING (is_hidden = false);
      CREATE POLICY "Authors can view own hidden reviews" ON reviews FOR SELECT TO authenticated USING (user_id = auth.uid());
      CREATE POLICY "Authenticated users can create reviews" ON reviews FOR INSERT WITH CHECK (auth.uid() = user_id);
      CREATE POLICY "Users can update their own reviews" ON reviews FOR UPDATE USING (auth.uid() = user_id);
      CREATE POLICY "Anyone can view review replies" ON review_replies FOR SELECT USING (true);
      CREATE POLICY "Users can view their own delivery ratings" ON delivery_ratings FOR SELECT USING (auth.uid() = user_id);
      CREATE POLICY "Users can update their delivery ratings" ON delivery_ratings FOR UPDATE USING (auth.uid() = user_id)
        WITH CHECK (auth.uid() = user_id AND EXISTS (SELECT 1 FROM orders o WHERE o.id = delivery_ratings.order_id AND o.customer_id = auth.uid()));
      CREATE POLICY "Anyone can view active deals" ON daily_deals FOR SELECT USING (is_active = true AND end_date > now() AND (start_date IS NULL OR start_date <= now()));
    `);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    await db.exec(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon, authenticated; REVOKE ALL ON FUNCTION public.order_reserve_stock_on_reopen() FROM anon, authenticated;`);
  }, 120_000);
  afterAll(async () => { await db.close(); });

  beforeEach(async () => {
    await asSystem();
    await db.exec(`
      TRUNCATE user_roles, profiles, sellers, products, product_variants, product_moderation_log, coupons, reviews, review_replies, orders, order_items,
        delivery_ratings, daily_deals, conversations, messages, message_attachments, chat_audit_log;
      INSERT INTO profiles(id, full_name) SELECT ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'n' FROM generate_series(1,5) g;
      UPDATE profiles SET account_status='suspended' WHERE id='${id(SUSPENDED)}';
      INSERT INTO user_roles VALUES ('${id(OWNER)}','super_admin');
      INSERT INTO sellers VALUES ('${id(SELLER)}');
      INSERT INTO products(id, vendor_id, is_active, moderation_status, stock_quantity) VALUES
        ('${id(P1)}','${id(SELLER)}', true, 'approved', 5), ('${id(P_HIDDEN)}','${id(SELLER)}', false, 'draft', 5), ('${id(P_VAR)}','${id(SELLER)}', true, 'approved', 4);
      INSERT INTO product_variants(id, product_id, stock_quantity) VALUES ('${id(VARIANT)}','${id(P_VAR)}', 4);
      INSERT INTO reviews(id, product_id, user_id, rating, is_hidden) VALUES
        ('${id(R_OK)}','${id(P1)}','${id(BUYER)}',5,false), ('${id(R_HIDDEN)}','${id(P1)}','${id(BUYER)}',1,true), ('${id(R_HP)}','${id(P_HIDDEN)}','${id(BUYER)}',4,false);
      INSERT INTO review_replies(review_id, vendor_id, reply) VALUES ('${id(R_OK)}','${id(SELLER)}','a'), ('${id(R_HIDDEN)}','${id(SELLER)}','b');
      INSERT INTO daily_deals(product_id, end_date) VALUES ('${id(P1)}', now() + interval '1 day'), ('${id(P_HIDDEN)}', now() + interval '1 day');
      INSERT INTO orders(id, customer_id, status) VALUES ('${id(ORDER)}','${id(BUYER)}','delivered'), ('${id(ORDER2)}','${id(BUYER)}','pending');
      INSERT INTO delivery_ratings(order_id, user_id, rating) VALUES ('${id(ORDER)}','${id(BUYER)}',5);
      INSERT INTO conversations VALUES ('${id(CONV)}','${id(SUSPENDED)}','${id(SELLER)}');
      INSERT INTO messages(id, conversation_id, sender_id, content) VALUES ('${id(MSG)}','${id(CONV)}','${id(SUSPENDED)}','hi');
    `);
  });

  it("ignores a seller's own best-seller number and keeps counting real sales", async () => {
    await asUser(SELLER);
    await db.exec(`UPDATE products SET sold_count = 9999 WHERE id='${id(P1)}'`);
    await db.exec(`INSERT INTO products(vendor_id, sold_count) VALUES ('${id(SELLER)}', 5000)`);
    await asSystem();
    expect(await one<number>(`SELECT max(sold_count) AS r FROM products`)).toBe(0);
    await asUser(BUYER);
    await db.query(`SELECT count_sale('${id(P1)}', 2)`);
    await asSystem();
    expect(await one<number>(`SELECT sold_count AS r FROM products WHERE id='${id(P1)}'`)).toBe(2);
  });

  it("lets only open stores and the owner create or change discount codes", async () => {
    await asUser(CLOSED_SELLER);
    await expect(db.exec(`INSERT INTO coupons(vendor_id, code) VALUES ('${id(CLOSED_SELLER)}','X')`)).rejects.toThrow(/row-level security/);
    await asUser(SELLER);
    await db.exec(`INSERT INTO coupons(vendor_id, code) VALUES ('${id(SELLER)}','S')`);
    await asUser(OWNER);
    await db.exec(`INSERT INTO coupons(vendor_id, code) VALUES ('${id(OWNER)}','O')`);
    await asSystem();
    await db.exec(`DELETE FROM sellers`);
    await asUser(SELLER);
    await db.exec(`UPDATE coupons SET is_active = false WHERE code='S'`);
    await asSystem();
    expect(await one<boolean>(`SELECT is_active AS r FROM coupons WHERE code='S'`)).toBe(true);
  });

  it("stops suspended accounts from writing or editing reviews", async () => {
    await asSystem();
    await db.exec(`INSERT INTO reviews(product_id, user_id, rating, comment) VALUES ('${id(P1)}','${id(SUSPENDED)}',3,'old')`);
    await asUser(SUSPENDED);
    await expect(db.exec(`INSERT INTO reviews(product_id, user_id, rating) VALUES ('${id(P1)}','${id(SUSPENDED)}',1)`)).rejects.toThrow(/row-level security/);
    await db.exec(`UPDATE reviews SET comment='new' WHERE user_id='${id(SUSPENDED)}'`);
    await asSystem();
    expect(await count(`SELECT 1 FROM reviews WHERE comment='new'`)).toBe(0);
    await asUser(BUYER);
    await db.exec(`UPDATE reviews SET comment='mine' WHERE id='${id(R_OK)}'`);
    await asSystem();
    expect(await count(`SELECT 1 FROM reviews WHERE comment='mine'`)).toBe(1);
  });

  it("hides store replies to hidden reviews, deals and reviews of hidden products from visitors", async () => {
    await asVisitor();
    expect(await count(`SELECT 1 FROM review_replies`)).toBe(1);
    expect(await count(`SELECT 1 FROM daily_deals`)).toBe(1);
    expect(await count(`SELECT * FROM get_product_reviews('${id(P1)}')`)).toBe(1);
    expect(await count(`SELECT * FROM get_product_reviews('${id(P_HIDDEN)}')`)).toBe(0);
    await asUser(SELLER);
    expect(await count(`SELECT 1 FROM review_replies`)).toBe(2);
    expect(await count(`SELECT 1 FROM daily_deals`)).toBe(2);
    expect(await count(`SELECT * FROM get_product_reviews('${id(P_HIDDEN)}')`)).toBe(1);
    await asUser(OWNER);
    expect(await count(`SELECT * FROM get_product_reviews('${id(P_HIDDEN)}')`)).toBe(1);
  });

  it("keeps a delivery rating on a delivered order", async () => {
    await asUser(BUYER);
    await expect(db.exec(`UPDATE delivery_ratings SET order_id='${id(ORDER2)}'`)).rejects.toThrow(/row-level security/);
    await db.exec(`UPDATE delivery_ratings SET rating = 4`);
    await asSystem();
    expect(await one<number>(`SELECT rating AS r FROM delivery_ratings`)).toBe(4);
  });

  it("refuses chat reading and editing for suspended accounts", async () => {
    await asUser(SUSPENDED);
    expect(await count(`SELECT * FROM list_chat_messages('${id(CONV)}')`)).toBe(0);
    await expect(db.query(`SELECT edit_chat_message('${id(MSG)}','x')`)).rejects.toThrow("account_restricted");
    await asUser(SELLER);
    expect(await count(`SELECT * FROM list_chat_messages('${id(CONV)}')`)).toBe(1);
  });

  it("refuses rejecting a product that is already rejected", async () => {
    await db.exec(`INSERT INTO product_moderation_log(product_id, action, from_status, to_status) VALUES ('${id(P1)}','reject','pending','rejected')`);
    await expect(db.exec(`INSERT INTO product_moderation_log(product_id, action, from_status, to_status) VALUES ('${id(P1)}','reject','rejected','rejected')`))
      .rejects.toThrow("already_rejected");
  });

  it("reserves stock again once when a cancelled order is reopened, and refuses when it is gone", async () => {
    await db.exec(`
      UPDATE orders SET status='cancelled' WHERE id='${id(ORDER2)}';
      INSERT INTO orders(id, customer_id, vendor_id, parent_order_id, status) VALUES ('${id(CHILD)}','${id(BUYER)}','${id(SELLER)}','${id(ORDER2)}','cancelled');
      INSERT INTO order_items(id, order_id, vendor_id, product_id, variant_id, quantity, stock_restored) VALUES
        ('${id(ITEM)}','${id(ORDER2)}','${id(SELLER)}','${id(P1)}', NULL, 3, true), ('${id(ITEM_VAR)}','${id(ORDER2)}','${id(SELLER)}','${id(P_VAR)}','${id(VARIANT)}', 2, true);
    `);
    const stock = () => one<number>(`SELECT stock_quantity AS r FROM products WHERE id='${id(P1)}'`);
    await db.exec(`UPDATE orders SET status='confirmed' WHERE id='${id(ORDER2)}'`);
    expect(await stock()).toBe(2);
    expect(await one<number>(`SELECT stock_quantity AS r FROM product_variants WHERE id='${id(VARIANT)}'`)).toBe(2);
    expect(await one<number>(`SELECT stock_quantity AS r FROM products WHERE id='${id(P_VAR)}'`)).toBe(2);
    await db.exec(`UPDATE orders SET status='confirmed' WHERE id='${id(CHILD)}'`);
    await db.exec(`UPDATE orders SET status='shipped' WHERE id='${id(ORDER2)}'`);
    expect(await stock()).toBe(2);
    expect(await count(`SELECT 1 FROM order_items WHERE stock_restored`)).toBe(0);

    await db.exec(`UPDATE orders SET status='cancelled' WHERE id='${id(ORDER2)}'; UPDATE order_items SET stock_restored = true; UPDATE products SET stock_quantity = 1 WHERE id='${id(P1)}'`);
    await expect(db.exec(`UPDATE orders SET status='confirmed' WHERE id='${id(ORDER2)}'`)).rejects.toThrow("insufficient_stock_to_reopen");
    expect(await stock()).toBe(1);
    expect(await one<string>(`SELECT status AS r FROM orders WHERE id='${id(ORDER2)}'`)).toBe("cancelled");
  });
});
