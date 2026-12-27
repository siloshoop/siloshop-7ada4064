import { describe, it, expect, vi, beforeEach } from "vitest";
import { readSubcategoryCatalog } from "@/lib/subcategoryCatalog";
import { descendantSubcategoryIds, flattenSubcategoryTree } from "@/lib/categoryTree";

const state = vi.hoisted(() => ({ rows: [] as any[], cap: 500, failAt: -1, ranges: [] as number[][], filters: [] as any[], orders: [] as string[] }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: vi.fn(() => {
  const q: any = {
    select: () => q,
    order: (column: string) => { state.orders.push(column); return q; },
    eq: (column: string, value: unknown) => { state.filters.push([column, value]); return q; },
    range: async (from: number, to: number) => {
      state.ranges.push([from, to]);
      if (from >= state.failAt && state.failAt >= 0) return { data: null, error: new Error("read failed") };
      return { data: state.rows.slice(from, Math.min(from + state.cap, to + 1)), error: null };
    },
  }; return q;
}) } }));

beforeEach(() => {
  state.rows = []; state.cap = 500; state.failAt = -1;
  state.ranges = []; state.filters = []; state.orders = [];
});
describe("complete subcategory catalog", () => {
  it("loads every entry beyond the 1,000-row response limit", async () => {
    state.rows = Array.from({ length: 1333 }, (_, n) => ({ id: String(n) }));
    const result = await readSubcategoryCatalog();
    expect(result.data).toEqual(state.rows);
    expect(state.ranges).toEqual([[0,499],[500,999],[1000,1499],[1333,1832]]);
    expect(state.orders).toEqual(["sort_order","id","sort_order","id","sort_order","id","sort_order","id"]);
    expect(state.filters.every(([key, value]) => key === "is_active" && value === true)).toBe(true);
  });
  it("continues to an empty page when the service returns fewer rows than requested", async () => {
    state.cap = 137; state.rows = Array.from({ length: 600 }, (_, n) => ({ id: String(n) }));
    expect((await readSubcategoryCatalog()).data).toHaveLength(600);
    expect(state.ranges.map(([from]) => from)).toEqual([0,137,274,411,548,600]);
  });
  it("preserves the existing owner and category-specific read scopes", async () => {
    await readSubcategoryCatalog({ activeOnly: false, categoryId: "cat", orderBy: "name_ar" });
    expect(state.filters).toEqual([["category_id", "cat"]]);
    expect(state.orders).toEqual(["name_ar", "id"]);
  });
  it("does not give callers a silently incomplete tree when a later page fails", async () => {
    state.rows = Array.from({ length: 800 }, (_, n) => ({ id: String(n) })); state.failAt = 500;
    const result = await readSubcategoryCatalog();
    expect(result.data).toBeNull(); expect(result.error).toBeInstanceOf(Error);
  });
  it("keeps full paths and descendant filtering beyond three hierarchy levels", () => {
    const nodes = Array.from({ length: 8 }, (_, n) => ({ id: String(n), name_ar: `نوع ${n}`, parent_subcategory_id: n ? String(n - 1) : null }));
    const flat = flattenSubcategoryTree(nodes);
    expect(flat.at(-1)?.depth).toBe(7);
    expect(flat.at(-1)?.label).toBe(nodes.map(n => n.name_ar).join(" › "));
    expect(descendantSubcategoryIds(nodes, ["0"])).toEqual(nodes.map(n => n.id));
  });
});
