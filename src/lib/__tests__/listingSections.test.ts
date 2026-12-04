import { describe, expect, it } from "vitest";
import { emptyListingFields, listingColumns } from "@/lib/listingSections";
import { descendantSubcategoryIds, flattenSubcategoryTree } from "@/lib/categoryTree";

describe("listing sections", () => {
  it("existing-style products stay New with no wholesale data", () => {
    expect(listingColumns(emptyListingFields(), 100, 1)).toMatchObject({ listing_section: "new", product_condition: "new", wholesale_unit_price: null, wholesale_tiers: [] });
  });
  it("used products need a used condition", () => {
    expect(() => listingColumns({ ...emptyListingFields(), listing_section: "used", product_condition: "new" }, 100, 1)).toThrow();
    expect(listingColumns({ ...emptyListingFields(), listing_section: "used", product_condition: "good" }, 100, 1).product_condition).toBe("good");
  });
  it("wholesale price cannot exceed the single-piece price", () => {
    expect(() => listingColumns({ ...emptyListingFields(), listing_section: "wholesale", wholesale_unit_price: "120" }, 100, 10)).toThrow();
  });
  it("wholesale quantity prices are saved sorted, at or above the minimum, and not above the wholesale price", () => {
    const base = { ...emptyListingFields(), listing_section: "wholesale" as const, wholesale_unit_price: "80" };
    expect(listingColumns({ ...base, wholesale_tiers: [{ min_quantity: "100", unit_price: "60" }, { min_quantity: "50", unit_price: "70" }] }, 100, 10).wholesale_tiers)
      .toEqual([{ min_quantity: 50, unit_price: 70 }, { min_quantity: 100, unit_price: 60 }]);
    expect(() => listingColumns({ ...base, wholesale_tiers: [{ min_quantity: "5", unit_price: "70" }] }, 100, 10)).toThrow();
    expect(() => listingColumns({ ...base, wholesale_tiers: [{ min_quantity: "50", unit_price: "90" }] }, 100, 10)).toThrow();
  });
});

describe("multi-level categories", () => {
  const subs = [
    { id: "a", name_ar: "أ" }, { id: "b", name_ar: "ب", parent_subcategory_id: "a" }, { id: "c", name_ar: "ج", parent_subcategory_id: "b" },
  ];
  it("shows full paths at every level", () => {
    expect(flattenSubcategoryTree(subs).map((s) => s.label)).toEqual(["أ", "أ › ب", "أ › ب › ج"]);
  });
  it("filtering by a parent includes every deeper level", () => {
    expect(descendantSubcategoryIds(subs, ["a"]).sort()).toEqual(["a", "b", "c"]);
  });
});
