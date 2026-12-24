import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { Loader2 } from "lucide-react";
import { MISSING_LABELS, SOURCE_LABELS, SupplierInfo, money, splitList, supplierErrorMessage, when } from "@/lib/supplierMonitor";
import { useSuppliers } from "./SupplierSuppliersTab";

export interface SupplierLinkData {
  id: string; supplier_id: string; supplier_url: string; label: string | null; default_currency: string; page_read_enabled: boolean;
  supplier_info: SupplierInfo | null; supplier_info_source: string | null; supplier_info_at: string | null;
  last_check_source: string | null; price_confirmed_at: string | null; last_read_at: string | null; last_read_result: string | null;
}
interface ReadResult { ok: boolean; error?: string; info_saved?: boolean; check_recorded?: boolean; reason?: string; price_confirmed?: boolean; applied?: boolean }

/** Calls the background function that reads supplier pages; returns its answer or throws its error. */
export const callSupplierWorker = async <T,>(body: Record<string, unknown>): Promise<T> => {
  const { data, error } = await supabase.functions.invoke("supplier-monitor-worker", { body });
  if (error) throw error;
  return data as T;
};

/** What was read (or typed) about the supplier's product. Shown as the supplier's data, never as SiloShop's. */
export const SupplierInfoView = ({ info, source, at, expectedCurrency }: { info: SupplierInfo; source: string | null; at?: string | null; expectedCurrency?: string }) => (
  <div className="space-y-2 rounded-lg border bg-muted/30 p-3 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <Badge variant={source === "page_read" ? "default" : "secondary"}>{SOURCE_LABELS[source ?? ""] ?? "بيانات المورد"}</Badge>
      {at && <span className="text-xs text-muted-foreground">{when(at)}</span>}
    </div>
    {info.name && <p className="font-semibold" dir="auto">{info.name}</p>}
    {(info.brand || info.sku) && <p className="text-xs text-muted-foreground" dir="auto">{[info.brand, info.sku].filter(Boolean).join(" — ")}</p>}
    {info.images && info.images.length > 0 && (
      <div className="flex flex-wrap gap-2">
        {info.images.slice(0, 6).map((src) => (
          <a key={src} href={src} target="_blank" rel="noopener noreferrer">
            <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-16 w-12 rounded border object-cover" />
          </a>
        ))}
      </div>
    )}
    {info.description && <p className="line-clamp-3 text-xs text-muted-foreground" dir="auto">{info.description}</p>}
    {source === "page_read" && (
      <div className="grid gap-1 sm:grid-cols-2">
        <span>
          السعر المعروض في الصفحة: <span dir="ltr">{money(info.price_seen, info.currency_seen)}</span>
          {info.price_seen != null && expectedCurrency && info.currency_seen !== expectedCurrency && (
            <span className="text-destructive"> — ليس بعملة المورد ({expectedCurrency})، لم يُعتمد كسعر</span>
          )}
        </span>
        <span>التوفر في الصفحة: {info.availability_seen == null ? "غير منشور" : info.availability_seen ? "متوفر" : "غير متوفر"}</span>
      </div>
    )}
    {info.sizes && info.sizes.length > 0 && <p dir="auto">المقاسات: {info.sizes.join("، ")}</p>}
    {info.colors && info.colors.length > 0 && <p dir="auto">الألوان: {info.colors.join("، ")}</p>}
    {info.options && info.options.length > 0 && (
      <div className="flex flex-wrap gap-1">
        {info.options.slice(0, 40).map((o) => (
          <Badge key={o.key} variant={o.available === false ? "destructive" : "outline"} dir="auto">
            {o.key}{o.available === false ? " (غير متوفر)" : o.available == null ? " (غير معروف)" : ""}
          </Badge>
        ))}
      </div>
    )}
    {source === "page_read" && info.missing && info.missing.length > 0 && (
      <p className="text-xs text-muted-foreground">لم تنشرها الصفحة بصيغة قابلة للقراءة (تُدخل يدوياً): {info.missing.map((m) => MISSING_LABELS[m] ?? m).join("، ")}</p>
    )}
  </div>
);

