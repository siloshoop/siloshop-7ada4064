// Keeps product photo files in step with their products: photos only used by
// products that are not public sit in a private store, everything else is public.
// Called only by database triggers. It does nothing until the caller token
// "product_photo_visibility" exists, which is the on switch for the feature.
import { createClient } from "npm:@supabase/supabase-js@2";
import { movePhotos, type PhotoMove } from "./mover.ts";

declare const EdgeRuntime: { waitUntil: (work: Promise<unknown>) => void };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const { data: secret, error: secretErr } = await admin
    .from("internal_service_tokens")
    .select("token")
    .eq("name", "product_photo_visibility")
    .maybeSingle();
  if (secretErr) {
    console.error("caller token unavailable", secretErr);
    return json({ error: "not_configured" }, 503);
  }
  if (!secret?.token) return json({ error: "not_configured" }, 503);
  if (req.headers.get("x-product-photo-token") !== secret.token) return json({ error: "unauthorized" }, 401);

  const work = movePhotos({
    list: async () => {
      const { data, error } = await admin.rpc("product_photo_moves", { _limit: 200 });
      if (error) throw error;
      return (data ?? []) as PhotoMove[];
    },
    move: async (path, from, to) => {
      const { error: moveErr } = await admin.storage.from(from).move(path, path, { destinationBucket: to });
      if (!moveErr) return;
      // A parallel run may have moved it already, or left a copy on both sides.
      const { data: there } = await admin.storage.from(to).exists(path);
      if (!there) throw moveErr;
      const { error: removeErr } = await admin.storage.from(from).remove([path]);
      if (removeErr) throw removeErr;
    },
  }).then(
    (result) => console.log("product photos", JSON.stringify(result)),
    (error) => console.error("product photo run failed", error),
  );
  EdgeRuntime.waitUntil(work);
  return json({ accepted: true }, 202);
});
