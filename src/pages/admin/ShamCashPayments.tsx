import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import AdminLayout from "@/components/admin/AdminLayout";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { AlertTriangle, FileImage, History, Loader2 } from "lucide-react";
import {
  SHAM_CASH_RECEIPT_BUCKET, SHAM_CASH_REVIEWABLE, SHAM_CASH_STATUS_LABELS, formatSyp, shamCashErrorMessage,
  type ShamCashStatus,
} from "@/lib/shamCash";
import { formatPrice } from "@/lib/currency";

interface AdminShamCashRow {
  id: string;
  order_id: string;
  order_number: string | null;
  order_status: string | null;
  order_payment_status: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  payment_reference: string;
  status: ShamCashStatus;
  amount_syp: number;
  order_total: number;
  order_currency: string;
  exchange_rate: number;
  expires_at: string;
  receipt_path: string | null;
  transaction_reference: string | null;
  submitted_at: string | null;
  verified_amount_syp: number | null;
  reviewed_at: string | null;
  reviewed_by_name: string | null;
  rejection_reason: string | null;
  admin_notes: string | null;
  created_at: string;
}

type Decision = "approve" | "reject" | "amount_mismatch" | "needs_review";
const PAGE = 20;
const FILTERS: { value: string; label: string }[] = [
  { value: "needs_action", label: "بانتظار التحقق" },
  { value: "approved", label: "معتمدة" },
  { value: "rejected", label: "مرفوضة" },
  { value: "awaiting_customer_transfer", label: "بانتظار التحويل" },
  { value: "all", label: "الكل" },
];
const DECISION_TITLES: Record<Decision, string> = {
  approve: "اعتماد الدفع",
  reject: "رفض الدفع",
  amount_mismatch: "تسجيل فرق في المبلغ",
  needs_review: "تحويل للمراجعة الإدارية",
};
const EVENT_LABELS: Record<string, string> = {
  created: "إنشاء عملية الدفع",
  receipt_submitted: "إرسال الإيصال",
  approved: "اعتماد الدفع",
  approve: "اعتماد الدفع",
  reject: "رفض الدفع",
  amount_mismatch: "تسجيل فرق في المبلغ",
  needs_review: "تحويل للمراجعة",
  expired: "انتهاء المهلة",
  order_changed: "تغيّر الطلب أو إلغاؤه",
  duplicate_reference_blocked: "منع رقم عملية مكرر",
  duplicate_receipt_blocked: "منع إيصال مكرر",
};
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("ar-SY", { dateStyle: "medium", timeStyle: "short" }) : "—");

