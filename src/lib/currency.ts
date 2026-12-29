/**
 * Product currency helpers.
 *
 * Prices are stored exactly as the seller entered them — there is NO conversion
 * between currencies anywhere in the app. Each product carries its own currency
 * and every price display uses that currency's symbol.
 */

export type ProductCurrency = "SYP" | "USD";

export const DEFAULT_CURRENCY: ProductCurrency = "SYP";

export const CURRENCY_OPTIONS: { value: ProductCurrency; symbol: string; label: string }[] = [
  { value: "SYP", symbol: "ل.س", label: "الليرة السورية (ل.س)" },
  { value: "USD", symbol: "$", label: "الدولار الأمريكي ($)" },
];

export const MISSING_CURRENCY_LABEL = "العملة غير متاحة";

/**
 * Currency choices offered in the seller product forms: the Syrian pound only
 * (owner's decision, 29 Dec), on the add and the edit form alike.
 *
 * A product already saved in another currency is not converted: its stored
 * currency stays until the seller picks the pound and enters the new price.
 */
export const productCurrencyOptions = (): { value: ProductCurrency; symbol: string; label: string }[] =>
  CURRENCY_OPTIONS.filter((c) => c.value === "SYP");

/** True when a seller's saved price uses a currency the seller form no longer offers. */
export const needsSellerCurrencyChoice = (saved?: string | null): boolean =>
  isKnownCurrency(saved) && normalizeCurrency(saved) !== "SYP";

/** Symbol for a saved currency code; a missing currency is never shown as SYP. */
export const currencySymbol = (currency?: string | null): string =>
  !isKnownCurrency(currency) ? MISSING_CURRENCY_LABEL : normalizeCurrency(currency) === "USD" ? "$" : "ل.س";

/** True only for a saved, supported currency code — never guessed. */
export const isKnownCurrency = (currency?: string | null): currency is ProductCurrency =>
  ["USD", "SYP"].includes(String(currency ?? "").trim().toUpperCase());

/** Default for legacy coupons without a saved currency. */
export const COUPON_CURRENCY: ProductCurrency = "SYP";

/** Any stored value -> a supported currency code (defaults to the Syrian pound). */
export const normalizeCurrency = (value?: string | null): ProductCurrency =>
  String(value ?? "").trim().toUpperCase() === "USD" ? "USD" : "SYP";

/** Arabic name of a currency, for labelling per-currency totals. */
export const currencyName = (currency?: string | null): string =>
  !isKnownCurrency(currency) ? MISSING_CURRENCY_LABEL : normalizeCurrency(currency) === "USD" ? "الدولار الأمريكي" : "الليرة السورية";

export interface CurrencyLine {
  /** Saved currency; lines without a known currency are excluded from totals. */
  currency: ProductCurrency | string | null | undefined;
  /** Line price before any discount. */
  lineSubtotal: number;
  /** Quantity-discount savings on this line. */
  savings?: number;
  /** Shipping for this line, in the same currency. */
  shipping?: number;
}

export interface CurrencyTotals {
  currency: ProductCurrency;
  subtotal: number;
  savings: number;
  shipping: number;
  couponDiscount: number;
  tax: number;
  total: number;
}

/**
 * Totals per currency. Amounts in different currencies are NEVER added together
 * and never converted: each currency gets its own independent breakdown.
 */
export const totalsByCurrency = (
  lines: CurrencyLine[],
  options?: { couponDiscount?: number; couponCurrency?: ProductCurrency; taxRate?: number },
): CurrencyTotals[] => {
  const taxRate = options?.taxRate ?? 0;
  const couponCurrency = options?.couponCurrency ?? COUPON_CURRENCY;
  const couponDiscount = Number(options?.couponDiscount || 0);
  const map = new Map<ProductCurrency, CurrencyTotals>();

  for (const line of lines) {
    if (!isKnownCurrency(line.currency)) continue;
    const currency = normalizeCurrency(line.currency);
    const entry =
      map.get(currency) ??
      {
        currency,
        subtotal: 0,
        savings: 0,
        shipping: 0,
        couponDiscount: 0,
        tax: 0,
        total: 0,
      };
    entry.subtotal += Number(line.lineSubtotal || 0);
    entry.savings += Number(line.savings || 0);
    entry.shipping += Number(line.shipping || 0);
    map.set(currency, entry);
  }

  const result: CurrencyTotals[] = [];
  // Stable order: SYP first, then USD.
  for (const { value } of CURRENCY_OPTIONS) {
    const entry = map.get(value);
    if (!entry) continue;
    entry.couponDiscount =
      entry.currency === couponCurrency ? Math.min(couponDiscount, Math.max(0, entry.subtotal - entry.savings)) : 0;
    const taxable = Math.max(0, entry.subtotal - entry.savings - entry.couponDiscount);
    entry.tax = taxable * taxRate;
    entry.total = taxable + entry.shipping + entry.tax;
    result.push(entry);
  }
  return result;
};

