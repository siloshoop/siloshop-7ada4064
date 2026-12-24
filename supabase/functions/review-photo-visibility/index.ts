// Keeps a review's photo file in step with the review: when staff hide a review
// its photo moves to a private store (the public link stops working), and when
// the review is shown again the photo moves back. Called only by the reviews
// trigger; the direction always comes from the saved review, never the caller.
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { HIDDEN_REVIEW_BUCKET, REVIEW_BUCKET, reviewPhotoPath } from "../_shared/reviewPhotoPath.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  let id: unknown;
  try {
    id = (await req.json())?.review_id;
  } catch {
    return json({ error: "invalid_body" }, 400);
  }
  if (typeof id !== "string" || !UUID.test(id)) return json({ error: "invalid_review_id" }, 400);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const { data: secret, error: secretErr } = await admin
    .from("internal_service_tokens")
    .select("token")
    .eq("name", "review_photo_visibility")
    .maybeSingle();
  if (secretErr || !secret?.token) {
    console.error("caller token unavailable", secretErr);
    return json({ error: "not_configured" }, 503);
  }
  if (req.headers.get("x-review-photo-token") !== secret.token) return json({ error: "unauthorized" }, 401);

  const { data: review, error: readErr } = await admin
    .from("reviews")
    .select("id, is_hidden, image_url")
    .eq("id", id)
    .maybeSingle();
  if (readErr) {
    console.error("review read failed", readErr);
    return json({ error: "read_failed" }, 500);
  }
  if (!review) return json({ skipped: "no_review" });
  const path = reviewPhotoPath(review.image_url);
  if (!path) return json({ skipped: "no_photo" });

  const from = review.is_hidden ? REVIEW_BUCKET : HIDDEN_REVIEW_BUCKET;
  const to = review.is_hidden ? HIDDEN_REVIEW_BUCKET : REVIEW_BUCKET;

  const { error: moveErr } = await admin.storage.from(from).move(path, path, { destinationBucket: to });
  if (!moveErr) return json({ moved: to });

  // Already where it belongs (repeat call) or never uploaded: nothing to do.
  const { data: there } = await admin.storage.from(to).exists(path);
  if (there) {
    await admin.storage.from(from).remove([path]);
    return json({ skipped: "already_moved" });
  }
  const { data: here } = await admin.storage.from(from).exists(path);
  if (!here) return json({ skipped: "file_missing" });

  // Fallback: copy the file across, then delete the original.
  const { data: file, error: dlErr } = await admin.storage.from(from).download(path);
  if (dlErr || !file) {
    console.error("photo move failed", moveErr, dlErr);
    return json({ error: "move_failed" }, 500);
  }
  const { error: upErr } = await admin.storage.from(to).upload(path, file, { contentType: file.type, upsert: true });
  if (upErr) {
    console.error("photo copy failed", upErr);
    return json({ error: "move_failed" }, 500);
  }
  const { error: rmErr } = await admin.storage.from(from).remove([path]);
  if (rmErr) {
    console.error("photo cleanup failed", rmErr);
    return json({ error: "move_failed" }, 500);
  }
  return json({ moved: to });
});
