import { describe, expect, it } from "vitest";
import { availabilityOf, extractProduct, pageProblem, robotsAllows } from "../../supabase/functions/supplier-monitor-worker/page";
import { readProductPage } from "../../supabase/functions/supplier-monitor-worker/reader";
import { detectSupplier, splitList } from "@/lib/supplierMonitor";

const ld = (o: unknown) => `<html><head><script type="application/ld+json">${JSON.stringify(o)}</script></head><body></body></html>`;
// the product block a real Moda Selvim page published on 2026-12-24 (reviews left out)
const MODA = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "Organization", name: "ModaSelvim" },
    {
      "@type": "Product", name: "Desenli Üçlü Takım 4012BG354 Bordo", sku: "4012BG354-23", brand: { "@type": "Brand", name: "B.G.S." },
      image: ["https://cdn.modaselvim.com/desenli-uclu-takim-4012bg354-bordo-764362-52-O.jpg", "https://cdn.modaselvim.com/desenli-uclu-takim-4012bg354-bordo-759799-52-O.jpg"],
      description: "Desenli Üçlü Takım Bordo <b>Kombine</b> Dahil Ürünler",
      offers: { "@type": "Offer", priceCurrency: "EUR", price: "24.72", availability: "https://schema.org/OutOfStock" },
    },
  ],
};
const URL_MS = "https://www.modaselvim.com/desenli-uclu-takim-4012bg354-bordo";

