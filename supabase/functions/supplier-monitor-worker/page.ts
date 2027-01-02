// Pure helpers for reading a supplier's public product page (also imported by the app's tests).
// Only data the supplier itself publishes for machines is used: the schema.org product block
// (JSON-LD) and Open Graph product tags. Nothing is guessed: a field the page does not publish
// is reported as missing, and an unclear answer is an ERROR, never "out of stock".

export interface SupplierOption { key: string; size?: string; color?: string; available: boolean | null; price?: number }
export interface SupplierPageInfo {
  name?: string;
  description?: string;
  brand?: string;
  sku?: string;
  images: string[];
  sizes: string[];
  colors: string[];
  options: SupplierOption[];
  price_seen?: number;
  currency_seen?: string;
  availability_seen: boolean | null;
  final_url?: string;
  /** what the page did not publish in a machine-readable way */
  missing: string[];
}
export type PageResult = { ok: true; info: SupplierPageInfo } | { ok: false; error: string };

export const READER_USER_AGENT = "SiloShopSupplierMonitor/1.0 (+https://www.siloshop.net)";
export const READER_ROBOTS_TOKEN = "siloshopsuppliermonitor";

// ---------- robots.txt ----------
interface RobotsRule { allow: boolean; pattern: string }
// Everything below reads text the supplier controls, so it is scanned in one forward pass and never
// turned into a regular expression or matched with one that can backtrack.
/** Longest address checked against the rules; a longer one is treated as not allowed. */
const MAX_RULE_PATH = 2048;
/** robots.txt pattern match: "*" is any text, a final "$" means the address must end there. */
const ruleMatches = (pattern: string, path: string): boolean => {
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  if (parts.length === 1) return !anchored || at === path.length;
  const last = parts.length - 1;
  for (let i = 1; i < (anchored ? last : parts.length); i++) {
    if (parts[i] === "") continue;
    const found = path.indexOf(parts[i], at);
    if (found < 0) return false;
    at = found + parts[i].length;
  }
  return !anchored || (path.length - parts[last].length >= at && path.endsWith(parts[last]));
};

/** Rules that apply to this reader: its own group when the site names it, otherwise the "*" group. */
export const robotsRulesFor = (text: string, token = READER_ROBOTS_TOKEN): RobotsRule[] => {
  const groups: { agents: string[]; rules: RobotsRule[] }[] = [];
  let current: { agents: string[]; rules: RobotsRule[] } | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const comment = raw.indexOf("#");
    const line = comment < 0 ? raw : raw.slice(0, comment);
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === "user-agent") {
      if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if (field === "allow" || field === "disallow") {
      lastWasAgent = false;
      if (current && value !== "") current.rules.push({ allow: field === "allow", pattern: value });
    } else {
      lastWasAgent = false;
    }
  }
  const own = groups.filter((g) => g.agents.some((a) => a !== "*" && token.includes(a)));
  const chosen = own.length > 0 ? own : groups.filter((g) => g.agents.includes("*"));
  return chosen.flatMap((g) => g.rules);
};

/** Longest matching rule wins; on a tie "Allow" wins; no matching rule means allowed. */
export const robotsAllows = (text: string, pathAndQuery: string, token = READER_ROBOTS_TOKEN): boolean => {
  if (pathAndQuery.length > MAX_RULE_PATH) return false;
  let best: RobotsRule | null = null;
  for (const rule of robotsRulesFor(text, token)) {
    if (!ruleMatches(rule.pattern, pathAndQuery)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
  }
  return best ? best.allow : true;
};

// ---------- page answer ----------
/** Why a page answer cannot be used; null when it may be parsed. A block is reported, never worked around. */
export const pageProblem = (status: number, contentType: string | null): string | null => {
  if (status === 401 || status === 403) return "access_denied";
  if (status === 404 || status === 410) return "page_not_found_unverified";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "supplier_server_error";
  if (status !== 200) return `unexpected_status_${status}`;
  if (!(contentType ?? "").toLowerCase().includes("html")) return "unexpected_content";
  return null;
};

// A short page that talks about a check instead of a product is a block; it is reported, never solved.
const CHALLENGE = /captcha|cf-chl-|challenge-platform|are you a robot|robot olmad|güvenlik|access denied|unusual traffic/i;
const looksLikeChallenge = (html: string) => html.length < 60_000 && CHALLENGE.test(html);

/** Replaces every <tag> with a space; text after an unclosed "<" is kept. */
const stripTags = (s: string): string => {
  let out = "";
  let at = 0;
  for (;;) {
    const open = s.indexOf("<", at);
    const close = open < 0 ? -1 : s.indexOf(">", open);
    if (close < 0) return out + s.slice(at);
    out += `${s.slice(at, open)} `;
    at = close + 1;
  }
};
/** Opening tags found by `start` (a global pattern such as /<meta\b/gi), with the position after each. */
const openingTags = function* (html: string, start: RegExp): Generator<{ tag: string; end: number }> {
  for (let m = start.exec(html); m; m = start.exec(html)) {
    const close = html.indexOf(">", m.index);
    if (close < 0) return;
    start.lastIndex = close + 1;
    yield { tag: html.slice(m.index, close + 1), end: close + 1 };
  }
};
const text = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const s = stripTags(String(v)).replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : undefined;
};
const list = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const types = (node: Record<string, unknown>) => list(node["@type"]).map((t) => String(t));
const isA = (node: unknown, type: string): node is Record<string, unknown> =>
  !!node && typeof node === "object" && !Array.isArray(node) && types(node as Record<string, unknown>).includes(type);

