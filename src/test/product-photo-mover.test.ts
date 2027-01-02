// @vitest-environment node
/// <reference types="node" />
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";
import { HIDDEN_BUCKET, movePhotos, PUBLIC_BUCKET, type PhotoMove } from "../../supabase/functions/product-photo-visibility/mover";

// Rule: a photo is private only while no public product (or ad, category, profile...) uses it.
const MIGRATION = `drizzle/migrations/${readdirSync("drizzle/migrations").find((f) => f.endsWith("_automatic_private_product_photos.sql"))}`;
const RECHECK = `drizzle/migrations/${readdirSync("drizzle/migrations").find((f) => f.endsWith("_ad_and_showroom_photo_recheck.sql"))}`;
const U = "00000000-0000-4000-8000-000000000001";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const link = (p: string) => `https://x.example/storage/v1/object/public/product-images/${U}/${p}`;
let db: PGlite;

const rows = async <T,>(sql: string) => (await db.query<T>(sql)).rows;
const moves = async () => Object.fromEntries(
  (await rows<PhotoMove>("SELECT * FROM product_photo_moves(500)")).map((m) => [m.path.replace(`${U}/`, ""), m.hide]));
const requests = async () => (await rows<{ n: number }>("SELECT count(*)::int n FROM net.calls"))[0].n;

