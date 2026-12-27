import { supabase } from "@/integrations/supabase/client";

interface CatalogOptions {
  columns?: string;
  activeOnly?: boolean;
  categoryId?: string;
  orderBy?: "sort_order" | "name_ar";
}

/** Read the complete caller-visible tree, even when the API caps a page below 500 rows. */
export async function readSubcategoryCatalog({
  columns = "*", activeOnly = true, categoryId, orderBy = "sort_order",
}: CatalogOptions = {}): Promise<{ data: any[] | null; error: unknown }> {
  const rows: any[] = [];
  let offset = 0;
  for (;;) {
    let query = supabase.from("subcategories").select(columns)
      .order(orderBy).order("id");
    if (activeOnly) query = query.eq("is_active", true);
    if (categoryId) query = query.eq("category_id", categoryId);
    const { data, error } = await query.range(offset, offset + 499);
    if (error) return { data: null, error };
    if (!data?.length) return { data: rows, error: null };
    rows.push(...data);
    offset += data.length;
  }
}
