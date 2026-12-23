/**
 * Sham Cash manual payments. Every rule (who may pay, the fixed amount, who
 * may approve) is enforced by the sham_cash_* database functions; this file
 * only carries wording and small helpers for the screens.
 */
export type ShamCashStatus =
  | "not_started"
  | "awaiting_customer_transfer"
  | "receipt_submitted"
  | "pending_admin_verification"
  | "approved"
  | "rejected"
  | "expired"
  | "cancelled"
  | "amount_mismatch"
  | "requires_admin_review";

export interface ShamCashPaymentView {
  ok: boolean;
  error?: string;
  id: string;
  order_id: string;
  order_number: string | null;
  payment_reference: string;
  status: ShamCashStatus;
  amount_syp: number;
  order_total: number;
  order_currency: string;
  exchange_rate: number;
  amount_calculated_at: string;
  expires_at: string;
  has_receipt: boolean;
  transaction_reference: string | null;
  submitted_at: string | null;
  rejection_reason: string | null;
  account_name: string | null;
  account_number: string | null;
  instructions: string | null;
}

/**
 * Sent with every order so the server knows this build can show the Sham Cash
 * payment page (pound amount, QR, receipt). Builds that do not send it are
 * refused Sham Cash orders by create_order.
 */
export const SHAM_CASH_CLIENT_FEATURES = ["sham_cash_qr_v1"];

export const SHAM_CASH_RECEIPT_BUCKET = "sham-cash-receipts";
export const SHAM_CASH_RECEIPT_MAX_BYTES = 5 * 1024 * 1024;
export const SHAM_CASH_RECEIPT_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

export const SHAM_CASH_STATUS_LABELS: Record<ShamCashStatus, string> = {
  not_started: "لم يبدأ",
  awaiting_customer_transfer: "بانتظار تحويل العميل",
  receipt_submitted: "تم إرسال الإيصال",
  pending_admin_verification: "بانتظار تحقق الإدارة",
  approved: "تم التحقق والاعتماد",
  rejected: "مرفوض",
  expired: "منتهي الصلاحية",
  cancelled: "ملغي",
  amount_mismatch: "فرق في المبلغ",
  requires_admin_review: "يتطلب مراجعة إدارية",
};

/** Statuses waiting for the owner's decision. */
export const SHAM_CASH_REVIEWABLE: ShamCashStatus[] = [
  "receipt_submitted", "pending_admin_verification", "amount_mismatch", "requires_admin_review",
];
/** Statuses after which the customer may start a fresh attempt. */
export const SHAM_CASH_RETRYABLE: ShamCashStatus[] = ["rejected", "expired", "cancelled"];

