// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// Rules: visitors read announcement text but not its schedule; seller ratings
// are public only while the store is; only staff read the private banners store.
const MIGRATION = process.env.MIG_0088 ?? `drizzle/migrations/${readdirSync("drizzle/migrations").find((f) => f.startsWith("0088_"))}`;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = 1, BUYER = 2, SELLER = 3, CLOSED_SELLER = 4, OTHER = 5;
let db: PGlite;
const asUser = (n: number) =>
  db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','${id(n)}',false); SET ROLE authenticated;`);
const asVisitor = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false); SET ROLE anon;`);
const count = async (sql: string) => Number((await db.query<{ r: number }>(`SELECT count(*) AS r FROM (${sql}) q`)).rows[0].r);

describe("Announcement schedule, seller ratings and banner files (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE SCHEMA storage;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE TYPE app_role AS ENUM ('customer','vendor','moderator','admin','super_admin');
      CREATE TABLE user_roles(user_id uuid, role app_role);
      CREATE TABLE sellers(user_id uuid);
      CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text);
      CREATE TABLE announcements(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), text text, icon text, is_active boolean DEFAULT true, sort_order int DEFAULT 0,
        start_date timestamptz DEFAULT now(), end_date timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE vendor_ratings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), vendor_id uuid, user_id uuid, rating int);
      CREATE FUNCTION public.has_role(_u uuid, _r app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id=_u AND (role=_r OR (role='super_admin' AND _r='admin'))) $$;
      CREATE FUNCTION public.has_any_admin_role(_u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id=_u AND role IN ('admin','super_admin','moderator')) $$;
      CREATE FUNCTION public.is_active_seller(_u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS (SELECT 1 FROM sellers WHERE user_id=_u) $$;
      REVOKE ALL ON FUNCTION public.is_active_seller(uuid) FROM PUBLIC;
      GRANT USAGE ON SCHEMA public, auth, storage TO anon, authenticated;
      GRANT SELECT ON storage.objects TO anon, authenticated;
      GRANT SELECT, INSERT, UPDATE, DELETE ON announcements, vendor_ratings TO anon, authenticated;
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY; ALTER TABLE announcements ENABLE ROW LEVEL SECURITY; ALTER TABLE vendor_ratings ENABLE ROW LEVEL SECURITY;
      CREATE POLICY banners_read_authenticated ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'banners');
      CREATE POLICY "Anyone can view vendor ratings" ON vendor_ratings FOR SELECT USING (true);
      CREATE POLICY "Admins can manage announcements" ON announcements FOR ALL TO authenticated USING (has_role(auth.uid(),'admin')) WITH CHECK (has_role(auth.uid(),'admin'));
      CREATE POLICY "Anyone can view active announcements" ON announcements FOR SELECT
        USING (is_active = true AND (start_date IS NULL OR start_date <= now()) AND (end_date IS NULL OR end_date > now()));
    `);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    await db.exec(`
      INSERT INTO user_roles VALUES ('${id(OWNER)}','super_admin');
      INSERT INTO sellers VALUES ('${id(SELLER)}');
      INSERT INTO storage.objects(bucket_id, name) VALUES ('banners','a.png');
      INSERT INTO announcements(text, icon, end_date) VALUES ('live','tag', now() + interval '1 day'), ('ended','tag', now() - interval '1 day');
      INSERT INTO vendor_ratings(vendor_id, user_id, rating) VALUES ('${id(SELLER)}','${id(BUYER)}',5), ('${id(CLOSED_SELLER)}','${id(BUYER)}',1), ('${id(OWNER)}','${id(BUYER)}',4);
    `);
  }, 60_000);
  afterAll(async () => { await db.close(); });

  it("shows visitors the live announcement text but never its dates", async () => {
    await asVisitor();
    expect(await count(`SELECT id, text, icon FROM announcements WHERE is_active = true ORDER BY sort_order`)).toBe(1);
    await expect(db.query(`SELECT end_date FROM announcements`)).rejects.toThrow("permission denied");
    await expect(db.query(`SELECT id FROM announcements WHERE end_date > now()`)).rejects.toThrow("permission denied");
    await expect(db.query(`SELECT * FROM announcements`)).rejects.toThrow("permission denied");
    await expect(db.query(`SELECT * FROM admin_list_announcements()`)).rejects.toThrow("permission denied");
    await asUser(BUYER);
    await expect(db.query(`SELECT start_date FROM announcements`)).rejects.toThrow("permission denied");
    await expect(db.query(`SELECT * FROM admin_list_announcements()`)).rejects.toThrow("not_authorized");
  });

  it("lets staff list and edit announcements with their dates", async () => {
    await asUser(OWNER);
    expect(await count(`SELECT end_date FROM admin_list_announcements()`)).toBe(2);
    await db.exec(`INSERT INTO announcements(text, icon, end_date) VALUES ('new','tag', NULL)`);
    await db.exec(`UPDATE announcements SET end_date = now() + interval '2 days' WHERE text = 'new'`);
    expect((await db.query(`UPDATE announcements SET is_active = false WHERE text = 'new' RETURNING id, is_active`)).rows.length).toBe(1);
    await db.exec(`DELETE FROM announcements WHERE text = 'new'`);
    expect(await count(`SELECT 1 FROM admin_list_announcements()`)).toBe(2);
  });

  it("shows seller ratings only while the store is public, plus one's own", async () => {
    await asVisitor();
    expect(await count(`SELECT 1 FROM vendor_ratings`)).toBe(2); // active seller + platform owner
    await asUser(OTHER);
    expect(await count(`SELECT 1 FROM vendor_ratings`)).toBe(2);
    await asUser(BUYER); // wrote all three
    expect(await count(`SELECT 1 FROM vendor_ratings`)).toBe(3);
    await asUser(CLOSED_SELLER);
    expect(await count(`SELECT 1 FROM vendor_ratings WHERE vendor_id = '${id(CLOSED_SELLER)}'`)).toBe(1);
  });

  it("keeps banner files for staff only", async () => {
    await asUser(BUYER);
    expect(await count(`SELECT 1 FROM storage.objects`)).toBe(0);
    await asUser(OWNER);
    expect(await count(`SELECT 1 FROM storage.objects`)).toBe(1);
  });
});