describe("which product photos are private (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    const two = (t: string, a: string, b: string) => `CREATE TABLE ${t}(${a} text, ${b} text);`;
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '${id(9)}'::uuid $$;
      CREATE FUNCTION has_any_admin_role(_u uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
      CREATE TABLE orders(id uuid, customer_id uuid); CREATE TABLE order_items(order_id uuid, product_id uuid, vendor_id uuid, product_image text);
      CREATE SCHEMA storage; CREATE SCHEMA net; CREATE SCHEMA extensions;
      CREATE TABLE storage.objects(bucket_id text, name text, created_at timestamptz DEFAULT now() - interval '3 days');
      CREATE TABLE net.calls(headers jsonb);
      CREATE FUNCTION net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO net.calls VALUES (headers) RETURNING 1::bigint $$;
      CREATE TABLE internal_service_tokens(name text, token text);
      CREATE TABLE feature_flags(key text, enabled boolean); INSERT INTO feature_flags VALUES ('platform_marketplace', false);
      CREATE FUNCTION is_feature_enabled(_k text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT enabled FROM feature_flags WHERE key=_k $$;
      CREATE TABLE products(id uuid, image_url text, images text[], is_active boolean, moderation_status text, product_type text DEFAULT 'seller', price int, vendor_id uuid);
      CREATE TABLE product_variants(product_id uuid, image_url text);
      CREATE TABLE native_ads(image_url text); CREATE TABLE profiles(avatar_url text); CREATE TABLE partners(logo_url text); CREATE TABLE reviews(image_url text);
      ${two("brands", "logo_url", "banner_url")}${two("categories", "image_url", "banner_url")}${two("subcategories", "image_url", "banner_url")}
      ${two("seller_applications", "logo_url", "cover_image_url")}${two("showroom_items", "logo_url", "cover_image_url")}
      ${readFileSync(MIGRATION, "utf8")}
      ${readFileSync(RECHECK, "utf8")}
      INSERT INTO products(id,image_url,images,is_active,moderation_status,product_type) VALUES
        ('${id(1)}','${link("live.jpg")}',ARRAY['${link("shared.jpg")}'],true,'approved','seller'),
        ('${id(2)}','${link("off.jpg")}',ARRAY['${link("shared.jpg")}','${link("ad.jpg")}'],false,'approved','seller'),
        ('${id(3)}','${link("pending.jpg")}',NULL,true,'pending','seller'),
        ('${id(4)}','${link("platform.jpg")}',NULL,true,'approved','platform');
      INSERT INTO product_variants VALUES ('${id(2)}','${link("off-red.jpg")}'), ('${id(1)}','${link("live-red.jpg")}');
      INSERT INTO native_ads VALUES ('${link("ad.jpg")}');
      INSERT INTO storage.objects(bucket_id,name) SELECT 'product-images','${U}/'||unnest(ARRAY['live.jpg','shared.jpg','off.jpg','ad.jpg','pending.jpg','platform.jpg','off-red.jpg','live-red.jpg','deleted.jpg']);
      INSERT INTO storage.objects VALUES ('product-images','${U}/uploading.jpg',now()), ('product-images','platform/banners/b.jpg',now()-interval '9 days');`);
  }, 60_000);
  afterAll(async () => { await db.close(); });

  it("hides only photos that nothing public uses", async () => {
    expect(await moves()).toEqual({ "off.jpg": true, "off-red.jpg": true, "pending.jpg": true, "platform.jpg": true, "deleted.jpg": true });
  });

  it("recognises older links that write the folder separator as %2F", async () => {
    const path = "test-data/old/a.jpg";
    const old = link("x").replace(`${U}/x`, encodeURIComponent(path));
    await db.exec(`INSERT INTO products(id,image_url,is_active,moderation_status,vendor_id) VALUES ('${id(5)}','${old}',false,'approved','${id(9)}');
      INSERT INTO storage.objects VALUES ('product-images','${path}',now())`);
    expect((await moves())[path]).toBe(true);
    expect(await rows("SELECT can_view_hidden_product_photo('test-data/old/a.jpg') a, can_view_hidden_product_photo('test-data/old/b.jpg') b")).toEqual([{ a: true, b: false }]);
    await db.exec(`DELETE FROM products WHERE id='${id(5)}'; DELETE FROM storage.objects WHERE name='${path}'`);
  });

  it("sends nothing while switched off, then one request per change", async () => {
    await db.exec("UPDATE products SET is_active = NOT is_active");
    await db.exec("UPDATE products SET is_active = NOT is_active");
    expect(await requests()).toBe(0);
    await db.exec("INSERT INTO internal_service_tokens VALUES ('product_photo_visibility','t')");
    await db.exec("UPDATE products SET price = 5");
    expect(await requests()).toBe(0);
    await db.exec("UPDATE products SET moderation_status = moderation_status || 'x'");
    expect(await requests()).toBe(1);
    await db.exec("UPDATE products SET moderation_status = rtrim(moderation_status, 'x')");
    expect(await requests()).toBe(2);
  });

  it("brings photos back when products become public", async () => {
    await db.exec("UPDATE storage.objects SET bucket_id='product-images-hidden' WHERE name IN (SELECT path FROM product_photo_moves(500))");
    expect(await moves()).toEqual({});
    await db.exec(`UPDATE products SET moderation_status='approved' WHERE id='${id(3)}'; UPDATE feature_flags SET enabled=true`);
    expect(await moves()).toEqual({ "pending.jpg": false, "platform.jpg": false });
  });

  it("re-checks a hidden product's photo when an ad or showroom entry starts or stops using it", async () => {
    const before = await requests();
    await db.exec(`INSERT INTO native_ads VALUES ('${link("off.jpg")}')`);
    await db.exec(`INSERT INTO showroom_items VALUES (NULL,'${link("off-red.jpg")}')`);
    expect(await moves()).toMatchObject({ "off.jpg": false, "off-red.jpg": false });
    await db.exec(`DELETE FROM native_ads WHERE image_url='${link("off.jpg")}'`);
    await db.exec("UPDATE showroom_items SET cover_image_url=NULL");
    expect(await requests()).toBe(before + 4);
    expect(await moves()).not.toHaveProperty(["off.jpg"]);
  });

  it("keeps the list away from visitors and signed-in users", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      await expect(db.query("SELECT * FROM product_photo_moves(5)")).rejects.toThrow(/permission denied/);
      await db.exec("RESET ROLE");
    }
  });
});

describe("moving product photos", () => {
  it("restores a photo whose product was published while it was being hidden", async () => {
    let inBucket = PUBLIC_BUCKET, isPublic = false;
    const list = async () => {
      const right = isPublic ? PUBLIC_BUCKET : HIDDEN_BUCKET;
      return inBucket === right ? [] : [{ path: "a.jpg", hide: !isPublic }];
    };
    const move = async (_path: string, from: string, to: string) => {
      expect(from).toBe(inBucket);
      inBucket = to;
      isPublic = true;
    };
    expect(await movePhotos({ list, move })).toEqual({ moved: 2, failed: 0, finished: true });
    expect(inBucket).toBe(PUBLIC_BUCKET);
  });

  it("stops after a failing file and within its time budget", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const list = async () => [{ path: "bad.jpg", hide: true }];
    const move = async () => { throw new Error("storage down"); };
    expect(await movePhotos({ list, move })).toEqual({ moved: 0, failed: 1, finished: true });
    let time = 0;
    const slow = { list, move: async () => { time += 60; }, now: () => time };
    expect((await movePhotos(slow, 100)).finished).toBe(false);
  });
});
