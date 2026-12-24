// Review photos are saved as public links into the review-images bucket. This
// returns the stored file path behind such a link, or null for anything else,
// so the visibility function can only ever touch review photo files.
export const REVIEW_BUCKET = "review-images";
export const HIDDEN_REVIEW_BUCKET = "review-images-hidden";

export const reviewPhotoPath = (url: string | null | undefined): string | null => {
  if (!url) return null;
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  const prefix = `/storage/v1/object/public/${REVIEW_BUCKET}/`;
  if (!pathname.startsWith(prefix)) return null;
  let path: string;
  try {
    path = decodeURIComponent(pathname.slice(prefix.length));
  } catch {
    return null;
  }
  if (!path || path.length > 500 || path.startsWith("/") || path.includes("\\")) return null;
  if (path.split("/").some((part) => part === "" || part === "." || part === "..")) return null;
  return path;
};
