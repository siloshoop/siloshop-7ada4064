// @vitest-environment node
/// <reference types="node" />
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

// Rule: a suspended or banned account loses every chat action at once; active members keep them.
const MIGRATION = `drizzle/migrations/${readdirSync("drizzle/migrations").find((f) => f.startsWith("0099_"))}`;
// The pin, read and last-seen functions as they already run in the database: the migration only changes the check they use.
const from = (file: string, name: string) => {
  const sql = readFileSync(file, "utf8");
  const start = sql.search(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\(`));
  const tag = /AS (\$\w*\$)/.exec(sql.slice(start))![1];
  const body = sql.indexOf(tag, start) + tag.length;
  return `${sql.slice(start, sql.indexOf(tag, body) + tag.length)};`;
};
const CHAT = "supabase/migrations/20260822060306_e030cec2-f532-4550-b8fd-5343eae7c709.sql";
const PEER = `drizzle/migrations/${readdirSync("drizzle/migrations").find((f) => f.startsWith("0086_"))}`;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BUYER = 1, SELLER = 2, CONV = 10, FROM_BUYER = 20, FROM_SELLER = 21;
let db: PGlite;
const asSystem = () => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','',false);`);
const asUser = (n: number) => db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub','${id(n)}',false); SET ROLE authenticated;`);
const one = async (sql: string) => (await db.query<{ r: unknown }>(sql)).rows[0]?.r;
const call = (sql: string) => db.query(`SELECT ${sql}`);

describe("Suspended accounts lose chat actions (isolated PostgreSQL)", () => {
  beforeAll(async () => {
    db = new PGlite({ fsBundle: new NodeBlob([readFileSync("node_modules/@electric-sql/pglite/dist/pglite.data")]) as unknown as Blob });
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE TABLE profiles(id uuid PRIMARY KEY, full_name text, avatar_url text, account_status text DEFAULT 'active', is_banned boolean DEFAULT false);
      CREATE TABLE orders(id uuid, order_number text); CREATE TABLE returns(id uuid, return_number text);
      CREATE TABLE conversations(id uuid PRIMARY KEY, customer_id uuid, vendor_id uuid, admin_id uuid, order_id uuid, return_id uuid);
      CREATE TABLE conversation_participants(conversation_id uuid, user_id uuid, unread_count int DEFAULT 0, is_archived boolean DEFAULT false, last_read_at timestamptz, last_seen_at timestamptz);
      CREATE TABLE messages(id uuid PRIMARY KEY, conversation_id uuid, sender_id uuid, content text, message_type text DEFAULT 'text', file_url text, is_read boolean DEFAULT false, read_at timestamptz,
        is_pinned boolean DEFAULT false, pinned_at timestamptz, pinned_by uuid, is_deleted boolean DEFAULT false, deleted_by_sender boolean DEFAULT false, deleted_at timestamptz, deleted_by uuid, created_at timestamptz DEFAULT now());
      CREATE TABLE message_status(conversation_id uuid, user_id uuid, read_at timestamptz);
      CREATE TABLE chat_audit_log(conversation_id uuid, message_id uuid, actor_id uuid, action text);
      CREATE FUNCTION public.has_any_admin_role(_u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
      CREATE FUNCTION public.current_account_restricted() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM profiles WHERE id=auth.uid() AND (is_banned OR account_status IN ('suspended','banned'))) $$;
      CREATE FUNCTION public.is_conversation_member(_conversation_id uuid, _user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
        SELECT EXISTS (SELECT 1 FROM conversations c WHERE c.id=_conversation_id AND (c.customer_id=_user_id OR c.vendor_id=_user_id)) $$;
      GRANT USAGE ON SCHEMA public, auth TO authenticated;
      GRANT SELECT ON conversations TO authenticated;
      GRANT SELECT, UPDATE ON messages, conversation_participants TO authenticated;
      ALTER TABLE messages ENABLE ROW LEVEL SECURITY; ALTER TABLE conversation_participants ENABLE ROW LEVEL SECURITY;
      CREATE POLICY p_read ON messages FOR SELECT TO authenticated USING (true);
      CREATE POLICY p_read ON conversation_participants FOR SELECT TO authenticated USING (true);
      CREATE POLICY "Recipients can mark messages as read" ON messages FOR UPDATE TO authenticated USING (sender_id <> auth.uid()) WITH CHECK (true);
      CREATE POLICY "Users update own participant row" ON conversation_participants FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (true);
      ${from(CHAT, "mark_conversation_read")} ${from(CHAT, "pin_chat_message")} ${from(PEER, "chat_peer_last_seen")}
    `);
    if (!process.env.SKIP_0099) await db.exec(readFileSync(MIGRATION, "utf8"));
  }, 60_000);
  afterAll(async () => { await db.close(); });

  beforeEach(async () => {
    await asSystem();
    await db.exec(`
      TRUNCATE profiles, conversations, conversation_participants, messages, message_status, chat_audit_log;
      INSERT INTO profiles(id, full_name) VALUES ('${id(BUYER)}','b'),('${id(SELLER)}','s');
      INSERT INTO conversations(id, customer_id, vendor_id) VALUES ('${id(CONV)}','${id(BUYER)}','${id(SELLER)}');
      INSERT INTO conversation_participants(conversation_id, user_id, unread_count, last_seen_at) VALUES ('${id(CONV)}','${id(BUYER)}',1,'2026-01-01'),('${id(CONV)}','${id(SELLER)}',0,'2026-01-01');
      INSERT INTO messages(id, conversation_id, sender_id, content) VALUES ('${id(FROM_BUYER)}','${id(CONV)}','${id(BUYER)}','x'),('${id(FROM_SELLER)}','${id(CONV)}','${id(SELLER)}','y');`);
  });

  const state = () => one(`SELECT jsonb_build_array(
    (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM messages m), (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.user_id) FROM conversation_participants p)) AS r`);

  it.each(["account_status='suspended'", "is_banned=true"])("refuses every chat action when %s", async (change) => {
    await db.exec(`UPDATE profiles SET ${change} WHERE id='${id(BUYER)}'`);
    const before = await state();
    await asUser(BUYER);
    await expect(call(`mark_conversation_read('${id(CONV)}')`)).rejects.toThrow("not_authorized");
    await expect(call(`pin_chat_message('${id(FROM_SELLER)}', true)`)).rejects.toThrow("not_authorized");
    await expect(call(`delete_own_chat_message('${id(FROM_BUYER)}')`)).rejects.toThrow("account_restricted");
    await expect(call(`set_conversation_archived('${id(CONV)}')`)).rejects.toThrow("account_restricted");
    await call(`touch_conversation_presence('${id(CONV)}')`);
    await db.exec(`UPDATE messages SET is_read = true; UPDATE conversation_participants SET last_seen_at = now();`);
    expect(await one(`SELECT chat_peer_last_seen('${id(CONV)}','${id(SELLER)}') AS r`)).toBeNull();
    expect(await one(`SELECT count(*)::int AS r FROM chat_conversation_labels('${id(CONV)}')`)).toBe(0);
    expect(await one(`SELECT count(*)::int AS r FROM search_chat_messages('')`)).toBe(0);
    expect(await one(`SELECT chat_unread_total() AS r`)).toBe(0);
    await asSystem();
    expect(await state()).toEqual(before);
  });

  it("keeps every chat action for active members", async () => {
    await asUser(BUYER);
    expect(await one(`SELECT chat_unread_total() AS r`)).toBe(1);
    expect(await one(`SELECT chat_peer_last_seen('${id(CONV)}','${id(SELLER)}') AS r`)).not.toBeNull();
    expect(await one(`SELECT count(*)::int AS r FROM chat_conversation_labels('${id(CONV)}')`)).toBe(1);
    expect(await one(`SELECT count(*)::int AS r FROM search_chat_messages('')`)).toBe(2);
    await call(`pin_chat_message('${id(FROM_SELLER)}', true)`);
    await call(`mark_conversation_read('${id(CONV)}')`);
    await call(`set_conversation_archived('${id(CONV)}')`);
    await call(`delete_own_chat_message('${id(FROM_BUYER)}')`);
    await asSystem();
    expect(await one(`SELECT is_pinned AND is_read AS r FROM messages WHERE id='${id(FROM_SELLER)}'`)).toBe(true);
    expect(await one(`SELECT is_archived AS r FROM conversation_participants WHERE user_id='${id(BUYER)}'`)).toBe(true);
    expect(await one(`SELECT deleted_by_sender AS r FROM messages WHERE id='${id(FROM_BUYER)}'`)).toBe(true);
  });
});
