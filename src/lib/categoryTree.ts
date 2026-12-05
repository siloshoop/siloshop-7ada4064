export interface SubLike {
  id: string;
  name_ar: string;
  parent_subcategory_id?: string | null;
  sort_order?: number | null;
}

/** Recursive traversal with full paths and cycle protection for all saved levels. */
export function flattenSubcategoryTree<T extends SubLike>(subs: T[]): Array<T & { label: string; depth: number }> {
  const by = (a: T,b: T) => (a.sort_order ?? 0)-(b.sort_order ?? 0);
  const ids = new Set(subs.map(s=>s.id));
  const visited = new Set<string>();
  const out: Array<T & { label: string; depth: number }> = [];
  const visit = (s: T, path: string[], depth: number) => {
    if (visited.has(s.id)) return;
    visited.add(s.id);
    const next=[...path,s.name_ar];
    out.push({...s,label:next.join(' › '),depth});
    subs.filter(c=>c.parent_subcategory_id===s.id).sort(by).forEach(c=>visit(c,next,depth+1));
  };
  subs.filter(s=>!s.parent_subcategory_id||!ids.has(s.parent_subcategory_id)).sort(by).forEach(s=>visit(s,[],0));
  [...subs].sort(by).forEach(s=>visit(s,[],0));
  return out;
}
export function descendantSubcategoryIds<T extends SubLike>(subs: T[], roots: string[]): string[] {
  const ids=new Set(roots);
  let grew=true;
  while(grew) { grew=false; for(const s of subs) if(s.parent_subcategory_id&&ids.has(s.parent_subcategory_id)&&!ids.has(s.id)) { ids.add(s.id); grew=true; } }
  return [...ids];
}
