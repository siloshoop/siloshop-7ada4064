import { describe, expect, it } from "vitest";
import { enabledSections, homepageCategories, sectionVisible, sellerCategoryOptions, sellerSectionOptions, visibleSection } from "@/lib/storefrontFeatures";

const cats = [
  { id: "a", is_active: true, homepage_enabled: true },
  { id: "b", is_active: true, homepage_enabled: false },
  { id: "c", is_active: false, homepage_enabled: true },
];

describe("storefront feature switches", () => {
  it("hides New, Used and Wholesale entry points while their switches are off", () => {
    expect(enabledSections({})).toEqual([]);
    expect(enabledSections({ listing_new: false, listing_used: false, listing_wholesale: false })).toEqual([]);
  });

  it("shows only the sections the owner switched on", () => {
    expect(enabledSections({ listing_used: true, listing_wholesale: false })).toEqual(["used"]);
  });

  it("hides every homepage category card while Shop by Category is off", () => {
    expect(homepageCategories({ shop_by_category: false }, cats)).toEqual([]);
  });

  it("shows only switched-on categories once Shop by Category is on", () => {
    expect(homepageCategories({ shop_by_category: true }, cats).map((c) => c.id)).toEqual(["a", "c"]);
  });

  it("offers sellers no section or category while everything is off", () => {
    expect(sellerSectionOptions({})).toEqual([]);
    expect(sellerCategoryOptions(cats.map((c) => ({ ...c, homepage_enabled: false })))).toEqual([]);
  });

  it("offers sellers only enabled sections and enabled, active categories", () => {
    expect(sellerSectionOptions({ listing_wholesale: true })).toEqual(["wholesale"]);
    expect(sellerCategoryOptions(cats).map((c) => c.id)).toEqual(["a"]);
  });

  it("hides Used and Wholesale completely while off, including direct links", () => {
    const defaults = { listing_new: true, listing_used: false, listing_wholesale: false, shop_by_category: true };
    expect(enabledSections(defaults)).toEqual(["new"]);
    expect(sectionVisible(defaults, "used")).toBe(false);
    expect(sectionVisible(defaults, "wholesale")).toBe(false);
    expect(visibleSection(defaults, "used")).toBe("new");
    expect(visibleSection(defaults, "wholesale")).toBe("new");
    expect(sellerSectionOptions(defaults)).toEqual(["new"]);
  });

  it("shows Used or Wholesale again as soon as the owner switches it on", () => {
    const flags = { listing_new: true, listing_used: true, listing_wholesale: false };
    expect(visibleSection(flags, "used")).toBe("used");
    expect(visibleSection(flags, "wholesale")).toBe("new");
    expect(enabledSections(flags)).toEqual(["new", "used"]);
  });

  it("keeps an existing product's saved section and category selectable", () => {
    expect(sellerSectionOptions({}, "new")).toEqual(["new"]);
    expect(sellerCategoryOptions(cats, "b").map((c) => c.id)).toEqual(["a", "b"]);
  });
});
