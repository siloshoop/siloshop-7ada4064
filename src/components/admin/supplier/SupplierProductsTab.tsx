import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Plus } from "lucide-react";
import { SOURCE_LABELS, SupplierCalculation, SupplierInfo, detectSupplier, money, publicationLabel, supplierErrorMessage, when } from "@/lib/supplierMonitor";
import { SupplierInfoView, callSupplierWorker } from "./SupplierLinkExtras";
import { useSuppliers } from "./SupplierSuppliersTab";
import SupplierProductDialog from "./SupplierProductDialog";

interface Row {
  id: string; product_id: string; product_name: string; supplier_name: string; supplier_url: string; label: string | null; automatic: boolean;
  monitoring_status: string; supplier_price: number | null; supplier_currency: string | null; supplier_available: boolean | null;
  selling_price: number; selling_currency: string; platform_free_shipping: boolean; customer_shipping_mode: string | null;
  publication: Parameters<typeof publicationLabel>[0]; price_mode: string | null; margin_mode: string | null; margin_percent: number | null;
  manual_profit_amount: number | null; shipping_mode: string | null; internal_shipping_cost: number | null; internal_shipping_currency: string | null;
  unprofitable: boolean | null; last_calculation: SupplierCalculation | null; last_success_at: string | null; next_check_at: string | null;
  consecutive_failures: number; needs_review: boolean; unavailable_options: number;
  supplier_info_source: string | null; last_check_source: string | null;
}
interface Preview { ok: boolean; error?: string; info?: SupplierInfo; expected_currency?: string; read_at?: string }
interface ReadResult { ok: boolean; error?: string; check_recorded?: boolean; reason?: string }
const PAGE = 25;
const FILTERS = [
  ["all", "الكل"], ["review", "تحتاج مراجعة"], ["failed", "فحص فاشل"], ["paused", "متوقفة"], ["unavailable", "غير متوفر لدى المورد"], ["loss", "قد تُباع بخسارة"],
] as const;
const mode = (m?: string | null) => (m === "automatic" ? "تلقائي" : m === "manual" ? "يدوي" : "—");

