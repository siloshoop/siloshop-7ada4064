import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { Loader2 } from "lucide-react";
import {
  COST_SOURCE_LABELS, CURRENCY_LABELS, EVENT_LABELS, ORIGIN_LABELS, RESULT_LABELS, SOURCE_LABELS, SUPPLIER_CURRENCIES, SupplierCalculation,
  money, publicationLabel, supplierErrorMessage, when,
} from "@/lib/supplierMonitor";
import SupplierLinkExtras, { SupplierLinkData } from "./SupplierLinkExtras";

interface LinkRow extends SupplierLinkData {
  supplier_name: string; monitoring_status: string; priority: number; automatic: boolean;
  supplier_price: number | null; supplier_currency: string | null; supplier_available: boolean | null;
  last_success_at: string | null; next_check_at: string | null; consecutive_failures: number; last_error: string | null;
  needs_review: boolean; review_reason: string | null;
}
interface VariantRow {
  id: string; attributes: Record<string, string>; is_active: boolean; stock: number; link_id: string | null; key: string | null;
  supplier_available: boolean | null; disabled_by_monitor: boolean | null; pending_apply: boolean | null;
}
interface EventRow {
  id: number; event_type: string; origin: string; source: string | null; result: string; error: string | null; variant_id: string | null;
  old_value: Record<string, unknown> | null; new_value: Record<string, unknown> | null; created_at: string; undone: boolean;
}
interface Detail {
  product: { id: string; name: string; price: number; currency: string; free_shipping: boolean; customer_shipping_mode: string | null; publication: Parameters<typeof publicationLabel>[0] };
  pricing: Record<string, string | number | boolean | null> | null;
  calculation: SupplierCalculation;
  links: LinkRow[]; variants: VariantRow[]; events: EventRow[];
}
const REVIEW: Record<string, string> = {
  manual_check_due: "حان موعد الفحص اليدوي", repeated_failures: "فشل الفحص عدة مرات", option_not_reported: "المورد لم يذكر أحد الخيارات المطابَقة",
  option_back_unconfirmed: "المنتج عاد متوفراً لكن الصفحة لا تذكر المقاسات: أكّد يدوياً أي المقاسات عادت",
};
const variantName = (v: VariantRow) => Object.values(v.attributes ?? {}).join(" / ") || "خيار";
const short = (o: Record<string, unknown> | null) =>
  o ? Object.entries(o).filter(([, v]) => v !== null && typeof v !== "object").map(([k, v]) => `${k}: ${String(v)}`).slice(0, 4).join("، ") : "";

