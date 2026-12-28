import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { descendantSubcategoryIds, flattenSubcategoryTree } from "@/lib/categoryTree";

interface AddedSubcategory {
  id: string; category_id: string; parent_subcategory_id: string | null;
  name_ar: string; category: string; path: string; depth: number;
}
const added: AddedSubcategory[] = JSON.parse(readFileSync(".lovable/reviews/category-expansion/additions.json", "utf8"));
const oldParents = new Map<string, { category: string; path: string }>();
let category = "";
for (const line of readFileSync(".lovable/reviews/category-expansion/existing-roots.txt", "utf8").split("\n").filter(Boolean)) {
  if (line.startsWith("@")) category = line.slice(1);
  else { const [path, id] = line.split("="); oldParents.set(id, { category, path }); }
}
const byId = new Map(added.map(s => [s.id, s]));

describe("additive retail category expansion", () => {
  it("adds only new IDs, without duplicate labels within a main category", () => {
    expect(added).toHaveLength(887);
    expect(byId.size).toBe(887);
    expect(added.some(s => oldParents.has(s.id))).toBe(false);
    const normalize = (name: string) => name.replace(/[\u064b-\u0652\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").trim();
    expect(new Set(added.map(s => `${s.category_id}:${normalize(s.name_ar)}`)).size).toBe(887);
  });
  it("every child references the correct existing or added parent in its own category", () => {
    for (const sub of added) {
      if (!sub.parent_subcategory_id) { expect(sub.depth).toBe(0); continue; }
      const parent = byId.get(sub.parent_subcategory_id) ?? oldParents.get(sub.parent_subcategory_id);
      expect(parent, sub.path).toBeDefined();
      expect(parent?.category, sub.path).toBe(sub.category);
      expect(sub.path).toBe(`${parent?.path}/${sub.name_ar}`);
    }
  });
  it("reuses the existing women's sets parent and keeps specialized electronics nested correctly", () => {
    const sets = added.find(s => s.category === "Women Clothing" && s.name_ar === "أطقم قطعتين");
    expect(sets?.parent_subcategory_id).toBe("617a0e78-b1d7-40f6-ac02-0a5d6107cc27");
    const processors = added.find(s => s.category === "Electronics" && s.name_ar === "معالجات");
    expect(processors?.category_id).toBe("44540d1a-69f9-41b6-92b9-e4a0b7cbbd8e");
    const parts = byId.get(processors!.parent_subcategory_id!);
    expect(parts?.name_ar).toBe("قطع كمبيوتر");
    expect(parts?.parent_subcategory_id).toBe("b887bf37-f1ab-4238-b1ea-6a511ca7f04f");
    const computer = { id: "b887bf37-f1ab-4238-b1ea-6a511ca7f04f", name_ar: "كمبيوترات وتابلت", parent_subcategory_id: null };
    const tree = [computer, ...added.filter(s => s.category === "Electronics")];
    expect(flattenSubcategoryTree(tree).find(s => s.id === processors!.id)?.label)
      .toBe("كمبيوترات وتابلت › قطع كمبيوتر › معالجات");
    expect(descendantSubcategoryIds(tree, [computer.id])).toContain(processors!.id);
  });
});
