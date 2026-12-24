import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { LayoutGrid, Loader2, Store } from "lucide-react";
import AdminLayout from "@/components/admin/AdminLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/hooks/use-toast";
import { useFeatureFlags } from "@/hooks/useFeatureFlags";
import { LISTING_SECTIONS } from "@/lib/listingSections";
import { SECTION_FLAG, SHOP_BY_CATEGORY_FLAG } from "@/lib/storefrontFeatures";

interface CategoryRow { id: string; name_ar: string; is_active: boolean; homepage_enabled: boolean }

const SECTION_HINT: Record<string, string> = {
  new: "يُظهر مدخل «منتجات جديدة» في المتجر ولدى البائعين.",
  used: "عند الإيقاف يختفي القسم تماماً من المشترين والبائعين: القوائم والبحث والروابط المباشرة.",
  wholesale: "عند الإيقاف يختفي القسم تماماً من المشترين والبائعين: القوائم والبحث والروابط المباشرة.",
};

const StatusBadge = ({ on }: { on: boolean }) => (
  <Badge variant={on ? "default" : "secondary"}>{on ? "مُفعّل" : "متوقف"}</Badge>
);

/**
 * Owner-only switches for storefront sections and homepage category cards.
 * Writes go straight to feature_flags / categories, where RLS allows super_admin only;
 * every write asks for the changed row back so a refused change is never reported as saved.
 */
const StorefrontFeatures = () => {
  const { flags, loading: flagsLoading, reload } = useFeatureFlags();
  const queryClient = useQueryClient();
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [catsLoading, setCatsLoading] = useState(true);
  const [catsError, setCatsError] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);

  const loadCategories = useCallback(async () => {
    const { data, error } = await supabase
      .from("categories")
      .select("id, name_ar, is_active, homepage_enabled")
      .order("sort_order", { ascending: true })
      .order("name_ar", { ascending: true });
    setCatsError(!!error);
    setCategories((data ?? []) as CategoryRow[]);
    setCatsLoading(false);
  }, []);

  useEffect(() => { void loadCategories(); }, [loadCategories]);

  const failed = () => toast({ title: "تعذّر الحفظ", description: "لم يتم تغيير الإعداد. حاول مرة أخرى.", variant: "destructive" });

  const setFlag = async (key: string, enabled: boolean) => {
    setSaving(key);
    const { data, error } = await supabase.from("feature_flags").update({ enabled }).eq("key", key).select("key");
    setSaving(null);
    if (error || !data?.length) return failed();
    toast({ title: enabled ? "تم التفعيل" : "تم الإيقاف" });
    await reload();
  };

  const setCategories_ = async (ids: string[], enabled: boolean, savingKey: string) => {
    if (ids.length === 0) return;
    setSaving(savingKey);
    const { data, error } = await supabase.from("categories").update({ homepage_enabled: enabled }).in("id", ids).select("id");
    setSaving(null);
    if (error || (data?.length ?? 0) !== ids.length) { failed(); void loadCategories(); return; }
    setCategories((prev) => prev.map((c) => (ids.includes(c.id) ? { ...c, homepage_enabled: enabled } : c)));
    void queryClient.invalidateQueries({ queryKey: ["public-navigation", "categories"] });
    toast({ title: enabled ? "تم التفعيل" : "تم الإيقاف" });
  };

  const blockOn = flags[SHOP_BY_CATEGORY_FLAG] === true;
  const onCount = categories.filter((c) => c.homepage_enabled).length;

  return (
    <AdminLayout
      title="إدارة ميزات المتجر"
      description="أظهر أو أخفِ أقسام المتجر وبطاقات الفئات في أي وقت. التغيير يظهر للزوار مباشرة دون إصدار جديد."
    >
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg"><Store className="h-5 w-5 text-primary" /> أقسام المتجر</CardTitle>
            <CardDescription>كل قسم له مفتاح مستقل. «مستعملة» و«بالجملة» يختفيان تماماً عند الإيقاف ويعودان عند التفعيل. لا يُحذف أي منتج أو سجل.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {flagsLoading ? (
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="جارٍ التحميل" />
            ) : (
              LISTING_SECTIONS.map((s) => {
                const key = SECTION_FLAG[s.value];
                const on = flags[key] === true;
                return (
                  <div key={key} className="flex items-start justify-between gap-4 rounded-lg border p-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2"><p className="font-semibold">{s.label}</p><StatusBadge on={on} /></div>
                      <p className="text-xs text-muted-foreground">{SECTION_HINT[s.value]}</p>
                    </div>
                    <Switch checked={on} disabled={saving === key} onCheckedChange={(v) => void setFlag(key, v)} aria-label={s.label} />
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg"><LayoutGrid className="h-5 w-5 text-primary" /> تسوّق حسب الفئة</CardTitle>
            <CardDescription>المفتاح الرئيسي يُظهر أو يخفي قسم الفئات في الصفحة الرئيسية. مفتاح كل فئة يتحكم ببطاقتها هناك وبإمكانية إضافة البائعين لمنتجات فيها. بقية القوائم والمنتجات الحالية لا تتأثر.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {flagsLoading ? (
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="جارٍ التحميل" />
            ) : (
              <div className="flex items-start justify-between gap-4 rounded-lg border border-primary/40 bg-primary/5 p-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2"><p className="font-semibold">قسم «تسوّق حسب الفئة» في الصفحة الرئيسية</p><StatusBadge on={blockOn} /></div>
                  <p className="text-xs text-muted-foreground">عند التفعيل تظهر فيه الفئات المفعّلة أدناه فقط.</p>
                </div>
                <Switch checked={blockOn} disabled={saving === SHOP_BY_CATEGORY_FLAG} onCheckedChange={(v) => void setFlag(SHOP_BY_CATEGORY_FLAG, v)} aria-label="تسوّق حسب الفئة" />
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <p className="text-sm font-semibold">الفئات ({onCount} مفعّلة من {categories.length})</p>
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="sm" disabled={saving === "all" || onCount === categories.length}
                  onClick={() => void setCategories_(categories.filter((c) => !c.homepage_enabled).map((c) => c.id), true, "all")}>تفعيل الكل</Button>
                <Button type="button" variant="outline" size="sm" disabled={saving === "all" || onCount === 0}
                  onClick={() => void setCategories_(categories.filter((c) => c.homepage_enabled).map((c) => c.id), false, "all")}>إيقاف الكل</Button>
              </div>
            </div>

            {catsLoading ? (
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="جارٍ التحميل" />
            ) : catsError ? (
              <p className="text-sm text-destructive">تعذّر تحميل الفئات. <button type="button" className="underline" onClick={() => void loadCategories()}>إعادة المحاولة</button></p>
            ) : categories.length === 0 ? (
              <p className="text-sm text-muted-foreground">لا توجد فئات بعد.</p>
            ) : (
              <ul className="grid gap-2 sm:grid-cols-2">
                {categories.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{c.name_ar}</p>
                      {!c.is_active && <p className="text-xs text-muted-foreground">معطّلة من صفحة الفئات، لن تظهر حتى تُفعَّل هناك.</p>}
                    </div>
                    <Switch checked={c.homepage_enabled} disabled={saving === c.id || saving === "all"}
                      onCheckedChange={(v) => void setCategories_([c.id], v, c.id)} aria-label={c.name_ar} />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </AdminLayout>
  );
};

export default StorefrontFeatures;
