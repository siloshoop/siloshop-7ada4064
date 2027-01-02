import { supabase } from "@/integrations/supabase/client";

/**
 * Photos of products that are not public live in a private bucket under the
 * same file path, while saved links keep pointing at the public one. When such
 * a link fails to load, people allowed to see the photo (its seller, staff,
 * buyers with that order; decided by the database) get it through a link that
 * lasts one minute. Everyone else gets the picture's normal fallback.
 */
export const HIDDEN_PRODUCT_BUCKET = "product-images-hidden";
const LINK_SECONDS = 60;

const STORAGE_BASE = `${String(import.meta.env.VITE_SUPABASE_URL ?? "").replace(/\/+$/, "")}/storage/v1`;
const PUBLIC_LINK = /^\/(object|render\/image)\/public\/product-images\/([^?#]+)(?:\?([^#]*))?/;

export const parseProductPhotoLink = (url: string | null | undefined) => {
  if (!url?.startsWith(`${STORAGE_BASE}/`)) return null;
  const match = PUBLIC_LINK.exec(url.slice(STORAGE_BASE.length));
  if (!match) return null;
  let path: string;
  try {
    path = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  const params = new URLSearchParams(match[3] ?? "");
  const width = Number(params.get("width"));
  const transform = match[1] !== "object" && width > 0
    ? { width, resize: "contain" as const, quality: Number(params.get("quality")) || 70 }
    : undefined;
  return { path, transform };
};

/** Installs one page-wide handler, so every screen that shows a product photo is covered. */
export const initHiddenProductPhotos = (): (() => void) => {
  // Failed links the signed-in account has no private copy of: skip asking again.
  const unavailable = new Set<string>();
  const passThrough = new WeakSet<Event>();

  const onError = (event: Event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement) || passThrough.has(event)) return;
    const failed = img.currentSrc || img.src;
    const photo = parseProductPhotoLink(failed);
    if (!photo || unavailable.has(failed)) return;

    // Hold the picture's own fallback until we know whether a private copy exists.
    event.stopImmediatePropagation();
    const shown = img.getAttribute("src");
    void (async () => {
      let url: string | undefined;
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (session) {
          const { data } = await supabase.storage.from(HIDDEN_PRODUCT_BUCKET)
            .createSignedUrl(photo.path, LINK_SECONDS, { transform: photo.transform });
          url = data?.signedUrl;
          if (!url) unavailable.add(failed);
        }
      } catch {
        // Treated as "no private copy" below; a later failure may ask again.
      }
      if (img.getAttribute("src") !== shown) return; // now showing another picture
      if (url) {
        img.removeAttribute("srcset");
        img.removeAttribute("sizes");
        img.src = url;
        return;
      }
      const replay = new Event("error");
      passThrough.add(replay);
      img.dispatchEvent(replay);
    })();
  };

  window.addEventListener("error", onError, true);
  const { data } = supabase.auth.onAuthStateChange(() => unavailable.clear());
  return () => {
    window.removeEventListener("error", onError, true);
    data.subscription.unsubscribe();
  };
};