/**
 * Single formatter for every price in the app: "$22.00" for USD, "22 ل.س" for
 * Syrian pounds. A missing/unknown currency is never assumed — the bare number is shown.
 */
export const formatPrice = (
  amount: number | string | null | undefined,
  currency?: string | null,
  options?: { maximumFractionDigits?: number },
): string => {
  const n = Number(amount ?? 0);
  const value = Number.isFinite(n) ? n : 0;
  if (!isKnownCurrency(currency)) {
    return `${value.toLocaleString("en-US", { maximumFractionDigits: options?.maximumFractionDigits ?? 2 })} (${MISSING_CURRENCY_LABEL})`;
  }
  if (normalizeCurrency(currency) === "USD") {
    const sign = value < 0 ? "-" : "";
    return `${sign}$${Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `${value.toLocaleString("en-US", { maximumFractionDigits: options?.maximumFractionDigits ?? 2 })} ل.س`;
};

/** Sum amounts per currency (never converting) and format as "$58.5 · 1,000 ل.س". */
export const formatAmountsByCurrency = (
  rows: { amount: number | string | null | undefined; currency?: string | null }[],
  options?: { maximumFractionDigits?: number; divideBy?: (currency: ProductCurrency) => number },
): string => {
  const sums = new Map<ProductCurrency, number>();
  let unknownAmount = 0;
  let hasUnknownCurrency = false;
  for (const r of rows) {
    if (!["USD", "SYP"].includes(String(r.currency ?? "").trim().toUpperCase())) {
      unknownAmount += Number(r.amount || 0);
      hasUnknownCurrency = true;
      continue;
    }
    const c = normalizeCurrency(r.currency);
    sums.set(c, (sums.get(c) ?? 0) + Number(r.amount || 0));
  }
  if (sums.size === 0 && !hasUnknownCurrency) return "0";
  const parts = CURRENCY_OPTIONS.filter(({ value }) => sums.has(value))
    .map(({ value }) => {
      const d = options?.divideBy?.(value) ?? 1;
      return formatPrice(d ? (sums.get(value) ?? 0) / d : 0, value, options);
    });
  if (hasUnknownCurrency) parts.push(formatPrice(unknownAmount, null, options));
  return parts.join(" · ");
};

/** Per-currency revenue buckets returned by revenue_totals_by_currency. */
export type RevenueSplit = Partial<Record<ProductCurrency, Record<string, number>>>;

/** "1٬200 ل.س · $59" — each currency shown separately, never summed together. */
export const formatSplitTotals = (totals: RevenueSplit | null | undefined, key = "total"): string => {
  const parts: string[] = [];
  const syp = Number(totals?.SYP?.[key] || 0);
  const usd = Number(totals?.USD?.[key] || 0);
  if (syp) parts.push(formatPrice(syp, "SYP"));
  if (usd) parts.push(formatPrice(usd, "USD"));
  return parts.length ? parts.join(" · ") : "0";
};

/** Group plain amounts by currency for client-side totals. */
export const sumByCurrency = (rows: { amount: number; currency?: string | null }[]): RevenueSplit => {
  const out: RevenueSplit = {};
  for (const r of rows) {
    // Rows without a saved currency are never counted as Syrian pounds.
    if (!isKnownCurrency(r.currency)) continue;
    const c = normalizeCurrency(r.currency);
    out[c] = { total: (out[c]?.total || 0) + Number(r.amount || 0), count: (out[c]?.count || 0) + 1 };
  }
  for (const c of Object.keys(out) as ProductCurrency[]) {
    const bucket = out[c];
    if (bucket) bucket.avg = bucket.total / (bucket.count || 1);
  }
  return out;
};

/** Never guess a currency for legacy report payloads that omit it. */
export const formatKnownPrice = (amount: number | string | null | undefined, currency?: string | null): string =>
  formatPrice(amount, currency);
