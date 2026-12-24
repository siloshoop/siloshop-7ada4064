// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// Rules from the owner's Sham Cash requirements: platform orders only, Syrian
// pounds only, amount fixed on the server, and nothing is ever "paid" until the
// owner confirms the exact amount arrived.
const MIGRATION = "drizzle/migrations/0078_sham_cash_manual_payments.sql";
const RATE_MIGRATION = "drizzle/migrations/0080_sham_cash_exchange_rate.sql";
const SAFEGUARDS_MIGRATION = "drizzle/migrations/0082_sham_cash_safeguards.sql";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = 1, SUPERVISOR = 2, SELLER = 3, BUYER = 4, OTHER_BUYER = 5;
const ORDER_A = 101, ORDER_B = 102, SELLER_ORDER = 103, SYP_ORDER = 104, OTHER_ORDER = 105;
let db: PGlite;

const asUser = async (n: number) =>
  db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','${id(n)}',false); SET ROLE authenticated;`);
const asSystem = async () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false);`);
const one = async <T = any>(sql: string): Promise<T> => (await db.query<{ r: T }>(sql)).rows[0]?.r as T;
const sysOne = async <T = any>(sql: string) => { await asSystem(); return one<T>(sql); };

const start = async (user: number, order: number) => {
  await asUser(user);
  return one<any>(`SELECT public.sham_cash_start_payment('${id(order)}') AS r`);
};
const upload = async (user: number, attempt: string, name = "receipt.jpg", etag = "abc123", size = 1000) => {
  await asSystem();
  const path = `${id(user)}/${attempt}/${name}`;
  await db.exec(`INSERT INTO storage.objects(bucket_id,name,metadata) VALUES ('sham-cash-receipts','${path}','{"eTag":"\\"${etag}\\"","size":${size}}')`);
  return path;
};
const submit = async (user: number, attempt: string, path: string, ref: string | null) => {
  await asUser(user);
  return one<any>(`SELECT public.sham_cash_submit_receipt('${attempt}','${path}',${ref === null ? "NULL" : `'${ref}'`}) AS r`);
};
const review = async (user: number, attempt: string, decision: string, amount: number | null, reason: string | null = null, notes: string | null = null) => {
  await asUser(user);
  const q = (v: string | null) => (v === null ? "NULL" : `'${v}'`);
  return one<any>(`SELECT public.sham_cash_review_payment('${attempt}','${decision}',${amount ?? "NULL"},${q(reason)},${q(notes)}) AS r`);
};
const submitted = async (order = ORDER_A, ref: string | null = "TX-1001", etag = "abc123") => {
  const a = await start(BUYER, order);
  const path = await upload(BUYER, a.id, "receipt.jpg", etag);
  await submit(BUYER, a.id, path, ref);
  return a;
};
const orderState = (order: number) =>
  sysOne<any>(`SELECT jsonb_build_object('payment_status',payment_status,'status',status) AS r FROM orders WHERE id='${id(order)}'`);
const attemptStatus = (attempt: string) =>
  sysOne<string>(`SELECT status AS r FROM sham_cash_payment_attempts WHERE id='${attempt}'`);

describe("Sham Cash manual payments (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE SCHEMA storage;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE TYPE app_role AS ENUM ('customer','vendor','moderator','admin','super_admin');
      CREATE TABLE user_roles(user_id uuid,role app_role,UNIQUE(user_id,role));
      CREATE TABLE profiles(id uuid PRIMARY KEY, full_name text);
      CREATE TABLE feature_flags(key text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false);
      CREATE TABLE platform_payment_settings(id int PRIMARY KEY DEFAULT 1, sham_cash_account_name text NOT NULL DEFAULT '', sham_cash_account_number text NOT NULL DEFAULT '', instructions text NOT NULL DEFAULT '', is_active boolean NOT NULL DEFAULT true, sham_cash_enabled boolean NOT NULL DEFAULT true);
      CREATE TABLE orders(id uuid PRIMARY KEY, customer_id uuid, parent_order_id uuid, order_kind text, payment_method text, payment_status text DEFAULT 'pending', status text DEFAULT 'pending', total_amount numeric, subtotal_amount numeric DEFAULT 0, shipping_amount numeric DEFAULT 0, tax_amount numeric DEFAULT 0, discount_amount numeric DEFAULT 0, currency text, order_number text, phone text, updated_at timestamptz DEFAULT now());
      CREATE TABLE payments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid, payment_method text, payment_status text DEFAULT 'pending', amount numeric, currency text, provider_reference text, failure_reason text, payment_details jsonb, updated_at timestamptz DEFAULT now());
      CREATE TABLE order_items(order_id uuid, price numeric, quantity int, subtotal numeric);
      CREATE TABLE order_status_history(order_id uuid,status text,from_status text,notes text,changed_by_role text,is_override boolean);
      CREATE TABLE notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, title text, message text, type text, related_id uuid, staff_event_key text);
      CREATE UNIQUE INDEX notifications_staff_event ON notifications(user_id, staff_event_key) WHERE staff_event_key IS NOT NULL;
      CREATE TABLE storage.objects(bucket_id text, name text, metadata jsonb);
      CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
      CREATE FUNCTION public.has_role(_user_id uuid, _role app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM user_roles WHERE user_id=_user_id AND role=_role) $$;
      CREATE FUNCTION public.is_feature_enabled(_key text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT COALESCE((SELECT enabled FROM feature_flags WHERE key=_key), false) $$;
      GRANT USAGE ON SCHEMA public,auth,storage TO authenticated;
    `);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    await db.exec(readFileSync(RATE_MIGRATION, "utf8"));
    await db.exec(readFileSync(SAFEGUARDS_MIGRATION, "utf8"));
  }, 120_000);
  afterAll(async () => { await db.close(); });

  beforeEach(async () => {
    await asSystem();
    await db.exec(`
      ALTER TABLE sham_cash_payment_attempts DISABLE TRIGGER USER; ALTER TABLE sham_cash_payment_events DISABLE TRIGGER USER;
      DELETE FROM sham_cash_payment_events; DELETE FROM sham_cash_payment_attempts;
      ALTER TABLE sham_cash_payment_attempts ENABLE TRIGGER USER; ALTER TABLE sham_cash_payment_events ENABLE TRIGGER USER;
      ALTER TABLE sham_cash_exchange_rates DISABLE TRIGGER USER; DELETE FROM sham_cash_exchange_rates; ALTER TABLE sham_cash_exchange_rates ENABLE TRIGGER USER;
      DELETE FROM payments; DELETE FROM order_items; DELETE FROM orders; DELETE FROM notifications; DELETE FROM order_status_history;
      DELETE FROM storage.objects; DELETE FROM user_roles; DELETE FROM feature_flags; DELETE FROM platform_payment_settings;
      INSERT INTO user_roles VALUES ('${id(OWNER)}','super_admin'),('${id(SUPERVISOR)}','moderator'),('${id(SUPERVISOR)}','admin'),('${id(SELLER)}','vendor'),('${id(BUYER)}','customer'),('${id(OTHER_BUYER)}','customer');
      INSERT INTO feature_flags VALUES ('sham_cash_payments', true);
      INSERT INTO platform_payment_settings(id, sham_cash_account_name, sham_cash_account_number, sham_cash_usd_to_syp_rate) VALUES (1,'صاحب الحساب','ACC-1', 11000);
      INSERT INTO orders(id,customer_id,order_kind,payment_method,total_amount,subtotal_amount,shipping_amount,discount_amount,currency,order_number) VALUES
        ('${id(ORDER_A)}','${id(BUYER)}','platform','sham_cash',22.5,25,2.5,5,'USD','SO-A'),
        ('${id(ORDER_B)}','${id(BUYER)}','platform','sham_cash',10,10,0,0,'USD','SO-B'),
        ('${id(SELLER_ORDER)}','${id(BUYER)}','seller','cod',10,10,0,0,'USD','SO-S'),
        ('${id(SYP_ORDER)}','${id(BUYER)}','platform','sham_cash',150000,150000,0,0,'SYP','SO-L'),
        ('${id(OTHER_ORDER)}','${id(OTHER_BUYER)}','platform','sham_cash',10,10,0,0,'USD','SO-O');
      INSERT INTO order_items(order_id,price,quantity,subtotal) VALUES
        ('${id(ORDER_A)}',10,2,20),('${id(ORDER_A)}',5,1,5),
        ('${id(ORDER_B)}',10,1,10),('${id(SELLER_ORDER)}',10,1,10),('${id(SYP_ORDER)}',75000,2,150000),('${id(OTHER_ORDER)}',10,1,10);
      INSERT INTO payments(order_id,payment_method,amount,currency) SELECT id,payment_method,total_amount,currency FROM orders;
    `);
  });

  it("fixes the amount in Syrian pounds on the server from the saved order total, rate and time", async () => {
    const a = await start(BUYER, ORDER_A);
    expect(Number(a.amount_syp)).toBe(247500); // 22.5 × 11000
    expect(a.order_currency).toBe("USD");
    expect(Number(a.exchange_rate)).toBe(11000);
    expect(a.amount_calculated_at).toBeTruthy();
    expect(a.status).toBe("awaiting_customer_transfer");
    expect(a.order_number).toBe("SO-A");
    expect(a.account_name).toBe("صاحب الحساب");
    const snap = await sysOne<any>(`SELECT amount_snapshot AS r FROM sham_cash_payment_attempts WHERE id='${a.id}'`);
    expect(snap).toMatchObject({ subtotal: 25, shipping: 2.5, discount: 5, total: 22.5, amount_syp: 247500 });
  });

  it("refuses pound-priced orders instead of guessing their denomination, and never multiplies them by the dollar rate", async () => {
    await expect(start(BUYER, SYP_ORDER)).rejects.toThrow(/SHAM_CASH_SYP_PRICE_UNCONFIRMED/);
    expect(await sysOne<number>(`SELECT count(*)::int AS r FROM sham_cash_payment_attempts`)).toBe(0);
  });

  it("refuses an order whose saved lines, shipping and discount do not add up to its total", async () => {
    await asSystem();
    await db.exec(`UPDATE orders SET total_amount = 20 WHERE id='${id(ORDER_A)}'`); // discount counted twice
    await expect(start(BUYER, ORDER_A)).rejects.toThrow(/ORDER_TOTAL_INCONSISTENT/);
    await asSystem();
    await db.exec(`UPDATE orders SET total_amount = 22.5 WHERE id='${id(ORDER_A)}'; UPDATE order_items SET quantity = 3, subtotal = 30 WHERE order_id='${id(ORDER_A)}' AND price = 10`);
    await expect(start(BUYER, ORDER_A)).rejects.toThrow(/ORDER_TOTAL_INCONSISTENT/); // lines no longer match the subtotal
  });

  it("no path can mark a Sham Cash order paid without the owner's approval (manual verification only)", async () => {
    const a = await submitted();
    await asSystem(); // even a privileged writer such as a future provider webhook
    await expect(db.query(`UPDATE orders SET payment_status='paid' WHERE id='${id(ORDER_A)}'`)).rejects.toThrow(/SHAM_CASH_MANUAL_APPROVAL_REQUIRED/);
    await expect(db.query(`UPDATE payments SET payment_status='paid' WHERE order_id='${id(ORDER_A)}'`)).rejects.toThrow(/SHAM_CASH_MANUAL_APPROVAL_REQUIRED/);
    await db.exec(`UPDATE orders SET payment_status='paid' WHERE id='${id(SELLER_ORDER)}'`); // cash on delivery is untouched
    expect(await attemptStatus(a.id)).toBe("pending_admin_verification");
  });

  it("keeps the pending amount fixed when the rate changes, and reuses the same attempt on repeated starts", async () => {
    const a = await start(BUYER, ORDER_A);
    await asSystem();
    await db.exec(`UPDATE platform_payment_settings SET sham_cash_usd_to_syp_rate = 15000`);
    const again = await start(BUYER, ORDER_A);
    expect(again.id).toBe(a.id);
    expect(Number(again.amount_syp)).toBe(247500);
    expect(await sysOne<number>(`SELECT count(*)::int AS r FROM sham_cash_payment_attempts`)).toBe(1);
  });

  it("refuses dollar orders while no rate is saved", async () => {
    await asSystem();
    await db.exec(`UPDATE platform_payment_settings SET sham_cash_usd_to_syp_rate = NULL`);
    await expect(start(BUYER, ORDER_A)).rejects.toThrow(/SHAM_CASH_RATE_NOT_SET/);
  });

  it("never applies to independent sellers' orders or to someone else's order", async () => {
    await expect(start(BUYER, SELLER_ORDER)).rejects.toThrow(/NOT_A_SHAM_CASH_ORDER/);
    await expect(start(BUYER, OTHER_ORDER)).rejects.toThrow(/ORDER_NOT_FOUND/);
    await asSystem();
    await db.exec(`UPDATE orders SET payment_method='cod' WHERE id='${id(ORDER_B)}'`);
    await expect(start(BUYER, ORDER_B)).rejects.toThrow(/NOT_A_SHAM_CASH_ORDER/); // never under cash on delivery
  });

  it("can be switched off on its own", async () => {
    await asSystem();
    await db.exec(`UPDATE feature_flags SET enabled=false WHERE key='sham_cash_payments'`);
    await expect(start(BUYER, ORDER_A)).rejects.toThrow(/SHAM_CASH_DISABLED/);
  });

  it("a receipt alone never marks the order paid; it waits for the owner and tells nobody it succeeded", async () => {
    const a = await submitted();
    expect(await attemptStatus(a.id)).toBe("pending_admin_verification");
    expect(await orderState(ORDER_A)).toEqual({ payment_status: "pending", status: "pending" });
    expect(await sysOne<string>(`SELECT payment_status AS r FROM payments WHERE order_id='${id(ORDER_A)}'`)).toBe("pending");
    expect(await sysOne<number>(`SELECT count(*)::int AS r FROM notifications WHERE type='payment_paid'`)).toBe(0);
    expect(await sysOne<number>(`SELECT count(*)::int AS r FROM notifications WHERE user_id='${id(BUYER)}' AND type='payment_pending_review'`)).toBe(1);
    expect(await sysOne<number>(`SELECT count(*)::int AS r FROM notifications WHERE user_id='${id(OWNER)}' AND type='staff_sham_cash_review'`)).toBe(1);
    expect(await sysOne<number>(`SELECT count(*)::int AS r FROM notifications WHERE user_id='${id(SUPERVISOR)}'`)).toBe(0);
  });

  it("owner approval with the exact amount marks the order paid once and confirms it", async () => {
    const a = await submitted();
    expect(await review(OWNER, a.id, "approve", 247500)).toMatchObject({ ok: true, status: "approved" });
    expect(await orderState(ORDER_A)).toEqual({ payment_status: "paid", status: "confirmed" });
    expect(await sysOne<string>(`SELECT payment_status AS r FROM payments WHERE order_id='${id(ORDER_A)}'`)).toBe("paid");
    const row = await sysOne<any>(`SELECT jsonb_build_object('by',reviewed_by,'amt',verified_amount_syp,'at',reviewed_at) AS r FROM sham_cash_payment_attempts WHERE id='${a.id}'`);
    expect(row.by).toBe(id(OWNER));
    expect(Number(row.amt)).toBe(247500);
    expect(row.at).toBeTruthy();
    // repeated click
    expect(await review(OWNER, a.id, "approve", 247500)).toMatchObject({ ok: true, already: true });
    expect(await sysOne<number>(`SELECT count(*)::int AS r FROM notifications WHERE type='payment_paid'`)).toBe(1);
    expect(await sysOne<number>(`SELECT count(*)::int AS r FROM order_status_history`)).toBe(1);
  });

  it("refuses to approve an underpayment or an overpayment and records the difference for review", async () => {
    const a = await submitted();
    await expect(review(OWNER, a.id, "approve", 247000)).rejects.toThrow(/UNDERPAYMENT/);
    await expect(review(OWNER, a.id, "approve", 250000)).rejects.toThrow(/OVERPAYMENT/);
    await expect(review(OWNER, a.id, "approve", null)).rejects.toThrow(/VERIFIED_AMOUNT_REQUIRED/);
    expect(await review(OWNER, a.id, "amount_mismatch", 250000, null, "وصل مبلغ أكبر")).toMatchObject({ status: "amount_mismatch" });
    expect(await orderState(ORDER_A)).toEqual({ payment_status: "pending", status: "pending" });
    expect(Number(await sysOne(`SELECT verified_amount_syp AS r FROM sham_cash_payment_attempts WHERE id='${a.id}'`))).toBe(250000);
  });

  it("only the owner can decide: supervisors, sellers and customers are refused", async () => {
    const a = await submitted();
    for (const user of [SUPERVISOR, SELLER, BUYER]) {
      await expect(review(user, a.id, "approve", 247500)).rejects.toThrow(/NOT_AUTHORIZED/);
      await expect(review(user, a.id, "reject", null, "x")).rejects.toThrow(/NOT_AUTHORIZED/);
    }
    await asUser(SUPERVISOR);
    await expect(db.query(`SELECT public.admin_list_sham_cash_payments(NULL,10,0)`)).rejects.toThrow(/NOT_AUTHORIZED/);
    expect(await attemptStatus(a.id)).toBe("pending_admin_verification");
  });

  it("customers cannot read or change payment rows directly", async () => {
    const a = await submitted();
    await asUser(BUYER);
    expect((await db.query(`SELECT id FROM sham_cash_payment_attempts`)).rows).toHaveLength(0);
    await expect(db.query(`UPDATE sham_cash_payment_attempts SET status='approved', amount_syp=1 WHERE id='${a.id}'`)).rejects.toThrow(/permission denied/);
    await expect(db.query(`INSERT INTO sham_cash_payment_events(attempt_id,order_id,actor_role,action) VALUES ('${a.id}','${id(ORDER_A)}','x','x')`)).rejects.toThrow(/permission denied/);
    await asUser(OTHER_BUYER);
    await expect(db.query(`SELECT public.sham_cash_get_payment('${id(ORDER_A)}')`)).rejects.toThrow(/ORDER_NOT_FOUND/);
    await expect(submit(OTHER_BUYER, a.id, "x/y/z", null)).rejects.toThrow(/PAYMENT_NOT_FOUND/);
  });

  it("blocks a transaction reference already used on another order, however it is typed", async () => {
    await submitted(ORDER_A, "TX-1001", "etag-a");
    const b = await start(BUYER, ORDER_B);
    const path = await upload(BUYER, b.id, "r.jpg", "etag-b");
    const res = await submit(BUYER, b.id, path, " tx 1001 ");
    expect(res).toMatchObject({ ok: false, error: "DUPLICATE_REFERENCE" });
    expect(await attemptStatus(b.id)).toBe("awaiting_customer_transfer");
    expect(await sysOne<number>(`SELECT count(*)::int AS r FROM sham_cash_payment_events WHERE action='duplicate_reference_blocked'`)).toBe(1);
  });

  it("blocks the same receipt file on another order", async () => {
    await submitted(ORDER_A, "TX-1111", "same-file");
    const b = await start(BUYER, ORDER_B);
    const path = await upload(BUYER, b.id, "copy.jpg", "same-file");
    expect(await submit(BUYER, b.id, path, "TX-2222")).toMatchObject({ ok: false, error: "DUPLICATE_RECEIPT" });
    expect(await attemptStatus(b.id)).toBe("awaiting_customer_transfer");
  });

  it("rejects invalid references and receipts that were not really uploaded to the customer's own folder", async () => {
    const a = await start(BUYER, ORDER_A);
    const path = await upload(BUYER, a.id);
    await expect(submit(BUYER, a.id, path, "--")).rejects.toThrow(/INVALID_REFERENCE/);
    await expect(submit(BUYER, a.id, `${id(BUYER)}/${a.id}/missing.jpg`, "TX-9")).rejects.toThrow(/RECEIPT_NOT_UPLOADED/);
    await expect(submit(BUYER, a.id, `${id(OTHER_BUYER)}/${a.id}/receipt.jpg`, "TX-9")).rejects.toThrow(/INVALID_RECEIPT/);
    expect(await attemptStatus(a.id)).toBe("awaiting_customer_transfer");
  });

  it("repeated submission (double tap / retry after a dropped connection) is processed once", async () => {
    const a = await start(BUYER, ORDER_A);
    const path = await upload(BUYER, a.id);
    await submit(BUYER, a.id, path, "TX-7777");
    const second = await upload(BUYER, a.id, "other.jpg", "zzz");
    const again = await submit(BUYER, a.id, second, "TX-OTHER");
    expect(again.status).toBe("pending_admin_verification");
    expect(again.transaction_reference).toBe("TX-7777"); // the saved submission cannot be swapped
    expect(await sysOne<number>(`SELECT count(*)::int AS r FROM sham_cash_payment_events WHERE action='receipt_submitted'`)).toBe(1);
    expect(await sysOne<number>(`SELECT count(*)::int AS r FROM notifications WHERE type='payment_pending_review'`)).toBe(1);
  });

  it("retires the attempt when the order total changes and creates a new one with the correct amount, keeping history", async () => {
    const a = await start(BUYER, ORDER_A);
    await asSystem();
    await db.exec(`UPDATE order_items SET subtotal = 27.5, price = 13.75 WHERE order_id='${id(ORDER_A)}' AND quantity = 2; UPDATE orders SET subtotal_amount = 32.5, total_amount = 30 WHERE id='${id(ORDER_A)}'`); // price / quantity / discount / shipping change
    expect(await attemptStatus(a.id)).toBe("cancelled");
    const b = await start(BUYER, ORDER_A);
    expect(b.id).not.toBe(a.id);
    expect(b.payment_reference).not.toBe(a.payment_reference);
    expect(Number(b.amount_syp)).toBe(330000);
    expect(await sysOne<number>(`SELECT count(*)::int AS r FROM sham_cash_payment_attempts WHERE order_id='${id(ORDER_A)}'`)).toBe(2);
  });

  it("sends a submitted payment to owner review when the order changes or is cancelled, and never approves it", async () => {
    const a = await submitted();
    await asSystem();
    await db.exec(`UPDATE orders SET status='cancelled' WHERE id='${id(ORDER_A)}'`);
    expect(await attemptStatus(a.id)).toBe("requires_admin_review");
    await expect(review(OWNER, a.id, "approve", 247500)).rejects.toThrow(/ORDER_CANCELLED/);
    expect((await orderState(ORDER_A)).payment_status).toBe("pending");
    expect(await sysOne<number>(`SELECT count(*)::int AS r FROM sham_cash_payment_attempts`)).toBe(1); // history kept
  });

  it("expires unpaid attempts, refuses late receipts and never approves expired, cancelled or rejected payments", async () => {
    const a = await start(BUYER, ORDER_A);
    const path = await upload(BUYER, a.id);
    await asSystem();
    await db.exec(`ALTER TABLE sham_cash_payment_attempts DISABLE TRIGGER USER; UPDATE sham_cash_payment_attempts SET expires_at = now() - interval '1 minute'; ALTER TABLE sham_cash_payment_attempts ENABLE TRIGGER USER;`);
    expect(await submit(BUYER, a.id, path, "TX-LATE")).toMatchObject({ ok: false, error: "PAYMENT_EXPIRED" });
    expect(await attemptStatus(a.id)).toBe("expired");
    await expect(review(OWNER, a.id, "approve", 247500)).rejects.toThrow(/PAYMENT_NOT_REVIEWABLE/);
    const b = await start(BUYER, ORDER_A); // a fresh attempt gets a fresh reference
    expect(b.id).not.toBe(a.id);
    expect(b.payment_reference).not.toBe(a.payment_reference);

    const r = await submitted(ORDER_B, "TX-BBBB", "etag-b");
    await expect(review(OWNER, r.id, "reject", null, null)).rejects.toThrow(/REASON_REQUIRED/);
    expect(await review(OWNER, r.id, "reject", null, "لم يصل المبلغ")).toMatchObject({ status: "rejected" });
    await expect(review(OWNER, r.id, "approve", 110000)).rejects.toThrow(/PAYMENT_NOT_REVIEWABLE/);
    expect((await orderState(ORDER_B)).payment_status).toBe("pending");
    expect(await sysOne<string>(`SELECT message AS r FROM notifications WHERE type='payment_rejected'`)).toContain("لم يصل المبلغ");
    const retry = await start(BUYER, ORDER_B); // the customer may try again
    expect(retry.status).toBe("awaiting_customer_transfer");
  });

  it("keeps the fixed amount, the history and approved payments unchangeable even for privileged writers", async () => {
    const a = await submitted();
    await review(OWNER, a.id, "approve", 247500);
    await asSystem();
    await expect(db.query(`UPDATE sham_cash_payment_attempts SET amount_syp = 1 WHERE id='${a.id}'`)).rejects.toThrow(/SHAM_CASH_AMOUNT_IMMUTABLE/);
    await expect(db.query(`UPDATE sham_cash_payment_attempts SET status='rejected' WHERE id='${a.id}'`)).rejects.toThrow(/SHAM_CASH_STATUS_FINAL/);
    await expect(db.query(`DELETE FROM sham_cash_payment_attempts WHERE id='${a.id}'`)).rejects.toThrow(/SHAM_CASH_HISTORY_IMMUTABLE/);
    await expect(db.query(`DELETE FROM sham_cash_payment_events`)).rejects.toThrow(/SHAM_CASH_HISTORY_IMMUTABLE/);
    await expect(db.query(`DELETE FROM orders WHERE id='${id(ORDER_A)}'`)).rejects.toThrow();
    const actions = (await db.query<{ action: string }>(`SELECT action FROM sham_cash_payment_events WHERE attempt_id='${a.id}' ORDER BY created_at, action`)).rows.map((r) => r.action);
    expect(actions.sort()).toEqual(["approved", "created", "receipt_submitted"]);
  });

  const setRate = async (user: number, rate: number | null) => {
    await asUser(user);
    return one<any>(`SELECT public.sham_cash_set_exchange_rate(${rate ?? "NULL"}, ${rate === 145}) AS r`);
  };

  it("converts dollars at the owner's rate (1 USD = 145 new pounds), including shipping and discount, rounded up to whole pounds", async () => {
    await setRate(OWNER, 145);
    const a = await start(BUYER, ORDER_A); // 25 + 2.5 shipping − 5 discount = 22.5 USD → 3262.5
    expect(Number(a.amount_syp)).toBe(3263);
    expect(Number(a.exchange_rate)).toBe(145);
    expect(Number(a.order_total)).toBe(22.5);
    const b = await start(BUYER, ORDER_B); // 10 USD → exactly 1450
    expect(Number(b.amount_syp)).toBe(1450);
  });

  it("approves only the exact rounded amount that was shown and stored", async () => {
    await setRate(OWNER, 145);
    const a = await submitted();
    await expect(review(OWNER, a.id, "approve", 3262.5)).rejects.toThrow(/UNDERPAYMENT/);
    await expect(review(OWNER, a.id, "approve", 3262)).rejects.toThrow(/UNDERPAYMENT/);
    await expect(review(OWNER, a.id, "approve", 3264)).rejects.toThrow(/OVERPAYMENT/);
    expect(await review(OWNER, a.id, "approve", 3263)).toMatchObject({ ok: true, status: "approved" });
  });

  it("a new rate applies to new payments only; a pending payment keeps its locked rate and amount", async () => {
    await setRate(OWNER, 145);
    const a = await start(BUYER, ORDER_A);
    expect(await setRate(OWNER, 150)).toMatchObject({ ok: true, changed: true });
    const same = await start(BUYER, ORDER_A);
    expect(same.id).toBe(a.id);
    expect(Number(same.amount_syp)).toBe(3263);
    expect(Number(same.exchange_rate)).toBe(145);
    const b = await start(BUYER, ORDER_B);
    expect(Number(b.amount_syp)).toBe(1500);
    // a recalculated order retires the old attempt and uses the active rate
    await asSystem();
    await db.exec(`UPDATE orders SET shipping_amount = 0, total_amount = 20 WHERE id='${id(ORDER_A)}'`);
    const fresh = await start(BUYER, ORDER_A);
    expect(fresh.id).not.toBe(a.id);
    expect(Number(fresh.amount_syp)).toBe(3000);
    expect(await attemptStatus(a.id)).toBe("cancelled");
  });

  it("keeps every rate with its effective date, and only the owner can change or read it", async () => {
    await setRate(OWNER, 145);
    await setRate(OWNER, 150);
    expect(await setRate(OWNER, 150)).toMatchObject({ changed: false }); // saving the same rate adds nothing
    await asUser(OWNER);
    const rows = (await db.query<any>(`SELECT usd_to_syp_rate, previous_rate, set_by, effective_from FROM sham_cash_exchange_rates ORDER BY usd_to_syp_rate`)).rows;
    expect(rows.map((r) => Number(r.usd_to_syp_rate))).toEqual([145, 150, 11000]);
    expect(Number(rows[1].previous_rate)).toBe(145);
    expect(rows[1].set_by).toBe(id(OWNER));
    expect(rows[1].effective_from).toBeTruthy();
    for (const user of [SUPERVISOR, SELLER, BUYER]) {
      await expect(setRate(user, 1)).rejects.toThrow(/NOT_AUTHORIZED/);
      expect((await db.query(`SELECT 1 FROM sham_cash_exchange_rates`)).rows).toHaveLength(0);
    }
    await expect(setRate(OWNER, 0)).rejects.toThrow(/INVALID_RATE/);
    // a ×100 or ÷100 slip between new and previous pounds is refused unless confirmed
    await expect(setRate(OWNER, 15000)).rejects.toThrow(/RATE_CHANGE_TOO_LARGE/);
    await expect(setRate(OWNER, 1.5)).rejects.toThrow(/RATE_CHANGE_TOO_LARGE/);
    await asUser(OWNER);
    expect(await one<any>(`SELECT public.sham_cash_set_exchange_rate(15000, true) AS r`)).toMatchObject({ changed: true });
    expect(await one<any>(`SELECT public.sham_cash_set_exchange_rate(150, true) AS r`)).toMatchObject({ changed: true });
    await expect(setRate(OWNER, null)).rejects.toThrow(/INVALID_RATE/);
    await asSystem();
    await expect(db.query(`DELETE FROM sham_cash_exchange_rates`)).rejects.toThrow(/SHAM_CASH_HISTORY_IMMUTABLE/);
    expect(Number(await one(`SELECT sham_cash_usd_to_syp_rate AS r FROM platform_payment_settings`))).toBe(150);
  });

  it("the rate never changes an order's own saved total or currency", async () => {
    await setRate(OWNER, 145);
    await start(BUYER, ORDER_A);
    const o = await sysOne<any>(`SELECT jsonb_build_object('t',total_amount,'c',currency) AS r FROM orders WHERE id='${id(ORDER_A)}'`);
    expect(o).toEqual({ t: 22.5, c: "USD" });
    expect(await sysOne<any>(`SELECT jsonb_build_object('a',amount,'c',currency) AS r FROM payments WHERE order_id='${id(ORDER_A)}'`)).toEqual({ a: 22.5, c: "USD" });
  });

  it("lists payments for the owner with the order, amount, receipt and reference", async () => {
    const a = await submitted();
    await asUser(OWNER);
    const list = await one<any>(`SELECT public.admin_list_sham_cash_payments('needs_action',10,0) AS r`);
    expect(list.total).toBe(1);
    expect(list.rows[0]).toMatchObject({ id: a.id, order_number: "SO-A", transaction_reference: "TX-1001", status: "pending_admin_verification" });
    expect(Number(list.rows[0].amount_syp)).toBe(247500);
    expect(list.rows[0].receipt_path).toContain(a.id);
  });
});