const SupplierProductsTab = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const search = params.get("q") ?? "";
  const filter = FILTERS.some(([v]) => v === params.get("f")) ? params.get("f")! : "all";
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1);
  const open = params.get("product");
  const update = (changes: Record<string, string | null>) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    for (const [k, v] of Object.entries(changes)) { if (v) next.set(k, v); else next.delete(k); }
    return next;
  }, { replace: true });

  const list = useQuery({
    queryKey: ["supplier-monitor", "links", search, filter, page],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("supplier_monitor_list_links", { _search: search, _filter: filter, _limit: PAGE, _offset: (page - 1) * PAGE });
      if (error) throw error;
      return data as unknown as { total: number; rows: Row[] };
    },
  });

  // ----- link a product -----
  const suppliers = useSuppliers();
  const [adding, setAdding] = useState(false);
  const [productQuery, setProductQuery] = useState("");
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const [supplierId, setSupplierId] = useState("");
  const [url, setUrl] = useState("");
  const [feedUrl, setFeedUrl] = useState("");
  const [label, setLabel] = useState("");
  const supplier = suppliers.data?.find((s) => s.id === supplierId);
  const supplierAutomatic = !!supplier && supplier.integration_method !== "manual" && !!supplier.adapter;
  const needsFeed = supplierAutomatic && supplier?.adapter !== "page_data";
  const urlValid = /^https:\/\//i.test(url.trim());
  const urlSupplier = detectSupplier(url, suppliers.data ?? []);
  const urlMatches = !supplier || supplier.allowed_hosts.length === 0 || urlSupplier?.id === supplier.id;
  // pasting an address picks its supplier; the owner can still choose another one
  const onUrl = (value: string) => {
    setUrl(value);
    preview.reset();
    const found = detectSupplier(value, suppliers.data ?? []);
    if (found) setSupplierId(found.id);
  };
  const preview = useMutation({
    mutationFn: () => callSupplierWorker<Preview>({ action: "preview_url", supplier_id: supplierId, url: url.trim() }),
    onError: (e) => toast({ title: "تعذّرت قراءة الرابط", description: supplierErrorMessage(e), variant: "destructive" }),
  });
  // the supplier list can arrive after the address was pasted
  const detectedId = urlSupplier?.id;
  useEffect(() => { if (detectedId && !supplierId) setSupplierId(detectedId); }, [detectedId, supplierId]);
  const resetAdd = () => { setAdding(false); setPicked(null); setUrl(""); setFeedUrl(""); setLabel(""); setProductQuery(""); setSupplierId(""); preview.reset(); };
  const products = useQuery({
    queryKey: ["supplier-monitor", "product-search", productQuery],
    enabled: adding && !picked,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("supplier_monitor_search_products", { _q: productQuery });
      if (error) throw error;
      return (data ?? []) as unknown as { id: string; name: string; price: number; currency: string }[];
    },
  });
  const add = useMutation({
    mutationFn: async () => {
      const { data: linkId, error } = await supabase.rpc("supplier_monitor_link_product", {
        _product_id: picked!.id, _supplier_id: supplierId, _url: url, _feed_url: needsFeed && feedUrl.trim() ? feedUrl : null, _label: label,
      });
      if (error) throw error;
      // the link is saved either way; a first real read is tried only where this supplier allows it
      let read: ReadResult | null = null;
      if (supplier?.page_read_enabled) {
        try {
          read = await callSupplierWorker<ReadResult>({ action: "read_link", link_id: linkId as unknown as string });
        } catch (e) {
          read = { ok: false, error: supplierErrorMessage(e) };
        }
      }
      return { productId: picked!.id, read };
    },
    onSuccess: ({ productId, read }) => {
      const description = !read
        ? "مراقبة يدوية: لا تُقرأ صفحات هذا المورد. أدخل بيانات المورد وأول فحص يدوياً. لم يتغير شيء في المنتج."
        : !read.ok
          ? `حُفظ الرابط لكن لم تُقرأ الصفحة: ${supplierErrorMessage(read.error ?? "")} أدخل البيانات يدوياً.`
          : read.check_recorded
            ? "قُرئت صفحة المورد فعلياً وسُجّل أول فحص. لم يتغير شيء في المنتج."
            : `قُرئت بيانات الصفحة فعلياً، لكن لم يُسجَّل فحص: ${supplierErrorMessage(read.reason ?? "")} أدخل نتيجة الفحص يدوياً.`;
      toast({ title: "تم حفظ رابط المورد", description });
      resetAdd();
      void queryClient.invalidateQueries({ queryKey: ["supplier-monitor"] });
      update({ product: productId });
    },
    onError: (e) => toast({ title: "تعذّر الربط", description: supplierErrorMessage(e), variant: "destructive" }),
  });

  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input className="max-w-xs" placeholder="بحث باسم المنتج أو الرابط" defaultValue={search}
          onKeyDown={(e) => { if (e.key === "Enter") update({ q: (e.target as HTMLInputElement).value.trim() || null, page: null }); }} />
        <Select value={filter} onValueChange={(v) => update({ f: v === "all" ? null : v, page: null })}>
          <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
          <SelectContent>{FILTERS.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
        </Select>
        <Button className="mr-auto" onClick={() => setAdding(true)}><Plus className="ml-1 h-4 w-4" />إضافة رابط مورد</Button>
      </div>

      {list.isLoading && <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>}
      {list.error && <p className="text-center text-sm text-destructive">{supplierErrorMessage(list.error)}</p>}
      {list.data && list.data.rows.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">لا توجد منتجات مراقَبة مطابقة.</p>}
      {list.data && list.data.rows.length > 0 && (
        <div className="overflow-x-auto rounded-xl border">
          <Table className="min-w-[1500px] text-xs">
            <TableHeader>
              <TableRow>
                {["المنتج", "المورد", "سعر المورد", "الشحن الداخلي", "إجمالي التكلفة", "سعر البيع", "وضع السعر", "وضع الشحن", "هامش الربح", "شحن العميل", "حالة النشر", "المراقبة", "آخر فحص ناجح", "الفحص القادم", ""].map((h) => (
                  <TableHead key={h} className="whitespace-nowrap text-right">{h}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.rows.map((r) => {
                const c = r.last_calculation;
                return (
                  <TableRow key={r.id}>
                    <TableCell className="max-w-52">
                      <p className="truncate font-semibold">{r.product_name}</p>
                      <a href={r.supplier_url} target="_blank" rel="noopener noreferrer" dir="ltr" className="block truncate text-right text-primary underline">{r.supplier_url}</a>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{r.supplier_name}{r.label ? ` — ${r.label}` : ""}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {money(r.supplier_price, r.supplier_currency)}
                      {r.supplier_available === false && <Badge variant="destructive" className="mr-1">غير متوفر</Badge>}
                      {r.unavailable_options > 0 && <Badge variant="outline" className="mr-1">{r.unavailable_options} خيار</Badge>}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{c?.ok ? money(c.shipping?.amount, c.shipping?.currency) : money(r.internal_shipping_cost, r.internal_shipping_currency)}</TableCell>
                    <TableCell className="whitespace-nowrap">{c?.ok ? money(c.total_cost, r.selling_currency) : "—"}</TableCell>
                    <TableCell className="whitespace-nowrap font-semibold">
                      {money(r.selling_price, r.selling_currency)}
                      {r.unprofitable && <Badge variant="destructive" className="mr-1">خسارة</Badge>}
                    </TableCell>
                    <TableCell>{mode(r.price_mode)}</TableCell>
                    <TableCell>{mode(r.shipping_mode)}</TableCell>
                    <TableCell className="whitespace-nowrap">{mode(r.margin_mode)} {r.margin_mode === "automatic" ? `${r.margin_percent ?? 0}%` : r.margin_mode === "manual" ? money(r.manual_profit_amount, r.selling_currency) : ""}</TableCell>
                    <TableCell className="whitespace-nowrap">{r.platform_free_shipping ? "مجاني" : r.customer_shipping_mode ?? "—"}</TableCell>
                    <TableCell className="whitespace-nowrap">{publicationLabel(r.publication)}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge variant={r.automatic ? "default" : "secondary"}>{r.automatic ? "آلية" : "يدوية"}</Badge>{" "}
                      {r.supplier_info_source && <Badge variant="outline" className="ml-1">{SOURCE_LABELS[r.supplier_info_source]}</Badge>}
                      {r.monitoring_status !== "active" && <Badge variant="destructive">{r.monitoring_status === "paused" ? "متوقفة" : "معطّلة"}</Badge>}
                      {r.needs_review && <Badge variant="destructive" className="mr-1">مراجعة</Badge>}
                      {r.consecutive_failures > 0 && <Badge variant="outline" className="mr-1">فشل ×{r.consecutive_failures}</Badge>}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{when(r.last_success_at)}</TableCell>
                    <TableCell className="whitespace-nowrap">{r.monitoring_status === "active" ? when(r.next_check_at) : "—"}</TableCell>
                    <TableCell><Button size="sm" variant="outline" onClick={() => update({ product: r.product_id })}>إدارة</Button></TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {pages > 1 && (
        <div className="flex items-center justify-center gap-3 text-sm">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>السابق</Button>
          <span>{page} / {pages}</span>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => update({ page: String(page + 1) })}>التالي</Button>
        </div>
      )}

      <Dialog open={adding} onOpenChange={(o) => (o ? setAdding(true) : resetAdd())}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>إضافة رابط منتج لدى مورد</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>رابط المنتج عند المورد</Label>
              <Input dir="ltr" placeholder="https://" value={url} onChange={(e) => onUrl(e.target.value)} />
              {url.trim() !== "" && !urlValid && <p className="mt-1 text-xs text-destructive">الرابط يجب أن يبدأ بـ https://</p>}
              {urlValid && !urlSupplier && <p className="mt-1 text-xs text-muted-foreground">لم نتعرّف على مورد لهذا النطاق. اختر المورد يدوياً، أو أضف المورد ونطاقه من تبويب «الموردون» أولاً.</p>}
              {urlValid && supplier && !urlMatches && <p className="mt-1 text-xs text-destructive">هذا الرابط ليس من نطاقات «{supplier.name}».</p>}
            </div>
            <div>
              <Label>المورد</Label>
              <Select value={supplierId} onValueChange={(v) => { setSupplierId(v); preview.reset(); }}>
                <SelectTrigger><SelectValue placeholder="اختر المورد" /></SelectTrigger>
                <SelectContent>{suppliers.data?.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
              </Select>
              {supplier && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {supplierAutomatic ? (needsFeed ? "مراقبة آلية: لهذا المورد مصدر بيانات مصرّح." : "مراقبة آلية لحالة التوفر فقط، وتبدأ بعد إدخال السعر بالليرة التركية أول مرة؛ السعر والمقاسات يبقيان يدويين.") : "مراقبة يدوية: حفظ الرابط لا يعني أنه يُراقَب آلياً."}{" "}
                  {supplier.page_read_enabled ? "يمكن قراءة بيانات صفحة المنتج عند الطلب." : "قراءة صفحات هذا المورد غير مفعّلة، فتُدخل بياناته يدوياً."}
                </p>
              )}
            </div>
            {supplier?.page_read_enabled && (
              <div className="space-y-2">
                <Button type="button" size="sm" variant="secondary" disabled={preview.isPending || !urlValid || !urlMatches} onClick={() => preview.mutate()}>
                  {preview.isPending && <Loader2 className="ml-1 h-4 w-4 animate-spin" />}قراءة بيانات الرابط
                </Button>
                {preview.data && !preview.data.ok && (
                  <p className="text-xs text-destructive">{supplierErrorMessage(preview.data.error ?? "")} يمكنك حفظ الرابط وإدخال البيانات يدوياً.</p>
                )}
                {preview.data?.ok && preview.data.info && (
                  <SupplierInfoView info={preview.data.info} source="page_read" at={preview.data.read_at} expectedCurrency={preview.data.expected_currency} />
                )}
              </div>
            )}
            {picked ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border p-2 text-sm">
                <span className="truncate font-semibold">{picked.name}</span>
                <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>تغيير</Button>
              </div>
            ) : (
              <div>
                <Label>منتج SiloShop المرتبط بهذا الرابط</Label>
                <Input placeholder="ابحث بالاسم أو رمز المنتج" value={productQuery} onChange={(e) => setProductQuery(e.target.value)} />
                <div className="mt-1 max-h-48 overflow-y-auto rounded-lg border">
                  {products.isLoading && <Loader2 className="mx-auto my-3 h-4 w-4 animate-spin" />}
                  {products.data?.length === 0 && <p className="p-2 text-xs text-muted-foreground">لا توجد منتجات مملوكة لـ SiloShop مطابقة.</p>}
                  {products.data?.map((p) => (
                    <button key={p.id} type="button" className="block w-full truncate border-b px-2 py-1.5 text-right text-sm last:border-0 hover:bg-muted"
                      onClick={() => setPicked({ id: p.id, name: p.name })}>{p.name} — {money(p.price, p.currency)}</button>
                  ))}
                </div>
              </div>
            )}
            {needsFeed && <div><Label>رابط ملف بيانات المنتج المصرّح (للمراقبة الآلية)</Label><Input dir="ltr" placeholder="https://" value={feedUrl} onChange={(e) => setFeedUrl(e.target.value)} /></div>}
            <div><Label>وصف الرابط (اختياري، مثل اللون)</Label><Input value={label} onChange={(e) => setLabel(e.target.value)} /></div>
            <p className="text-xs text-muted-foreground">يمكن إضافة أكثر من رابط مورد للمنتج نفسه. لا يتغير اسم أو وصف أو صور أو سعر منتج SiloShop عند الحفظ.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={resetAdd}>إلغاء</Button>
            <Button disabled={add.isPending || !picked || !supplierId || !urlValid || !urlMatches} onClick={() => add.mutate()}>
              {add.isPending && <Loader2 className="ml-1 h-4 w-4 animate-spin" />}حفظ الرابط
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SupplierProductDialog productId={open} onClose={() => update({ product: null })} />
    </div>
  );
};

export default SupplierProductsTab;
