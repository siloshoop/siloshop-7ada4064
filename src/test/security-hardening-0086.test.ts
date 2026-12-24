// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// Rules: a cancelled order gives its units back to the best-seller count once;
// staff cannot repeat an approval or reopen into the same state; closed returns
// are final; switched-off catalog rows, other people's chat seats and connection
// details are not readable; ad visits carry the real time; restricted accounts
// cannot edit their profile.
const MIGRATION = process.env.MIG_0086 ?? `drizzle/migrations/${readdirSync("drizzle/migrations").find((f) => f.startsWith("0086_"))}`;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = 1, BUYER = 2, SELLER = 3, OTHER = 4, SUSPENDED = 5;
const P1 = 10, P_HIDDEN = 11, ORDER = 20, ITEM = 21, CAT_ON = 30, CAT_OFF = 31, CONV = 40, APP = 50, RET = 60;
let db: PGlite;

const asUser = (n: number) =>
  db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','${id(n)}',false); SET ROLE authenticated;`);
const asVisitor = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false); SET ROLE anon;`);
const asSystem = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false);`);
const one = async <T = any>(sql: string) => (await db.query<{ r: T }>(sql)).rows[0]?.r as T;
const count = async (sql: string) => Number(await one(`SELECT count(*) AS r FROM (${sql}) q`));