const ERRORS: Record<string, string> = {
  SHAM_CASH_DISABLED: "الدفع عبر شام كاش غير متاح حالياً.",
  SHAM_CASH_NOT_CONFIGURED: "حساب شام كاش غير مكتمل الإعداد بعد. يرجى المحاولة لاحقاً.",
  SHAM_CASH_RATE_NOT_SET: "لم يُحدَّد سعر الصرف لشام كاش بعد. يرجى المحاولة لاحقاً.",
  NOT_A_SHAM_CASH_ORDER: "هذا الطلب لا يُدفع عبر شام كاش.",
  ORDER_NOT_FOUND: "الطلب غير موجود.",
  ORDER_CANCELLED: "هذا الطلب ملغي ولا يمكن الدفع له.",
  ORDER_ALREADY_PAID: "هذا الطلب مدفوع مسبقاً.",
  ORDER_CHANGED: "تغيّر مبلغ الطلب، لذلك أُلغيت محاولة الدفع السابقة. ابدأ محاولة جديدة بالمبلغ الصحيح.",
  ORDER_AMOUNT_CHANGED: "تغيّر مبلغ الطلب بعد إنشاء عملية الدفع؛ لا يمكن اعتمادها.",
  TOO_MANY_ATTEMPTS: "تم تجاوز عدد محاولات الدفع لهذا الطلب. يرجى التواصل مع خدمة العملاء.",
  PAYMENT_EXPIRED: "انتهت مهلة هذه العملية. ابدأ محاولة دفع جديدة.",
  PAYMENT_NOT_OPEN: "لا يمكن إرسال إيصال لهذه العملية.",
  PAYMENT_NOT_FOUND: "عملية الدفع غير موجودة.",
  PAYMENT_NOT_REVIEWABLE: "لا يمكن تغيير حالة هذه العملية (منتهية أو ملغاة أو مرفوضة أو لم يُرسل إيصالها).",
  INVALID_RECEIPT: "ملف الإيصال غير صالح.",
  RECEIPT_NOT_UPLOADED: "لم يكتمل رفع الإيصال. يرجى إعادة المحاولة.",
  RECEIPT_REQUIRED: "لا يمكن الاعتماد دون إيصال.",
  INVALID_REFERENCE: "رقم العملية غير صالح. أدخل الرقم كما يظهر في شام كاش أو اتركه فارغاً.",
  DUPLICATE_REFERENCE: "رقم العملية هذا مستخدم لطلب آخر. تأكد من الرقم أو تواصل مع خدمة العملاء.",
  DUPLICATE_RECEIPT: "هذا الإيصال مستخدم لطلب آخر. ارفع إيصال هذا الطلب.",
  DUPLICATE_PAYMENT_EVIDENCE: "رقم العملية أو الإيصال معتمد مسبقاً لطلب آخر.",
  NOT_AUTHORIZED: "هذا الإجراء لمالك المنصة فقط.",
  VERIFIED_AMOUNT_REQUIRED: "أدخل المبلغ الذي وصل فعلاً إلى الحساب.",
  UNDERPAYMENT: "المبلغ الواصل أقل من المطلوب؛ لا يمكن اعتماد الدفع. سجّله كفرق في المبلغ.",
  OVERPAYMENT: "المبلغ الواصل أكبر من المطلوب؛ لا يُعتمد تلقائياً. سجّله كفرق في المبلغ للمراجعة.",
  MISMATCH_AMOUNT_REQUIRED: "أدخل المبلغ الواصل فعلاً (ويجب أن يختلف عن المبلغ المطلوب).",
  ORDER_TOTAL_INCONSISTENT: "تعذّر احتساب مبلغ هذا الطلب بدقة، لذلك لم تُنشأ عملية دفع. يرجى التواصل مع خدمة العملاء.",
  SHAM_CASH_SYP_PRICE_UNCONFIRMED: "الدفع عبر شام كاش متاح حالياً للطلبات المسعّرة بالدولار فقط.",
  SHAM_CASH_MANUAL_APPROVAL_REQUIRED: "لا يُعتمد دفع شام كاش إلا بعد تحقق المالك من وصول المبلغ.",
  INVALID_RATE: "سعر الصرف يجب أن يكون رقماً أكبر من صفر.",
  REASON_REQUIRED: "سبب الرفض مطلوب.",
  NOTES_REQUIRED: "اكتب ملاحظة توضح سبب المراجعة.",
};

export const shamCashErrorMessage = (error: unknown): string => {
  const raw = typeof error === "string" ? error : String((error as { message?: string })?.message ?? "");
  const key = Object.keys(ERRORS).find((k) => raw.includes(k));
  return key ? ERRORS[key] : "تعذّر إتمام العملية. تحقق من الاتصال ثم أعد المحاولة.";
};

/** Whole Syrian pounds, e.g. «247,500 ل.س». */
export const formatSyp = (amount: number | string | null | undefined): string =>
  `${Number(amount ?? 0).toLocaleString("en-US", { maximumFractionDigits: 0 })} ل.س`;

/** Why a chosen receipt file cannot be used, or null when it is fine. */
export const receiptFileProblem = (file: { size: number; type: string }): string | null => {
  if (!SHAM_CASH_RECEIPT_TYPES.includes(file.type)) return "الصيغ المقبولة: صورة (JPG، PNG، WEBP) أو ملف PDF.";
  if (file.size > SHAM_CASH_RECEIPT_MAX_BYTES) return "حجم الإيصال يجب ألا يتجاوز 5 ميغابايت.";
  if (file.size === 0) return "الملف فارغ.";
  return null;
};

/** Storage path: the customer's own folder, then the payment attempt. */
export const receiptStoragePath = (userId: string, attemptId: string, file: { name: string; type: string }): string => {
  const fromType = file.type === "application/pdf" ? "pdf" : file.type.split("/")[1] === "jpeg" ? "jpg" : file.type.split("/")[1];
  const ext = (fromType || file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "");
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${userId}/${attemptId}/${unique}.${ext}`;
};
