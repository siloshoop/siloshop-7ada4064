import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { Loader2, ShieldCheck } from "lucide-react";
import { supplierErrorMessage, when } from "@/lib/supplierMonitor";

type Num = number | null | undefined;
interface Overview {
  settings: { master_enabled: boolean; apply_changes: boolean; tick_minutes: number; last_tick_at: string | null; worker_last_seen_at: string | null; last_tick_result: Record<string, unknown> | null };
  scheduler: { job: { schedule: string; active: boolean } | null; runs: { last_start: string | null; last_status: string | null; runs_24h: number; failed_24h: number } | null };
  links: Record<string, Num> & { last_success: string | null };
  options: Record<string, Num>;
  pricing: Record<string, Num>;
  events_24h: Record<string, Num>;
  jobs: Record<string, Num> & { oldest_queued: string | null };
}

const n = (v: Num) => Number(v ?? 0).toLocaleString("en-US");

const Stat = ({ label, value, tone }: { label: string; value: string; tone?: "warn" }) => (
  <div className="rounded-xl border bg-card p-3">
    <p className="text-xs text-muted-foreground">{label}</p>
    <p className={`mt-1 text-xl font-bold ${tone === "warn" ? "text-destructive" : ""}`}>{value}</p>
  </div>
);
const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex items-center justify-between gap-3 border-b py-2 text-sm last:border-0">
    <span className="text-muted-foreground">{label}</span>
    <span className="font-medium">{value}</span>
  </div>
);

