import { describe, expect, it } from "vitest";
import { feedUrlAllowed, parseJsonFeed, parseTcmbUsdTry, responseProblem } from "../../supabase/functions/supplier-monitor-worker/feed";

describe("supplier feed reader", () => {
  it("accepts only a complete, unambiguous product answer", () => {
    expect(parseJsonFeed({ price: 1000, currency: "try", available: true, variants: [{ key: " M ", available: false }] }))
      .toEqual({ ok: true, observation: { price: 1000, currency: "TRY", available: true, variants: [{ key: "M", available: false }] } });
    expect(parseJsonFeed({ price: "899.90", currency: "TRY", in_stock: false })).toMatchObject({ ok: true, observation: { price: 899.9, available: false } });
  });

  it("turns anything unclear into an error, never into 'unavailable'", () => {
    expect(parseJsonFeed("<html>captcha</html>")).toEqual({ ok: false, error: "unexpected_content" });
    expect(parseJsonFeed({ currency: "TRY", available: false })).toEqual({ ok: false, error: "price_missing" });
    expect(parseJsonFeed({ price: 0, currency: "TRY", available: false })).toEqual({ ok: false, error: "price_missing" });
    expect(parseJsonFeed({ price: 37.58, currency: "EUR", available: true })).toEqual({ ok: false, error: "currency_unsupported" });
    expect(parseJsonFeed({ price: 10, currency: "TRY" })).toEqual({ ok: false, error: "availability_missing" });
    expect(parseJsonFeed({ price: 10, currency: "TRY", available: "no" })).toEqual({ ok: false, error: "availability_missing" });
    expect(parseJsonFeed({ price: 10, currency: "TRY", available: true, variants: [{ key: "M" }] })).toEqual({ ok: false, error: "variants_invalid" });
    for (const [status, type, problem] of [[403, "application/json", "access_denied"], [429, "application/json", "rate_limited"], [503, "application/json", "supplier_server_error"],
      [302, "application/json", "redirect_not_followed"], [404, "application/json", "page_not_found_unverified"], [200, "text/html", "unexpected_content"]] as const) {
      expect(responseProblem(status, type)).toBe(problem);
    }
    expect(responseProblem(200, "application/json; charset=utf-8")).toBeNull();
  });

  it("reads data only from the supplier's own https address", () => {
    const hosts = ["shop.example.com"];
    expect(feedUrlAllowed("https://feeds.shop.example.com/p/1.json", hosts)).toBe(true);
    for (const bad of ["http://shop.example.com/a", "https://shop.example.com.evil.net/a", "https://evilshop.example.com.net/a", "https://shop.example.com:8443/a",
      "https://user:pw@shop.example.com/a", "https://127.0.0.1/a", "https://localhost/a", "not a url", null]) {
      expect(feedUrlAllowed(bad, hosts)).toBe(false);
    }
    expect(feedUrlAllowed("https://shop.example.com/a", [])).toBe(false);
  });

  it("reads the central bank's dollar selling rate", () => {
    const xml = `<Tarih_Date Tarih="24.12.2026"><Currency Kod="USD" CurrencyCode="USD"><ForexBuying>42.90</ForexBuying><ForexSelling>43.0125</ForexSelling></Currency>
      <Currency Kod="EUR" CurrencyCode="EUR"><ForexSelling>50.1</ForexSelling></Currency></Tarih_Date>`;
    expect(parseTcmbUsdTry(xml)).toEqual({ rate: 43.0125, date: "24.12.2026" });
    expect(parseTcmbUsdTry("<html>blocked</html>")).toBeNull();
  });
});
