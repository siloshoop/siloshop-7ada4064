// Pure helpers for the supplier monitor worker (also imported by the app's tests).
// Rule: anything unclear is an ERROR, never "out of stock".

export interface SupplierObservation {
  price: number;
  currency: string;
  available: boolean;
  variants?: { key: string; available: boolean }[];
}
export type FeedResult = { ok: true; observation: SupplierObservation } | { ok: false; error: string };

const CURRENCIES = ["TRY", "USD", "SYP"];

/** https only, default port, and the host must be the supplier's own (or a subdomain of it). */
export const feedUrlAllowed = (raw: unknown, allowedHosts: readonly string[]): boolean => {
  if (typeof raw !== "string" || allowedHosts.length === 0) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (/^[\d.]+$/.test(host) || host.includes(":") || host === "localhost") return false;
  return allowedHosts.some((h) => {
    const allowed = h.toLowerCase();
    return host === allowed || host.endsWith(`.${allowed}`);
  });
};

const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

/**
 * The agreed product-data shape for an authorized supplier feed:
 * { "price": 1000, "currency": "TRY", "available": true, "variants": [{ "key": "M", "available": false }] }
 */
export const parseJsonFeed = (input: unknown): FeedResult => {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "unexpected_content" };
  const o = input as Record<string, unknown>;
  const price = typeof o.price === "number" ? o.price : typeof o.price === "string" && /^\d+(\.\d+)?$/.test(o.price) ? Number(o.price) : NaN;
  if (!Number.isFinite(price) || price <= 0) return { ok: false, error: "price_missing" };
  const currency = typeof o.currency === "string" ? o.currency.toUpperCase() : "";
  if (!CURRENCIES.includes(currency)) return { ok: false, error: "currency_unsupported" };
  const available = bool(o.available ?? o.in_stock);
  if (available === null) return { ok: false, error: "availability_missing" };
  const observation: SupplierObservation = { price, currency, available };
  if (o.variants !== undefined) {
    if (!Array.isArray(o.variants)) return { ok: false, error: "variants_invalid" };
    const variants: { key: string; available: boolean }[] = [];
    for (const item of o.variants) {
      const v = (item ?? {}) as Record<string, unknown>;
      const key = typeof v.key === "string" ? v.key.trim() : typeof v.name === "string" ? v.name.trim() : "";
      const a = bool(v.available ?? v.in_stock);
      if (!key || a === null) return { ok: false, error: "variants_invalid" };
      variants.push({ key, available: a });
    }
    observation.variants = variants;
  }
  return { ok: true, observation };
};

/** Why a supplier answer cannot be used; null when the answer may be parsed. */
export const responseProblem = (status: number, contentType: string | null): string | null => {
  if (status >= 300 && status < 400) return "redirect_not_followed";
  if (status === 401 || status === 403) return "access_denied";
  if (status === 404 || status === 410) return "page_not_found_unverified";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "supplier_server_error";
  if (status !== 200) return `unexpected_status_${status}`;
  if (!(contentType ?? "").toLowerCase().includes("json")) return "unexpected_content";
  return null;
};

/** USD selling rate in Turkish lira from the Turkish central bank's daily file. */
export const parseTcmbUsdTry = (xml: string): { rate: number; date: string } | null => {
  const block = /<Currency[^>]*CurrencyCode="USD"[^>]*>([\s\S]*?)<\/Currency>/.exec(xml)?.[1];
  const rate = Number(/<ForexSelling>([\d.]+)<\/ForexSelling>/.exec(block ?? "")?.[1]);
  const date = /Tarih="([\d.]+)"/.exec(xml)?.[1] ?? "";
  if (!Number.isFinite(rate) || rate <= 0 || rate > 100000) return null;
  return { rate, date };
};
