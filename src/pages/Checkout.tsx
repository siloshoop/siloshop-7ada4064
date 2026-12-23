import { useEffect, useState } from "react";
import { formatVariantLabel } from "@/lib/variantRequirement";
import { Navigate, useNavigate } from "react-router-dom";
import { z } from "zod";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { quoteCoupon, couponErrorMessage, couponErrorFromMessage, saveAppliedCouponCode, loadAppliedCouponCode } from "@/lib/couponQuote";
import { fetchActiveDeals, fetchQuantityTiers, tierPercent } from "@/lib/dealPricing";
import { quoteListingPrice } from "@/lib/listingSections";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { Loader2, ShoppingCart, Tag, MapPin, Plus, Truck, Wallet, Banknote, AlertTriangle, CreditCard } from "lucide-react";
import { Link } from "react-router-dom";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SYRIAN_GOVERNORATES } from "@/lib/syrianGovernorates";
import { useFeatureFlags } from "@/hooks/useFeatureFlags";
import {
  COUPON_CURRENCY,
  currencyName,
  formatPrice,
  isKnownCurrency,
  normalizeCurrency,
  totalsByCurrency,
  type ProductCurrency,
} from "@/lib/currency";
import { shippingDetailLabel, shippingSummaryLabel } from "@/lib/shippingDisplay";
import { useShippingRegions } from "@/hooks/useShippingRegions";
import { loadShippingRegions, shipsToProvince, shippingRegionsLabel } from "@/lib/shippingRegions";
import {
  SYRIAN_MOBILE_MAX_DIGITS,
  SYRIAN_MOBILE_PATTERN,
  phoneError,
  phoneDigits,
  sanitizePhoneInput,
} from "@/lib/phone";
import { SHAM_CASH_CLIENT_FEATURES } from "@/lib/shamCash";


const nameField = (label: string) =>
  z
    .string()
    .trim()
    .min(1, `يرجى إدخال ${label}`)
    .max(50, `${label} طويل جداً`);

const checkoutSchema = z.object({
  firstName: nameField("الاسم"),
  lastName: nameField("الكنية"),
  phone: z
    .string()
    .transform((v) => phoneDigits(v))
    .pipe(
      z
        .string()
        .regex(
          SYRIAN_MOBILE_PATTERN,
          "رقم الهاتف يجب أن يبدأ بـ 09 ويتكون من 10 أرقام (مثال: 0944123456)",
        ),
    ),
  governorate: z.string()
    .min(1, "يرجى اختيار المحافظة")
    .refine((v) => (SYRIAN_GOVERNORATES as readonly string[]).includes(v), "يرجى اختيار محافظة صحيحة"),
  area: z.string().trim().max(100, "المنطقة طويلة جداً").optional(),
  notes: z.string().max(1000, "الملاحظات طويلة جداً").optional(),
});



interface CartItem {
  id: string;
  quantity: number;
  product_id: string;
  variant_id?: string | null;
  variantLabel?: string;
  product: {
    id: string;
    name: string;
    price: number;
    currency?: string | null;
    image_url: string;
    vendor_id: string;
    shipping_cost?: number;
    shipping_mode?: string | null;
    product_type?: string;
    shipping_duration_text?: string | null;
    platform_free_shipping?: boolean | null;
    platform_shipping_fee?: number | null;
    platform_cod_enabled?: boolean | null;
    platform_sham_cash_enabled?: boolean | null;
    platform_electronic_payment_enabled?: boolean | null;
  };
}


interface PlatformOptions {
  sham_cash_enabled: boolean;
  cod_enabled: boolean;
  electronic_payment_enabled: boolean;
  free_shipping: boolean;
  shipping_fee: number;
  apply_to_all_products: boolean;
  instructions: string | null;
  electronic_payment_instructions: string | null;
}

type PlatformMethod = "sham_cash" | "cod" | "electronic";

const METHOD_LABELS: Record<PlatformMethod, string> = {
  cod: "الدفع عند الاستلام",
  sham_cash: "شام كاش",
  electronic: "الدفع الإلكتروني في سوريا",
};

interface PlatformPaymentSettings {
  sham_cash_account_name: string;
  sham_cash_account_number: string;
  instructions: string;
  is_active: boolean;
}

