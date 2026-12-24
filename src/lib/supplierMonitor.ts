/**
 * Wording and small helpers for the Smart Supplier Monitor screens. Every rule
 * (ownership, pricing, what may change) lives in the supplier_monitor_* database
 * functions; nothing here decides anything.
 */
export const SUPPLIER_CURRENCIES = ["TRY", "USD", "SYP"] as const;
export const CURRENCY_LABELS: Record<string, string> = { TRY: "ليرة تركية", USD: "دولار", SYP: "ليرة سورية جديدة" };

export const METHOD_LABELS: Record<string, string> = {
  manual: "مراقبة يدوية",
  official_api: "واجهة رسمية (API)",
  official_feed: "ملف منتجات رسمي",
  authorized_third_party: "طرف ثالث مصرّح",
  supplier_data: "بيانات يرسلها المورد",
  public_page: "صفحة المنتج العامة (بإذن الموقع)",
};

export const EVENT_LABELS: Record<string, string> = {
  check: "فحص ناجح",
  check_failed: "فحص فاشل",
  supplier_price: "سعر المورد",
  supplier_availability: "توفر المنتج لدى المورد",
  variant_availability: "توفر مقاس/لون لدى المورد",
  variant_disabled: "إيقاف مقاس/لون",
  variant_enabled: "إعادة تفعيل مقاس/لون",
  selling_price: "سعر البيع",
  unprofitable: "تحذير خسارة",
  pricing_settings: "إعدادات التسعير",
  link_created: "ربط بالمورد",
  link_updated: "تعديل المراقبة",
  link_removed: "إزالة الربط",
  options_mapped: "مطابقة المقاسات والألوان",
  fx_rate: "سعر صرف",
  settings: "إعدادات المراقب",
  supplier_saved: "حفظ مورد",
  page_read: "قراءة صفحة المورد",
  supplier_info: "بيانات المورد (إدخال يدوي)",
  link_replaced: "استبدال رابط المورد",
  cost_source: "مصدر التكلفة",
};
export const SOURCE_LABELS: Record<string, string> = {
  page_read: "قراءة فعلية من صفحة المورد", owner_entry: "إدخال يدوي", worker: "ملف بيانات المورد",
};
/** What a supplier page did not publish in a readable way (so it has to be typed by hand). */
export const MISSING_LABELS: Record<string, string> = {
  price: "السعر", price_varies_by_option: "السعر (يختلف حسب الخيار)", availability: "حالة التوفر", sizes: "المقاسات", colors: "الألوان",
  option_availability: "توفر كل مقاس/لون", images: "الصور", description: "الوصف",
};
export const COST_SOURCE_LABELS: Record<string, string> = {
  unset: "لم يُحدَّد", only_link: "الرابط الوحيد المسعَّر", link: "رابط محدد", highest: "أعلى سعر مورد", lowest: "أقل سعر مورد",
};

export interface SupplierInfo {
  name?: string; description?: string; brand?: string; sku?: string; images?: string[]; sizes?: string[]; colors?: string[];
  options?: { key: string; size?: string; color?: string; available?: boolean | null; price?: number }[];
  price_seen?: number; currency_seen?: string; availability_seen?: boolean | null; final_url?: string; missing?: string[];
}
export interface SupplierLite { id: string; name: string; allowed_hosts: string[]; page_read_enabled: boolean }

/** The supplier whose own domains contain this address (https only); undefined when none matches. */
export const detectSupplier = <T extends SupplierLite>(rawUrl: string, suppliers: readonly T[]): T | undefined => {
  let host = "";
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "https:") return undefined;
    host = u.hostname.toLowerCase();
  } catch {
    return undefined;
  }
  return suppliers.find((s) => s.allowed_hosts.some((h) => host === h.toLowerCase() || host.endsWith(`.${h.toLowerCase()}`)));
};
export const splitList = (text: string) => text.split(/[\n,،]+/).map((x) => x.trim()).filter(Boolean);
export const RESULT_LABELS: Record<string, string> = {
  applied: "تم", observed: "رُصد فقط (لم يُطبَّق)", skipped: "تُرك (قرار يدوي)", error: "خطأ", refused: "مرفوض",
};
export const ORIGIN_LABELS: Record<string, string> = { automatic: "تلقائي", manual: "يدوي", rollback: "تراجع" };

