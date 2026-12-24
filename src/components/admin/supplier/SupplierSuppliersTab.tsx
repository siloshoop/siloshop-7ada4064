import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Plus } from "lucide-react";
import { CURRENCY_LABELS, METHOD_LABELS, SUPPLIER_CURRENCIES, money, supplierErrorMessage } from "@/lib/supplierMonitor";

interface Supplier {
  id: string; code: string; name: string; website: string | null; integration_method: string; adapter: string | null; status: string;
  allowed_hosts: string[]; default_currency: string; min_interval_minutes: number; shipping_rule_amount: number | null;
  shipping_rule_currency: string | null; notes: string | null; page_read_enabled: boolean; page_read_basis: string | null;
}
const EMPTY = { id: "", code: "", name: "", website: "", method: "manual", adapter: "none", status: "active", hosts: "", currency: "TRY", interval: "15", shipAmount: "", shipCurrency: "USD", notes: "" };

export const useSuppliers = () =>
  useQuery({
    queryKey: ["supplier-monitor", "suppliers"],
    queryFn: async () => {
      const { data, error } = await supabase.from("suppliers").select("*").order("name").order("id");
      if (error) throw error;
      return (data ?? []) as unknown as Supplier[];
    },
  });

const SupplierSuppliersTab = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const suppliers = useSuppliers();
  const [form, setForm] = useState<typeof EMPTY | null>(null);
  const set = (k: keyof typeof EMPTY, v: string) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const save = useMutation({
    mutationFn: async (f: typeof EMPTY) => {
      const { error } = await supabase.rpc("supplier_monitor_save_supplier", {
        _id: f.id || null, _code: f.code, _name: f.name, _website: f.website, _method: f.method,
        _adapter: f.method === "public_page" ? "page_data" : f.method === "manual" || f.adapter === "none" ? null : f.adapter, _status: f.status,
        _hosts: f.hosts.split(/[\s,،]+/).map((h) => h.trim().toLowerCase()).filter(Boolean),
        _currency: f.currency, _min_interval: Number(f.interval) || 15,
        _ship_amount: f.shipAmount.trim() === "" ? null : Number(f.shipAmount),
        _ship_currency: f.shipAmount.trim() === "" ? null : f.shipCurrency, _notes: f.notes,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast({ title: "تم حفظ المورد" });
      setForm(null);
      void queryClient.invalidateQueries({ queryKey: ["supplier-monitor"] });
    },
    onError: (e) => toast({ title: "تعذّر حفظ المورد", description: supplierErrorMessage(e), variant: "destructive" }),
  });

  const pageRead = useMutation({
    mutationFn: async (a: { id: string; enabled: boolean }) => {
      const { error } = await supabase.rpc("supplier_monitor_set_page_read", { _supplier_id: a.id, _enabled: a.enabled, _basis: null });
      if (error) throw error;
    },
    onSuccess: () => { toast({ title: "تم الحفظ" }); void queryClient.invalidateQueries({ queryKey: ["supplier-monitor"] }); },
    onError: (e) => toast({ title: "تعذّر الحفظ", description: supplierErrorMessage(e), variant: "destructive" }),
  });
  const togglePageRead = (s: Supplier, enabled: boolean) => {
    if (enabled && !window.confirm(`السماح بقراءة صفحات منتجات «${s.name}» عند الطلب؟ فعّل ذلك فقط إذا كانت شروط المورد تسمح بالقراءة الآلية. لن نتجاوز أي حجب أو تحقق.`)) return;
    pageRead.mutate({ id: s.id, enabled });
  };

  const edit = (s: Supplier) => setForm({
    id: s.id, code: s.code, name: s.name, website: s.website ?? "", method: s.integration_method, adapter: s.adapter ?? "none", status: s.status,
    hosts: s.allowed_hosts.join(", "), currency: s.default_currency, interval: String(s.min_interval_minutes),
    shipAmount: s.shipping_rule_amount == null ? "" : String(s.shipping_rule_amount), shipCurrency: s.shipping_rule_currency ?? "USD", notes: s.notes ?? "",
  });

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button onClick={() => setForm(EMPTY)}><Plus className="ml-1 h-4 w-4" />إضافة مورد</Button>
      </div>
      {suppliers.isLoading && <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>}
      {suppliers.error && <p className="text-center text-sm text-destructive">{supplierErrorMessage(suppliers.error)}</p>}
      {suppliers.data?.map((s) => {
        const automatic = s.integration_method !== "manual" && !!s.adapter;
        return (
          <Card key={s.id}>
            <CardContent className="space-y-2 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold">{s.name}</span>
                  <Badge variant={automatic ? "default" : "secondary"}>{automatic ? "مراقبة آلية" : "مراقبة يدوية"}</Badge>
                  <Badge variant="outline">{METHOD_LABELS[s.integration_method] ?? s.integration_method}</Badge>
                  {s.status !== "active" && <Badge variant="destructive">متوقف</Badge>}
                </div>
                <Button variant="outline" size="sm" onClick={() => edit(s)}>تعديل</Button>
              </div>
              <div className="grid gap-1 text-sm text-muted-foreground sm:grid-cols-2">
                <span>عملة المورد المعتمدة: {CURRENCY_LABELS[s.default_currency]}</span>
                <span>أقل فترة بين فحصين: {s.min_interval_minutes} دقيقة</span>
                <span dir="ltr" className="text-right">{s.allowed_hosts.join(", ") || "—"}</span>
                <span>قاعدة الشحن الداخلي: {s.shipping_rule_amount == null ? "غير محددة" : money(s.shipping_rule_amount, s.shipping_rule_currency)}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 rounded-lg border p-2 text-sm">
                <Switch id={`pr-${s.id}`} checked={s.page_read_enabled} disabled={pageRead.isPending} onCheckedChange={(v) => togglePageRead(s, v)} />
                <Label htmlFor={`pr-${s.id}`}>قراءة بيانات صفحة المنتج عند الطلب</Label>
                <Badge variant={s.page_read_enabled ? "default" : "secondary"}>{s.page_read_enabled ? "مفعّلة" : "متوقفة — إدخال يدوي"}</Badge>
                {s.page_read_basis && <p className="w-full text-xs text-muted-foreground">{s.page_read_basis}</p>}
              </div>
              {s.notes && <p className="text-xs text-muted-foreground">{s.notes}</p>}
            </CardContent>
          </Card>
        );
      })}

      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{form?.id ? "تعديل المورد" : "إضافة مورد"}</DialogTitle></DialogHeader>
          {form && (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div><Label>الاسم</Label><Input value={form.name} onChange={(e) => set("name", e.target.value)} /></div>
                <div><Label>الرمز (أحرف إنجليزية صغيرة)</Label><Input dir="ltr" value={form.code} disabled={!!form.id} onChange={(e) => set("code", e.target.value)} /></div>
              </div>
              <div><Label>الموقع</Label><Input dir="ltr" value={form.website} onChange={(e) => set("website", e.target.value)} placeholder="https://" /></div>
              <div><Label>النطاقات المسموحة للروابط</Label><Input dir="ltr" value={form.hosts} onChange={(e) => set("hosts", e.target.value)} placeholder="example.com" /></div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label>طريقة الربط</Label>
                  <Select value={form.method} onValueChange={(v) => set("method", v)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{Object.entries(METHOD_LABELS).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>قارئ البيانات</Label>
                  <Select value={form.method === "manual" ? "none" : form.adapter} onValueChange={(v) => set("adapter", v)} disabled={form.method === "manual"}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">لا يوجد (يدوي)</SelectItem>
                      <SelectItem value="json_feed">ملف بيانات JSON مصرّح</SelectItem>
                      <SelectItem value="page_data">صفحة المنتج نفسها (يتطلب تفعيل قراءة الصفحة)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>عملة المورد</Label>
                  <Select value={form.currency} onValueChange={(v) => set("currency", v)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{SUPPLIER_CURRENCIES.map((c) => <SelectItem key={c} value={c}>{CURRENCY_LABELS[c]}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>الحالة</Label>
                  <Select value={form.status} onValueChange={(v) => set("status", v)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="active">نشط</SelectItem><SelectItem value="paused">متوقف</SelectItem></SelectContent>
                  </Select>
                </div>
                <div><Label>أقل فترة بين فحصين (دقيقة)</Label><Input type="number" min={15} value={form.interval} onChange={(e) => set("interval", e.target.value)} /></div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div><Label>قاعدة الشحن الداخلي للقطعة (اختياري)</Label><Input type="number" min={0} step="0.01" value={form.shipAmount} onChange={(e) => set("shipAmount", e.target.value)} /></div>
                <div>
                  <Label>عملة قاعدة الشحن</Label>
                  <Select value={form.shipCurrency} onValueChange={(v) => set("shipCurrency", v)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{SUPPLIER_CURRENCIES.map((c) => <SelectItem key={c} value={c}>{CURRENCY_LABELS[c]}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">قاعدة الشحن تُستخدم فقط للمنتجات التي شحنها الداخلي «تلقائي». المراقبة الآلية تحتاج طريقة ربط مصرّحاً بها وقارئ بيانات.</p>
              <div><Label>ملاحظات</Label><Textarea value={form.notes} onChange={(e) => set("notes", e.target.value)} rows={2} /></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setForm(null)}>إلغاء</Button>
            <Button disabled={save.isPending || !form?.name.trim() || !form?.code.trim()} onClick={() => form && save.mutate(form)}>
              {save.isPending && <Loader2 className="ml-1 h-4 w-4 animate-spin" />}حفظ
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default SupplierSuppliersTab;
