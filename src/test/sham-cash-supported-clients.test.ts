// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";
import { SHAM_CASH_CLIENT_FEATURES } from "@/lib/shamCash";
import { productPaymentMethods } from "@/lib/productPaymentMethods";

// Owner rule: app versions that cannot show the Sham Cash payment page must be
// refused on the server, and Sham Cash is only for SiloShop-owned dollar orders.
const MIGRATION = "drizzle/migrations/0084_sham_cash_supported_app_versions_only.sql";
let db: PGlite;
const block = async (features: string[] | null, currency: string) =>
  (await db.query<{ r: string | null }>(`SELECT public.sham_cash_checkout_block($1::text[], $2) AS r`, [features, currency])).rows[0].r;

describe("Sham Cash is refused for unsupported app versions (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE platform_payment_settings(id int PRIMARY KEY, sham_cash_account_name text, sham_cash_account_number text, sham_cash_usd_to_syp_rate numeric);
      INSERT INTO platform_payment_settings VALUES (1,'owner','code',145);
    `);
    // Only the helper is loaded; the migration's create_order body needs the full store schema.
    const sql = readFileSync(MIGRATION, "utf8");
    await db.exec(sql.slice(0, sql.indexOf("-- create_order gains one optional argument")));
  });
  afterAll(async () => { await db.close(); });

  it("refuses an app version that does not announce Sham Cash support", async () => {
    expect(await block(null, "USD")).toBe("SHAM_CASH_APP_UPDATE_REQUIRED");
    expect(await block([], "USD")).toBe("SHAM_CASH_APP_UPDATE_REQUIRED");
    expect(await block(["something_else"], "USD")).toBe("SHAM_CASH_APP_UPDATE_REQUIRED");
  });

  it("accepts the features this build sends at checkout", async () => {
    expect(await block(SHAM_CASH_CLIENT_FEATURES, "USD")).toBeNull();
  });

  it("refuses orders that are not priced in dollars", async () => {
    expect(await block(SHAM_CASH_CLIENT_FEATURES, "SYP")).toBe("SHAM_CASH_CURRENCY_UNSUPPORTED");
  });

  it("refuses when the account or exchange rate is missing", async () => {
    await db.exec(`UPDATE platform_payment_settings SET sham_cash_usd_to_syp_rate = NULL`);
    expect(await block(SHAM_CASH_CLIENT_FEATURES, "USD")).toBe("SHAM_CASH_NOT_CONFIGURED");
    await db.exec(`UPDATE platform_payment_settings SET sham_cash_usd_to_syp_rate = 145, sham_cash_account_number = ' '`);
    expect(await block(SHAM_CASH_CLIENT_FEATURES, "USD")).toBe("SHAM_CASH_NOT_CONFIGURED");
    await db.exec(`UPDATE platform_payment_settings SET sham_cash_account_number = 'code'`);
  });

  it("customers cannot call the check directly", async () => {
    await db.exec(`SET ROLE authenticated`);
    await expect(block(SHAM_CASH_CLIENT_FEATURES, "USD")).rejects.toThrow(/permission denied/);
    await db.exec(`RESET ROLE`);
  });
});

describe("Sham Cash is shown only for SiloShop-owned dollar products", () => {
  const on = { cod_enabled: false, sham_cash_enabled: true, electronic_payment_enabled: false, apply_to_all_products: true };
  it("offers it on a platform product priced in dollars", () => {
    expect(productPaymentMethods({ product_type: "platform", currency: "USD" }, on)).toEqual(["sham_cash"]);
  });
  it("never offers it on a seller product, even if settings apply to all products", () => {
    expect(productPaymentMethods({ product_type: "seller", currency: "USD" }, on)).not.toContain("sham_cash");
  });
  it("does not offer it on a platform product priced in pounds", () => {
    expect(productPaymentMethods({ product_type: "platform", currency: "SYP" }, on)).not.toContain("sham_cash");
  });
});
