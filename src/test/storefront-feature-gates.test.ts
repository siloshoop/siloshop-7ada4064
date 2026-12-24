// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// Runs the real storefront-gates migration against an isolated PostgreSQL with stand-in
// tables that copy the live access rules (owner-only writes on feature_flags and categories).
const MIGRATION = readdirSync("drizzle/migrations").filter((f) => /^\d+_storefront_feature_gates\.sql$/.test(f)).map((f) => `drizzle/migrations/${f}`);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = 1, SELLER = 2, MODERATOR = 3, CAT_A = 51, CAT_B = 52, EXISTING = 70;
let db: PGlite;

const asUser = (n: number) => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','${id(n)}',false); SET ROLE authenticated;`);
const asSystem = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false);`);
const insertAs = async (who: number, section: string, cat: number | null) => {
  await asUser(who);
  return db.query(`INSERT INTO products (vendor_id, listing_section, category_id) VALUES ('${id(who)}','${section}',${cat ? `'${id(cat)}'` : "NULL"}) RETURNING id`);
};
const flag = async (key: string, on: boolean) => { await asUser(OWNER); await db.query(`UPDATE feature_flags SET enabled=${on} WHERE key='${key}'`); };
const category = async (cat: number, on: boolean) => { await asUser(OWNER); await db.query(`UPDATE categories SET homepage_enabled=${on} WHERE id='${id(cat)}'`); };

describe("storefront feature gates (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    expect(MIGRATION).toHaveLength(1);
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO PUBLIC;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT CASE WHEN nullif(current_setting('request.jwt.claim.sub',true),'') IS NULL THEN NULL ELSE 'authenticated' END $$;
      CREATE TYPE app_role AS ENUM ('customer','vendor','moderator','admin','super_admin');
      CREATE TABLE user_roles (user_id uuid, role app_role);
      CREATE FUNCTION has_role(_u uuid, _r app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id=_u AND role=_r) $$;
      CREATE TABLE feature_flags (key text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false, label_ar text NOT NULL, description text);
      ALTER TABLE feature_flags ENABLE ROW LEVEL SECURITY;
      CREATE POLICY admin_read ON feature_flags FOR SELECT USING (has_role(auth.uid(),'super_admin') OR has_role(auth.uid(),'moderator'));
      CREATE POLICY owner_update ON feature_flags FOR UPDATE USING (has_role(auth.uid(),'super_admin')) WITH CHECK (has_role(auth.uid(),'super_admin'));
      CREATE FUNCTION is_feature_enabled(_key text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT COALESCE((SELECT enabled FROM feature_flags WHERE key=_key), false) $$;
      CREATE TABLE categories (id uuid PRIMARY KEY, name_ar text, is_active boolean NOT NULL DEFAULT true);
      ALTER TABLE categories ENABLE ROW LEVEL SECURITY;
      CREATE POLICY read_all ON categories FOR SELECT USING (true);
      CREATE POLICY owner_all ON categories FOR ALL USING (has_role(auth.uid(),'super_admin')) WITH CHECK (has_role(auth.uid(),'super_admin'));
      CREATE TABLE products (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vendor_id uuid, listing_section text NOT NULL DEFAULT 'new', category_id uuid, price numeric DEFAULT 1);
      GRANT SELECT, UPDATE ON feature_flags, categories TO authenticated;
      GRANT SELECT, INSERT, UPDATE ON products TO authenticated;
      INSERT INTO user_roles VALUES ('${id(OWNER)}','super_admin'), ('${id(SELLER)}','vendor'), ('${id(MODERATOR)}','moderator');
      INSERT INTO categories (id, name_ar) VALUES ('${id(CAT_A)}','أ'), ('${id(CAT_B)}','ب');
      INSERT INTO products (id, vendor_id, listing_section, category_id) VALUES ('${id(EXISTING)}','${id(SELLER)}','new','${id(CAT_A)}');
    `);
    await db.exec(readFileSync(MIGRATION[0], "utf8"));
  });
  afterAll(async () => { await db.close(); });

  it("starts with every section, Shop by Category and every category switched off", async () => {
    await asSystem();
    const flags = (await db.query<{ key: string; enabled: boolean }>(`SELECT key, enabled FROM feature_flags ORDER BY key`)).rows;
    expect(flags).toEqual([
      { key: "listing_new", enabled: false }, { key: "listing_used", enabled: false },
      { key: "listing_wholesale", enabled: false }, { key: "shop_by_category", enabled: false },
    ]);
    expect((await db.query(`SELECT 1 FROM categories WHERE homepage_enabled`)).rows).toHaveLength(0);
  });

  it("keeps the existing product and lets its seller edit it without moving it", async () => {
    await asUser(SELLER);
    const r = await db.query(`UPDATE products SET price=5, listing_section=listing_section, category_id=category_id WHERE id='${id(EXISTING)}' RETURNING id`);
    expect(r.rows).toHaveLength(1);
  });

  it("refuses a seller's new product in a switched-off section", async () => {
    await expect(insertAs(SELLER, "new", null)).rejects.toThrow(/LISTING_SECTION_DISABLED/);
    await expect(insertAs(MODERATOR, "used", null)).rejects.toThrow(/LISTING_SECTION_DISABLED/);
  });

  it("refuses a seller moving a product into a switched-off section or category", async () => {
    await asUser(SELLER);
    await expect(db.query(`UPDATE products SET listing_section='wholesale' WHERE id='${id(EXISTING)}'`)).rejects.toThrow(/LISTING_SECTION_DISABLED/);
    await expect(db.query(`UPDATE products SET category_id='${id(CAT_B)}' WHERE id='${id(EXISTING)}'`)).rejects.toThrow(/CATEGORY_DISABLED/);
  });

  it("does not let sellers or supervisors change the switches", async () => {
    for (const who of [SELLER, MODERATOR]) {
      await asUser(who);
      expect((await db.query(`UPDATE feature_flags SET enabled=true WHERE key='listing_new' RETURNING key`)).rows).toHaveLength(0);
      expect((await db.query(`UPDATE categories SET homepage_enabled=true RETURNING id`)).rows).toHaveLength(0);
    }
  });

  it("accepts a seller's product once the owner switches the section and category on, and refuses again when off", async () => {
    await flag("listing_new", true);
    await expect(insertAs(SELLER, "new", CAT_A)).rejects.toThrow(/CATEGORY_DISABLED/);
    await category(CAT_A, true);
    expect((await insertAs(SELLER, "new", CAT_A)).rows).toHaveLength(1);
    await expect(insertAs(SELLER, "used", CAT_A)).rejects.toThrow(/LISTING_SECTION_DISABLED/);
    await flag("listing_new", false);
    await expect(insertAs(SELLER, "new", CAT_A)).rejects.toThrow(/LISTING_SECTION_DISABLED/);
    await category(CAT_A, false);
  });

  it("lets the owner add products regardless of the switches", async () => {
    expect((await insertAs(OWNER, "wholesale", CAT_B)).rows).toHaveLength(1);
  });
});