describe("Repeat actions, hidden rows and counts hardening (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE TYPE app_role AS ENUM ('customer','vendor','moderator','admin','super_admin');
      CREATE TYPE user_role AS ENUM ('customer','vendor');
      CREATE TABLE user_roles(user_id uuid, role app_role, UNIQUE(user_id,role));
      CREATE TABLE profiles(id uuid PRIMARY KEY, full_name text, phone text, avatar_url text, role user_role, account_status text DEFAULT 'active', updated_at timestamptz);
      CREATE TABLE seller_applications(id uuid PRIMARY KEY, user_id uuid, status text, reviewed_at timestamptz, reviewed_by uuid, rejection_reason text);
      CREATE TABLE notifications(id uuid DEFAULT gen_random_uuid(), user_id uuid, title text, message text, type text, related_id uuid);
      CREATE TABLE push_devices(user_id uuid);
      CREATE TABLE activity_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, action_type text, action_details jsonb, ip_address text, user_agent text, created_at timestamptz DEFAULT now());
      CREATE TABLE categories(id uuid PRIMARY KEY, is_active boolean NOT NULL DEFAULT true);
      CREATE TABLE subcategories(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), category_id uuid, is_active boolean DEFAULT true);
      CREATE TABLE product_attributes(id uuid PRIMARY KEY, is_active boolean NOT NULL DEFAULT true);
      CREATE TABLE product_attribute_values(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), attribute_id uuid);
      CREATE TABLE products(id uuid PRIMARY KEY, name text, vendor_id uuid, category_id uuid, is_active boolean DEFAULT true, moderation_status text DEFAULT 'approved',
        moderation_reason text, moderation_reason_code text, moderated_at timestamptz, moderated_by uuid, product_type text DEFAULT 'seller', sold_count int DEFAULT 0, updated_at timestamptz);
      CREATE TABLE product_moderation_log(product_id uuid, action text, reason text, performed_by uuid, from_status text, to_status text);
      CREATE TABLE product_questions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid, is_hidden boolean DEFAULT false);
      CREATE TABLE conversations(id uuid PRIMARY KEY, customer_id uuid, vendor_id uuid);
      CREATE TABLE conversation_participants(conversation_id uuid, user_id uuid, last_seen_at timestamptz, unread_count int DEFAULT 0);
      CREATE TABLE ad_analytics(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ad_slot text, user_id uuid, created_at timestamptz DEFAULT now());
      CREATE TABLE orders(id uuid PRIMARY KEY, customer_id uuid, vendor_id uuid, parent_order_id uuid, status text, cancelled_at timestamptz, cancelled_by uuid,
        cancelled_by_role text, cancellation_reason text, updated_at timestamptz);
      CREATE TABLE order_items(id uuid PRIMARY KEY, order_id uuid, vendor_id uuid, product_id uuid, quantity int);
      CREATE TABLE order_status_history(order_id uuid, status text, from_status text, notes text, changed_by uuid, changed_by_role text, ip_address text, user_agent text, is_override boolean);
      CREATE TABLE returns(id uuid PRIMARY KEY, customer_id uuid, vendor_id uuid, status text);
      CREATE FUNCTION public.has_role(_u uuid, _r app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id=_u AND (role=_r OR (role='super_admin' AND _r='admin'))) $$;
      CREATE FUNCTION public.has_any_admin_role(_u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id=_u AND role IN ('admin','super_admin','moderator')) $$;
      CREATE FUNCTION public.actor_admin_role(_u uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT role::text FROM user_roles WHERE user_id=_u LIMIT 1 $$;
      CREATE FUNCTION public.current_account_restricted() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM profiles WHERE id=auth.uid() AND account_status IN ('suspended','banned')) $$;
      CREATE FUNCTION public.is_conversation_member(_c uuid, _u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM conversations WHERE id=_c AND (customer_id=_u OR vendor_id=_u)) $$;
      CREATE FUNCTION public.normalize_order_status(_s text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT lower(_s) $$;
      CREATE FUNCTION public.is_valid_order_status(_s text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT true $$;
      CREATE FUNCTION public.notification_push_eligible(_t text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT false $$;
      CREATE FUNCTION public.bump_product_sold_count() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
        BEGIN UPDATE products SET sold_count = sold_count + NEW.quantity WHERE id = NEW.product_id; RETURN NEW; END $$;
      CREATE TRIGGER trg_bump AFTER INSERT ON order_items FOR EACH ROW EXECUTE FUNCTION bump_product_sold_count();
      CREATE FUNCTION public.ad_analytics_attach_visitor() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
      CREATE TRIGGER ad_analytics_attach_visitor BEFORE INSERT ON ad_analytics FOR EACH ROW EXECUTE FUNCTION ad_analytics_attach_visitor();
      GRANT USAGE ON SCHEMA public, auth TO authenticated, anon;
      GRANT SELECT ON categories, subcategories, product_attributes, product_attribute_values, products, product_questions TO anon, authenticated;
      GRANT SELECT ON conversation_participants, activity_logs TO authenticated; GRANT INSERT ON ad_analytics TO anon, authenticated;
      ALTER TABLE categories ENABLE ROW LEVEL SECURITY; ALTER TABLE subcategories ENABLE ROW LEVEL SECURITY;
      ALTER TABLE product_attributes ENABLE ROW LEVEL SECURITY; ALTER TABLE product_attribute_values ENABLE ROW LEVEL SECURITY;
      ALTER TABLE products ENABLE ROW LEVEL SECURITY; ALTER TABLE product_questions ENABLE ROW LEVEL SECURITY;
      ALTER TABLE conversation_participants ENABLE ROW LEVEL SECURITY; ALTER TABLE ad_analytics ENABLE ROW LEVEL SECURITY; ALTER TABLE activity_logs ENABLE ROW LEVEL SECURITY;
      CREATE POLICY p_ads ON ad_analytics FOR INSERT WITH CHECK (true);
      CREATE POLICY p_logs ON activity_logs FOR SELECT USING (public.has_role(auth.uid(),'admin'));
      CREATE POLICY p_products ON products FOR SELECT USING ((is_active AND moderation_status='approved') OR vendor_id = auth.uid() OR public.has_any_admin_role(auth.uid()));
      CREATE POLICY attributes_public_read ON product_attributes FOR SELECT USING (is_active OR public.has_any_admin_role(auth.uid()));
    `);
    await db.exec(readFileSync(MIGRATION, "utf8"));
  }, 60_000);
  afterAll(async () => { await db.close(); });

  beforeEach(async () => {
    await asSystem();
    await db.exec(`
      TRUNCATE user_roles, profiles, seller_applications, notifications, activity_logs, activity_log_connections, categories, subcategories, product_attributes,
        product_attribute_values, products, product_moderation_log, product_questions, conversations, conversation_participants, ad_analytics, orders, order_items,
        order_status_history, returns;
      INSERT INTO profiles(id, full_name) SELECT ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'n' FROM generate_series(1,5) g;
      UPDATE profiles SET account_status='suspended' WHERE id='${id(SUSPENDED)}';
      INSERT INTO user_roles VALUES ('${id(OWNER)}','super_admin');
      INSERT INTO categories VALUES ('${id(CAT_ON)}', true), ('${id(CAT_OFF)}', false);
      INSERT INTO subcategories(category_id) VALUES ('${id(CAT_ON)}'), ('${id(CAT_OFF)}');
      INSERT INTO products(id, name, vendor_id, category_id, is_active, moderation_status) VALUES
        ('${id(P1)}','a','${id(SELLER)}','${id(CAT_ON)}', true, 'approved'), ('${id(P_HIDDEN)}','b','${id(SELLER)}','${id(CAT_OFF)}', false, 'pending');
      INSERT INTO product_questions(product_id) VALUES ('${id(P1)}'), ('${id(P_HIDDEN)}');
      INSERT INTO orders(id, customer_id, status) VALUES ('${id(ORDER)}','${id(BUYER)}','pending');
      INSERT INTO order_items VALUES ('${id(ITEM)}','${id(ORDER)}','${id(SELLER)}','${id(P1)}', 3);
    `);
  });

  const sold = () => one<number>(`SELECT sold_count AS r FROM products WHERE id='${id(P1)}'`);

  it("gives units back once when an order is cancelled and counts them again when reopened", async () => {
    expect(await sold()).toBe(3);
    await db.exec(`UPDATE orders SET status='cancelled' WHERE id='${id(ORDER)}'`);
    expect(await sold()).toBe(0);
    await db.exec(`UPDATE orders SET status='pending' WHERE id='${id(ORDER)}'; UPDATE orders SET status='cancelled' WHERE id='${id(ORDER)}'`);
    expect(await sold()).toBe(0);
    await db.exec(`UPDATE orders SET status='confirmed' WHERE id='${id(ORDER)}'`);
    expect(await sold()).toBe(3);
    await db.exec(`UPDATE orders SET status='shipped' WHERE id='${id(ORDER)}'`);
    expect(await sold()).toBe(3);
  });

  it("refuses approving a product or a store request that is already approved", async () => {
    await db.exec(`INSERT INTO seller_applications(id, user_id, status) VALUES ('${id(APP)}','${id(SELLER)}','approved')`);
    await asUser(OWNER);
    await expect(db.query(`SELECT admin_moderate_product('${id(P1)}','approve')`)).rejects.toThrow("already_approved");
    await expect(db.query(`SELECT approve_seller_application('${id(APP)}')`)).rejects.toThrow("already_approved");
    await expect(db.query(`SELECT reject_seller_application('${id(APP)}','سبب')`)).rejects.toThrow("application_already_approved");
    await db.query(`SELECT admin_moderate_product('${id(P_HIDDEN)}','approve')`);
    await asSystem();
    expect(await count(`SELECT 1 FROM notifications`)).toBe(1);
  });

  it("refuses reopening an order into the state it already has", async () => {
    await db.exec(`UPDATE orders SET status='delivered' WHERE id='${id(ORDER)}'`);
    await asUser(OWNER);
    await expect(db.query(`SELECT admin_reopen_order('${id(ORDER)}','delivered','سبب')`)).rejects.toThrow("duplicate_status");
    await db.query(`SELECT admin_reopen_order('${id(ORDER)}','shipped','سبب')`);
  });

  it("keeps a completed or cancelled return closed, for staff too", async () => {
    await db.exec(`INSERT INTO returns VALUES ('${id(RET)}','${id(BUYER)}','${id(SELLER)}','completed')`);
    await asUser(OWNER);
    await expect(db.query(`SELECT return_transition('${id(RET)}','approved','ملاحظة')`)).rejects.toThrow("return_closed");
  });

  it("hides switched-off categories, their subcategories, retired option values and questions on unpublished products", async () => {
    await db.exec(`INSERT INTO product_attributes VALUES ('${id(70)}', true), ('${id(71)}', false);
      INSERT INTO product_attribute_values(attribute_id) VALUES ('${id(70)}'), ('${id(71)}');`);
    await asVisitor();
    expect(await count(`SELECT 1 FROM categories`)).toBe(1);
    expect(await count(`SELECT 1 FROM subcategories`)).toBe(1);
    expect(await count(`SELECT 1 FROM product_attribute_values`)).toBe(1);
    expect(await count(`SELECT 1 FROM product_questions`)).toBe(1);
    await asUser(SELLER); // owns a listing in the switched-off category
    expect(await count(`SELECT 1 FROM categories`)).toBe(2);
    expect(await count(`SELECT 1 FROM product_questions`)).toBe(2);
    await asUser(OWNER);
    expect(await count(`SELECT 1 FROM categories`)).toBe(2);
    expect(await count(`SELECT 1 FROM product_attribute_values`)).toBe(2);
  });

  it("shows each chat member only their own seat, and the other side's last seen through the function", async () => {
    await db.exec(`INSERT INTO conversations VALUES ('${id(CONV)}','${id(BUYER)}','${id(SELLER)}');
      INSERT INTO conversation_participants VALUES ('${id(CONV)}','${id(BUYER)}', now(), 2), ('${id(CONV)}','${id(SELLER)}', '2026-01-01', 7);`);
    await asUser(BUYER);
    expect(await count(`SELECT 1 FROM conversation_participants`)).toBe(1);
    expect(await one(`SELECT chat_peer_last_seen('${id(CONV)}','${id(SELLER)}') IS NOT NULL AS r`)).toBe(true);
    await asUser(OTHER);
    expect(await count(`SELECT 1 FROM conversation_participants`)).toBe(0);
    expect(await one(`SELECT chat_peer_last_seen('${id(CONV)}','${id(SELLER)}') IS NULL AS r`)).toBe(true);
  });

  it("stamps ad visits with the real time and keeps connection details out of the activity list", async () => {
    await asVisitor();
    await db.exec(`INSERT INTO ad_analytics(ad_slot, created_at) VALUES ('x', '2020-01-01')`);
    await asSystem();
    expect(await one(`SELECT created_at > now() - interval '1 minute' AS r FROM ad_analytics`)).toBe(true);
    await db.exec(`INSERT INTO activity_logs(user_id, action_type, ip_address, user_agent) VALUES ('${id(OWNER)}','x','1.2.3.4','UA')`);
    expect(await one(`SELECT ip_address IS NULL AND user_agent IS NULL AS r FROM activity_logs`)).toBe(true);
    expect(await one(`SELECT ip_address AS r FROM activity_log_connections`)).toBe("1.2.3.4");
    await asUser(OWNER);
    expect(await count(`SELECT 1 FROM activity_logs`)).toBe(1);
    await expect(db.query(`SELECT * FROM activity_log_connections`)).rejects.toThrow("permission denied");
    await expect(db.query(`SELECT * FROM internal_service_tokens`)).rejects.toThrow("permission denied");
  });

  it("refuses profile edits from a suspended account", async () => {
    await asUser(SUSPENDED);
    await expect(db.query(`SELECT update_own_profile('new')`)).rejects.toThrow("account_restricted");
    await asUser(BUYER);
    await db.query(`SELECT update_own_profile('new')`);
    await asSystem();
    expect(await one(`SELECT full_name AS r FROM profiles WHERE id='${id(BUYER)}'`)).toBe("new");
    expect(await one(`SELECT full_name AS r FROM profiles WHERE id='${id(SUSPENDED)}'`)).toBe("n");
  });
});
