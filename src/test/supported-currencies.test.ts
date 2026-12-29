import { describe, it, expect } from "vitest";
import { isKnownCurrency, CURRENCY_OPTIONS, formatPrice, MISSING_CURRENCY_LABEL, needsSellerCurrencyChoice, productCurrencyOptions } from "@/lib/currency";

describe("only USD and SYP are supported", () => {
  it("currency selector options are exactly SYP and USD", () => {
    expect(CURRENCY_OPTIONS.map((o) => o.value)).toEqual(["SYP", "USD"]);
  });
  it("accepts USD and SYP", () => {
    expect(isKnownCurrency("USD")).toBe(true);
    expect(isKnownCurrency("SYP")).toBe(true);
  });
  it.each(["EUR", "TRY", "GBP", "", null])("rejects %s", (c) => {
    expect(isKnownCurrency(c as string | null)).toBe(false);
  });
  it("never relabels an unsupported currency as SYP or USD", () => {
    expect(formatPrice(10, "EUR")).toBe(`10 (${MISSING_CURRENCY_LABEL})`);
  });
});

describe("seller product forms offer the Syrian pound only", () => {
  it("offers just SYP on the add and the edit form", () => {
    expect(productCurrencyOptions().map((o) => o.value)).toEqual(["SYP"]);
  });
  it("flags a saved non-SYP price so the seller is asked to choose the pound", () => {
    expect(needsSellerCurrencyChoice("USD")).toBe(true);
    expect(needsSellerCurrencyChoice("SYP")).toBe(false);
    expect(needsSellerCurrencyChoice("")).toBe(false);
    expect(needsSellerCurrencyChoice(null)).toBe(false);
  });
});
