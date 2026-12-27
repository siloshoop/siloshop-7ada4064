import { useQuery } from "@tanstack/react-query";
import { readSubcategoryCatalog } from "@/lib/subcategoryCatalog";

export interface Subcategory {
  id: string;
  category_id: string;
  name_ar: string;
  icon: string | null;
}

export const useSubcategories = (enabled = true) => {
  return useQuery({
    queryKey: ["public-navigation", "subcategories"],
    enabled,
    queryFn: async () => {
      const { data, error } = await readSubcategoryCatalog({
        columns: "id, category_id, name_ar, icon",
      });
      if (error) throw error;
      return data as Subcategory[];
    },
    staleTime: 5 * 60_000,
  });
};
