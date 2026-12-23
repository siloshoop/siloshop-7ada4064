import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AlertTriangle, ArrowRight, CheckCircle2, Clock, Copy, Loader2, Maximize2, Upload, Wallet, XCircle } from "lucide-react";
import qrAsset from "@/assets/sham-cash-qr.jpeg.asset.json";
import {
  SHAM_CASH_RECEIPT_BUCKET, SHAM_CASH_RECEIPT_TYPES, SHAM_CASH_RETRYABLE, SHAM_CASH_REVIEWABLE,
  SHAM_CASH_STATUS_LABELS, formatSyp, receiptFileProblem, receiptStoragePath, shamCashErrorMessage,
  type ShamCashPaymentView,
} from "@/lib/shamCash";
import { formatPrice } from "@/lib/currency";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dateTime = (iso: string) => new Date(iso).toLocaleString("ar-SY", { dateStyle: "medium", timeStyle: "short" });

const ShamCashPayment = () => {
  const { id } = useParams();
  const orderId = id && UUID.test(id) ? id : null;
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [reference, setReference] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!authLoading && !user) navigate("/auth", { replace: true });
  }, [authLoading, user, navigate]);

  const queryKey = ["sham-cash-payment", orderId, user?.id];
  const payment = useQuery({
    queryKey,
    enabled: !!orderId && !!user,
    retry: false,
    queryFn: async (): Promise<ShamCashPaymentView> => {
      // Show what is already saved; create an attempt only when none exists.
      const saved = await supabase.rpc("sham_cash_get_payment", { _order_id: orderId! });
      if (saved.error) throw saved.error;
      if (saved.data) return saved.data as unknown as ShamCashPaymentView;
      const created = await supabase.rpc("sham_cash_start_payment", { _order_id: orderId! });
      if (created.error) throw created.error;
      return created.data as unknown as ShamCashPaymentView;
    },
  });

  const restart = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("sham_cash_start_payment", { _order_id: orderId! });
      if (error) throw error;
      return data as unknown as ShamCashPaymentView;
    },
    onSuccess: (data) => queryClient.setQueryData(queryKey, data),
    onError: (error) => toast({ title: "تعذّر بدء الدفع", description: shamCashErrorMessage(error), variant: "destructive" }),
  });

  const submit = useMutation({
    mutationFn: async (): Promise<ShamCashPaymentView> => {
      const current = payment.data!;
      const path = receiptStoragePath(user!.id, current.id, file!);
      const readSaved = async () => {
        const { data } = await supabase.rpc("sham_cash_get_payment", { _order_id: orderId! });
        return (data as unknown as ShamCashPaymentView) ?? null;
      };
      try {
        // The original file is uploaded unchanged.
        const up = await supabase.storage.from(SHAM_CASH_RECEIPT_BUCKET).upload(path, file!, { upsert: false, contentType: file!.type });
        if (up.error) throw up.error;
        const { data, error } = await supabase.rpc("sham_cash_submit_receipt", {
          _attempt_id: current.id,
          _receipt_path: path,
          _transaction_reference: reference.trim() || null,
        });
        if (error) throw error;
        return data as unknown as ShamCashPaymentView;
      } catch (error) {
        // A dropped connection can hide a submission that was saved: check
        // what is actually stored before reporting a failure.
        const saved = await readSaved().catch(() => null);
        if (saved && saved.id === current.id && SHAM_CASH_REVIEWABLE.includes(saved.status)) return saved;
        throw error;
      }
    },
    onSuccess: (data) => {
      queryClient.setQueryData(queryKey, { ...data, error: undefined });
      if (data.ok === false && data.error) {
        setFormError(shamCashErrorMessage(data.error));
        return;
      }
      setFile(null);
      setFormError(null);
      toast({ title: "تم إرسال الإيصال", description: "الدفع الآن بانتظار تحقق الإدارة. لم يُؤكَّد الدفع بعد." });
    },
    onError: (error) => setFormError(shamCashErrorMessage(error)),
  });

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: `تم نسخ ${label}` });
    } catch {
      toast({ title: "تعذّر النسخ", variant: "destructive" });
    }
  };

  const onPick = (picked: File | null) => {
    setFormError(picked ? receiptFileProblem(picked) : null);
    setFile(picked);
  };

  const data = payment.data;
  const awaiting = data?.status === "awaiting_customer_transfer";
  const underReview = !!data && SHAM_CASH_REVIEWABLE.includes(data.status);
  const retryable = !!data && SHAM_CASH_RETRYABLE.includes(data.status);

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main className="flex-1 container px-4 py-6 sm:py-8 max-w-2xl space-y-4">
        <Button variant="ghost" size="sm" asChild>
          <Link to={orderId ? `/orders/${orderId}` : "/orders"}>
            <ArrowRight className="h-4 w-4 ml-1" /> العودة إلى الطلب
          </Link>
        </Button>

        <h1 className="text-xl font-bold flex items-center gap-2">
          <Wallet className="h-5 w-5 text-primary" /> الدفع عبر شام كاش
        </h1>

        {!orderId ? (
          <Card><CardContent className="p-8 text-center text-muted-foreground">الطلب غير موجود.</CardContent></Card>
        ) : payment.isLoading || authLoading ? (
          <div className="flex justify-center py-16"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
        ) : payment.isError || !data ? (
          <Card>
            <CardContent className="p-8 text-center space-y-3">
              <AlertTriangle className="h-8 w-8 mx-auto text-destructive" />
              <p>{shamCashErrorMessage(payment.error)}</p>
              <Button variant="outline" onClick={() => payment.refetch()}>إعادة المحاولة</Button>
            </CardContent>
          </Card>
        ) : (
          <>
            <Card>
              <CardContent className="p-4 space-y-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p>رقم الطلب: <span className="font-bold" dir="ltr">{data.order_number || data.order_id.slice(0, 8)}</span></p>
                  <Badge variant={data.status === "approved" ? "default" : retryable ? "destructive" : "secondary"}>
                    {SHAM_CASH_STATUS_LABELS[data.status]}
                  </Badge>
                </div>
                <div className="rounded-lg border bg-muted/40 p-3 text-center">
                  <p className="text-muted-foreground">المبلغ المطلوب تحويله</p>
                  <p className="text-2xl font-extrabold text-primary" data-testid="sham-cash-amount">{formatSyp(data.amount_syp)}</p>
                  {data.order_currency !== "SYP" && (
                    <p className="text-xs text-muted-foreground mt-1">
                      إجمالي الطلب {formatPrice(data.order_total, data.order_currency)} × سعر الصرف {Number(data.exchange_rate).toLocaleString("en-US")} — حُسب في {dateTime(data.amount_calculated_at)}
                    </p>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  مرجع عملية الدفع: <span dir="ltr" className="font-semibold">{data.payment_reference}</span>
                </p>
              </CardContent>
            </Card>

            {data.status === "approved" && (
              <Card>
                <CardContent className="p-6 text-center space-y-2">
                  <CheckCircle2 className="h-10 w-10 mx-auto text-primary" />
                  <p className="font-bold">تم التحقق من وصول المبلغ واعتماد الدفع.</p>
                  <Button asChild variant="outline"><Link to={`/orders/${data.order_id}`}>عرض الطلب</Link></Button>
                </CardContent>
              </Card>
            )}

            {underReview && (
              <Card>
                <CardContent className="p-6 text-center space-y-2">
                  <Clock className="h-10 w-10 mx-auto text-muted-foreground" />
                  <p className="font-bold">
                    {data.status === "amount_mismatch"
                      ? "المبلغ الواصل لا يطابق المبلغ المطلوب."
                      : "استلمنا إيصالك وهو بانتظار تحقق الإدارة."}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    لم يُؤكَّد الدفع بعد. سيتحقق فريق المنصة من وصول المبلغ إلى حساب شام كاش ثم نعلمك بالنتيجة.
                  </p>
                  {data.transaction_reference && (
                    <p className="text-xs text-muted-foreground">رقم العملية المُرسل: <span dir="ltr">{data.transaction_reference}</span></p>
                  )}
                </CardContent>
              </Card>
            )}

            {retryable && (
              <Card>
                <CardContent className="p-6 text-center space-y-3">
                  <XCircle className="h-10 w-10 mx-auto text-destructive" />
                  <p className="font-bold">
                    {data.status === "rejected" ? "تم رفض هذه الدفعة." : data.status === "expired" ? "انتهت مهلة هذه العملية." : "أُلغيت هذه العملية."}
                  </p>
                  {data.rejection_reason && <p className="text-sm">السبب: {data.rejection_reason}</p>}
                  <p className="text-xs text-muted-foreground">
                    إن كنت قد حوّلت مبلغاً لهذه العملية فلا تحوّل مرة أخرى وتواصل مع خدمة العملاء.
                  </p>
                  <Button onClick={() => restart.mutate()} disabled={restart.isPending}>
                    {restart.isPending && <Loader2 className="h-4 w-4 ml-1 animate-spin" />} بدء محاولة دفع جديدة
                  </Button>
                </CardContent>
              </Card>
            )}

            {awaiting && (
              <>
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-base">١. حوّل المبلغ إلى حساب المنصة</CardTitle></CardHeader>
                  <CardContent className="space-y-3 text-sm">
                    <Dialog>
                      <DialogTrigger asChild>
                        <button type="button" className="block mx-auto w-full max-w-[18rem]" aria-label="تكبير رمز شام كاش">
                          {/* The owner's original image, shown whole and never cropped or redrawn. */}
                          <img src={qrAsset.url} alt="رمز QR لحساب شام كاش الخاص بالمنصة" width={720} height={947} className="w-full h-auto rounded-xl" />
                          <span className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
                            <Maximize2 className="h-3 w-3" /> اضغط للتكبير
                          </span>
                        </button>
                      </DialogTrigger>
                      <DialogContent className="max-w-md p-3">
                        <DialogHeader><DialogTitle className="text-sm">رمز شام كاش</DialogTitle></DialogHeader>
                        <img src={qrAsset.url} alt="رمز QR لحساب شام كاش الخاص بالمنصة" width={720} height={947} className="w-full h-auto rounded-lg" />
                      </DialogContent>
                    </Dialog>

                    <div className="rounded-lg border p-3 space-y-2">
                      <p>اسم صاحب الحساب: <span className="font-bold" data-testid="sham-cash-holder">{data.account_name}</span></p>
                      {data.account_number && (
                        <div className="flex flex-wrap items-center gap-2">
                          <span>رمز الحساب:</span>
                          <span dir="ltr" className="font-semibold break-all">{data.account_number}</span>
                          <Button type="button" size="sm" variant="outline" onClick={() => copy(data.account_number!, "رمز الحساب")}>
                            <Copy className="h-3.5 w-3.5 ml-1" /> نسخ
                          </Button>
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <span>المبلغ:</span>
                        <span className="font-bold">{formatSyp(data.amount_syp)}</span>
                        <Button type="button" size="sm" variant="outline" onClick={() => copy(String(data.amount_syp), "المبلغ")}>
                          <Copy className="h-3.5 w-3.5 ml-1" /> نسخ
                        </Button>
                      </div>
                    </div>

                    <ul className="list-disc pr-5 space-y-1 text-muted-foreground">
                      <li>الرمز لا يحتوي على المبلغ؛ أدخل المبلغ بنفسك في تطبيق شام كاش كما هو تماماً بالليرة السورية.</li>
                      <li>تأكد قبل التحويل أن اسم المستلم والمبلغ مطابقان لما يظهر هنا.</li>
                      <li>صالح حتى {dateTime(data.expires_at)}.</li>
                      {data.instructions && <li>{data.instructions}</li>}
                    </ul>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-base">٢. أرسل إيصال التحويل</CardTitle></CardHeader>
                  <CardContent className="space-y-3 text-sm">
                    <div className="space-y-1.5">
                      <Label htmlFor="sham-receipt">صورة الإيصال أو لقطة الشاشة</Label>
                      <input
                        ref={fileInput}
                        id="sham-receipt"
                        type="file"
                        accept={SHAM_CASH_RECEIPT_TYPES.join(",")}
                        className="sr-only"
                        onChange={(e) => onPick(e.target.files?.[0] ?? null)}
                      />
                      <Button type="button" variant="outline" className="w-full justify-start" onClick={() => fileInput.current?.click()}>
                        <Upload className="h-4 w-4 ml-2" />
                        <span className="truncate">{file ? file.name : "اختيار ملف (صورة أو PDF حتى 5 ميغابايت)"}</span>
                      </Button>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="sham-reference">رقم العملية في شام كاش (إن وُجد)</Label>
                      <Input id="sham-reference" dir="ltr" maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)} />
                    </div>
                    {formError && <p className="text-destructive" role="alert">{formError}</p>}
                    <Button
                      className="w-full"
                      disabled={!file || !!(file && receiptFileProblem(file)) || submit.isPending}
                      onClick={() => submit.mutate()}
                    >
                      {submit.isPending && <Loader2 className="h-4 w-4 ml-1 animate-spin" />} إرسال الإيصال للتحقق
                    </Button>
                    <p className="text-xs text-muted-foreground">
                      إرسال الإيصال لا يعني تأكيد الدفع. يُعتمد الدفع فقط بعد تحقق الإدارة من وصول المبلغ.
                    </p>
                  </CardContent>
                </Card>
              </>
            )}
          </>
        )}
      </main>
      <Footer />
    </div>
  );
};

export default ShamCashPayment;