const ERRORS: Record<string, string> = {
  NOT_AUTHORIZED: "هذه الصفحة للمالك فقط.",
  OWNERSHIP_NOT_VERIFIED: "تعذّر التأكد أن المنتج مملوك لـ SiloShop، فرُفضت العملية.",
  ownership_not_verified: "تعذّر التأكد أن المنتج مملوك لـ SiloShop، فرُفضت العملية.",
  URL_NOT_FROM_SUPPLIER: "الرابط ليس من موقع هذا المورد (يجب أن يبدأ بـ https).",
  FEED_URL_NOT_FROM_SUPPLIER: "رابط ملف البيانات ليس من نطاق هذا المورد.",
  SUPPLIER_HAS_NO_AUTOMATIC_SOURCE: "هذا المورد بمراقبة يدوية ولا يملك مصدر بيانات آلياً مصرّحاً.",
  MANUAL_MONITORING_ONLY: "هذا الرابط بمراقبة يدوية: أدخل نتيجة الفحص يدوياً.",
  MONITOR_IS_OFF: "المراقب متوقف. شغّله من «نظرة عامة» أولاً.",
  RATE_CHANGE_TOO_LARGE: "السعر الجديد يختلف كثيراً عن السابق. أكّد التغيير للمتابعة.",
  INVALID_RATE: "سعر الصرف غير صالح.",
  MANUAL_PRICE_NEEDS_MANUAL_MODE: "السعر اليدوي يُحفظ فقط عندما يكون سعر البيع «يدوي».",
  INVALID_PRICE: "السعر غير صالح.",
  ALREADY_UNDONE: "تم التراجع عن هذا التغيير من قبل.",
  VALUE_CHANGED_SINCE: "القيمة تغيّرت بعد هذا التعديل، فلا يمكن التراجع عنه تلقائياً.",
  EVENT_CANNOT_BE_UNDONE: "هذا السجل لا يمكن التراجع عنه.",
  PUBLICATION_STATUS_CHANGED: "أُلغيت العملية لأنها كانت ستغيّر حالة نشر المنتج.",
  OPTION_NOT_IN_PRODUCT: "أحد الخيارات لا يتبع هذا المنتج.",
  SHIPPING_RULE_INCOMPLETE: "قاعدة الشحن تحتاج مبلغاً وعملة معاً.",
  duplicate: "هذا الرابط مضاف لهذا المنتج من قبل.",
  LINK_NOT_FOUND: "الرابط غير موجود.",
  INVALID_INFO: "أدخل اسم المنتج لدى المورد أو أحد الحقول على الأقل.",
  COST_LINK_NOT_IN_PRODUCT: "الرابط المختار لا يتبع هذا المنتج.",
  PAGE_READ_NEEDS_HOSTS: "حدّد نطاقات موقع المورد أولاً قبل السماح بقراءة صفحاته.",
  suppliers_public_page_uses_page_reader: "طريقة «صفحة المنتج العامة» تعمل فقط مع قارئ صفحة المنتج.",
  suppliers_page_adapter_needs_permission: "قارئ صفحة المنتج يحتاج تفعيل «قراءة صفحة المنتج» لهذا المورد أولاً.",
  cost_source_not_chosen: "لهذا المنتج أكثر من رابط مورد مسعَّر. اختر «مصدر التكلفة» ليُحسب السعر.",
  cost_link_unavailable: "رابط المورد المختار كمصدر للتكلفة غير متاح أو بلا سعر مؤكَّد.",
  // reading a supplier page
  page_read_not_enabled: "قراءة صفحات هذا المورد غير مفعّلة (غير مسموحة أو غير مدعومة). أدخل البيانات يدوياً.",
  url_not_allowed: "الرابط ليس من موقع هذا المورد (يجب أن يبدأ بـ https).",
  robots_disallowed: "موقع المورد لا يسمح بقراءة هذا العنوان آلياً. أدخل البيانات يدوياً.",
  robots_unreachable: "تعذّر قراءة قواعد موقع المورد، فلم تُقرأ الصفحة.",
  blocked_by_supplier: "المورد أوقف القراءة الآلية (صفحة تحقق). لن نتجاوزها؛ أدخل البيانات يدوياً.",
  no_product_data: "الصفحة لا تنشر بيانات منتج قابلة للقراءة (قد لا يكون الرابط لمنتج).",
  response_too_large: "صفحة المورد أكبر من الحد المسموح.",
  price_missing: "السعر مفقود أو غير صالح.",
  // calculation / check problems
  pricing_not_configured: "لم تُضبط إعدادات التسعير بعد.",
  supplier_price_not_verified: "لا يوجد سعر مورد مؤكَّد بعد. أجرِ فحصاً أولاً.",
  mixed_supplier_currencies: "روابط هذا المنتج بعملات مورد مختلفة.",
  shipping_rule_missing: "الشحن «تلقائي» لكن المورد بلا قاعدة شحن معتمدة.",
  selling_currency_unsupported: "عملة بيع المنتج غير مدعومة (دولار أو ليرة سورية جديدة).",
  availability_missing: "حالة التوفر غير محددة.",
  currency_unsupported: "عملة غير مدعومة.",
  currency_mismatch: "العملة لا تطابق عملة المورد المعتمدة.",
  variants_invalid: "بيانات المقاسات/الألوان غير مكتملة.",
  incomplete_data: "بيانات ناقصة.",
  worker_timeout: "توقف الفحص قبل أن يكتمل.",
  timeout: "انتهت مهلة الاتصال بالمورد.",
  connection_failed: "تعذّر الاتصال بالمورد.",
  access_denied: "المورد رفض الوصول.",
  rate_limited: "المورد طلب تخفيف عدد الفحوص.",
  supplier_server_error: "خطأ مؤقت لدى المورد.",
  unexpected_content: "رد غير متوقع من المورد (قد تكون الصفحة تغيّرت).",
  redirect_not_followed: "المورد حوّل الطلب إلى عنوان آخر.",
  page_not_found_unverified: "العنوان غير موجود لدى المورد (لا يُعد دليلاً على عدم التوفر).",
};

