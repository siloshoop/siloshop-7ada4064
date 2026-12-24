import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { Loader2 } from "lucide-react";
import { CURRENCY_LABELS, SUPPLIER_CURRENCIES, supplierErrorMessage, when } from "@/lib/supplierMonitor";

interface Rate { id: number; base_currency: string; quote_currency: string; rate: number; source: string; note: string | null; effective_at: string }
const SOURCE: Record<string, string> = { manual: "إدخال يدوي", tcmb: "البنك المركزي التركي" };

const SupplierRatesTab = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [base, setBase] = useState("USD");
  const [quote, setQuote] = useState("TRY");
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [confirmLarge, setConfirmLarge] = useState(false);

  const rates = useQuery({
    queryKey: ["supplier-monitor", "rates"],
    queryFn: async () => {
      const { data, error } = await supabase.from("supplier_fx_rates").select("id, base_currency, quote_currency, rate, source, note, effective_at")
        .order("effective_at", { ascending: false }).order("id", { ascending: false }).limit(60);
      if (error) throw error;
      return (data ?? []) as unknown as Rate[];
    },
  });
  const done = (title: string) => {
    toast({ title });
    setValue(""); setNote("");
    void queryClient.invalidateQueries({ queryKey: ["supplier-monitor"] });
  };

  const save = useMutation({
    mutationFn: async (confirmed: boolean) => {
      const { error } = await supabase.rpc("supplier_monitor_set_fx_rate", { _base: base, _quote: quote, _rate: Number(value), _note: note, _confirm_large_change: confirmed });
      if (error) throw error;
    },
    onSuccess: () => done("تم حفظ سعر الصرف وأُعيد حساب التكاليف"),
    onError: (e) => {
      if (String((e as { message?: string })?.message ?? "").includes("RATE_CHANGE_TOO_LARGE")) { setConfirmLarge(true); return; }
      toast({ title: "تعذّر حفظ السعر", description: supplierErrorMessage(e), variant: "destructive" });
    },
  });

  const fetchTcmb = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("supplier-monitor-worker", { body: { action: "fx_tcmb" } });
      if (error) throw new Error(error instanceof FunctionsHttpError ? await error.context.text() : error.message);
      return data as { rate: number; date: string };
    },
    onSuccess: (d) => done(`سعر البنك المركزي التركي: 1 دولار = ${d.rate} ليرة تركية (${d.date})`),
    onError: (e) => toast({ title: "تعذّر جلب السعر", description: String((e as Error).message).slice(0, 200), variant: "destructive" }),
  });

  const latest = new Map<string, Rate>();
  for (const r of rates.data ?? []) if (!latest.has(`${r.base_currency}/${r.quote_currency}`)) latest.set(`${r.base_currency}/${r.quote_currency}`, r);
  const parsed = Number(value);
  const valid = base !== quote && value.trim() !== "" && Number.isFinite(parsed) && parsed > 0;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">الأسعار السارية</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <p className="text-xs text-muted-foreground">
            «ليرة سورية» هنا تعني الليرة السورية الجديدة فقط. هذه الأسعار خاصة بحساب تكلفة منتجات SiloShop ولا تغيّر سعر شام كاش (145) ولا أي سعر منتج لبائع.
          </p>
          {latest.size === 0 && !rates.isLoading && <p className="text-sm text-muted-foreground">لا توجد أسعار محفوظة بعد. لا يُحسب أي سعر تلقائي بدون سعر صرف محفوظ.</p>}
          {[...latest.values()].map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2 text-sm">
              <span className="font-semibold">1 {CURRENCY_LABELS[r.base_currency]} = {Number(r.rate).toLocaleString("en-US", { maximumFractionDigits: 6 })} {CURRENCY_LABELS[r.quote_currency]}</span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground"><Badge variant="outline">{SOURCE[r.source] ?? r.source}</Badge>{when(r.effective_at)}</span>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">إضافة سعر صرف</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-4">
            <div>
              <Label>من (1 وحدة)</Label>
              <Select value={base} onValueChange={setBase}><SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{SUPPLIER_CURRENCIES.map((c) => <SelectItem key={c} value={c}>{CURRENCY_LABELS[c]}</SelectItem>)}</SelectContent></Select>
            </div>
            <div>
              <Label>إلى</Label>
              <Select value={quote} onValueChange={setQuote}><SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{SUPPLIER_CURRENCIES.map((c) => <SelectItem key={c} value={c}>{CURRENCY_LABELS[c]}</SelectItem>)}</SelectContent></Select>
            </div>
            <div><Label>السعر</Label><Input type="number" min={0} step="any" dir="ltr" value={value} onChange={(e) => setValue(e.target.value)} /></div>
            <div><Label>ملاحظة / المصدر</Label><Input value={note} onChange={(e) => setNote(e.target.value)} /></div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!valid || save.isPending} onClick={() => save.mutate(false)}>
              {save.isPending && <Loader2 className="ml-1 h-4 w-4 animate-spin" />}حفظ كسعر يدوي
            </Button>
            <Button variant="outline" disabled={fetchTcmb.isPending} onClick={() => fetchTcmb.mutate()}>
              {fetchTcmb.isPending && <Loader2 className="ml-1 h-4 w-4 animate-spin" />}جلب سعر الدولار/الليرة التركية من البنك المركزي التركي
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">سجل الأسعار (لا يُحذف ولا يُعدَّل)</CardTitle></CardHeader>
        <CardContent className="space-y-1">
          {rates.isLoading && <Loader2 className="mx-auto h-5 w-5 animate-spin text-primary" />}
          {rates.data?.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-b py-1.5 text-sm last:border-0">
              <span dir="ltr">{r.base_currency}/{r.quote_currency} = {Number(r.rate).toLocaleString("en-US", { maximumFractionDigits: 6 })}</span>
              <span className="text-xs text-muted-foreground">{SOURCE[r.source] ?? r.source}{r.note ? ` — ${r.note}` : ""} — {when(r.effective_at)}</span>
            </div>
          ))}
        </CardContent>
      </Card>

      <AlertDialog open={confirmLarge} onOpenChange={setConfirmLarge}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>السعر يختلف كثيراً عن السابق</AlertDialogTitle>
            <AlertDialogDescription>السعر الجديد ضعف السابق أو نصفه على الأقل. تأكد أنه بالليرة السورية الجديدة وأنه ليس خطأ إدخال.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>إلغاء</AlertDialogCancel>
            <AlertDialogAction onClick={() => save.mutate(true)}>تأكيد الحفظ</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default SupplierRatesTab;
