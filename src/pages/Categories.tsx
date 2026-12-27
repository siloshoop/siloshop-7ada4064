import { readSubcategoryCatalog } from "@/lib/subcategoryCatalog";
import { Button } from "@/components/ui/button";
import { listingSection } from "@/lib/listingSections";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Tag } from "lucide-react";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import MobileBottomNav from "@/components/MobileBottomNav";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";

interface Cat { id: string; name_ar: string; image_url: string | null; sort_order: number }
interface Sub {
  id: string;
  category_id: string;
  parent_subcategory_id: string | null;
  name_ar: string;
  image_url: string | null;
  sort_order: number;
}

/** Trendyol-style category browser: main tabs → side groups → leaf grid. */
const Categories = () => {
  const [params, setParams] = useSearchParams();
  const [cats, setCats] = useState<Cat[]>([]);
  const [subs, setSubs] = useState<Sub[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      const [{ data: c }, { data: s }] = await Promise.all([
        supabase.from("categories").select("id,name_ar,image_url,sort_order").eq("is_active", true).is("parent_id", null).order("sort_order"),
        readSubcategoryCatalog({ columns: "id,category_id,parent_subcategory_id,name_ar,image_url,sort_order" }),
      ]);
      setCats((c as Cat[]) || []);
      setSubs((s as Sub[]) || []);
      setLoading(false);
    };
    void load();
    window.addEventListener("activation-changed", load);
    return () => window.removeEventListener("activation-changed", load);
  }, []);

  const section = listingSection(params.get("section"));
  const activeCat = params.get("c") || cats[0]?.id;
  const groups = useMemo(
    () => subs.filter((s) => s.category_id === activeCat && !s.parent_subcategory_id),
    [subs, activeCat],
  );
  const requestedGroup = params.get("g");
  const activeGroup = requestedGroup && subs.some((g) => g.id === requestedGroup) ? requestedGroup : groups[0]?.id;
  const leaves = subs.filter((s) => s.parent_subcategory_id === activeGroup);

  const pick = (c: string, g?: string) => {
    const next = new URLSearchParams(params);
    next.set("c", c);
    if (g) next.set("g", g); else next.delete("g");
    setParams(next, { replace: true });
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main className="flex-1 pb-20 md:pb-8">
        <h1 className="sr-only">تصفّح الفئات</h1>

        {/* Main category tabs */}
        <div className="sticky top-0 z-20 border-b bg-background">
          <div className="flex gap-2 overflow-x-auto px-3 py-3 scrollbar-hide">
            {cats.map((c) => (
              <button
                key={c.id}
                onClick={() => pick(c.id)}
                className={cn(
                  "shrink-0 rounded-full border px-4 py-1.5 text-sm font-medium transition-colors",
                  c.id === activeCat ? "border-transparent bg-gradient-primary text-primary-foreground shadow-elegant" : "border-border/60 bg-card hover:border-primary/50 hover:text-primary",
                )}
              >
                {c.name_ar}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="p-8 text-center text-sm text-muted-foreground">جاري التحميل…</div>
        ) : (
          <div className="container flex gap-3 px-2 pt-3 md:px-4">
            {/* Side group list */}
            <nav aria-label="الأقسام" className="w-28 shrink-0 space-y-1.5 sm:w-40 md:w-56">
              {groups.map((g) => (
                <button
                  key={g.id}
                  onClick={() => { if (activeCat) pick(activeCat, g.id); }}
                  className={cn(
                    "relative block w-full overflow-hidden rounded-xl px-2.5 py-3 text-start text-xs font-semibold leading-snug transition-colors sm:text-sm",
                    g.id === activeGroup
                      ? "bg-primary/10 text-primary shadow-card before:absolute before:inset-y-0 before:start-0 before:w-1 before:bg-gradient-primary"
                      : "bg-muted text-foreground hover:bg-primary/5 hover:text-primary",
                  )}
                >
                  {g.name_ar}
                </button>
              ))}
            </nav>

            {/* Leaf grid */}
            <section className="min-w-0 flex-1">
              {!activeGroup && activeCat && <Link to={`/category/${activeCat}?section=${section}`} className="mb-3 block text-sm font-semibold text-primary hover:underline">عرض كل منتجات {cats.find((c) => c.id === activeCat)?.name_ar} ←</Link>}
              {activeGroup && subs.find(s => s.id === activeGroup)?.parent_subcategory_id && <Button variant="ghost" size="sm" onClick={() => { const parent = subs.find(s => s.id === activeGroup)?.parent_subcategory_id; if (activeCat && parent) pick(activeCat, parent); }}>العودة إلى التصنيف الأعلى</Button>}
              {activeGroup && (
                <Link
                  to={`/subcategory/${activeCat}/${activeGroup}?section=${section}`}
                  className="mb-3 block text-sm font-semibold text-primary hover:underline"
                >
                  عرض كل منتجات {subs.find((g) => g.id === activeGroup)?.name_ar} ←
                </Link>
              )}
              <div className="grid grid-cols-3 gap-x-2 gap-y-4 sm:grid-cols-4 lg:grid-cols-6">
                {leaves.map((l) => (
                  <Button variant="ghost" key={l.id} asChild className="h-auto p-0">
                  <Link to={subs.some(s => s.parent_subcategory_id === l.id) ? `/categories?c=${activeCat}&g=${l.id}&section=${section}` : `/subcategory/${activeCat}/${l.id}?section=${section}`} className="group flex flex-col items-center text-center whitespace-normal">
                    <div className="gradient-edge-hover relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-2xl border border-border/60 bg-card shadow-card transition-shadow duration-300 group-hover:shadow-elegant motion-reduce:transition-none">
                      {l.image_url ? (
                        <img src={l.image_url} alt={l.name_ar} loading="lazy" className="h-full w-full object-contain p-2" />
                      ) : (
                        <Tag className="h-8 w-8 text-muted-foreground" aria-hidden />
                      )}
                    </div>
                    <span className="mt-1.5 line-clamp-2 text-xs leading-tight">{l.name_ar}</span>
                  </Link>
                  </Button>
                ))}
              </div>
              {leaves.length === 0 && activeGroup && (
                <p className="text-sm text-muted-foreground">لا توجد أقسام فرعية هنا بعد — افتح «عرض كل المنتجات».</p>
              )}
            </section>
          </div>
        )}
      </main>
      <Footer />
      <MobileBottomNav />
    </div>
  );
};

export default Categories;