export const supplierErrorMessage = (error: unknown): string => {
  const raw = typeof error === "string" ? error : String((error as { message?: string })?.message ?? "");
  if (raw.startsWith("fx_rate_missing:")) return `لا يوجد سعر صرف محفوظ للزوج ${raw.split(":")[1]}. أضفه من «أسعار الصرف».`;
  if (raw.startsWith("fx_rate_stale:")) return `سعر صرف ${raw.split(":")[1]} قديم. حدّثه من «أسعار الصرف».`;
  if (raw.includes("duplicate key")) return ERRORS.duplicate;
  const key = Object.keys(ERRORS).find((k) => raw.includes(k));
  return key ? ERRORS[key] : raw || "حدث خطأ غير متوقع.";
};

export const money = (value: unknown, currency?: string | null) => {
  if (value === null || value === undefined || value === "") return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return `${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}${currency ? ` ${currency}` : ""}`;
};
export const when = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString("ar-SY", { dateStyle: "medium", timeStyle: "short" }) : "—";

export const publicationLabel = (p?: { is_active?: boolean; moderation_status?: string; purchase_enabled?: boolean } | null) => {
  if (!p) return "—";
  if (p.moderation_status === "draft") return "مسودة";
  if (p.moderation_status === "pending") return "بانتظار المراجعة";
  if (p.moderation_status === "rejected") return "مرفوض";
  if (p.moderation_status === "archived") return "مؤرشف";
  if (!p.is_active) return "غير منشور";
  return p.purchase_enabled === false ? "منشور (الشراء متوقف)" : "منشور";
};

export interface SupplierCalculation {
  ok: boolean; error?: string; selling_currency?: string; syp_unit?: string | null;
  supplier_price?: number; supplier_currency?: string; supplier_cost?: number;
  shipping?: { mode: string; amount: number; currency: string; source: string; converted: number };
  other?: { amount: number; currency: string; converted: number };
  fx?: { pair: string; rate: number; source: string; as_of: string; reversed: boolean }[];
  fx_protection_percent?: number; total_cost?: number; margin_mode?: string; margin_percent?: number;
  cost_basis?: string; cost_supplier?: string; cost_label?: string | null; cost_link_id?: string; priced_links?: number;
  target_profit?: number; selling_price?: number; price_mode?: string; current_price?: number; current_profit?: number;
  current_margin_percent?: number | null; unprofitable?: boolean; below_target?: boolean; variants_with_own_price?: number;
}