const Checkout = () => {
  const { user, loading: authLoading } = useAuth();
  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  const sellerIds = [...new Set(cartItems.filter((i) => i.product.product_type !== "platform").map((i) => i.product.vendor_id))];
  const shippingRegions = useShippingRegions(sellerIds);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [couponCode, setCouponCode] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<any>(null);
  const [discount, setDiscount] = useState(0);
  const [savedAddresses, setSavedAddresses] = useState<any[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string>("");
  const [shamSettings, setShamSettings] = useState<PlatformPaymentSettings | null>(null);
  const [platformOptions, setPlatformOptions] = useState<PlatformOptions | null>(null);
  const [selectedPlatformMethod, setSelectedPlatformMethod] = useState<PlatformMethod | null>(null);
  const navigate = useNavigate();
  const { toast } = useToast();
  const { isEnabled } = useFeatureFlags();

  const [formData, setFormData] = useState({
    firstName: "",
    lastName: "",
    phone: "",
    governorate: "",
    area: "",
    notes: "",
  });
  const [phoneTouched, setPhoneTouched] = useState(false);

  // Flag a wrong number as soon as it is typed or pasted, not only on submit.
  const phoneFieldError =
    phoneTouched || formData.phone.trim() !== "" ? phoneError(formData.phone) : null;

  // Split a stored recipient name ("محمد العلي") into the two checkout fields.
  const splitRecipientName = (name?: string | null) => {
    const parts = (name || "").trim().split(/\s+/);
    return { firstName: parts[0] || "", lastName: parts.slice(1).join(" ") || "" };
  };

  const composeAddress = () =>
    [
      [formData.firstName, formData.lastName].filter((v) => v && v.trim()).join(" "),
      "عنوان التوصيل",
      formData.governorate,
    ]
      .filter((v) => v && v.trim())
      .join("، ");





  useEffect(() => {
    if (!authLoading && !user) {
      navigate("/auth", { replace: true });
    }
  }, [user, authLoading, navigate]);

  useEffect(() => {
    fetchCart();
    window.addEventListener("cart-updated", fetchCart);
    window.addEventListener("focus", fetchCart);
    return () => {
      window.removeEventListener("cart-updated", fetchCart);
      window.removeEventListener("focus", fetchCart);
    };
  }, [user]);

  useEffect(() => {
    const loadAddresses = async () => {
      if (!user) return;
      const { data } = await supabase
        .from("delivery_addresses")
        .select("*")
        .eq("user_id", user.id)
        .order("is_default", { ascending: false });
      const addrs = data || [];
      setSavedAddresses(addrs);
      const def = addrs.find((a: any) => a.is_default) || addrs[0];
      if (def) {
        setSelectedAddressId(def.id);
        setFormData((f) => ({
          ...f,
          ...splitRecipientName(def.recipient_name || `${f.firstName} ${f.lastName}`.trim()),
          phone: def.phone || f.phone,
          governorate: def.governorate || def.city || f.governorate,
          area: def.city || f.area,
        }));
      }

    };
    void loadAddresses();
  }, [user]);

  const fetchCart = async () => {
    if (!user) return;

    try {
      const { data, error } = await supabase
        .from("cart_items")
        .select(`
          id,
          quantity,
          product_id,
          variant_id,
          variant:product_variants(id, attributes, price, discount_price, stock_quantity),
          product:products(id, name, price, currency, image_url, stock_quantity, vendor_id, shipping_cost, shipping_mode, product_type, shipping_duration_text, platform_free_shipping, platform_shipping_fee, platform_cod_enabled, platform_sham_cash_enabled, platform_electronic_payment_enabled, listing_section)
        `)
        .eq("user_id", user.id);

      if (error) throw error;
      // Each chosen size/color keeps its own price — mirror it into the row so
      // the displayed totals match what create_order computes server-side.
      const rows = ((data as any[]) || []).filter((row: any) => row.product && (row.variant_id ? row.variant?.stock_quantity > 0 : row.product.stock_quantity > 0)).map((row: any) => {
        const v = row.variant;
        if (!v) return row;
        const attrs = (v.attributes || {}) as Record<string, string>;
        return {
          ...row,
          variantLabel: formatVariantLabel(attrs),
          product: {
            ...row.product,
            price: Number(v.discount_price ?? v.price ?? row.product?.price),
          },
        };
      });
      // Apply active deals and quantity tiers exactly like create_order does.
      const ids = rows.map((r: any) => r.product.id);
      const [deals, tiers] = await Promise.all([fetchActiveDeals(ids), fetchQuantityTiers(ids)]);
      const pricedBase = rows.map((r: any) => {
        const d = deals[r.product.id] ?? 0;
        const t = tierPercent(tiers[r.product.id], r.quantity);
        if (!d && !t) return r;
        const price = Math.round(Number(r.product.price) * (1 - d / 100) * (1 - t / 100) * 100) / 100;
        return { ...r, product: { ...r.product, price } };
      });
      const priced = await Promise.all(pricedBase.map(async (r: any) => {
        if (r.product.listing_section !== "wholesale") return r;
        const q = await quoteListingPrice(r.product.id, r.quantity, r.variant_id);
        return { ...r, product: { ...r.product, price: q.unit_price } };
      }));
      setCartItems(priced as any);

    } catch (error) {
      toast({
        title: "خطأ",
        description: "فشل في جلب عربة التسوق",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const subtotal = cartItems.reduce(
    (sum, item) => sum + Number(item.product.price) * item.quantity,
    0
  );
  // Currency of the cart. Amounts in different currencies are never summed or
  // converted, so an order must be placed in a single currency.
  const hasMissingCurrency = cartItems.some((i) => !isKnownCurrency(i.product.currency));
  const cartCurrencies = Array.from(
    new Set(cartItems.filter((i) => isKnownCurrency(i.product.currency)).map((i) => normalizeCurrency(i.product.currency))),
  ) as ProductCurrency[];
  const orderCurrency: ProductCurrency | null = cartCurrencies[0] ?? null;
  const isMixedCurrency = cartCurrencies.length > 1 || (hasMissingCurrency && cartCurrencies.length > 0);
  const couponSupported = !isMixedCurrency;

  // Payment + shipping model (enforced server-side in create_order):
  //  - Seller products   -> per-product shipping, Cash on Delivery only.
  //  - Turkish (platform) products -> shipping and payment methods come from
  //    the admin "Turkish Products" settings. The admin can also choose to
  //    apply those settings to all products.
  const hasPlatformItems = cartItems.some((i) => i.product.product_type === "platform");
  const hasSellerItems = cartItems.some((i) => i.product.product_type !== "platform");
  const isMixedCart = hasPlatformItems && hasSellerItems;
  const platformEnabled = isEnabled("platform_marketplace");
  const applyToAll = !!platformOptions?.apply_to_all_products;
  const usePlatformRules = (hasPlatformItems && !isMixedCart && platformEnabled) || applyToAll;

  // Per-platform-product settings: a method is offered only when it is enabled
  // for every platform product in the cart (falls back to the global platform
  // settings when a product leaves a field empty). Mirrors create_order.
  const platformItems = cartItems.filter((i) => i.product.product_type === "platform");
  const perProduct = (() => {
    if (platformItems.length === 0) return null;
    let cod = true;
    let sham = true;
    let elec = true;
    let free = true;
    let fee = 0;
    for (const { product: p } of platformItems) {
      cod = cod && (p.platform_cod_enabled ?? !!platformOptions?.cod_enabled);
      sham = sham && (p.platform_sham_cash_enabled ?? !!platformOptions?.sham_cash_enabled);
      elec = elec && (p.platform_electronic_payment_enabled ?? !!platformOptions?.electronic_payment_enabled);
      const isFree = p.platform_free_shipping ?? !!platformOptions?.free_shipping;
      if (!isFree) {
        free = false;
        fee = Math.max(
          fee,
          p.platform_free_shipping == null
            ? Number(platformOptions?.shipping_fee || 0)
            : Number(p.platform_shipping_fee || 0)
        );
      }
    }
    return { cod, sham, elec, free, fee };
  })();

  const platformRulesSource =
    hasPlatformItems && !isMixedCart && platformEnabled && perProduct
      ? perProduct
      : {
          cod: !!platformOptions?.cod_enabled,
          sham: !!platformOptions?.sham_cash_enabled,
          elec: !!platformOptions?.electronic_payment_enabled,
          free: !!platformOptions?.free_shipping,
          fee: Number(platformOptions?.shipping_fee || 0),
        };

  const availableMethods: PlatformMethod[] = usePlatformRules
    ? ([
        platformRulesSource.cod ? "cod" : null,
        // Sham Cash: SiloShop-owned, dollar-priced orders only (mirrors create_order).
        platformRulesSource.sham && hasPlatformItems && !isMixedCart && orderCurrency === "USD" ? "sham_cash" : null,
        platformRulesSource.elec ? "electronic" : null,
      ].filter(Boolean) as PlatformMethod[])
    : ["cod"];

  const platformBlocked =
    hasPlatformItems && (!platformEnabled || availableMethods.length === 0);

  const paymentMethod: PlatformMethod = usePlatformRules
    ? ((selectedPlatformMethod && availableMethods.includes(selectedPlatformMethod)
        ? selectedPlatformMethod
        : availableMethods[0]) ?? "cod")
    : "cod";

  const productShipping = cartItems.reduce(
    (sum, item) => sum + Number((item.product as any).shipping_cost || 0),
    0
  );
  const shippingTotal = usePlatformRules
    ? platformRulesSource.free
      ? 0
      : platformRulesSource.fee
    : productShipping;

  const total = Math.max(subtotal + shippingTotal - discount, 0);

  // Per-currency breakdown, used when the cart mixes currencies so nothing is
  // added across currencies.
  const currencyTotals = totalsByCurrency(
    cartItems.map((item) => ({
      currency: item.product.currency,
      lineSubtotal: Number(item.product.price) * item.quantity,
      shipping: usePlatformRules ? 0 : Number(item.product.shipping_cost || 0),
    })),
    { couponDiscount: isMixedCurrency ? 0 : discount, couponCurrency: orderCurrency },
  ).map((t) =>
    // Platform (imported) products use a single platform-wide shipping fee
    // instead of per-product shipping.
    usePlatformRules && !isMixedCurrency
      ? { ...t, shipping: shippingTotal, total: Math.max(t.subtotal - t.couponDiscount, 0) + shippingTotal }
      : t,
  );

  useEffect(() => {
    void (async () => {
      const { data } = await supabase.rpc("get_platform_payment_options");
      const opts = Array.isArray(data) ? data[0] : (data as any);
      if (!opts) return;
      setPlatformOptions({
        sham_cash_enabled: !!opts.sham_cash_enabled,
        cod_enabled: !!opts.cod_enabled,
        electronic_payment_enabled: !!opts.electronic_payment_enabled,
        free_shipping: !!opts.free_shipping,
        shipping_fee: Number(opts.shipping_fee || 0),
        apply_to_all_products: !!opts.apply_to_all_products,
        instructions: opts.instructions ?? null,
        electronic_payment_instructions: opts.electronic_payment_instructions ?? null,
      });
    })();
  }, []);

  useEffect(() => {
    if (!platformOptions?.sham_cash_enabled) return;
    void (async () => {
      const { data } = await supabase
        .from("platform_payment_settings")
        .select("sham_cash_account_name, sham_cash_account_number, instructions, is_active")
        .eq("id", 1)
        .maybeSingle();
      if (data) setShamSettings(data as PlatformPaymentSettings);
    })();
  }, [platformOptions?.sham_cash_enabled]);

  // Restore the coupon applied in the cart and keep it re-priced by the server.
  const checkoutSignature = cartItems
    .map((i) => `${i.product.id}:${i.variant_id ?? ""}:${i.quantity}`)
    .join("|");
  useEffect(() => {
    const code = appliedCoupon?.code ?? loadAppliedCouponCode();
    if (!code || !couponSupported || cartItems.length === 0) return;
    let cancelled = false;
    void quoteCoupon(
      code,
      cartItems.map((item) => ({ product_id: item.product.id, variant_id: item.variant_id ?? null, quantity: item.quantity })),
    )
      .then((data) => {
        if (cancelled) return;
        if (!data || data.error) {
          if (appliedCoupon) {
            toast({ title: "تم إلغاء الكوبون", description: couponErrorMessage(data?.error), variant: "destructive" });
          }
          setAppliedCoupon(null);
          setDiscount(0);
          saveAppliedCouponCode(null);
          return;
        }
        setCouponCode(data.code);
        setAppliedCoupon(data);
        setDiscount(Number(data.discount_amount) || 0);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkoutSignature, couponSupported]);

  const applyCoupon = async () => {
    if (!couponCode.trim()) {
      toast({
        title: "خطأ",
        description: "يرجى إدخال كود الكوبون",
        variant: "destructive",
      });
      return;
    }

    if (!couponSupported) {
      toast({
        title: "الكوبون غير متاح",
        description: "لا يمكن تطبيق كوبون على سلة تجمع عملتين مختلفتين.",
        variant: "destructive",
      });
      return;
    }

    try {
      const data = await quoteCoupon(
        couponCode,
        cartItems.map((item) => ({
          product_id: item.product.id,
          variant_id: item.variant_id ?? null,
          quantity: item.quantity,
        })),
      );

      if (!data || data.error) {
        toast({
          title: "الكوبون غير متاح",
          description: couponErrorMessage(data?.error),
          variant: "destructive",
        });
        return;
      }

      const discountAmount = Number(data.discount_amount) || 0;

      setAppliedCoupon(data);
      setDiscount(discountAmount);
      saveAppliedCouponCode(data.code);

      toast({
        title: "تم التطبيق",
        description: `تم تطبيق خصم ${formatPrice(discountAmount, orderCurrency, { maximumFractionDigits: 2 })} على منتجات المتجر المشمولة بالكوبون`,
      });
    } catch (error) {
      toast({
        title: "خطأ",
        description: error.message,
        variant: "destructive",
      });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || cartItems.length === 0 || submitting) return;

    if (isMixedCurrency) {
      toast({
        title: "لا يمكن إتمام الطلب",
        description:
          "سلتك تحتوي منتجات بالليرة السورية وأخرى بالدولار. لا يتم تحويل العملات، لذا يرجى إتمام منتجات كل عملة في طلب منفصل.",
        variant: "destructive",
      });
      return;
    }

    if (isMixedCart) {
      toast({
        title: "لا يمكن إتمام الطلب",
        description:
          "منتجات المنصة لها طرق دفع خاصة بها ومنتجات البائعين تُدفع عند الاستلام. يرجى إتمام كل نوع في طلب منفصل.",
        variant: "destructive",
      });
      return;
    }

    // Validate form data with zod schema
    const validationResult = checkoutSchema.safeParse(formData);
    if (!validationResult.success) {
      setPhoneTouched(true);
      const firstError = validationResult.error.errors[0];
      const fieldId =
        validationResult.error.errors.some((issue) => issue.path[0] === "firstName")
          ? "first-name"
          : validationResult.error.errors.some((issue) => issue.path[0] === "lastName")
          ? "last-name"
          : validationResult.error.errors.some((issue) => issue.path[0] === "phone")
          ? "phone"
          : null;
      if (fieldId) document.getElementById(fieldId)?.focus();
      toast({
        title: "خطأ في البيانات",
        description: firstError.message,
        variant: "destructive",
      });
      return;
    }

    setSubmitting(true);
    try {
      const freshRegions = await loadShippingRegions(sellerIds);
      if (sellerIds.some((id) => !freshRegions.some((r) => r.vendor_id === id && shipsToProvince(r, formData.governorate)))) {
        throw new Error(`البائع لا يشحن إلى محافظة ${formData.governorate}`);
      }
      // Create order server-side via SECURITY DEFINER RPC.
      // Total, prices, shipping, and coupon redemption are computed from
      // the database — the client cannot tamper with total_amount.
      const fullAddress = composeAddress();
      const { data: newOrderId, error: orderError } = await supabase.rpc("create_order", {
        _items: cartItems.map((item) => ({
          product_id: item.product.id,
          variant_id: item.variant_id ?? null,
          quantity: item.quantity,

        })),
        _phone: formData.phone,
        _shipping_address: fullAddress,
        _notes: formData.notes || null,
        _coupon_code: appliedCoupon?.code || null,
        _payment_method: paymentMethod,
        _client_features: SHAM_CASH_CLIENT_FEATURES,
      });


      if (orderError) throw orderError;
      saveAppliedCouponCode(null);
      const order = { id: newOrderId as string };

      // Get customer profile for name (falls back to the checkout name fields)
      const { data: customerProfile } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("id", user.id)
        .single();

      const customerName =
        `${formData.firstName} ${formData.lastName}`.trim() ||
        customerProfile?.full_name ||
        "عميل";

      // Group items by vendor and notify each vendor
      const itemsByVendor = cartItems.reduce((acc, item) => {
        const vendorId = item.product.vendor_id;
        if (!acc[vendorId]) {
          acc[vendorId] = [];
        }
        acc[vendorId].push({
          product_name: item.product.name,
          quantity: item.quantity,
          price: Number(item.product.price) * item.quantity,
        });
        return acc;
      }, {} as Record<string, Array<{ product_name: string; quantity: number; price: number }>>);

      // Notify each vendor about their items
      for (const [vendorId, vendorItems] of Object.entries(itemsByVendor)) {
        const vendorTotal = vendorItems.reduce((sum, item) => sum + item.price, 0);
        try {
          await supabase.functions.invoke("notify-vendor-new-order", {
            body: {
              order_id: order.id,
              vendor_id: vendorId,
              customer_name: customerName,
              items: vendorItems,
              total_amount: vendorTotal,
              currency: orderCurrency,
              shipping_address: fullAddress,
            },
          });
        } catch (notifyError) {
          console.error("Failed to notify vendor:", notifyError);
        }
      }

      // Coupon redemption + cart clearing handled atomically inside create_order RPC.

      toast({
        title: "تم إنشاء الطلب",
        description:
          paymentMethod === "sham_cash"
            ? "يرجى تحويل المبلغ إلى حساب شام كاش الخاص بالمنصة لتأكيد الطلب."
            : paymentMethod === "electronic"
            ? "يرجى إتمام الدفع الإلكتروني وفق التعليمات لتأكيد الطلب."
            : "الدفع عند الاستلام. يمكنك تتبع طلبك من صفحة طلباتي.",
      });

      // Payment record is created automatically by create_order with the
      // method enforced server-side. Send the customer straight to their orders.
      // Sham Cash orders continue on the payment page (QR, exact amount, receipt).
      navigate(paymentMethod === "sham_cash" ? `/orders/${order.id}/sham-cash` : "/orders");
    } catch (error) {
      const message = String(error?.message || "");
      if (message.includes("محافظة") || message.includes("محافظات")) {
        toast({ title: "الشحن غير متاح", description: message, variant: "destructive" });
        void shippingRegions.refetch();
        return;
      }
      if (message.includes("PLATFORM_MARKETPLACE_DISABLED") || message.includes("SHAM_CASH_DISABLED")) {
        toast({
          title: "غير متاح حالياً",
          description: "منتجات المنصة المستوردة غير متاحة للشراء بعد. يرجى إزالتها من السلة.",
          variant: "destructive",
        });
        return;
      }
      if (message.includes("SHAM_CASH_APP_UPDATE_REQUIRED")) {
        toast({
          title: "يلزم تحديث التطبيق",
          description: "الدفع عبر شام كاش يحتاج أحدث نسخة من التطبيق. يرجى التحديث ثم إعادة المحاولة.",
          variant: "destructive",
        });
        return;
      }
      if (message.includes("SHAM_CASH_CURRENCY_UNSUPPORTED") || message.includes("SHAM_CASH_NOT_CONFIGURED")) {
        toast({
          title: "شام كاش غير متاح لهذا الطلب",
          description: "لا يمكن إتمام هذا الطلب عبر شام كاش حالياً. لم يتم إنشاء أي طلب.",
          variant: "destructive",
        });
        return;
      }
      if (message.includes("PAYMENT_METHOD_UNAVAILABLE")) {
        toast({
          title: "طريقة الدفع غير متاحة",
          description: "طريقة الدفع المختارة غير مفعّلة لمنتجات المنصة. يرجى اختيار طريقة أخرى.",
          variant: "destructive",
        });
        return;
      }
      if (message.includes("PICKUP_CENTER")) {
        toast({
          title: "مركز الاستلام غير متاح",
          description: "مركز الاستلام المختار غير متاح حالياً. يرجى اختيار مركز آخر.",
          variant: "destructive",
        });
        return;
      }

      if (message.includes("MIXED_CURRENCY")) {
        toast({
          title: "لا يمكن إتمام الطلب",
          description: "لا يمكن دمج منتجات بالليرة السورية مع منتجات بالدولار في طلب واحد.",
          variant: "destructive",
        });
        return;
      }
      if (message.includes("Invalid or expired coupon")) {
        toast({
          title: "الكوبون غير متاح",
          description: couponErrorMessage(couponErrorFromMessage(message)),
          variant: "destructive",
        });
        return;
      }
      if (message.includes("MIXED_CART")) {
        toast({
          title: "لا يمكن إتمام الطلب",
          description: "لا يمكن دمج منتجات المنصة مع منتجات البائعين في طلب واحد.",
          variant: "destructive",
        });
        return;
      }
      if (message.includes("OUT_OF_STOCK")) {
        const name = message.split("OUT_OF_STOCK:")[1]?.split("\n")[0]?.trim();
        toast({
          title: "الكمية غير متوفرة",
          description: name
            ? `الكمية المطلوبة من "${name}" غير متوفرة حالياً. يرجى تعديل الكمية.`
            : "أحد المنتجات لم تعد كميته متوفرة. يرجى تحديث السلة.",
          variant: "destructive",
        });
        return;
      }
      if (message.includes("PREVIEW_ONLY")) {
        const name = message.split("PREVIEW_ONLY:")[1]?.split("\n")[0]?.trim();
        toast({
          title: "منتج للمعاينة فقط",
          description: name
            ? `"${name}" معروض للمعاينة فقط وغير متاح للشراء حالياً. يرجى إزالته من السلة.`
            : "أحد المنتجات معروض للمعاينة فقط وغير متاح للشراء حالياً. يرجى إزالته من السلة.",
          variant: "destructive",
        });
        return;
      }
      if (message.includes("ORDER_RATE_LIMIT")) {
        toast({
          title: "تم تجاوز الحد المسموح",
          description: "يمكنك إنشاء 5 طلبات كحد أقصى في الساعة. يرجى المحاولة لاحقاً.",
          variant: "destructive",
        });
        return;
      }
      if (message.includes("TOO_MANY_OPEN_ORDERS")) {
        toast({
          title: "لديك طلبات قيد المعالجة",
          description: "يوجد 10 طلبات قيد المعالجة على حسابك. يرجى انتظار إتمامها قبل إنشاء طلب جديد.",
          variant: "destructive",
        });
        return;
      }
      toast({
        title: "خطأ",
        description: error.message,
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <div className="flex-1 flex items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
        <Footer />
      </div>
    );
  }

  // Declarative redirect: calling navigate() during render triggers a
  // "cannot update a component while rendering" React warning.
  if (cartItems.length === 0) {
    return <Navigate to="/cart" replace />;
  }

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main className="flex-1 container px-4 py-8">
        <h1 className="text-3xl font-bold mb-8">إتمام الطلب</h1>

        <form onSubmit={handleSubmit}>
          <div className="grid lg:grid-cols-3 gap-8">
            <div className="lg:col-span-2 space-y-6">
              <Card>
                <CardHeader>
                  <CardTitle>معلومات الشحن</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  {savedAddresses.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <Label className="flex items-center gap-1.5"><MapPin className="h-4 w-4" /> اختر عنواناً محفوظاً</Label>
                        <Link to="/account/addresses" className="text-xs text-primary hover:underline flex items-center gap-1">
                          <Plus className="h-3 w-3" /> إدارة العناوين
                        </Link>
                      </div>
                      <div className="grid sm:grid-cols-2 gap-2">
                        {savedAddresses.map((a) => (
                          <button
                            type="button"
                            key={a.id}
                            onClick={() => {
                              setSelectedAddressId(a.id);
                              setFormData({
                                ...formData,
                                ...(a.recipient_name
                                  ? splitRecipientName(a.recipient_name)
                                  : {}),
                                phone: a.phone,
                                governorate: a.governorate || a.city || "",
                                area: a.city || "",
                              });
                            }}
                            className={`text-right p-3 rounded-lg border text-sm transition-colors ${selectedAddressId === a.id ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50"}`}
                          >
                            <p className="font-semibold">{a.recipient_name} {a.is_default && <span className="text-xs text-primary">(افتراضي)</span>}</p>
                            <p className="text-xs text-muted-foreground mt-0.5">{a.city}</p>
                            <p className="text-xs text-muted-foreground" dir="ltr">{a.phone}</p>
                          </button>
                        ))}
                      </div>
                      <div className="text-xs text-muted-foreground text-center">— أو أدخل عنواناً جديداً —</div>
                    </div>
                  )}
                  {savedAddresses.length === 0 && (
                    <Link to="/account/addresses" className="text-xs text-primary hover:underline flex items-center gap-1 justify-end">
                      <Plus className="h-3 w-3" /> حفظ عناوين للاستخدام لاحقاً
                    </Link>
                  )}
                  <div className="grid sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="first-name">الاسم *</Label>
                      <Input
                        id="first-name"
                        type="text"
                        autoComplete="given-name"
                        maxLength={50}
                        value={formData.firstName}
                        onChange={(e) =>
                          setFormData({ ...formData, firstName: e.target.value })
                        }
                        required
                        placeholder="مثال: محمد"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="last-name">الكنية *</Label>
                      <Input
                        id="last-name"
                        type="text"
                        autoComplete="family-name"
                        maxLength={50}
                        value={formData.lastName}
                        onChange={(e) =>
                          setFormData({ ...formData, lastName: e.target.value })
                        }
                        required
                        placeholder="مثال: العلي"
                      />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="phone">رقم الهاتف *</Label>
                    <Input
                      id="phone"
                      type="tel"
                      inputMode="numeric"
                      autoComplete="tel"
                      maxLength={SYRIAN_MOBILE_MAX_DIGITS}
                      value={formData.phone}
                      onChange={(e) =>
                        setFormData({ ...formData, phone: sanitizePhoneInput(e.target.value) })
                      }
                      onPaste={(e) => {
                        // A pasted number longer than 10 digits stays visible so the
                        // buyer sees the message instead of a silently cut number.
                        const pasted = sanitizePhoneInput(e.clipboardData.getData("text"));
                        if (pasted.length > SYRIAN_MOBILE_MAX_DIGITS) {
                          e.preventDefault();
                          setPhoneTouched(true);
                          setFormData({ ...formData, phone: pasted });
                        }
                      }}
                      onBlur={() => setPhoneTouched(true)}
                      required
                      placeholder="مثال: 0912345678"
                      dir="ltr"
                      aria-invalid={phoneFieldError !== null}
                      aria-describedby={phoneFieldError ? "phone-error" : undefined}
                    />
                    {phoneFieldError && (
                      <p id="phone-error" className="text-xs text-destructive" role="alert">
                        {phoneFieldError}
                      </p>
                    )}
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="address">المحافظة *</Label>
                    {sellerIds.length > 0 && <div className="space-y-1 text-sm">
                      {shippingRegions.isPending ? <p className="text-muted-foreground">جاري التحقق من محافظات الشحن...</p> : shippingRegions.isError ? <p role="alert" className="text-destructive">تعذّر تحميل محافظات الشحن</p> : sellerIds.map((id) => {
                        const regions = shippingRegions.data?.find((r) => r.vendor_id === id);
                        const allowed = regions && (!formData.governorate || shipsToProvince(regions, formData.governorate));
                        return <p key={id} className={allowed ? "text-muted-foreground" : "text-destructive"}>{shippingRegionsLabel(regions)}{regions && formData.governorate && !allowed ? ` — البائع لا يشحن إلى ${formData.governorate}` : ""}</p>;
                      })}
                    </div>}
                    <Select
                      value={formData.governorate}
                      onValueChange={(v) => setFormData({ ...formData, governorate: v })}
                    >
                      <SelectTrigger id="address">
                        <SelectValue placeholder="اختر المحافظة" />
                      </SelectTrigger>
                      <SelectContent>
                        {SYRIAN_GOVERNORATES.map((g) => (
                          <SelectItem key={g} value={g}>{g}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>




                  <div className="space-y-2">
                    <Label htmlFor="notes">ملاحظات إضافية (اختياري)</Label>
                    <Textarea
                      id="notes"
                      value={formData.notes}
                      onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                      placeholder="أي ملاحظات للبائع"
                      rows={2}
                    />
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>المنتجات</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    {cartItems.map((item) => (
                      <div key={item.id} className="flex gap-4">
                        <img loading="lazy" decoding="async"
                          src={item.product.image_url}
                          alt={item.product.name}
                          className="w-16 h-16 object-cover rounded"
                        />
                        <div className="flex-1">
                          <h4 className="font-medium">{item.product.name}</h4>
                          {item.variantLabel && (
                            <p className="text-sm text-muted-foreground">{item.variantLabel}</p>
                          )}
                          <p className="text-sm text-muted-foreground">
                            الكمية: {item.quantity}
                          </p>
                          {!usePlatformRules && (
                            <p className="text-sm inline-flex items-center gap-1 mt-0.5">
                              <Truck className="h-3.5 w-3.5 text-primary" />
                              {shippingDetailLabel(
                                item.product.shipping_mode,
                                item.product.shipping_cost,
                                item.product.currency,
                              )}
                            </p>
                          )}
                          {item.product.shipping_duration_text && (
                            <p className="text-xs text-muted-foreground mt-0.5">
                              مدة الشحن: {item.product.shipping_duration_text}
                            </p>
                          )}
                        </div>
                        <div className="text-left">
                          <p className="font-bold">
                            {formatPrice(Number(item.product.price) * item.quantity, item.product.currency, { maximumFractionDigits: 2 })}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </div>

            <div className="lg:col-span-1">
              <Card className="sticky top-20">
                <CardContent className="p-6 space-y-4">
                  <h2 className="text-2xl font-bold">ملخص الطلب</h2>

                  <div className="space-y-2">
                    <Label htmlFor="coupon">كود الخصم</Label>
                    <div className="flex gap-2">
                      <Input
                        id="coupon"
                        value={couponCode}
                        onChange={(e) => setCouponCode(e.target.value)}
                        placeholder="أدخل الكود"
                        disabled={!!appliedCoupon}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        onClick={applyCoupon}
                        disabled={!!appliedCoupon}
                      >
                        <Tag className="h-4 w-4" />
                      </Button>
                    </div>
                    {appliedCoupon && (
                      <p className="text-sm text-green-600">
                        ✓ تم تطبيق الكوبون: {appliedCoupon.code}
                      </p>
                    )}
                  </div>

                  {currencyTotals.map((t) => (
                    <div key={t.currency} className="space-y-2 pt-4 border-t">
                      {isMixedCurrency && (
                        <p className="font-semibold text-sm">إجمالي منتجات {currencyName(t.currency)}</p>
                      )}
                      <div className="flex justify-between">
                        <span>المجموع الفرعي</span>
                        <span>{formatPrice(t.subtotal, t.currency, { maximumFractionDigits: 2 })}</span>
                      </div>
                      {t.couponDiscount > 0 && (
                        <div className="flex justify-between text-green-600">
                          <span>الخصم</span>
                          <span>-{formatPrice(t.couponDiscount, t.currency, { maximumFractionDigits: 2 })}</span>
                        </div>
                      )}
                      <div className="flex justify-between">
                        <span>الشحن</span>
                        <span>
                          {usePlatformRules
                            ? platformRulesSource.free ? "شحن مجاني" : formatPrice(t.shipping, t.currency, { maximumFractionDigits: 2 })
                            : shippingSummaryLabel(cartItems.filter((i) => normalizeCurrency(i.product.currency) === t.currency).map((i) => i.product), t.shipping, t.currency)}
                        </span>
                      </div>
                      <div className="border-t pt-2 flex justify-between font-bold text-lg">
                        <span>الإجمالي</span>
                        <span className="text-primary">
                          {formatPrice(t.total, t.currency, { maximumFractionDigits: 2 })}
                        </span>
                      </div>
                    </div>
                  ))}

                  {isMixedCurrency ? (
                    <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm space-y-1">
                      <p className="font-semibold flex items-center gap-1.5 text-destructive">
                        <AlertTriangle className="h-4 w-4" /> عملتان في سلة واحدة
                      </p>
                      <p className="text-muted-foreground">
                        سلتك تحتوي منتجات بالليرة السورية وأخرى بالدولار. لا يتم جمع المبالغ أو
                        تحويلها بين العملتين، لذا يرجى إتمام منتجات كل عملة في طلب منفصل.
                      </p>
                    </div>
                  ) : platformBlocked ? (
                    <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm space-y-1">
                      <p className="font-semibold flex items-center gap-1.5 text-destructive">
                        <AlertTriangle className="h-4 w-4" /> غير متاح حالياً
                      </p>
                      <p className="text-muted-foreground">
                        منتجات المنصة (المستوردة) غير متاحة للشراء في الوقت الحالي. يرجى إزالتها من
                        السلة ومتابعة الشراء من منتجات البائعين المحليين.
                      </p>
                    </div>
                  ) : isMixedCart ? (
                    <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm space-y-1">
                      <p className="font-semibold flex items-center gap-1.5 text-destructive">
                        <AlertTriangle className="h-4 w-4" /> طلب مختلط
                      </p>
                      <p className="text-muted-foreground">
                        سلتك تحتوي منتجات المنصة (لها طرق دفع خاصة بها) ومنتجات بائعين (الدفع عند الاستلام). يرجى
                        إتمام كل نوع في طلب منفصل.
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm space-y-2">
                      <p className="font-semibold">
                        {availableMethods.length > 1
                          ? "اختر طريقة الدفع"
                          : `طريقة الدفع: ${METHOD_LABELS[paymentMethod]}`}
                      </p>

                      {availableMethods.length > 1 ? (
                        <div className="grid gap-2">
                          {availableMethods.map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => setSelectedPlatformMethod(m)}
                              className={`text-right p-2.5 rounded-lg border transition-colors ${paymentMethod === m ? "border-primary bg-primary/10" : "border-border hover:bg-muted/50"}`}
                            >
                              <span className="font-semibold inline-flex items-center gap-1.5">
                                {m === "cod" ? (
                                  <Banknote className="h-4 w-4" />
                                ) : m === "sham_cash" ? (
                                  <Wallet className="h-4 w-4" />
                                ) : (
                                  <CreditCard className="h-4 w-4" />
                                )}
                                {METHOD_LABELS[m]}
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : null}

                      {paymentMethod === "cod" && (
                        <p className="text-muted-foreground">
                          تدفع المبلغ نقداً عند استلام الطلب.
                        </p>
                      )}

                      {paymentMethod === "sham_cash" && (
                        shamSettings?.sham_cash_account_number ? (
                          <div className="space-y-0.5">
                            {shamSettings.sham_cash_account_name && (
                              <p>اسم الحساب: <span className="font-semibold">{shamSettings.sham_cash_account_name}</span></p>
                            )}
                            <p>
                              رقم المحفظة:{" "}
                              <span className="font-semibold" dir="ltr">{shamSettings.sham_cash_account_number}</span>
                            </p>
                            {shamSettings.instructions && (
                              <p className="text-muted-foreground">{shamSettings.instructions}</p>
                            )}
                            {orderCurrency !== "SYP" && (
                              <p className="text-muted-foreground">
                                المبلغ المطلوب تحويله يُحسب بالليرة السورية ويظهر في صفحة الدفع بعد تأكيد الطلب.
                              </p>
                            )}
                          </div>
                        ) : (
                          <p className="text-muted-foreground">
                            سيتم تزويدك بتفاصيل حساب شام كاش بعد تأكيد الطلب.
                          </p>
                        )
                      )}

                      {paymentMethod === "electronic" && (
                        <p className="text-muted-foreground">
                          {platformOptions?.electronic_payment_instructions ||
                            "سيتم تزويدك بتفاصيل الدفع الإلكتروني بعد تأكيد الطلب."}
                        </p>
                      )}

                      <p className="text-xs text-muted-foreground border-t pt-2">
                        الشحن:{" "}
                        {platformRulesSource.free
                          ? "شحن مجاني"
                          : currencyTotals.map((t) => formatPrice(t.shipping, t.currency)).join(" + ")}
                      </p>
                    </div>
                  )}


                  <Button
                    type="submit"
                    className="w-full"
                    size="lg"
                    disabled={submitting || isMixedCart || platformBlocked || isMixedCurrency}
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="ml-2 h-5 w-5 animate-spin" />
                        جاري المعالجة...
                      </>
                    ) : (
                      <>
                        <ShoppingCart className="ml-2 h-5 w-5" />
                        تأكيد الطلب
                      </>
                    )}
                  </Button>
                </CardContent>
              </Card>
            </div>
          </div>
        </form>
      </main>
      <Footer />
    </div>
  );
};

export default Checkout;