const SupplierLinkExtras = ({ link, onChanged }: { link: SupplierLinkData; onChanged: () => void }) => {
  const { toast } = useToast();
  const suppliers = useSuppliers();
  const fail = (title: string) => (e: unknown) => toast({ title, description: supplierErrorMessage(e), variant: "destructive" });
  const [panel, setPanel] = useState<"none" | "edit" | "info">("none");
  const [edit, setEdit] = useState({ url: "", supplierId: "", label: "" });
  const [info, setInfo] = useState({ name: "", description: "", images: "", sizes: "", colors: "" });

  const read = useMutation({
    mutationFn: () => callSupplierWorker<ReadResult>({ action: "read_link", link_id: link.id }),
    onSuccess: (r) => {
      if (!r.ok) toast({ title: "لم تُقرأ صفحة المورد", description: `${supplierErrorMessage(r.error ?? "")} لم يتغير شيء.`, variant: "destructive" });
      else if (!r.check_recorded) toast({ title: "قُرئت بيانات الصفحة وحُفظت", description: `لم يُسجَّل فحص: ${supplierErrorMessage(r.reason ?? "")} أدخل نتيجة الفحص يدوياً.` });
      else toast({
        title: "قُرئت الصفحة وسُجّل الفحص",
        description: `${r.price_confirmed ? "السعر مؤكَّد من الصفحة." : "السعر لم يتأكد من الصفحة وبقي على آخر قيمة مؤكَّدة."} ${r.applied ? "" : "وضع آمن: لم يُعدَّل المنتج."}`,
      });
      onChanged();
    },
    onError: fail("تعذّرت قراءة صفحة المورد"),
  });
  const saveEdit = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("supplier_monitor_update_link", {
        _link_id: link.id, _supplier_id: edit.supplierId, _url: edit.url.trim(), _feed_url: null, _label: edit.label,
      });
      if (error) throw error;
      return data as unknown as { replaced: boolean };
    },
    onSuccess: (r) => {
      toast({ title: r.replaced ? "تم استبدال الرابط" : "تم حفظ الرابط", description: r.replaced ? "الرابط الجديد يبدأ بلا بيانات مؤكَّدة. منتج SiloShop لم يتغير." : undefined });
      setPanel("none");
      onChanged();
    },
    onError: fail("تعذّر حفظ الرابط"),
  });
  const saveInfo = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("supplier_monitor_save_link_info", {
        _link_id: link.id,
        _info: { name: info.name, description: info.description, images: splitList(info.images), sizes: splitList(info.sizes), colors: splitList(info.colors) },
      });
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: "حُفظت بيانات المورد كإدخال يدوي" }); setPanel("none"); onChanged(); },
    onError: fail("تعذّر حفظ البيانات"),
  });

  const openEdit = () => { setEdit({ url: link.supplier_url, supplierId: link.supplier_id, label: link.label ?? "" }); setPanel("edit"); };
  const openInfo = () => {
    const i = link.supplier_info ?? {};
    setInfo({ name: i.name ?? "", description: i.description ?? "", images: (i.images ?? []).join("\n"), sizes: (i.sizes ?? []).join("، "), colors: (i.colors ?? []).join("، ") });
    setPanel("info");
  };

  return (
    <div className="space-y-2">
      <div className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
        <span>مصدر آخر فحص: {link.last_check_source ? SOURCE_LABELS[link.last_check_source] ?? link.last_check_source : "—"}</span>
        <span>آخر تأكيد للسعر: {when(link.price_confirmed_at)}</span>
        {link.last_read_at && <span className="sm:col-span-2">آخر قراءة للصفحة: {when(link.last_read_at)}{link.last_read_result && !link.last_read_result.startsWith("ok") ? ` — ${supplierErrorMessage(link.last_read_result)}` : ""}</span>}
      </div>
      {link.supplier_info
        ? <SupplierInfoView info={link.supplier_info} source={link.supplier_info_source} at={link.supplier_info_at} expectedCurrency={link.default_currency} />
        : <p className="text-xs text-muted-foreground">لا توجد بيانات محفوظة عن منتج المورد بعد.</p>}
      <div className="flex flex-wrap gap-2">
        {link.page_read_enabled ? (
          <Button size="sm" variant="secondary" disabled={read.isPending} onClick={() => read.mutate()}>
            {read.isPending && <Loader2 className="ml-1 h-4 w-4 animate-spin" />}قراءة صفحة المورد الآن
          </Button>
        ) : <span className="self-center text-xs text-muted-foreground">قراءة صفحات هذا المورد غير مفعّلة: الإدخال يدوي.</span>}
        <Button size="sm" variant="outline" onClick={openInfo}>إدخال بيانات المورد يدوياً</Button>
        <Button size="sm" variant="outline" onClick={openEdit}>تعديل / استبدال الرابط</Button>
      </div>

      {panel === "edit" && (
        <div className="space-y-3 rounded-lg bg-muted/40 p-3">
          <div><Label>رابط المنتج عند المورد</Label><Input dir="ltr" value={edit.url} onChange={(e) => setEdit((f) => ({ ...f, url: e.target.value }))} /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label>المورد</Label>
              <Select value={edit.supplierId} onValueChange={(v) => setEdit((f) => ({ ...f, supplierId: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{suppliers.data?.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>وصف الرابط (اختياري)</Label><Input value={edit.label} onChange={(e) => setEdit((f) => ({ ...f, label: e.target.value }))} /></div>
          </div>
          <p className="text-xs text-muted-foreground">تغيير العنوان أو المورد يمسح السعر والتوفر والبيانات المؤكَّدة للرابط القديم (تبقى في السجل). منتج SiloShop لا يتغير.</p>
          <div className="flex gap-2">
            <Button size="sm" disabled={saveEdit.isPending || !/^https:\/\//i.test(edit.url.trim()) || !edit.supplierId} onClick={() => saveEdit.mutate()}>
              {saveEdit.isPending && <Loader2 className="ml-1 h-4 w-4 animate-spin" />}حفظ
            </Button>
            <Button size="sm" variant="outline" onClick={() => setPanel("none")}>إلغاء</Button>
          </div>
        </div>
      )}

      {panel === "info" && (
        <div className="space-y-3 rounded-lg bg-muted/40 p-3">
          <p className="text-xs text-muted-foreground">اكتب ما تعرضه صفحة المورد. تُحفظ كـ«إدخال يدوي» للمرجع والمطابقة فقط، ولا تغيّر اسم أو وصف أو صور منتج SiloShop.</p>
          <div><Label>اسم المنتج لدى المورد</Label><Input dir="auto" value={info.name} onChange={(e) => setInfo((f) => ({ ...f, name: e.target.value }))} /></div>
          <div><Label>الوصف لدى المورد</Label><Textarea dir="auto" rows={2} value={info.description} onChange={(e) => setInfo((f) => ({ ...f, description: e.target.value }))} /></div>
          <div><Label>روابط الصور (رابط https في كل سطر)</Label><Textarea dir="ltr" rows={2} value={info.images} onChange={(e) => setInfo((f) => ({ ...f, images: e.target.value }))} /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label>المقاسات (مفصولة بفاصلة)</Label><Input dir="auto" value={info.sizes} onChange={(e) => setInfo((f) => ({ ...f, sizes: e.target.value }))} /></div>
            <div><Label>الألوان (مفصولة بفاصلة)</Label><Input dir="auto" value={info.colors} onChange={(e) => setInfo((f) => ({ ...f, colors: e.target.value }))} /></div>
          </div>
          <div className="flex gap-2">
            <Button size="sm" disabled={saveInfo.isPending} onClick={() => saveInfo.mutate()}>
              {saveInfo.isPending && <Loader2 className="ml-1 h-4 w-4 animate-spin" />}حفظ البيانات
            </Button>
            <Button size="sm" variant="outline" onClick={() => setPanel("none")}>إلغاء</Button>
          </div>
        </div>
      )}
    </div>
  );
};

export default SupplierLinkExtras;
