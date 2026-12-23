import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { ArrowLeftRight, Loader2 } from "lucide-react";
import { shamCashErrorMessage } from "@/lib/shamCash";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const rateText = (value: number | string) => Number(value).toLocaleString("en-US", { maximumFractionDigits: 4 });
const when = (iso: string) => new Date(iso).toLocaleString("ar-SY", { dateStyle: "medium", timeStyle: "short" });

/**
 * Dollar-to-pound rate for Sham Cash payments of platform-owned products only.
 * The database function is the only writer and keeps the history; payments
 * already created keep the rate they were calculated with.
 */
const ShamCashExchangeRate = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [value, setValue] = useState("");
  const [confirmLarge, setConfirmLarge] = useState(false);

  const rates = useQuery({
    queryKey: ["sham-cash-exchange-rates"],
    queryFn: async () => {
      const [current, history] = await Promise.all([
        supabase.from("platform_payment_settings").select("sham_cash_usd_to_syp_rate").eq("id", 1).maybeSingle(),
        supabase
          .from("sham_cash_exchange_rates")
          .select("id, usd_to_syp_rate, previous_rate, effective_from")
          .order("effective_from", { ascending: false })
          .order("id", { ascending: false })
          .limit(30),
      ]);
      if (current.error) throw current.error;
      if (history.error) throw history.error;
      return { current: current.data?.sham_cash_usd_to_syp_rate ?? null, history: history.data ?? [] };
    },
  });

  const save = useMutation({
    mutationFn: async (confirmed: boolean) => {
      const { data, error } = await supabase.rpc("sham_cash_set_exchange_rate", {
        _rate: Number(value),
        _confirm_large_change: confirmed,
      });
      if (error) throw error;
      return data as { changed: boolean };
    },
    onSuccess: (data) => {
      toast({
        title: data.changed ? "تم حفظ السعر وتفعيله" : "السعر لم يتغير",
        description: data.changed ? "يُطبَّق على عمليات الدفع الجديدة فقط." : undefined,
      });
      setValue("");
      void queryClient.invalidateQueries({ queryKey: ["sham-cash-exchange-rates"] });
    },
    onError: (error) => {
      // The database refuses a tenfold jump or drop until the owner confirms it.
      if (String((error as { message?: string })?.message ?? "").includes("RATE_CHANGE_TOO_LARGE")) {
        setConfirmLarge(true);
        return;
      }
      toast({ title: "تعذّر حفظ السعر", description: shamCashErrorMessage(error), variant: "destructive" });
    },
  });

  const parsed = Number(value);
  const valid = value.trim() !== "" && Number.isFinite(parsed) && parsed > 0 && parsed <= 10_000_000;

  return (
    <Card className="mb-4">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <ArrowLeftRight className="h-4 w-4 text-primary" /> سعر صرف الدولار لشام كاش
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {rates.isLoading ? (
          <div className="flex justify-center py-4"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
        ) : rates.isError ? (
          <div className="space-y-2">
            <p className="text-destructive">تعذّر تحميل سعر الصرف.</p>
            <Button size="sm" variant="outline" onClick={() => rates.refetch()}>إعادة المحاولة</Button>
          </div>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              يُستخدم فقط لتحويل طلبات منتجات المنصة المسعّرة بالدولار إلى الليرة السورية الجديدة عند الدفع عبر شام كاش.
              لا يغيّر أسعار المنتجات ولا يخص البائعين، وعمليات الدفع القائمة تبقى على السعر الذي حُسبت به.
            </p>
            <div className="rounded-lg border bg-muted/40 p-3">
              <p className="text-muted-foreground">السعر الحالي</p>
              <p className="text-lg font-extrabold" data-testid="sham-cash-current-rate">
                {rates.data?.current != null ? `1 $ = ${rateText(rates.data.current)} ل.س` : "غير محدد"}
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1.5 flex-1 min-w-[10rem]">
                <Label htmlFor="sham-new-rate">سعر جديد (ليرة سورية جديدة لكل 1$)</Label>
                <Input
                  id="sham-new-rate"
                  dir="ltr"
                  inputMode="decimal"
                  value={value}
                  onChange={(e) => setValue(e.target.value.replace(/[^\d.]/g, ""))}
                />
              </div>
              <Button disabled={!valid || save.isPending} onClick={() => save.mutate(false)}>
                {save.isPending && <Loader2 className="h-4 w-4 ml-1 animate-spin" />} حفظ وتفعيل
              </Button>
            </div>
            <div>
              <p className="font-semibold mb-1.5">الأسعار السابقة</p>
              {rates.data!.history.length === 0 ? (
                <p className="text-muted-foreground">لا يوجد سجل بعد.</p>
              ) : (
                <ul className="divide-y rounded-lg border max-h-56 overflow-y-auto">
                  {rates.data!.history.map((h, i) => (
                    <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <span className="font-semibold" dir="ltr">{rateText(h.usd_to_syp_rate)}</span>
                      <span className="text-xs text-muted-foreground">
                        {i === 0 ? "ساري منذ " : "من "}{when(h.effective_from)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </CardContent>
      <AlertDialog open={confirmLarge} onOpenChange={setConfirmLarge}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>تغيير كبير في سعر الصرف</AlertDialogTitle>
            <AlertDialogDescription>
              السعر الجديد ({value}) يختلف عن السعر الحالي
              {rates.data?.current != null ? ` (${rateText(rates.data.current)})` : ""} بعشرة أضعاف أو أكثر. تأكد أن الرقم
              بالليرة السورية الجديدة وليس بالليرة القديمة (فرق مئة ضعف) قبل المتابعة.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel>إلغاء</AlertDialogCancel>
            <AlertDialogAction onClick={() => save.mutate(true)}>نعم، السعر صحيح</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
};

export default ShamCashExchangeRate;