const SupplierOverview = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState<{ master?: boolean; apply?: boolean } | null>(null);

  const overview = useQuery({
    queryKey: ["supplier-monitor", "overview"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("supplier_monitor_overview");
      if (error) throw error;
      return data as unknown as Overview;
    },
  });

  const save = useMutation({
    mutationFn: async (change: { master?: boolean; apply?: boolean; tick?: number }) => {
      const { error } = await supabase.rpc("supplier_monitor_update_settings", {
        _master: change.master ?? null, _apply: change.apply ?? null, _tick_minutes: change.tick ?? null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast({ title: "تم حفظ الإعدادات" });
      void queryClient.invalidateQueries({ queryKey: ["supplier-monitor"] });
    },
    onError: (e) => toast({ title: "تعذّر الحفظ", description: supplierErrorMessage(e), variant: "destructive" }),
  });

  if (overview.isLoading) return <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>;
  if (overview.error || !overview.data) return <p className="py-6 text-center text-sm text-destructive">{supplierErrorMessage(overview.error)}</p>;
  const d = overview.data;
  const s = d.settings;
  const runsPerDay = Math.round(1440 / s.tick_minutes);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <ShieldCheck className="h-5 w-5 text-primary" />
            حالة المراقب
            <Badge variant={s.master_enabled ? "default" : "secondary"}>{s.master_enabled ? "يعمل" : "متوقف"}</Badge>
            <Badge variant={s.apply_changes ? "destructive" : "outline"}>{s.apply_changes ? "يطبّق التغييرات" : "وضع آمن: رصد فقط"}</Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Label htmlFor="sm-master" className="font-semibold">تشغيل المراقبة في الخلفية</Label>
              <p className="text-xs text-muted-foreground">تعمل على الخادم حتى لو أُغلقت اللوحة. عند الإيقاف لا يبقى أي جدول زمني يعمل.</p>
            </div>
            <Switch id="sm-master" checked={s.master_enabled} disabled={save.isPending} onCheckedChange={(v) => setConfirm({ master: v })} />
          </div>
          <div className="flex items-start justify-between gap-4">
            <div>
              <Label htmlFor="sm-apply" className="font-semibold">تطبيق التغييرات على المنتجات</Label>
              <p className="text-xs text-muted-foreground">عند الإيقاف يُسجَّل ما كان سيتغير فقط، دون تعديل أي سعر أو مقاس أو لون.</p>
            </div>
            <Switch id="sm-apply" checked={s.apply_changes} disabled={save.isPending} onCheckedChange={(v) => setConfirm({ apply: v })} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <Label className="font-semibold">فترة الفحص</Label>
              <p className="text-xs text-muted-foreground">{runsPerDay} تشغيل في اليوم للجدول الزمني.</p>
            </div>
            <Select value={String(s.tick_minutes)} onValueChange={(v) => save.mutate({ tick: Number(v) })} disabled={save.isPending}>
              <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="15">كل 15 دقيقة</SelectItem>
                <SelectItem value="30">كل 30 دقيقة</SelectItem>
                <SelectItem value="60">كل ساعة</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="منتجات مراقَبة" value={n(d.links.products)} />
        <Stat label="روابط بمراقبة آلية" value={n(d.links.automatic)} />
        <Stat label="روابط بمراقبة يدوية" value={n(d.links.manual)} />
        <Stat label="مراقبة متوقفة مؤقتاً" value={n(d.links.paused)} />
        <Stat label="فحوص ناجحة (24 ساعة)" value={n(d.events_24h.successful_checks)} />
        <Stat label="فحوص فاشلة (24 ساعة)" value={n(d.events_24h.failed_checks)} tone={Number(d.events_24h.failed_checks) > 0 ? "warn" : undefined} />
        <Stat label="فحوص حان موعدها" value={n(d.links.due)} />
        <Stat label="مهام متأخرة" value={n(d.jobs.delayed)} tone={Number(d.jobs.delayed) > 0 ? "warn" : undefined} />
        <Stat label="تغيّرات سعر المورد (24 ساعة)" value={n(d.events_24h.price_changes)} />
        <Stat label="منتجات غير متوفرة لدى المورد" value={n(d.links.unavailable)} />
        <Stat label="مقاسات/ألوان غير متوفرة" value={n(d.options.unavailable)} />
        <Stat label="خيارات أُعيد تفعيلها (24 ساعة)" value={n(d.events_24h.options_restored)} />
        <Stat label="تحتاج مراجعة يدوية" value={n(d.links.needs_review)} tone={Number(d.links.needs_review) > 0 ? "warn" : undefined} />
        <Stat label="روابط فحصها يفشل" value={n(d.links.failing)} tone={Number(d.links.failing) > 0 ? "warn" : undefined} />
        <Stat label="منتجات قد تُباع بخسارة" value={n(d.pricing.unprofitable)} tone={Number(d.pricing.unprofitable) > 0 ? "warn" : undefined} />
        <Stat label="تغييرات بانتظار التطبيق" value={n(d.options.waiting_to_apply)} />
      </div>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">صحة النظام (أرقام فعلية من الخادم)</CardTitle></CardHeader>
        <CardContent>
          <Row label="الجدول الزمني" value={d.scheduler.job ? `${d.scheduler.job.active ? "مفعّل" : "معطّل"} (${d.scheduler.job.schedule})` : "غير موجود (المراقب متوقف)"} />
          <Row label="آخر تشغيل للجدول" value={d.scheduler.runs?.last_start ? `${when(d.scheduler.runs.last_start)} — ${d.scheduler.runs.last_status ?? ""}` : "لم يعمل بعد"} />
          <Row label="تشغيلات الجدول (24 ساعة)" value={`${n(d.scheduler.runs?.runs_24h)} — فشل ${n(d.scheduler.runs?.failed_24h)}`} />
          <Row label="آخر دورة مراقبة مكتملة" value={when(s.last_tick_at)} />
          <Row label="آخر ظهور لعامل الخلفية" value={s.worker_last_seen_at ? when(s.worker_last_seen_at) : "لم يعمل بعد"} />
          <Row label="قائمة الانتظار" value={`${n(d.jobs.queued)} بانتظار — ${n(d.jobs.running)} قيد التنفيذ`} />
          <Row label="أقدم مهمة منتظرة" value={when(d.jobs.oldest_queued)} />
          <Row label="مهام مكتملة / فاشلة (24 ساعة)" value={`${n(d.jobs.done_24h)} / ${n(d.jobs.failed_24h)}`} />
          <Row label="متوسط زمن المعالجة" value={d.jobs.avg_ms_24h != null ? `${n(d.jobs.avg_ms_24h)} مللي ثانية` : "—"} />
          <Row label="آخر فحص ناجح" value={when(d.links.last_success)} />
        </CardContent>
      </Card>

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>تأكيد التغيير</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.master === true && `سيبدأ جدول زمني على الخادم يعمل ${runsPerDay} مرة في اليوم، ما يبقي قاعدة البيانات نشطة ويزيد تكلفة التشغيل. الموردون بمراقبة يدوية لا يُقرأون آلياً؛ تصلك فقط تذكيرات بموعد الفحص. الموردون الذين يسمحون بقراءة صفحاتهم تُفحص حالة توفر منتجاتهم آلياً، ويُطلب سعر الدولار/الليرة التركية من البنك المركزي التركي كل 6 ساعات.`}
              {confirm?.master === false && "سيتوقف الجدول الزمني ولن يُفحص أي منتج في الخلفية."}
              {confirm?.apply === true && "بعد التفعيل ستُعدَّل منتجات SiloShop فعلياً: إيقاف المقاسات والألوان غير المتوفرة، وتحديث الأسعار التي وضعها «تلقائي». حالة النشر لا تتغير أبداً."}
              {confirm?.apply === false && "سيعود المراقب إلى الوضع الآمن: يرصد ويسجّل فقط دون تعديل أي منتج."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>إلغاء</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (confirm) save.mutate(confirm); setConfirm(null); }}>تأكيد</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default SupplierOverview;
