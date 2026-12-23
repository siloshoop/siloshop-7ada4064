import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Wallet } from "lucide-react";

/**
 * Sham Cash account of the platform owner. Platform products are paid with
 * Sham Cash only, and always to this single account. Only super admins can
 * change it (enforced by RLS on platform_payment_settings).
 */
const PlatformShamCashSettings = () => {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    sham_cash_account_name: "",
    sham_cash_account_number: "",
    instructions: "",
    is_active: true,
    sham_cash_enabled: true,
    cod_enabled: false,
    rate: "",
    window_hours: "24",
  });

  useEffect(() => {
    void (async () => {
      const { data } = await supabase
        .from("platform_payment_settings")
        .select("sham_cash_account_name, sham_cash_account_number, instructions, is_active, sham_cash_enabled, cod_enabled, sham_cash_usd_to_syp_rate, sham_cash_payment_window_hours")
        .eq("id", 1)
        .maybeSingle();
      if (data) {
        setForm({
          sham_cash_account_name: data.sham_cash_account_name ?? "",
          sham_cash_account_number: data.sham_cash_account_number ?? "",
          instructions: data.instructions ?? "",
          is_active: data.is_active ?? true,
          sham_cash_enabled: data.sham_cash_enabled ?? true,
          cod_enabled: data.cod_enabled ?? false,
          rate: data.sham_cash_usd_to_syp_rate != null ? String(data.sham_cash_usd_to_syp_rate) : "",
          window_hours: String(data.sham_cash_payment_window_hours ?? 24),
        });
      }
      setLoading(false);
    })();
  }, []);

  const save = async () => {
    const { rate, window_hours, ...rest } = form;
    const rateValue = rate.trim() === "" ? null : Number(rate);
    const hours = Number.parseInt(window_hours, 10);
    if ((rateValue !== null && !(rateValue > 0)) || !(hours >= 1 && hours <= 168)) {
      toast({ title: "قيمة غير صالحة", description: "سعر الصرف يجب أن يكون أكبر من صفر، ومهلة الدفع بين 1 و168 ساعة.", variant: "destructive" });
      return;
    }
    setSaving(true);
    const { error } = await supabase
      .from("platform_payment_settings")
      .update({ ...rest, sham_cash_usd_to_syp_rate: rateValue, sham_cash_payment_window_hours: hours })
      .eq("id", 1);
    setSaving(false);
    if (error) {
      toast({ title: "فشل الحفظ", description: error.message, variant: "destructive" });
      return;
    }
    toast({ title: "تم الحفظ", description: "تم تحديث حساب شام كاش للمنصة." });
  };

  return (
    <Card className="mb-4">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Wallet className="h-4 w-4 text-primary" /> حساب شام كاش للمنصة
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {loading ? (
          <div className="flex justify-center py-4">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
          </div>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              جميع مدفوعات منتجات المنصة تُحوَّل إلى هذا الحساب فقط. البائعون لا يمكنهم ربط شام كاش أو
              تعديل طرق الدفع.
            </p>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="sham-name">اسم صاحب الحساب</Label>
                <Input
                  id="sham-name"
                  value={form.sham_cash_account_name}
                  onChange={(e) => setForm({ ...form, sham_cash_account_name: e.target.value })}
                  maxLength={120}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sham-number">رقم محفظة شام كاش</Label>
                <Input
                  id="sham-number"
                  dir="ltr"
                  value={form.sham_cash_account_number}
                  onChange={(e) => setForm({ ...form, sham_cash_account_number: e.target.value })}
                  maxLength={60}
                />
              </div>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="sham-rate">سعر صرف الدولار لشام كاش (ل.س لكل 1$)</Label>
                <Input
                  id="sham-rate"
                  dir="ltr"
                  inputMode="decimal"
                  value={form.rate}
                  onChange={(e) => setForm({ ...form, rate: e.target.value.replace(/[^\d.]/g, "") })}
                />
                <p className="text-xs text-muted-foreground">
                  يُستخدم فقط لحساب مبلغ شام كاش بالليرة لطلبات منتجات المنصة المسعّرة بالدولار، ويُثبَّت مع كل عملية دفع عند إنشائها.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sham-window">مهلة الدفع (بالساعات)</Label>
                <Input
                  id="sham-window"
                  dir="ltr"
                  inputMode="numeric"
                  value={form.window_hours}
                  onChange={(e) => setForm({ ...form, window_hours: e.target.value.replace(/\D/g, "") })}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sham-instructions">تعليمات الدفع للعميل</Label>
              <Textarea
                id="sham-instructions"
                value={form.instructions}
                onChange={(e) => setForm({ ...form, instructions: e.target.value })}
                maxLength={500}
                rows={3}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">تمكين الدفع عبر شام كاش</p>
                <p className="text-xs text-muted-foreground">يظهر الحساب للعملاء عند إتمام طلب منتجات المنصة</p>
              </div>
              <Switch
                checked={form.is_active}
                onCheckedChange={(v) => setForm({ ...form, is_active: v })}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">شام كاش لمنتجات المنصة</p>
                <p className="text-xs text-muted-foreground">إظهار شام كاش كطريقة دفع للعميل عند شراء منتجات المنصة</p>
              </div>
              <Switch
                checked={form.sham_cash_enabled}
                onCheckedChange={(v) => setForm({ ...form, sham_cash_enabled: v })}
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">الدفع عند الاستلام لمنتجات المنصة</p>
                <p className="text-xs text-muted-foreground">السماح للعميل بالدفع نقداً عند الاستلام لمنتجات المنصة فقط</p>
              </div>
              <Switch
                checked={form.cod_enabled}
                onCheckedChange={(v) => setForm({ ...form, cod_enabled: v })}
              />
            </div>
            <Button onClick={save} disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 ml-1 animate-spin" />} حفظ
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default PlatformShamCashSettings;
