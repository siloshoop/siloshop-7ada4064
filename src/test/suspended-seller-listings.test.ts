// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// Rule: a seller manages listings only while their store application is
// approved and not suspended. Suspension must hold on the server, not just in
// the seller screens.
const MIGRATION = "drizzle/migrations/0083_suspended_sellers_cannot_manage_listings.sql";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ACTIVE = 1, SUSPENDED = 2, NO_APPLICATION = 3, ADMIN = 4;
const P_ACTIVE = 101, P_SUSPENDED = 102, P_LEGACY = 103;
let db: PGlite;

const asUser = (n: number) =>
  db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','${id(n)}',false); SET ROLE authenticated;`);
const asSystem = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false);`);
const affected = async (sql: string) => (await db.query(sql)).affectedRows ?? 0;
const sysOne = async <T = any>(sql: string) => { await asSystem(); return (await db.query<{ r: T }>(sql)).rows[0]?.r as T; };

describe("Suspended sellers cannot manage listings (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE TYPE app_role AS ENUM ('customer','vendor','moderator','admin','super_admin');
      CREATE TYPE user_role AS ENUM ('customer','vendor');
      CREATE TABLE user_roles(user_id uuid, role app_role, UNIQUE(user_id,role));
      CREATE TABLE profiles(id uuid PRIMARY KEY, role user_role);
      CREATE TABLE seller_applications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, status text);
      CREATE TABLE products(id uuid PRIMARY KEY, vendor_id uuid, product_type text DEFAULT 'seller', price numeric DEFAULT 10, stock_quantity int DEFAULT 5, is_active boolean DEFAULT true, moderation_status text DEFAULT 'draft', moderation_reason text, moderation_reason_code text, updated_at timestamptz DEFAULT now());
      CREATE TABLE product_moderation_log(product_id uuid, action text, reason text, performed_by uuid, from_status text, to_status text);
      CREATE TABLE daily_deals(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid);
      CREATE TABLE quantity_discounts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_id uuid);
      CREATE FUNCTION public.has_role(_user_id uuid, _role app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM user_roles WHERE user_id=_user_id AND role=_role) $$;
      GRANT USAGE ON SCHEMA public, auth TO authenticated, anon;
      GRANT SELECT, INSERT, UPDATE, DELETE ON products, daily_deals, quantity_discounts TO authenticated;
      GRANT SELECT ON profiles TO authenticated;
      GRANT SELECT ON daily_deals, quantity_discounts TO anon;
      ALTER TABLE products ENABLE ROW LEVEL SECURITY;
      ALTER TABLE daily_deals ENABLE ROW LEVEL SECURITY;
      ALTER TABLE quantity_discounts ENABLE ROW LEVEL SECURITY;
      CREATE POLICY "Vendors can view their own products regardless of status" ON products FOR SELECT USING (auth.uid() = vendor_id);
      CREATE POLICY "Anyone can view active deals" ON daily_deals FOR SELECT USING (true);
    `);
    await db.exec(readFileSync(MIGRATION, "utf8"));
  });
  afterAll(async () => { await db.close(); });

  beforeEach(async () => {
    await asSystem();
    await db.exec(`
      TRUNCATE user_roles, profiles, seller_applications, products, product_moderation_log, daily_deals, quantity_discounts;
      INSERT INTO profiles VALUES ('${id(ACTIVE)}','vendor'),('${id(SUSPENDED)}','vendor'),('${id(NO_APPLICATION)}','vendor'),('${id(ADMIN)}','customer');
      INSERT INTO user_roles VALUES ('${id(ADMIN)}','admin');
      INSERT INTO seller_applications(user_id,status) VALUES ('${id(ACTIVE)}','approved'),('${id(SUSPENDED)}','suspended');
      INSERT INTO products(id,vendor_id) VALUES ('${id(P_ACTIVE)}','${id(ACTIVE)}'),('${id(P_SUSPENDED)}','${id(SUSPENDED)}'),('${id(P_LEGACY)}','${id(NO_APPLICATION)}');
    `);
  });

  it("lets an approved seller add, edit and delete their products", async () => {
    await asUser(ACTIVE);
    expect(await affected(`INSERT INTO products(id,vendor_id) VALUES ('${id(201)}','${id(ACTIVE)}')`)).toBe(1);
    expect(await affected(`UPDATE products SET price=20 WHERE id='${id(P_ACTIVE)}'`)).toBe(1);
    expect(await affected(`DELETE FROM products WHERE id='${id(201)}'`)).toBe(1);
  });

  it("blocks a suspended seller from adding, editing or deleting products directly", async () => {
    await asUser(SUSPENDED);
    await expect(db.query(`INSERT INTO products(id,vendor_id) VALUES ('${id(202)}','${id(SUSPENDED)}')`)).rejects.toThrow(/row-level security/);
    expect(await affected(`UPDATE products SET price=1 WHERE id='${id(P_SUSPENDED)}'`)).toBe(0);
    expect(await affected(`DELETE FROM products WHERE id='${id(P_SUSPENDED)}'`)).toBe(0);
    expect(await sysOne<string>(`SELECT price::text AS r FROM products WHERE id='${id(P_SUSPENDED)}'`)).toBe("10");
  });

  it("still lets a suspended seller see their own products", async () => {
    await asUser(SUSPENDED);
    expect((await db.query(`SELECT id FROM products`)).rows).toHaveLength(1);
  });

  it("blocks a vendor profile that has no approved store application", async () => {
    await asUser(NO_APPLICATION);
    expect(await affected(`UPDATE products SET price=1 WHERE id='${id(P_LEGACY)}'`)).toBe(0);
  });

  it("blocks the suspended seller's bulk update, submit-for-review and ownership check", async () => {
    await asUser(SUSPENDED);
    await expect(db.query(`SELECT public.seller_bulk_update_products(ARRAY['${id(P_SUSPENDED)}']::uuid[], NULL, 99, NULL)`)).rejects.toThrow(/not_authorized/);
    await expect(db.query(`SELECT public.vendor_submit_product_for_review('${id(P_SUSPENDED)}')`)).rejects.toThrow(/not_authorized/);
    expect((await db.query<{ r: boolean }>(`SELECT public.product_can_manage('${id(P_SUSPENDED)}') AS r`)).rows[0].r).toBe(false);
    expect(await sysOne<number>(`SELECT stock_quantity AS r FROM products WHERE id='${id(P_SUSPENDED)}'`)).toBe(5);
  });

  it("keeps the same actions working for an approved seller and for admins", async () => {
    await asUser(ACTIVE);
    expect((await db.query<{ r: number }>(`SELECT public.seller_bulk_update_products(ARRAY['${id(P_ACTIVE)}']::uuid[], NULL, 99, NULL) AS r`)).rows[0].r).toBe(1);
    await db.query(`SELECT public.vendor_submit_product_for_review('${id(P_ACTIVE)}')`);
    expect((await db.query<{ r: boolean }>(`SELECT public.product_can_manage('${id(P_ACTIVE)}') AS r`)).rows[0].r).toBe(true);
    await asUser(ADMIN);
    expect((await db.query<{ r: boolean }>(`SELECT public.product_can_manage('${id(P_SUSPENDED)}') AS r`)).rows[0].r).toBe(true);
  });

  it("blocks a suspended seller from adding deals or quantity discounts, and allows an approved one", async () => {
    await asUser(SUSPENDED);
    await expect(db.query(`INSERT INTO daily_deals(product_id) VALUES ('${id(P_SUSPENDED)}')`)).rejects.toThrow(/row-level security/);
    await expect(db.query(`INSERT INTO quantity_discounts(product_id) VALUES ('${id(P_SUSPENDED)}')`)).rejects.toThrow(/row-level security/);
    await asUser(ACTIVE);
    expect(await affected(`INSERT INTO daily_deals(product_id) VALUES ('${id(P_ACTIVE)}')`)).toBe(1);
    expect(await affected(`INSERT INTO quantity_discounts(product_id) VALUES ('${id(P_ACTIVE)}')`)).toBe(1);
  });

  it("restores access once the seller is reactivated", async () => {
    await asSystem();
    await db.exec(`UPDATE seller_applications SET status='approved' WHERE user_id='${id(SUSPENDED)}'`);
    await asUser(SUSPENDED);
    expect(await affected(`UPDATE products SET price=30 WHERE id='${id(P_SUSPENDED)}'`)).toBe(1);
  });

  it("visitors can still read deals without an error", async () => {
    await asSystem();
    await db.exec(`INSERT INTO daily_deals(product_id) VALUES ('${id(P_ACTIVE)}'); RESET ROLE; SET ROLE anon;`);
    expect((await db.query(`SELECT id FROM daily_deals`)).rows).toHaveLength(1);
  });
});