const SupplierProductDialog = ({ productId, onClose }: { productId: string | null; onClose: () => void }) => {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const key = ["supplier-monitor", "detail", productId];
  const detail = useQuery({
    queryKey: key,
    enabled: !!productId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("supplier_monitor_product_detail", { _product_id: productId! });
      if (error) throw error;
      return data as unknown as Detail;
    },
  });
  const d = detail.data;
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["supplier-monitor"] });
  const fail = (title: string) => (e: unknown) => toast({ title, description: supplierErrorMessage(e), variant: "destructive" });

  // ---------- checks ----------
  const [checkLink, setCheckLink] = useState<string | null>(null);
  const [checkPrice, setCheckPrice] = useState("");
  const [checkAvailable, setCheckAvailable] = useState(true);
  const [checkOptions, setCheckOptions] = useState<Record<string, boolean>>({});
  const openCheck = (l: LinkRow) => {
    setCheckLink(l.id);
    setCheckPrice(l.supplier_price == null ? "" : String(l.supplier_price));
    setCheckAvailable(l.supplier_available ?? true);
    const o: Record<string, boolean> = {};
    for (const v of d?.variants ?? []) if (v.link_id === l.id && v.key) o[v.key] = v.supplier_available ?? true;
    setCheckOptions(o);
    // what the last page read published is offered as a starting point; the owner confirms before saving
    if (l.supplier_info_source === "page_read" && typeof l.supplier_info?.availability_seen === "boolean" && l.supplier_available == null) {
      setCheckAvailable(l.supplier_info.availability_seen);
    }
  };
  const manualCheck = useMutation({
    mutationFn: async (l: LinkRow) => {
      const { data, error } = await supabase.rpc("supplier_monitor_manual_check", {
        _link_id: l.id,
        _obs: {
          price: Number(checkPrice), currency: l.default_currency, available: checkAvailable,
          variants: Object.entries(checkOptions).map(([k, a]) => ({ key: k, available: a })),
        },
      });
      if (error) throw error;
      return data as unknown as { ok: boolean; error?: string; applied?: boolean; options_disabled?: number; options_enabled?: number; options_observed?: number };
    },
    onSuccess: (r) => {
      if (!r.ok) toast({ title: "لم يُقبل الفحص", description: supplierErrorMessage(r.error ?? ""), variant: "destructive" });
      else toast({
        title: "تم تسجيل الفحص",
        description: r.applied ? `أُوقف ${r.options_disabled ?? 0} خيار وأُعيد تفعيل ${r.options_enabled ?? 0}.` : `وضع آمن: رُصد ${r.options_observed ?? 0} تغيير دون تعديل المنتج.`,
      });
      setCheckLink(null);
      refresh();
    },
    onError: fail("تعذّر تسجيل الفحص"),
  });
  const queueCheck = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await supabase.rpc("supplier_monitor_queue_check", { _link_id: id });
      if (error) throw error;
      return data as unknown as { already_waiting: boolean };
    },
    onSuccess: (r) => { toast({ title: r.already_waiting ? "يوجد فحص بانتظار التنفيذ لهذا الرابط" : "أُضيف الفحص إلى قائمة الانتظار" }); refresh(); },
    onError: fail("تعذّر طلب الفحص"),
  });
  const setLink = useMutation({
    mutationFn: async (a: { id: string; status?: string; priority?: number; clear?: boolean }) => {
      const { error } = await supabase.rpc("supplier_monitor_set_link", { _link_id: a.id, _status: a.status ?? null, _priority: a.priority ?? null, _clear_review: a.clear ?? false });
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: "تم الحفظ" }); refresh(); },
    onError: fail("تعذّر الحفظ"),
  });
  const removeLink = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.rpc("supplier_monitor_remove_link", { _link_id: id });
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: "أُزيل الربط", description: "المنتج نفسه لم يتغير." }); refresh(); },
    onError: fail("تعذّر إزالة الربط"),
  });

  // ---------- pricing ----------
  const [pf, setPf] = useState<Record<string, string>>({});
  useEffect(() => {
    const p = d?.pricing;
    setPf({
      price_mode: String(p?.price_mode ?? "manual"), margin_mode: String(p?.margin_mode ?? "automatic"), margin_percent: String(p?.margin_percent ?? 0),
      manual_profit_amount: String(p?.manual_profit_amount ?? 0), shipping_mode: String(p?.shipping_mode ?? "manual"),
      internal_shipping_cost: String(p?.internal_shipping_cost ?? 0), internal_shipping_currency: String(p?.internal_shipping_currency ?? "USD"),
      other_costs: String(p?.other_costs ?? 0), other_costs_currency: String(p?.other_costs_currency ?? "USD"),
      fx_protection_percent: String(p?.fx_protection_percent ?? 0), manual_price: "",
    });
  }, [d?.pricing]);
  const setP = (k: string, v: string) => setPf((f) => ({ ...f, [k]: v }));
  const savePricing = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("supplier_monitor_save_pricing", {
        _product_id: productId!, _price_mode: pf.price_mode, _margin_mode: pf.margin_mode, _margin_percent: Number(pf.margin_percent) || 0,
        _manual_profit_amount: Number(pf.manual_profit_amount) || 0, _shipping_mode: pf.shipping_mode,
        _internal_shipping_cost: Number(pf.internal_shipping_cost) || 0, _internal_shipping_currency: pf.internal_shipping_currency,
        _other_costs: Number(pf.other_costs) || 0, _other_costs_currency: pf.other_costs_currency,
        _fx_protection_percent: Number(pf.fx_protection_percent) || 0,
        _manual_price: pf.price_mode === "manual" && pf.manual_price.trim() !== "" ? Number(pf.manual_price) : null,
      });
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: "تم حفظ إعدادات التسعير" }); refresh(); },
    onError: fail("تعذّر حفظ التسعير"),
  });

  // ---------- option mapping ----------
  const [mapLink, setMapLink] = useState("");
  const [map, setMap] = useState<Record<string, string>>({});
  useEffect(() => {
    const first = d?.links[0]?.id ?? "";
    setMapLink((cur) => (d?.links.some((l) => l.id === cur) ? cur : first));
  }, [d?.links]);
  useEffect(() => {
    const m: Record<string, string> = {};
    for (const v of d?.variants ?? []) if (v.link_id === mapLink && v.key) m[v.id] = v.key;
    setMap(m);
  }, [mapLink, d?.variants]);
  const saveMap = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("supplier_monitor_set_variant_map", {
        _link_id: mapLink, _map: Object.entries(map).filter(([, k]) => k.trim() !== "").map(([variant_id, k]) => ({ variant_id, key: k.trim() })),
      });
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: "تم حفظ المطابقة" }); refresh(); },
    onError: fail("تعذّر حفظ المطابقة"),
  });

  const costSource = useMutation({
    mutationFn: async (value: string) => {
      const isLink = value.startsWith("link:");
      const { error } = await supabase.rpc("supplier_monitor_set_cost_source", {
        _product_id: productId!, _basis: isLink ? "link" : value, _link_id: isLink ? value.slice(5) : null,
      });
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: "تم حفظ مصدر التكلفة" }); refresh(); },
    onError: fail("تعذّر حفظ مصدر التكلفة"),
  });

  const rollback = useMutation({
    mutationFn: async (id: number) => {
      const { error } = await supabase.rpc("supplier_monitor_rollback", { _event_id: id });
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: "تم التراجع عن التغيير" }); refresh(); },
    onError: fail("تعذّر التراجع"),
  });

  const mapLinkRow = d?.links.find((l) => l.id === mapLink);
  const supplierOptionNames = [...new Set([
    ...(mapLinkRow?.supplier_info?.options ?? []).map((o) => o.key), ...(mapLinkRow?.supplier_info?.sizes ?? []), ...(mapLinkRow?.supplier_info?.colors ?? []),
  ])];

  const c = d?.calculation;
  const cur = d?.product.currency;
  const CurrencySelect = ({ k }: { k: string }) => (
    <Select value={pf[k]} onValueChange={(v) => setP(k, v)}>
      <SelectTrigger><SelectValue /></SelectTrigger>
      <SelectContent>{SUPPLIER_CURRENCIES.map((x) => <SelectItem key={x} value={x}>{CURRENCY_LABELS[x]}</SelectItem>)}</SelectContent>
    </Select>
  );
  const ModeSelect = ({ k }: { k: string }) => (
    <Select value={pf[k]} onValueChange={(v) => setP(k, v)}>
      <SelectTrigger><SelectValue /></SelectTrigger>
      <SelectContent><SelectItem value="manual">يدوي</SelectItem><SelectItem value="automatic">تلقائي</SelectItem></SelectContent>
    </Select>
  );
  const Line = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
    <div className={`flex items-center justify-between gap-3 border-b py-1.5 text-sm last:border-0 ${strong ? "font-bold" : ""}`}>
      <span className="text-muted-foreground">{label}</span><span dir="ltr">{value}</span>
    </div>
  );

  return (
    <Dialog open={!!productId} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-right">{d?.product.name ?? "..."}</DialogTitle>
        </DialogHeader>
        {detail.isLoading && <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>}
        {detail.error && <p className="text-center text-sm text-destructive">{supplierErrorMessage(detail.error)}</p>}
        {d && (
          <>
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge variant="outline">سعر البيع: {money(d.product.price, cur)}</Badge>
              <Badge variant="outline">حالة النشر: {publicationLabel(d.product.publication)}</Badge>
              <Badge variant="outline">شحن العميل: {d.product.free_shipping ? "مجاني" : d.product.customer_shipping_mode ?? "—"}</Badge>
            </div>
            <Tabs defaultValue="checks" dir="rtl">
              <TabsList className="grid w-full grid-cols-4">
                <TabsTrigger value="checks">الفحص</TabsTrigger>
                <TabsTrigger value="pricing">التسعير</TabsTrigger>
                <TabsTrigger value="options">المقاسات والألوان</TabsTrigger>
                <TabsTrigger value="history">السجل</TabsTrigger>
              </TabsList>

              <TabsContent value="checks" className="space-y-3">
                {d.links.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">لا يوجد ربط بمورد لهذا المنتج.</p>}
                {d.links.map((l) => (
                  <div key={l.id} className="space-y-2 rounded-xl border p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{l.supplier_name}{l.label ? ` — ${l.label}` : ""}</span>
                      <Badge variant={l.automatic ? "default" : "secondary"}>{l.automatic ? "مراقبة آلية" : "مراقبة يدوية"}</Badge>
                      <Badge variant={l.monitoring_status === "active" ? "outline" : "destructive"}>
                        {l.monitoring_status === "active" ? "نشطة" : l.monitoring_status === "paused" ? "متوقفة مؤقتاً" : "معطّلة"}
                      </Badge>
                      {l.needs_review && <Badge variant="destructive">{REVIEW[l.review_reason ?? ""] ?? "تحتاج مراجعة"}</Badge>}
                    </div>
                    <a href={l.supplier_url} target="_blank" rel="noopener noreferrer" dir="ltr" className="block truncate text-right text-xs text-primary underline">{l.supplier_url}</a>
                    <div className="grid gap-1 text-sm sm:grid-cols-2">
                      <span>آخر سعر مورد مؤكَّد: {money(l.supplier_price, l.supplier_currency)}</span>
                      <span>التوفر: {l.supplier_available == null ? "لم يُفحص" : l.supplier_available ? "متوفر" : "غير متوفر"}</span>
                      <span>آخر فحص ناجح: {when(l.last_success_at)}</span>
                      <span>الفحص القادم: {l.monitoring_status === "active" ? when(l.next_check_at) : "—"}</span>
                    </div>
                    <SupplierLinkExtras link={l} onChanged={refresh} />
                    {l.last_error && <p className="text-xs text-destructive">آخر خطأ ({l.consecutive_failures}): {supplierErrorMessage(l.last_error)} — لم يتغير شيء في المنتج.</p>}
                    <div className="flex flex-wrap gap-2">
                      {l.automatic
                        ? <Button size="sm" disabled={queueCheck.isPending} onClick={() => queueCheck.mutate(l.id)}>{l.consecutive_failures > 0 ? "إعادة المحاولة" : "فحص الآن"}</Button>
                        : <Button size="sm" onClick={() => openCheck(l)}>إدخال نتيجة فحص يدوي</Button>}
                      {l.automatic && <Button size="sm" variant="outline" onClick={() => openCheck(l)}>فحص يدوي</Button>}
                      {l.monitoring_status === "active"
                        ? <Button size="sm" variant="outline" onClick={() => setLink.mutate({ id: l.id, status: "paused" })}>إيقاف مؤقت</Button>
                        : <Button size="sm" variant="outline" onClick={() => setLink.mutate({ id: l.id, status: "active" })}>{l.monitoring_status === "paused" ? "استئناف" : "تفعيل المراقبة"}</Button>}
                      {l.monitoring_status !== "disabled" && <Button size="sm" variant="outline" onClick={() => setLink.mutate({ id: l.id, status: "disabled" })}>تعطيل المراقبة</Button>}
                      {l.needs_review && <Button size="sm" variant="outline" onClick={() => setLink.mutate({ id: l.id, clear: true })}>تمت المراجعة</Button>}
                      <Select value={String(l.priority)} onValueChange={(v) => setLink.mutate({ id: l.id, priority: Number(v) })}>
                        <SelectTrigger className="h-9 w-32"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="0">أولوية عادية</SelectItem><SelectItem value="5">أولوية مرتفعة</SelectItem><SelectItem value="9">أولوية قصوى</SelectItem>
                        </SelectContent>
                      </Select>
                      <Button size="sm" variant="ghost" className="text-destructive" disabled={removeLink.isPending}
                        onClick={() => { if (window.confirm("إزالة الربط بالمورد؟ المنتج نفسه لن يُحذف أو يتغير.")) removeLink.mutate(l.id); }}>إزالة الربط</Button>
                    </div>
                    {checkLink === l.id && (
                      <div className="space-y-3 rounded-lg bg-muted/40 p-3">
                        <p className="text-xs text-muted-foreground">أدخل ما تعرضه صفحة المورد الآن. يُحفظ كفحص «إدخال يدوي». إن لم تكن متأكداً فلا تسجّل شيئاً.</p>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div><Label>سعر المورد ({CURRENCY_LABELS[l.default_currency]})</Label><Input type="number" min={0} step="0.01" dir="ltr" value={checkPrice} onChange={(e) => setCheckPrice(e.target.value)} /></div>
                          <div className="flex items-center gap-2 pt-6"><Switch checked={checkAvailable} onCheckedChange={setCheckAvailable} id={`av-${l.id}`} /><Label htmlFor={`av-${l.id}`}>المنتج متوفر لدى المورد</Label></div>
                        </div>
                        {checkAvailable && Object.keys(checkOptions).length > 0 && (
                          <div className="space-y-1">
                            <Label>الخيارات المتوفرة لدى المورد</Label>
                            <div className="flex flex-wrap gap-3">
                              {Object.entries(checkOptions).map(([k, a]) => (
                                <label key={k} className="flex items-center gap-1.5 text-sm">
                                  <Checkbox checked={a} onCheckedChange={(v) => setCheckOptions((o) => ({ ...o, [k]: v === true }))} />{k}
                                </label>
                              ))}
                            </div>
                          </div>
                        )}
                        <div className="flex gap-2">
                          <Button size="sm" disabled={manualCheck.isPending || !(Number(checkPrice) > 0)} onClick={() => manualCheck.mutate(l)}>
                            {manualCheck.isPending && <Loader2 className="ml-1 h-4 w-4 animate-spin" />}تسجيل الفحص
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setCheckLink(null)}>إلغاء</Button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </TabsContent>

              <TabsContent value="pricing" className="space-y-4">
                {d.links.length > 0 && (
                  <div className="rounded-xl border p-3">
                    <Label>مصدر تكلفة المورد</Label>
                    <Select
                      value={d.pricing?.cost_basis === "link" && d.pricing?.cost_link_id ? `link:${d.pricing.cost_link_id}` : String(d.pricing?.cost_basis ?? "unset")}
                      onValueChange={(v) => costSource.mutate(v)} disabled={costSource.isPending}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="unset">لم يُحدَّد (لا يُحسب السعر عند وجود أكثر من رابط مسعَّر)</SelectItem>
                        {d.links.map((l) => (
                          <SelectItem key={l.id} value={`link:${l.id}`}>{l.supplier_name}{l.label ? ` — ${l.label}` : ""} ({money(l.supplier_price, l.supplier_currency)})</SelectItem>
                        ))}
                        <SelectItem value="highest">أعلى سعر بين الروابط</SelectItem>
                        <SelectItem value="lowest">أقل سعر بين الروابط</SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="mt-1 text-xs text-muted-foreground">لا يُختار أي مورد تلقائياً: عند وجود أكثر من رابط مسعَّر يبقى سعر البيع كما هو حتى تحدد المصدر هنا.</p>
                  </div>
                )}
                <div className="grid gap-3 sm:grid-cols-3">
                  <div><Label>سعر البيع</Label><ModeSelect k="price_mode" /></div>
                  <div><Label>تكلفة الشحن الداخلي</Label><ModeSelect k="shipping_mode" /></div>
                  <div><Label>هامش الربح</Label><ModeSelect k="margin_mode" /></div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {pf.price_mode === "manual" && (
                    <div className="sm:col-span-2">
                      <Label>سعر بيع يدوي جديد ({cur}) — اتركه فارغاً للإبقاء على {money(d.product.price, cur)}</Label>
                      <Input type="number" min={0} step="0.01" dir="ltr" value={pf.manual_price ?? ""} onChange={(e) => setP("manual_price", e.target.value)} />
                    </div>
                  )}
                  {pf.margin_mode === "automatic"
                    ? <div><Label>نسبة الربح %</Label><Input type="number" min={0} step="0.1" dir="ltr" value={pf.margin_percent ?? ""} onChange={(e) => setP("margin_percent", e.target.value)} /></div>
                    : <div><Label>مبلغ الربح للقطعة ({cur})</Label><Input type="number" min={0} step="0.01" dir="ltr" value={pf.manual_profit_amount ?? ""} onChange={(e) => setP("manual_profit_amount", e.target.value)} /></div>}
                  <div><Label>هامش حماية سعر الصرف %</Label><Input type="number" min={0} max={100} step="0.1" dir="ltr" value={pf.fx_protection_percent ?? ""} onChange={(e) => setP("fx_protection_percent", e.target.value)} /></div>
                  {pf.shipping_mode === "manual" ? (
                    <>
                      <div><Label>تكلفة الشحن الداخلي</Label><Input type="number" min={0} step="0.01" dir="ltr" value={pf.internal_shipping_cost ?? ""} onChange={(e) => setP("internal_shipping_cost", e.target.value)} /></div>
                      <div><Label>عملة الشحن الداخلي</Label><CurrencySelect k="internal_shipping_currency" /></div>
                    </>
                  ) : <p className="text-xs text-muted-foreground sm:col-span-2">يُستخدم مبلغ «قاعدة الشحن الداخلي» المحفوظ عند المورد. إن لم تكن محددة فلن يُحسب السعر.</p>}
                  <div><Label>تكاليف أخرى</Label><Input type="number" min={0} step="0.01" dir="ltr" value={pf.other_costs ?? ""} onChange={(e) => setP("other_costs", e.target.value)} /></div>
                  <div><Label>عملة التكاليف الأخرى</Label><CurrencySelect k="other_costs_currency" /></div>
                </div>
                <p className="text-xs text-muted-foreground">تكلفة الشحن الداخلي للإدارة فقط وتدخل ضمن التكلفة. لا تظهر للعميل ولا تُضاف كرسوم شحن؛ شحن العميل يبقى كما هو في إعدادات المنتج.</p>
                <Button disabled={savePricing.isPending} onClick={() => savePricing.mutate()}>
                  {savePricing.isPending && <Loader2 className="ml-1 h-4 w-4 animate-spin" />}حفظ التسعير
                </Button>

                <div className="rounded-xl border p-3">
                  <p className="mb-2 text-sm font-semibold">الحساب الكامل</p>
                  {!c?.ok && <p className="text-sm text-destructive">{supplierErrorMessage(c?.error ?? "")} لن يتغير سعر البيع.</p>}
                  {c?.ok && (
                    <>
                      <Line label={`سعر المورد (${COST_SOURCE_LABELS[c.cost_basis ?? ""] ?? "—"}: ${c.cost_supplier ?? ""}${c.cost_label ? ` — ${c.cost_label}` : ""})`} value={`${money(c.supplier_price, c.supplier_currency)} → ${money(c.supplier_cost, cur)}`} />
                      <Line label={`الشحن الداخلي (${c.shipping?.mode === "automatic" ? "تلقائي" : "يدوي"})`} value={`${money(c.shipping?.amount, c.shipping?.currency)} → ${money(c.shipping?.converted, cur)}`} />
                      <Line label="تكاليف أخرى" value={`${money(c.other?.amount, c.other?.currency)} → ${money(c.other?.converted, cur)}`} />
                      {(c.fx ?? []).map((f, i) => (
                        <Line key={i} label={`سعر الصرف ${f.pair} (${f.source === "manual" ? "يدوي" : "البنك المركزي التركي"}، ${when(f.as_of)})`} value={String(f.rate)} />
                      ))}
                      {Number(c.fx_protection_percent) > 0 && <Line label="هامش حماية الصرف" value={`${c.fx_protection_percent}%`} />}
                      <Line label="إجمالي التكلفة" value={money(c.total_cost, cur)} strong />
                      <Line label={c.margin_mode === "automatic" ? `الربح المستهدف (${c.margin_percent}%)` : "الربح المستهدف (مبلغ ثابت)"} value={money(c.target_profit, cur)} />
                      <Line label="سعر البيع المحسوب" value={money(c.selling_price, cur)} strong />
                      <Line label="سعر البيع الحالي" value={money(c.current_price, cur)} />
                      <Line label="الربح بالسعر الحالي" value={`${money(c.current_profit, cur)} (${c.current_margin_percent ?? "—"}%)`} />
                      {cur === "SYP" && <p className="pt-1 text-xs text-muted-foreground">كل المبالغ بالليرة السورية الجديدة.</p>}
                      {c.unprofitable && <p className="pt-2 text-sm font-semibold text-destructive">تحذير: التكلفة أعلى من سعر البيع الحالي.</p>}
                      {!c.unprofitable && c.below_target && <p className="pt-2 text-sm text-destructive">الربح الحالي أقل من الهامش المحدد.</p>}
                      {Number(c.variants_with_own_price) > 0 && <p className="pt-1 text-xs text-muted-foreground">{c.variants_with_own_price} خيار له سعر خاص مختلف، ولا يغيّره التسعير التلقائي.</p>}
                    </>
                  )}
                </div>
              </TabsContent>

              <TabsContent value="options" className="space-y-3">
                {d.links.length === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">اربط المنتج بمورد أولاً.</p> : (
                  <>
                    <div className="flex flex-wrap items-end gap-2">
                      <div className="min-w-48 flex-1">
                        <Label>رابط المورد</Label>
                        <Select value={mapLink} onValueChange={setMapLink}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>{d.links.map((l) => <SelectItem key={l.id} value={l.id}>{l.supplier_name}{l.label ? ` — ${l.label}` : ""}</SelectItem>)}</SelectContent>
                        </Select>
                      </div>
                      <Button variant="outline" size="sm" onClick={() => setMap((m) => {
                        const next = { ...m };
                        for (const v of d.variants) if (!next[v.id] && (!v.link_id || v.link_id === mapLink) && v.attributes?.["المقاس"]) next[v.id] = v.attributes["المقاس"];
                        return next;
                      })}>اقتراح من المقاس</Button>
                    </div>
                    <p className="text-xs text-muted-foreground">اكتب لكل خيار اسمه كما يظهر عند المورد (مثل M أو 38). الخيار غير المطابَق لا يتأثر بالمراقبة أبداً.</p>
                    {supplierOptionNames.length > 0
                      ? <p className="text-xs text-muted-foreground" dir="auto">خيارات المورد المحفوظة لهذا الرابط ({SOURCE_LABELS[mapLinkRow?.supplier_info_source ?? ""] ?? ""}): {supplierOptionNames.join("، ")}</p>
                      : <p className="text-xs text-muted-foreground">لا توجد مقاسات أو ألوان محفوظة عن هذا الرابط؛ اكتب الأسماء كما تظهر في صفحة المورد.</p>}
                    <datalist id="supplier-option-names">{supplierOptionNames.map((n) => <option key={n} value={n} />)}</datalist>
                    <div className="max-h-80 space-y-1 overflow-y-auto">
                      {d.variants.map((v) => {
                        const other = v.link_id && v.link_id !== mapLink;
                        return (
                          <div key={v.id} className="flex flex-wrap items-center gap-2 border-b py-1.5 text-sm last:border-0">
                            <span className="min-w-32 flex-1">{variantName(v)}</span>
                            {!v.is_active && <Badge variant="secondary">{v.disabled_by_monitor ? "أوقفه المراقب" : "متوقف يدوياً"}</Badge>}
                            {v.pending_apply && <Badge variant="outline">تغيير بانتظار التطبيق</Badge>}
                            {v.link_id === mapLink && v.supplier_available === false && <Badge variant="destructive">غير متوفر لدى المورد</Badge>}
                            {other
                              ? <span className="text-xs text-muted-foreground">مطابَق مع رابط آخر ({v.key})</span>
                              : <Input className="h-8 w-32" dir="ltr" list="supplier-option-names" value={map[v.id] ?? ""} onChange={(e) => setMap((m) => ({ ...m, [v.id]: e.target.value }))} />}
                          </div>
                        );
                      })}
                    </div>
                    <Button disabled={saveMap.isPending || !mapLink} onClick={() => saveMap.mutate()}>
                      {saveMap.isPending && <Loader2 className="ml-1 h-4 w-4 animate-spin" />}حفظ المطابقة
                    </Button>
                  </>
                )}
              </TabsContent>

              <TabsContent value="history" className="space-y-1">
                {d.events.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">لا يوجد سجل بعد.</p>}
                {d.events.map((e) => {
                  const canUndo = e.result === "applied" && e.origin !== "rollback" && !e.undone && ["selling_price", "variant_disabled", "variant_enabled"].includes(e.event_type);
                  const v = e.variant_id ? d.variants.find((x) => x.id === e.variant_id) : null;
                  return (
                    <div key={e.id} className="border-b py-2 text-sm last:border-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{EVENT_LABELS[e.event_type] ?? e.event_type}{v ? ` (${variantName(v)})` : ""}</span>
                        <Badge variant={e.result === "error" || e.result === "refused" ? "destructive" : e.result === "applied" ? "default" : "secondary"}>{RESULT_LABELS[e.result] ?? e.result}</Badge>
                        <Badge variant="outline">{ORIGIN_LABELS[e.origin] ?? e.origin}</Badge>
                        {e.source && SOURCE_LABELS[e.source] && <Badge variant="outline">{SOURCE_LABELS[e.source]}</Badge>}
                        {e.undone && <Badge variant="outline">تم التراجع عنه</Badge>}
                        <span className="mr-auto text-xs text-muted-foreground">{when(e.created_at)}</span>
                      </div>
                      {(e.old_value || e.new_value) && <p dir="ltr" className="mt-1 break-all text-right text-xs text-muted-foreground">{short(e.old_value) || "—"} → {short(e.new_value) || "—"}</p>}
                      {e.error && <p className="text-xs text-destructive">{supplierErrorMessage(e.error)}</p>}
                      {canUndo && (
                        <Button size="sm" variant="outline" className="mt-1" disabled={rollback.isPending}
                          onClick={() => { if (window.confirm("التراجع عن هذا التغيير وإعادة القيمة السابقة؟")) rollback.mutate(e.id); }}>تراجع</Button>
                      )}
                    </div>
                  );
                })}
              </TabsContent>
            </Tabs>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default SupplierProductDialog;