describe("supplier page reader", () => {
  it("reads only what the page publishes and lists what it does not", () => {
    const r = extractProduct(ld(MODA), URL_MS);
    expect(r).toMatchObject({
      ok: true,
      info: {
        name: "Desenli Üçlü Takım 4012BG354 Bordo", brand: "B.G.S.", sku: "4012BG354-23", price_seen: 24.72, currency_seen: "EUR",
        availability_seen: false, sizes: [], colors: [], options: [], missing: ["sizes", "colors", "option_availability"],
        description: "Desenli Üçlü Takım Bordo Kombine Dahil Ürünler",
      },
    });
    expect(r.ok && r.info.images).toHaveLength(2);
  });

  it("reads sizes, colors and per-option availability when the page publishes them", () => {
    const group = {
      "@type": "ProductGroup", name: "Elbise", productGroupID: "887306307", image: { "@type": "ImageObject", contentUrl: ["https://cdn.example.com/a.jpg", "/b.jpg"] },
      hasVariant: [
        { "@type": "Product", size: "36", color: "Siyah", offers: { "@type": "Offer", price: 1599.2, priceCurrency: "TRY", availability: "https://schema.org/InStock" } },
        { "@type": "Product", size: "38", color: "Siyah", offers: { "@type": "Offer", price: 1599.2, priceCurrency: "TRY", availability: "https://schema.org/OutOfStock" } },
        { "@type": "Product", size: "40", color: "Siyah", offers: { "@type": "Offer", price: 1599.2, priceCurrency: "TRY" } },
      ],
    };
    const r = extractProduct(ld(group), "https://shop.example.com/p/1");
    expect(r).toMatchObject({
      ok: true,
      info: {
        price_seen: 1599.2, currency_seen: "TRY", availability_seen: true, sizes: ["36", "38", "40"], colors: ["Siyah"],
        options: [
          { key: "Siyah / 36", available: true }, { key: "Siyah / 38", available: false },
          { key: "Siyah / 40", available: null }, // not stated: unknown, never "unavailable"
        ],
        images: ["https://cdn.example.com/a.jpg", "https://shop.example.com/b.jpg"],
      },
    });
    // options priced differently: no single price is reported
    group.hasVariant[1].offers.price = 1700;
    const varied = extractProduct(ld(group), "https://shop.example.com/p/1");
    expect(varied.ok && varied.info.price_seen).toBeUndefined();
    expect(varied.ok && varied.info.missing).toContain("price_varies_by_option");
  });

  it("never turns an unclear page into a product or into 'out of stock'", () => {
    expect(extractProduct("<html><title>Kategori</title><meta property=\"og:type\" content=\"website\"></html>", URL_MS)).toEqual({ ok: false, error: "no_product_data" });
    expect(extractProduct("<html><title>Güvenlik</title><div id=\"captcha\"></div></html>", URL_MS)).toEqual({ ok: false, error: "blocked_by_supplier" });
    expect(extractProduct(`<script type="application/ld+json">{broken</script>`, URL_MS)).toEqual({ ok: false, error: "no_product_data" });
    const unknown = extractProduct(ld({ "@type": "Product", name: "X", offers: { "@type": "Offer", price: "10", priceCurrency: "TRY", availability: "https://schema.org/PreOrder" } }), URL_MS);
    expect(unknown.ok && unknown.info.availability_seen).toBeNull();
    expect(unknown.ok && unknown.info.missing).toContain("availability");
    expect(availabilityOf("https://schema.org/InStock")).toBe(true);
    expect(availabilityOf("out of stock")).toBe(false);
    expect(availabilityOf("maybe")).toBeNull();
    expect(availabilityOf(undefined)).toBeNull();
    // Open Graph product tags are used when there is no product block
    const og = extractProduct(`<meta property="og:type" content="product"><meta property="og:title" content="Şal"><meta property="product:price:amount" content="250.00"><meta property="product:price:currency" content="TRY"><meta property="product:availability" content="in stock">`, URL_MS);
    expect(og).toMatchObject({ ok: true, info: { name: "Şal", price_seen: 250, currency_seen: "TRY", availability_seen: true } });
  });

  it("reports blocks and missing pages as problems", () => {
    expect(pageProblem(200, "text/html; charset=UTF-8")).toBeNull();
    expect(pageProblem(403, "text/html")).toBe("access_denied");
    expect(pageProblem(404, "text/html")).toBe("page_not_found_unverified");
    expect(pageProblem(429, "text/html")).toBe("rate_limited");
    expect(pageProblem(503, "text/html")).toBe("supplier_server_error");
    expect(pageProblem(200, "application/json")).toBe("unexpected_content");
  });

  it("obeys the supplier's robots.txt", () => {
    const robots = "User-agent: *\nDisallow: /sepet\nDisallow: /*?q=\nDisallow: /*/*-p-*/yorum-yap\nAllow: /\n\nUser-agent: BadBot\nDisallow: /";
    expect(robotsAllows(robots, "/marka/urun-p-123")).toBe(true);
    expect(robotsAllows(robots, "/marka/urun-p-123/yorum-yap")).toBe(false);
    expect(robotsAllows(robots, "/sr?q=elbise")).toBe(false);
    expect(robotsAllows(robots, "/sepet")).toBe(false);
    expect(robotsAllows("User-agent: SiloShopSupplierMonitor\nDisallow: /\n\nUser-agent: *\nAllow: /", "/urun")).toBe(false);
    expect(robotsAllows("", "/urun")).toBe(true);
  });

  it("matches robots.txt wildcards and end marks", () => {
    const no = (pattern: string, path: string) => !robotsAllows(`User-agent: *\nDisallow: ${pattern} # note`, path);
    expect(no("/*.pdf$", "/a/b.pdf")).toBe(true);
    expect(no("/*.pdf$", "/a/b.pdf?x=1")).toBe(false);
    expect(no("/p$", "/p")).toBe(true);
    expect(no("/p$", "/p/1")).toBe(false);
    expect(no("/ab*ba$", "/aba")).toBe(false); // the two parts may not share a letter
    expect(no("/a.c", "/abc")).toBe(false); // a dot is a dot
    expect(no("/*", "/any")).toBe(true);
    expect(no("/x*", "/")).toBe(false);
  });

  it("cannot be stalled by supplier text built to be slow to read", () => {
    const started = performance.now();
    const stars = "*a".repeat(200_000);
    expect(robotsAllows(`User-agent: *\nDisallow: /${stars}!`, "/" + "a".repeat(2000))).toBe(true);
    expect(robotsAllows(`User-agent: *\nDisallow: /${"*a".repeat(900)}*!`, "/" + "a".repeat(2000))).toBe(true);
    expect(robotsAllows("#".repeat(400_000) + "\u2028x", "/urun")).toBe(true);
    expect(robotsAllows("User-agent: *\nAllow: /", "/" + "a".repeat(5000))).toBe(false);
    for (const piece of ["<script ", "<script type=", "<meta ", "<script type='application/ld+json'>"]) {
      expect(extractProduct(piece.repeat(100_000), URL_MS).ok).toBe(false);
    }
    const r = extractProduct(ld({ "@type": "Product", name: "<".repeat(300_000), description: "a < b" }), URL_MS);
    expect(r.ok && r.info.description).toBe("a < b");
    expect(performance.now() - started).toBeLessThan(3000);
  }, 20_000);

  it("makes one identified request, stays on the supplier's own site and never works around a block", async () => {
    const seen: { url: string; ua: string | null; cookie: string | null }[] = [];
    const site = (pages: Record<string, () => Response>) => async (url: string, init: RequestInit) => {
      const h = new Headers(init.headers);
      seen.push({ url, ua: h.get("user-agent"), cookie: h.get("cookie") });
      expect(init.redirect).toBe("manual");
      return (pages[url] ?? (() => new Response("", { status: 404 })))();
    };
    const html = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/html" } });
    const hosts = ["modaselvim.com"];

    const ok = await readProductPage(URL_MS, hosts, site({ "https://www.modaselvim.com/robots.txt": () => new Response("User-agent: *\nAllow: /"), [URL_MS]: () => html(ld(MODA)) }));
    expect(ok).toMatchObject({ ok: true, info: { final_url: URL_MS, availability_seen: false } });
    expect(seen.map((s) => s.url)).toEqual(["https://www.modaselvim.com/robots.txt", URL_MS]);
    expect(seen.every((s) => s.ua?.startsWith("SiloShopSupplierMonitor/") && s.cookie === null)).toBe(true);

    const cases: [string, Record<string, () => Response>, string][] = [
      ["robots forbids it", { "https://www.modaselvim.com/robots.txt": () => new Response("User-agent: *\nDisallow: /") }, "robots_disallowed"],
      ["robots answers with a security page", { "https://www.modaselvim.com/robots.txt": () => new Response("x", { status: 403 }) }, "access_denied"],
      ["robots is down", { "https://www.modaselvim.com/robots.txt": () => new Response("x", { status: 500 }) }, "robots_unreachable"],
      ["page refused", { [URL_MS]: () => new Response("x", { status: 403, headers: { "content-type": "text/html" } }) }, "access_denied"],
      ["page gone", { [URL_MS]: () => new Response("x", { status: 404, headers: { "content-type": "text/html" } }) }, "page_not_found_unverified"],
      ["sent to a login page", { [URL_MS]: () => new Response("", { status: 302, headers: { location: "/giris?return=x" } }) }, "access_denied"],
      ["sent to another site", { [URL_MS]: () => new Response("", { status: 302, headers: { location: "https://evil.example.com/x" } }) }, "redirect_not_followed"],
      ["sent to the front page", { [URL_MS]: () => new Response("", { status: 301, headers: { location: "https://www.modaselvim.com/" } }) }, "page_not_found_unverified"],
      ["challenge page", { [URL_MS]: () => html("<title>Checking</title><div class='cf-chl-widget'></div>") }, "blocked_by_supplier"],
    ];
    for (const [name, pages, error] of cases) {
      const r = await readProductPage(URL_MS, hosts, site(pages));
      expect(r, name).toEqual({ ok: false, error });
    }
    const before = seen.length;
    for (const bad of ["http://www.modaselvim.com/x", "https://www.trendyol.com/x-p-1", "https://127.0.0.1/x", "https://modaselvim.com.evil.io/x", "nope"]) {
      expect(await readProductPage(bad, hosts, site({}))).toEqual({ ok: false, error: "url_not_allowed" });
    }
    expect(seen.length).toBe(before); // nothing was requested for a refused address
  });

  it("recognises a pasted address's supplier by its own domains only", () => {
    const suppliers = [
      { id: "t", name: "Trendyol", allowed_hosts: ["trendyol.com"], page_read_enabled: false },
      { id: "m", name: "Moda Selvim", allowed_hosts: ["modaselvim.com", "modaselvim.com.tr"], page_read_enabled: true },
    ];
    expect(detectSupplier(` ${URL_MS} `, suppliers)?.id).toBe("m");
    expect(detectSupplier("https://www.trendyol.com/marka/urun-p-1", suppliers)?.id).toBe("t");
    expect(detectSupplier("https://trendyol.com.evil.io/x", suppliers)).toBeUndefined();
    expect(detectSupplier("http://www.trendyol.com/x", suppliers)).toBeUndefined();
    expect(detectSupplier("hello", suppliers)).toBeUndefined();
    expect(splitList("S, M،L\n XL ,")).toEqual(["S", "M", "L", "XL"]);
  });
});
