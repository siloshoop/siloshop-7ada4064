// @vitest-environment node
/// <reference types="node" />
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// Rule: a private product photo opens only for its seller, staff and people with an order for that product.
const MIGRATION = `drizzle/migrations/${readdirSync("drizzle/migrations").find((f) => f.endsWith("_private_hidden_product_photos_access.sql"))}`;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SELLER = 1, BUYER = 2, STRANGER = 3, STAFF = 4, OTHER_SELLER = 5, LINKED_SELLER = 6;
const link = (path: string) => `https://x.example/storage/v1/object/public/product-images/${path}`;
const MAIN = `${id(SELLER)}/main.jpg`, EXTRA = `${id(SELLER)}/extra.jpg`, COLOR = `${id(SELLER)}/variants/red.jpg`;
const OLD_SNAPSHOT = `${id(SELLER)}/old.jpg`, UNSOLD = `${id(SELLER)}/unsold.jpg`;
let db: PGlite;

const visible = async (user: number | null) => {
  await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','${user ? id(user) : ""}',false); SET ROLE ${user ? "authenticated" : "anon"};`);
  const { rows } = await db.query<{ name: string }>("SELECT name FROM storage.objects ORDER BY name");
  return rows.map((row) => row.name);
};

describe("private product photos (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE SCHEMA storage;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE TABLE storage.objects(bucket_id text, name text); ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      GRANT USAGE ON SCHEMA public, auth, storage TO anon, authenticated; GRANT SELECT ON storage.objects TO anon, authenticated;
      CREATE TABLE products(id uuid, vendor_id uuid, image_url text, images text[]);
      CREATE TABLE product_variants(product_id uuid, image_url text);
      CREATE TABLE orders(id uuid, customer_id uuid);
      CREATE TABLE order_items(order_id uuid, product_id uuid, vendor_id uuid, product_image text);
      CREATE FUNCTION public.has_any_admin_role(_u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT _u = '${id(STAFF)}' $$;
      CREATE FUNCTION public.prepare_seller_deletion(_uid uuid, _scope text) RETURNS text LANGUAGE plpgsql AS $$ BEGIN
        RETURN (SELECT string_agg(bucket_id, ',') FROM storage.objects WHERE (split_part(name,'/',1)=_uid::text AND bucket_id IN ('product-images','seller-documents','store-assets'))); END $$;
      INSERT INTO products VALUES
        ('${id(10)}','${id(SELLER)}','${link(MAIN)}',ARRAY['${link(EXTRA)}']),
        ('${id(11)}','${id(SELLER)}','${link(UNSOLD)}',NULL),
        ('${id(12)}','${id(LINKED_SELLER)}','${link(UNSOLD)}',NULL);
      INSERT INTO product_variants VALUES ('${id(10)}','${link(COLOR)}');
      INSERT INTO orders VALUES ('${id(20)}','${id(BUYER)}');
      INSERT INTO order_items VALUES ('${id(20)}','${id(10)}','${id(SELLER)}','${link(OLD_SNAPSHOT)}');
      INSERT INTO storage.objects SELECT 'product-images-hidden', unnest(ARRAY['${MAIN}','${EXTRA}','${COLOR}','${OLD_SNAPSHOT}','${UNSOLD}']);
      ${readFileSync(MIGRATION, "utf8")}`);
  }, 60_000);
  afterAll(async () => { await db.close(); });

  const all = [MAIN, EXTRA, COLOR, OLD_SNAPSHOT, UNSOLD].sort();
  it("opens every photo for its seller and staff", async () => {
    expect(await visible(SELLER)).toEqual(all);
    expect(await visible(STAFF)).toEqual(all);
  });
  it("opens only the ordered product's photos for the buyer", async () => {
    expect(await visible(BUYER)).toEqual(all.filter((path) => path !== UNSOLD));
  });
  it("opens a photo for a seller whose own product uses it", async () => {
    expect(await visible(LINKED_SELLER)).toEqual([UNSOLD]);
  });
  it("opens nothing for visitors, other buyers and other sellers", async () => {
    expect(await visible(STRANGER)).toEqual([]);
    expect(await visible(OTHER_SELLER)).toEqual([]);
    expect(await visible(null)).toEqual([]);
  });
  it("includes private photos in permanent store deletion", async () => {
    await db.exec("RESET ROLE");
    const { rows } = await db.query<{ r: string }>(`SELECT prepare_seller_deletion('${id(SELLER)}','store') r`);
    expect(rows[0]?.r).toContain("product-images-hidden");
  });
});
