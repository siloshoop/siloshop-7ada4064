import { describe, expect, it } from "vitest";
import { reviewPhotoPath } from "../../supabase/functions/_shared/reviewPhotoPath";

// Rule: hiding a review may only ever move that review's own photo file.
const base = "https://x.supabase.co/storage/v1/object/public";

describe("review photo path", () => {
  it("returns the stored path of a review photo link", () => {
    expect(reviewPhotoPath(`${base}/review-images/u1/p1-170.jpg`)).toBe("u1/p1-170.jpg");
    expect(reviewPhotoPath(`${base}/review-images/u1/a%20b.png?v=1`)).toBe("u1/a b.png");
  });

  it("refuses links to other stores, traversal and non-links", () => {
    expect(reviewPhotoPath(`${base}/product-images/u1/p.jpg`)).toBeNull();
    expect(reviewPhotoPath(`${base}/review-images/u1/%2E%2E/%2E%2E/x.jpg`)).toBeNull();
    expect(reviewPhotoPath(`${base}/review-images/`)).toBeNull();
    expect(reviewPhotoPath("https://evil.example/x.jpg")).toBeNull();
    expect(reviewPhotoPath("not a link")).toBeNull();
    expect(reviewPhotoPath(null)).toBeNull();
  });
});