const absoluteHttps = (raw: unknown, base: string): string | undefined => {
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  try {
    const u = new URL(raw.trim(), base);
    return u.protocol === "https:" && u.href.length <= 600 ? u.href : undefined;
  } catch {
    return undefined;
  }
};
const images = (v: unknown, base: string): string[] => {
  const out: string[] = [];
  for (const item of list(v)) {
    if (typeof item === "string") out.push(item);
    else if (item && typeof item === "object") {
      const o = item as Record<string, unknown>;
      for (const x of [...list(o.url), ...list(o.contentUrl)]) if (typeof x === "string") out.push(x);
    }
  }
  const clean = out.map((x) => absoluteHttps(x, base)).filter((x): x is string => !!x);
  return [...new Set(clean)].slice(0, 12);
};

const AVAILABLE = ["instock", "limitedavailability", "onlineonly", "instoreonly"];
const UNAVAILABLE = ["outofstock", "soldout", "discontinued"];
/** true / false only for an unambiguous schema.org value; anything else is unknown (null). */
export const availabilityOf = (v: unknown): boolean | null => {
  if (typeof v !== "string") return null;
  const key = v.toLowerCase().replace(/^https?:\/\/schema\.org\//, "").replace(/[\s_-]/g, "");
  if (AVAILABLE.includes(key)) return true;
  if (UNAVAILABLE.includes(key)) return false;
  return null;
};
const priceOf = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

interface Offer { price?: number; currency?: string; available: boolean | null }
/** One answer for a product's offers; a price is reported only when every offer shows the same one. */
const readOffers = (v: unknown): Offer & { varies: boolean } => {
  const offers: Offer[] = [];
  for (const item of list(v)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const nested = list(o.offers).filter((x) => x && typeof x === "object");
    if (isA(o, "AggregateOffer") && nested.length > 0) {
      for (const n of nested) {
        const r = readOffers(n);
        offers.push({ price: r.price, currency: r.currency ?? text(o.priceCurrency, 3), available: r.available });
      }
      continue;
    }
    offers.push({
      price: priceOf(o.price) ?? (o.lowPrice !== undefined && o.lowPrice === o.highPrice ? priceOf(o.lowPrice) : undefined),
      currency: text(o.priceCurrency, 3)?.toUpperCase(),
      available: availabilityOf(o.availability),
    });
  }
  if (offers.length === 0) return { available: null, varies: false };
  const prices = [...new Set(offers.map((o) => o.price))];
  const currencies = [...new Set(offers.map((o) => o.currency))];
  const states = offers.map((o) => o.available);
  return {
    price: prices.length === 1 ? prices[0] : undefined,
    currency: currencies.length === 1 ? currencies[0] : undefined,
    available: states.some((s) => s === true) ? true : states.every((s) => s === false) ? false : null,
    varies: prices.length > 1,
  };
};

const jsonLdNodes = (html: string): Record<string, unknown>[] => {
  const nodes: Record<string, unknown>[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 4 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    const o = v as Record<string, unknown>;
    nodes.push(o);
    walk(o["@graph"], depth + 1);
    walk(o.mainEntity, depth + 1);
  };
  const closing = /<\/script>/gi;
  for (const { tag, end } of openingTags(html, /<script\b/gi)) {
    if (!/\btype\s*=\s*["']application\/ld\+json["']/i.test(tag)) continue;
    closing.lastIndex = end;
    const stop = closing.exec(html);
    if (!stop) break;
    try { walk(JSON.parse(html.slice(end, stop.index).trim()), 0); } catch { /* an unreadable block is skipped, not guessed */ }
  }
  return nodes;
};

const metaTags = (html: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const { tag } of openingTags(html, /<meta\b/gi)) {
    const key = /\b(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (key && content !== undefined && !(key in out)) out[key] = content;
  }
  return out;
};

const unique = (values: (string | undefined)[]) => [...new Set(values.filter((v): v is string => !!v))].slice(0, 60);

/** Reads the product data a supplier page publishes. Never invents a value. */
export const extractProduct = (html: string, pageUrl: string): PageResult => {
  const nodes = jsonLdNodes(html);
  const group = nodes.find((n) => isA(n, "ProductGroup"));
  const product = group ?? nodes.find((n) => isA(n, "Product"));
  const meta = metaTags(html);
  const metaIsProduct = meta["og:type"]?.toLowerCase() === "product" || "product:price:amount" in meta;
  if (!product && !metaIsProduct) {
    return { ok: false, error: looksLikeChallenge(html) ? "blocked_by_supplier" : "no_product_data" };
  }

  const info: SupplierPageInfo = { images: [], sizes: [], colors: [], options: [], availability_seen: null, missing: [] };
  let varies = false;
  if (product) {
    info.name = text(product.name, 300);
    info.description = text(product.description, 4000);
    const brand = product.brand ?? product.manufacturer;
    info.brand = text(typeof brand === "object" && brand ? (brand as Record<string, unknown>).name : brand, 120);
    info.sku = text(product.sku ?? product.productGroupID ?? product.productID, 120);
    info.images = images(product.image, pageUrl);

    const variants = list(product.hasVariant).filter((v): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v));
    if (variants.length > 0) {
      for (const v of variants.slice(0, 300)) {
        const size = text(v.size, 60);
        const color = text(v.color, 60);
        const offer = readOffers(v.offers);
        const key = [color, size].filter(Boolean).join(" / ") || text(v.name, 200) || text(v.sku, 200);
        if (!key) continue;
        info.options.push({ key, ...(size ? { size } : {}), ...(color ? { color } : {}), available: offer.available, ...(offer.price ? { price: offer.price } : {}) });
        if (info.images.length === 0) info.images = images(v.image, pageUrl);
      }
      const all = readOffers(variants.map((v) => v.offers).flatMap((o) => list(o)));
      info.price_seen = all.price; info.currency_seen = all.currency; info.availability_seen = all.available; varies = all.varies;
      if (info.price_seen === undefined && !varies) {
        const own = readOffers(product.offers);
        info.price_seen = own.price; info.currency_seen = own.currency ?? info.currency_seen;
      }
    } else {
      const offer = readOffers(product.offers);
      info.price_seen = offer.price; info.currency_seen = offer.currency; info.availability_seen = offer.available; varies = offer.varies;
      const size = text(product.size, 60);
      const color = text(product.color, 60);
      if (size) info.sizes = [size];
      if (color) info.colors = [color];
    }
    info.sizes = info.options.length ? unique(info.options.map((o) => o.size)) : info.sizes;
    info.colors = info.options.length ? unique(info.options.map((o) => o.color)) : info.colors;
  }

  // Open Graph fills only what the product block left empty
  info.name ??= text(meta["og:title"], 300);
  info.description ??= text(meta["og:description"], 4000);
  if (info.images.length === 0) info.images = images(meta["og:image"], pageUrl);
  if (info.price_seen === undefined && !varies) {
    info.price_seen = priceOf(meta["product:price:amount"]);
    if (info.price_seen !== undefined) info.currency_seen = text(meta["product:price:currency"], 3)?.toUpperCase();
  }
  if (info.availability_seen === null && meta["product:availability"]) {
    info.availability_seen = availabilityOf(meta["product:availability"]);
  }
  if (info.price_seen === undefined) delete info.currency_seen;
  else if (!/^[A-Z]{3}$/.test(info.currency_seen ?? "")) { delete info.price_seen; delete info.currency_seen; }

  if (!info.name) return { ok: false, error: "no_product_data" };
  if (info.price_seen === undefined) info.missing.push(varies ? "price_varies_by_option" : "price");
  if (info.availability_seen === null) info.missing.push("availability");
  if (info.sizes.length === 0) info.missing.push("sizes");
  if (info.colors.length === 0) info.missing.push("colors");
  if (info.options.length === 0) info.missing.push("option_availability");
  if (info.images.length === 0) info.missing.push("images");
  if (!info.description) info.missing.push("description");
  return { ok: true, info };
};