const ShamCashPayments = () => {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const filter = FILTERS.some((f) => f.value === params.get("status")) ? params.get("status")! : "needs_action";
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1);

  const [dialog, setDialog] = useState<{ row: AdminShamCashRow; decision: Decision } | null>(null);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ url: string; pdf: boolean } | null>(null);
  const [historyFor, setHistoryFor] = useState<AdminShamCashRow | null>(null);

  const list = useQuery({
    queryKey: ["admin-sham-cash-payments", filter, page],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("admin_list_sham_cash_payments", {
        _status: filter === "all" ? null : filter,
        _limit: PAGE,
        _offset: (page - 1) * PAGE,
      });
      if (error) throw error;
      return data as unknown as { rows: AdminShamCashRow[]; total: number };
    },
  });

  const history = useQuery({
    queryKey: ["admin-sham-cash-events", historyFor?.id],
    enabled: !!historyFor,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sham_cash_payment_events")
        .select("id, action, actor_role, from_status, to_status, details, created_at")
        .eq("attempt_id", historyFor!.id)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
  });

  const decide = useMutation({
    mutationFn: async () => {
      const parsed = amount.trim() === "" ? null : Number(amount);
      const { data, error } = await supabase.rpc("sham_cash_review_payment", {
        _attempt_id: dialog!.row.id,
        _decision: dialog!.decision,
        _verified_amount: parsed !== null && Number.isFinite(parsed) ? parsed : null,
        _reason: reason.trim() || null,
        _notes: notes.trim() || null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      toast({ title: "تم حفظ القرار" });
      setDialog(null);
      void queryClient.invalidateQueries({ queryKey: ["admin-sham-cash-payments"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-sham-cash-events"] });
    },
    onError: (error) => {
      setDialogError(shamCashErrorMessage(error));
      // The decision may have been saved even if the reply was lost.
      void queryClient.invalidateQueries({ queryKey: ["admin-sham-cash-payments"] });
    },
  });

  const openDialog = (row: AdminShamCashRow, decision: Decision) => {
    setAmount(""); setReason(""); setNotes(""); setConfirmed(false); setDialogError(null);
    setDialog({ row, decision });
  };

  const openReceipt = async (row: AdminShamCashRow) => {
    const { data, error } = await supabase.storage.from(SHAM_CASH_RECEIPT_BUCKET).createSignedUrl(row.receipt_path!, 300);
    if (error || !data?.signedUrl) {
      toast({ title: "تعذّر فتح الإيصال", variant: "destructive" });
      return;
    }
    setReceipt({ url: data.signedUrl, pdf: row.receipt_path!.toLowerCase().endsWith(".pdf") });
  };

  const setFilter = (value: string) =>
    setParams((prev) => { const next = new URLSearchParams(prev); next.set("status", value); next.delete("page"); return next; });
  const setPage = (value: number) =>
    setParams((prev) => { const next = new URLSearchParams(prev); next.set("page", String(value)); return next; });

  const rows = list.data?.rows ?? [];
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const needsAmount = dialog?.decision === "approve" || dialog?.decision === "amount_mismatch";
  const canSave = !!dialog && !decide.isPending && (
    dialog.decision === "approve" ? confirmed && amount.trim() !== ""
      : dialog.decision === "reject" ? reason.trim() !== ""
      : dialog.decision === "amount_mismatch" ? amount.trim() !== ""
      : notes.trim() !== ""
  );

  return (
    <AdminLayout
      title="مدفوعات شام كاش"
      description="اعتمد الدفع فقط بعد أن تتأكد بنفسك من وصول المبلغ الصحيح إلى حساب شام كاش. الإيصال وحده ليس دليلاً على وصول المال."
      actions={
        <Tabs value={filter} onValueChange={setFilter}>
          <TabsList className="h-auto flex-wrap">
            {FILTERS.map((f) => <TabsTrigger key={f.value} value={f.value}>{f.label}</TabsTrigger>)}
          </TabsList>
        </Tabs>
      }
    >
      {list.isLoading ? (
        <div className="flex justify-center py-16"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
      ) : list.isError ? (
        <Card><CardContent className="p-10 text-center space-y-3">
          <AlertTriangle className="h-8 w-8 mx-auto text-destructive" />
          <p>{shamCashErrorMessage(list.error)}</p>
          <Button variant="outline" onClick={() => list.refetch()}>إعادة المحاولة</Button>
        </CardContent></Card>
      ) : rows.length === 0 ? (
        <Card><CardContent className="p-10 text-center text-muted-foreground">لا توجد مدفوعات في هذه القائمة</CardContent></Card>
      ) : (
        <div className="space-y-3">
          {rows.map((r) => {
            const reviewable = SHAM_CASH_REVIEWABLE.includes(r.status);
            return (
              <Card key={r.id}>
                <CardContent className="p-4 space-y-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-bold">
                        الطلب <span dir="ltr">{r.order_number || r.order_id.slice(0, 8)}</span>
                      </p>
                      <p className="text-xs text-muted-foreground truncate">
                        {r.customer_name || "عميل"}{r.customer_phone ? <> · <span dir="ltr">{r.customer_phone}</span></> : null}
                      </p>
                    </div>
                    <Badge variant={r.status === "approved" ? "default" : ["rejected", "expired", "cancelled"].includes(r.status) ? "destructive" : "secondary"}>
                      {SHAM_CASH_STATUS_LABELS[r.status]}
                    </Badge>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-2">
                    <p>المبلغ المطلوب: <span className="font-extrabold text-primary">{formatSyp(r.amount_syp)}</span></p>
                    <p className="text-muted-foreground">
                      إجمالي الطلب: {formatPrice(r.order_total, r.order_currency)}
                      {r.order_currency !== "SYP" && <> × {Number(r.exchange_rate).toLocaleString("en-US")} — {new Date(r.created_at).toLocaleString("ar-SY", { dateStyle: "medium", timeStyle: "short" })}</>}
                    </p>
                    <p>رقم العملية من العميل: <span dir="ltr" className="font-semibold">{r.transaction_reference || "—"}</span></p>
                    <p>مرجع المنصة: <span dir="ltr">{r.payment_reference}</span></p>
                    <p>إرسال الإيصال: {when(r.submitted_at)}</p>
                    <p>حالة الطلب: {r.order_status || "—"} / الدفع: {r.order_payment_status || "—"}</p>
                    {r.verified_amount_syp != null && <p>المبلغ المُتحقَّق منه: <span className="font-semibold">{formatSyp(r.verified_amount_syp)}</span></p>}
                    {r.reviewed_at && <p>المراجعة: {when(r.reviewed_at)}{r.reviewed_by_name ? ` — ${r.reviewed_by_name}` : ""}</p>}
                  </div>
                  {r.rejection_reason && <p className="text-destructive">سبب الرفض: {r.rejection_reason}</p>}
                  {r.admin_notes && <p className="rounded bg-muted/50 p-2">ملاحظات: {r.admin_notes}</p>}

                  <div className="flex flex-wrap gap-2">
                    {r.receipt_path && (
                      <Button size="sm" variant="outline" onClick={() => openReceipt(r)}>
                        <FileImage className="h-4 w-4 ml-1" /> عرض الإيصال
                      </Button>
                    )}
                    <Button size="sm" variant="outline" onClick={() => setHistoryFor(r)}>
                      <History className="h-4 w-4 ml-1" /> السجل
                    </Button>
                    <Button asChild size="sm" variant="outline">
                      <Link to={`/admin/orders?order=${r.order_id}`}>الطلب</Link>
                    </Button>
                    {reviewable && (
                      <>
                        <Button size="sm" onClick={() => openDialog(r, "approve")}>اعتماد</Button>
                        <Button size="sm" variant="destructive" onClick={() => openDialog(r, "reject")}>رفض</Button>
                        <Button size="sm" variant="secondary" onClick={() => openDialog(r, "amount_mismatch")}>فرق في المبلغ</Button>
                        {r.status !== "requires_admin_review" && (
                          <Button size="sm" variant="secondary" onClick={() => openDialog(r, "needs_review")}>للمراجعة</Button>
                        )}
                      </>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
          {pages > 1 && (
            <div className="flex items-center justify-center gap-3 pt-2">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>السابق</Button>
              <span className="text-sm text-muted-foreground">{page} / {pages}</span>
              <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>التالي</Button>
            </div>
          )}
        </div>
      )}

      <Dialog open={!!dialog} onOpenChange={(open) => { if (!open && !decide.isPending) setDialog(null); }}>
        <DialogContent>
          {dialog && (
            <>
              <DialogHeader><DialogTitle>{DECISION_TITLES[dialog.decision]}</DialogTitle></DialogHeader>
              <div className="space-y-3 text-sm">
                <p>
                  الطلب <span dir="ltr" className="font-semibold">{dialog.row.order_number}</span> — المبلغ المطلوب{" "}
                  <span className="font-extrabold text-primary">{formatSyp(dialog.row.amount_syp)}</span>
                </p>
                {needsAmount && (
                  <div className="space-y-1.5">
                    <Label htmlFor="sc-amount">المبلغ الذي وصل فعلاً إلى الحساب (ل.س)</Label>
                    <Input id="sc-amount" dir="ltr" inputMode="numeric" value={amount}
                      onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} />
                    {dialog.decision === "approve" && (
                      <p className="text-xs text-muted-foreground">لا يُعتمد الدفع إلا إذا طابق المبلغ الواصل المبلغ المطلوب تماماً.</p>
                    )}
                  </div>
                )}
                {dialog.decision === "reject" && (
                  <div className="space-y-1.5">
                    <Label htmlFor="sc-reason">سبب الرفض (يظهر للعميل)</Label>
                    <Textarea id="sc-reason" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label htmlFor="sc-notes">ملاحظات إدارية (لا تظهر للعميل)</Label>
                  <Textarea id="sc-notes" rows={2} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
                </div>
                {dialog.decision === "approve" && (
                  <label className="flex items-start gap-2 rounded-lg border p-3">
                    <Checkbox checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} className="mt-0.5" />
                    <span>تحققت بنفسي من وصول هذا المبلغ إلى حساب شام كاش، ولم أعتمد على صورة الإيصال فقط.</span>
                  </label>
                )}
                {dialogError && <p className="text-destructive" role="alert">{dialogError}</p>}
              </div>
              <DialogFooter className="gap-2">
                <Button variant="outline" onClick={() => setDialog(null)} disabled={decide.isPending}>إلغاء</Button>
                <Button
                  variant={dialog.decision === "reject" ? "destructive" : "default"}
                  disabled={!canSave}
                  onClick={() => { setDialogError(null); decide.mutate(); }}
                >
                  {decide.isPending && <Loader2 className="h-4 w-4 ml-1 animate-spin" />} تأكيد
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!receipt} onOpenChange={(open) => { if (!open) setReceipt(null); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>إيصال الدفع</DialogTitle></DialogHeader>
          {receipt && (receipt.pdf ? (
            <Button asChild variant="outline"><a href={receipt.url} target="_blank" rel="noopener noreferrer">فتح ملف PDF</a></Button>
          ) : (
            <img src={receipt.url} alt="إيصال الدفع المرفوع من العميل" className="w-full h-auto max-h-[70vh] object-contain rounded" />
          ))}
        </DialogContent>
      </Dialog>

      <Dialog open={!!historyFor} onOpenChange={(open) => { if (!open) setHistoryFor(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>سجل عملية الدفع</DialogTitle></DialogHeader>
          {history.isLoading ? (
            <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
          ) : history.isError ? (
            <p className="text-destructive text-sm">تعذّر تحميل السجل.</p>
          ) : (
            <ol className="space-y-2 text-sm max-h-[60vh] overflow-y-auto">
              {(history.data ?? []).map((e) => (
                <li key={e.id} className="rounded border p-2">
                  <p className="font-semibold">{EVENT_LABELS[e.action] ?? e.action}</p>
                  <p className="text-xs text-muted-foreground">
                    {when(e.created_at)} · {e.actor_role === "owner" ? "المالك" : e.actor_role === "customer" ? "العميل" : "النظام"}
                    {e.to_status ? ` · ${SHAM_CASH_STATUS_LABELS[e.to_status as ShamCashStatus] ?? e.to_status}` : ""}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </DialogContent>
      </Dialog>
    </AdminLayout>
  );
};

export default ShamCashPayments;
