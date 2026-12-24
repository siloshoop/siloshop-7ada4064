// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// Rules: a seller cannot reject a return alone (it waits for staff), and a
// rejected, completed or cancelled return can never be changed again.
const found = readdirSync("drizzle/migrations").find((f) => f.startsWith("0091_"));
const MIGRATION = process.env.MIG_0091 ?? (found ? `drizzle/migrations/${found}` : "scripts/tmp_0091.sql");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = 1, BUYER = 2, SELLER = 3, STRANGER = 4, RET = 60;
let db: PGlite;
const asUser = (n: number) =>
  db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','${id(n)}',false); SET ROLE authenticated;`);
const asSystem = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false);`);
const status = async () => {
  await asSystem();
  return (await db.query<{ status: string }>(`SELECT status FROM returns WHERE id='${id(RET)}'`)).rows[0].status;
};
const move = (to: string, note = "سبب واضح ومفصل") => db.query(`SELECT return_transition('${id(RET)}','${to}','${note}')`);

describe("Return decisions (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE TYPE app_role AS ENUM ('customer','vendor','moderator','admin','super_admin');
      CREATE TABLE user_roles(user_id uuid, role app_role);
      CREATE TABLE notifications(id uuid DEFAULT gen_random_uuid(), user_id uuid, title text, message text, type text, related_id uuid);
      CREATE TABLE activity_logs(id uuid DEFAULT gen_random_uuid(), user_id uuid, action_type text, action_details jsonb, ip_address text, user_agent text);
      CREATE TABLE orders(id uuid PRIMARY KEY, refund_status text, updated_at timestamptz);
      CREATE TABLE returns(id uuid PRIMARY KEY, order_id uuid, customer_id uuid, vendor_id uuid, status text, return_number text, last_actor_role text,
        review_note text, rejection_reason text, return_instructions text, return_address text, carrier text, tracking_number text, arrival_date date,
        resolution_type text, refund_amount numeric, admin_note text, shipped_at timestamptz, received_at timestamptz, inspection_at timestamptz,
        inspection_result text, inspection_note text, resolved_at timestamptz, closed_at timestamptz, updated_at timestamptz,
        CONSTRAINT returns_status_check CHECK (status IN ('pending_review','seller_reviewing','waiting_customer','approved','rejected','customer_shipping',
          'seller_inspecting','inspection_passed','inspection_failed','completed','cancelled')));
      CREATE TABLE return_status_history(return_id uuid, from_status text, to_status text, changed_by uuid, changed_by_role text, note text);
      CREATE TABLE return_images(return_id uuid, url text, kind text, uploaded_by uuid, uploader_role text);
      CREATE TABLE sent_emails(user_id uuid, kind text);
      CREATE FUNCTION public.has_any_admin_role(_u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id=_u AND role IN ('admin','super_admin','moderator')) $$;
      CREATE FUNCTION public.return_enqueue_email(_u uuid, _s text, _l text, _m text, _k text) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
        INSERT INTO sent_emails VALUES (_u, _k) $$;
      GRANT USAGE ON SCHEMA public, auth TO authenticated, anon;
      GRANT SELECT, UPDATE ON returns TO authenticated;
      ALTER TABLE returns ENABLE ROW LEVEL SECURITY;
      CREATE POLICY r_read ON returns FOR SELECT USING (auth.uid() IN (customer_id, vendor_id) OR public.has_any_admin_role(auth.uid()));
      CREATE POLICY r_admin ON returns FOR UPDATE USING (public.has_any_admin_role(auth.uid())) WITH CHECK (public.has_any_admin_role(auth.uid()));
    `);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    await db.exec(`CREATE TRIGGER trg_returns_status_event AFTER INSERT OR UPDATE OF status ON returns FOR EACH ROW EXECUTE FUNCTION returns_status_event();`);
  }, 60_000);
  afterAll(async () => { await db.close(); });

  beforeEach(async () => {
    await asSystem();
    await db.exec(`
      TRUNCATE user_roles, notifications, activity_logs, orders, returns, return_status_history, return_images, sent_emails;
      INSERT INTO user_roles VALUES ('${id(OWNER)}','super_admin');
      INSERT INTO orders(id) VALUES ('${id(20)}');
      INSERT INTO returns(id, order_id, customer_id, vendor_id, status) VALUES ('${id(RET)}','${id(20)}','${id(BUYER)}','${id(SELLER)}','pending_review');
      TRUNCATE notifications, sent_emails, return_status_history, activity_logs;
    `);
  });

  it("turns a seller's rejection into a request that waits for staff", async () => {
    await asUser(SELLER);
    await expect(move("rejected", "")).rejects.toThrow("reason_required");
    await move("rejected");
    expect(await status()).toBe("rejection_review");
    const row = (await db.query<{ closed_at: string | null; rejection_reason: string | null }>(`SELECT closed_at, rejection_reason FROM returns`)).rows[0];
    expect(row.closed_at).toBeNull();
    expect(row.rejection_reason).toBeNull();
    // staff were alerted; the customer got no "rejected" email
    expect((await db.query(`SELECT 1 FROM notifications WHERE user_id='${id(OWNER)}'`)).rows.length).toBe(1);
    expect((await db.query(`SELECT 1 FROM sent_emails`)).rows.length).toBe(0);
    await asUser(SELLER);
    await expect(move("rejected")).rejects.toThrow("duplicate_status");
  });

  it("lets staff decide a seller's rejection request either way", async () => {
    await asUser(SELLER);
    await move("rejection_review");
    await asUser(OWNER);
    await db.query(`SELECT admin_resolve_return_dispute('${id(RET)}','approve','المنتج معيب فعلاً')`);
    expect(await status()).toBe("approved");
    await asUser(OWNER);
    await db.query(`SELECT admin_resolve_return_dispute('${id(RET)}','reject','خارج شروط الإرجاع')`);
    expect(await status()).toBe("rejected");
  });

  it("lets the seller withdraw the request and the customer cancel while it waits", async () => {
    await asUser(SELLER);
    await move("rejection_review");
    await db.query(`SELECT return_transition('${id(RET)}','approved','موافقة','{"instructions":"أرسل المنتج","address":"دمشق المزة"}')`);
    expect(await status()).toBe("approved");
    await db.exec(`UPDATE returns SET status='rejection_review'`);
    await asUser(BUYER);
    await move("cancelled");
    expect(await status()).toBe("cancelled");
  });

  it("keeps a rejected return final for staff, seller and customer", async () => {
    await asUser(OWNER);
    await move("rejected");
    expect(await status()).toBe("rejected");
    await db.exec(`TRUNCATE notifications, sent_emails`);
    await asUser(OWNER);
    await expect(move("approved")).rejects.toThrow("return_closed");
    await expect(db.query(`SELECT admin_resolve_return_dispute('${id(RET)}','approve','قرار جديد مختلف')`)).rejects.toThrow("return_closed");
    await expect(db.query(`UPDATE returns SET status='approved' WHERE id='${id(RET)}'`)).rejects.toThrow("return_closed");
    await asUser(SELLER);
    await expect(move("approved")).rejects.toThrow("return_closed");
    await asUser(BUYER);
    await expect(move("cancelled")).rejects.toThrow("return_closed");
    expect(await status()).toBe("rejected");
    expect((await db.query(`SELECT 1 FROM notifications`)).rows.length).toBe(0);
    expect((await db.query(`SELECT 1 FROM sent_emails`)).rows.length).toBe(0);
  });

  it("refuses a status change that does not go through the decision function", async () => {
    await asUser(OWNER);
    await expect(db.query(`UPDATE returns SET status='rejected' WHERE id='${id(RET)}'`)).rejects.toThrow("return_status_change_not_allowed");
    await db.query(`UPDATE returns SET admin_note='ملاحظة' WHERE id='${id(RET)}'`);
    await asUser(STRANGER);
    await expect(move("approved")).rejects.toThrow("not_authorized");
    expect(await status()).toBe("pending_review");
  });
});
