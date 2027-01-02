import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: { user: { id: "u1" } } as unknown,
  sign: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: mocks.session } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
    },
    storage: { from: (bucket: string) => ({ createSignedUrl: (...args: unknown[]) => mocks.sign(bucket, ...args) }) },
  },
}));
vi.hoisted(() => vi.stubEnv("VITE_SUPABASE_URL", "https://store.example"));

import { initHiddenProductPhotos } from "@/lib/hiddenProductPhotos";

const BASE = "https://store.example/storage/v1";
const SIGNED = `${BASE}/object/sign/product-images-hidden/u1/a.jpg?token=t`;
let stop: () => void;
const fail = (src: string) => {
  const img = document.createElement("img");
  const fallback = vi.fn();
  img.addEventListener("error", fallback);
  img.src = src;
  document.body.append(img);
  img.dispatchEvent(new Event("error"));
  return { img, fallback };
};

describe("hidden product photos", () => {
  beforeEach(() => {
    mocks.session = { user: { id: "u1" } };
    mocks.sign.mockReset().mockResolvedValue({ data: { signedUrl: SIGNED } });
    stop = initHiddenProductPhotos();
  });
  afterEach(() => { stop(); document.body.innerHTML = ""; });

  it("shows the private copy, keeping the requested size, without running the fallback", async () => {
    const { img, fallback } = fail(`${BASE}/render/image/public/product-images/u1/a.jpg?width=480&resize=contain&quality=70`);
    await vi.waitFor(() => expect(img.src).toBe(SIGNED));
    expect(mocks.sign).toHaveBeenCalledWith("product-images-hidden", "u1/a.jpg", 60, { transform: { width: 480, resize: "contain", quality: 70 } });
    expect(fallback).not.toHaveBeenCalled();
  });

  it("runs the picture's own fallback when the account may not see the photo", async () => {
    mocks.sign.mockResolvedValue({ data: null, error: new Error("not found") });
    const { fallback } = fail(`${BASE}/object/public/product-images/u1/a.jpg`);
    await vi.waitFor(() => expect(fallback).toHaveBeenCalledTimes(1));
  });

  it("never asks for a private copy for signed-out visitors", async () => {
    mocks.session = null;
    const { fallback } = fail(`${BASE}/object/public/product-images/u1/a.jpg`);
    await vi.waitFor(() => expect(fallback).toHaveBeenCalledTimes(1));
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it("leaves other pictures alone", () => {
    expect(fail(`${BASE}/object/public/review-images/u1/a.jpg`).fallback).toHaveBeenCalledTimes(1);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
});
