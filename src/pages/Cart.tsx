import { useCallback, useEffect, useRef, useState } from "react";
import { readCartStock, removeUnavailableCartRows, validateCartQuantity } from "@/lib/cartStock";
import { formatVariantLabel } from "@/lib/variantRequirement";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { quoteCoupon, couponErrorMessage, saveAppliedCouponCode, loadAppliedCouponCode } from "@/lib/couponQuote";
import { fetchActiveDeals, applyDeal } from "@/lib/dealPricing";
import { quoteListingPrice } from "@/lib/listingSections";
import {
  COUPON_CURRENCY,
  currencyName,
  currencySymbol,
  formatPrice,
  isKnownCurrency,
  normalizeCurrency,
  totalsByCurrency,
} from "@/lib/currency";
import { shippingDetailLabel, shippingSummaryLabel, isFreeShipping } from "@/lib/shippingDisplay";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import CartRecommendations from "@/components/CartRecommendations";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Minus, Plus, Trash2, ShoppingCart, Loader2, Percent, Tag, Truck, Receipt, X, CheckCircle2, MapPin, Pencil, Bookmark } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { notifySync, useSyncListener } from "@/lib/uiSync";

interface QuantityDiscount {
  min_quantity: number;
  discount_percentage: number;
}

interface CartItem {
  id: string;
  quantity: number;
  variant_id?: string | null;
  variantLabel?: string;
  quoteError?: boolean;
  product: {
    id: string;
    name: string;
    price: number;
    currency?: string | null;
    image_url: string;
    stock_quantity: number;
    category_id: string;
    shipping_cost?: number;
    shipping_mode?: string | null;
    shipping_duration_text?: string | null;
    listing_section?: string | null;
    min_order_quantity?: number | null;
  };
}

const CART_SELECT = `
  id,
  quantity,
  variant_id,
  variant:product_variants(id, attributes, price, discount_price, stock_quantity, is_active),
  product:products(id, name, price, currency, image_url, stock_quantity, category_id, shipping_cost, shipping_mode, shipping_duration_text, listing_section, min_order_quantity)
`;

/** Applies active «عروض اليوم» deals so the cart charges the real deal price. */
const withDeals = async (rows: CartItem[]): Promise<CartItem[]> => {
  const quoted = await Promise.all(rows.map(async (r) => {
    if (r.product?.listing_section !== "wholesale") return r;
    try {
      const q = await quoteListingPrice(r.product.id, r.quantity, r.variant_id);
      return { ...r, product: { ...r.product, price: q.unit_price } };
    } catch {
      return { ...r, quoteError: true };
    }
  }));
  rows = quoted;
  const deals = await fetchActiveDeals(rows.map((r) => r.product?.id).filter(Boolean) as string[]);
  return rows.map((r) =>
    r.product && r.product.listing_section !== "wholesale" && deals[r.product.id]
      ? { ...r, product: { ...r.product, price: applyDeal(Number(r.product.price), deals[r.product.id]) } }
      : r,
  );
};

/** Applies the chosen variant's own price and stock to the cart row. */
const withVariant = (rows: any[]): CartItem[] =>
  (rows || []).map((row: any) => {
    const v = row.variant;
    if (!v) return { ...row, variantLabel: undefined, product: row.product ? { ...row.product, stock_quantity: row.variant_id ? 0 : row.product.stock_quantity } : null } as CartItem;
    const attrs = (v.attributes || {}) as Record<string, string>;
    const price = v.discount_price ?? v.price ?? row.product?.price;
    return {
      ...row,
      variantLabel: formatVariantLabel(attrs),
      product: {
        ...row.product,
        price: Number(price),
        stock_quantity: v.is_active === false ? 0 : (v.stock_quantity ?? 0),
      },
    } as CartItem;
  });


interface CartItemWithDiscount extends CartItem {
  appliedDiscount: number;
  discountedPrice: number;
  savings: number;
}

interface SavedItem {
  id: string;
  quantity: number;
  variant_id?: string | null;
  product: {
    id: string;
    name: string;
    price: number;
    image_url: string;
    stock_quantity: number;
  };
}

const Cart = () => {
  const { user, loading: authLoading } = useAuth();
  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  const [discounts, setDiscounts] = useState<Record<string, QuantityDiscount[]>>({});
  const [loading, setLoading] = useState(true);
  const [couponCode, setCouponCode] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<any>(null);
  const [couponDiscount, setCouponDiscount] = useState(0);
  const [validatingCoupon, setValidatingCoupon] = useState(false);
  const [defaultAddress, setDefaultAddress] = useState<any>(null);
  const [savedItems, setSavedItems] = useState<SavedItem[]>([]);
  const [savedLoading, setSavedLoading] = useState(true);
  const [processingSavedId, setProcessingSavedId] = useState<string | null>(null);
  const [savingItemId, setSavingItemId] = useState<string | null>(null);
  const [cartVersion, setCartVersion] = useState(0);
  const quantityLocks = useRef(new Set<string>());
  const [updatingItems, setUpdatingItems] = useState<Set<string>>(new Set());
  const navigate = useNavigate();
  const { toast } = useToast();

  const refreshCart = useCallback(() => setCartVersion((v) => v + 1), []);
  useSyncListener(["cart"], refreshCart);
  useEffect(() => {
    if (!user) return;
    const refresh = () => {
      refreshCart();
      notifySync("favorites");
    };
    const channel = supabase.channel(`cart-stock-${user.id}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "products" }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "product_variants" }, refresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "cart_items", filter: `user_id=eq.${user.id}` }, refreshCart)
      .subscribe();
    window.addEventListener("focus", refresh);
    return () => { window.removeEventListener("focus", refresh); void supabase.removeChannel(channel); };
  }, [user, refreshCart]);

  useEffect(() => {
    let cancelled = false;
    const fetchCart = async () => {
      if (!user) {
        setLoading(false);
        return;
      }

      try {
        const { data, error } = await supabase
          .from("cart_items")
          .select(CART_SELECT)
          .eq("user_id", user.id);

        if (error) throw error;
        const cleaned = await removeUnavailableCartRows(user.id, withVariant(data as any));
        // Keep failed deletions visible with the existing manual remove control.
        const rows = await withDeals(cleaned.rows.filter(item => item.product));
        if (cancelled) return;
        setCartItems(rows);
        if (cleaned.removedCount > 0) {
          notifySync("cart");
          toast({ title: "نفذت الكمية", description: "تمت إزالة المنتجات غير المتوفرة من السلة" });
        }
        if (cleaned.error) {
          toast({ title: "خطأ", description: "تعذر حذف المنتجات النافدة من السلة؛ يمكنك حذفها يدويًا", variant: "destructive" });
        }


        // Fetch quantity discounts for all products
        if (data && data.length > 0) {
          const productIds = data.filter((item: any) => item.product).map((item: any) => item.product.id);
          const { data: discountData } = await supabase
            .from("quantity_discounts")
            .select("product_id, min_quantity, discount_percentage")
            .in("product_id", productIds)
            .order("min_quantity", { ascending: true });

          if (discountData) {
            const discountMap: Record<string, QuantityDiscount[]> = {};
            discountData.forEach((d: any) => {
              if (!discountMap[d.product_id]) {
                discountMap[d.product_id] = [];
              }
              discountMap[d.product_id].push({
                min_quantity: d.min_quantity,
                discount_percentage: d.discount_percentage,
              });
            });
            if (!cancelled) setDiscounts(discountMap);
          }
        }
      } catch (error) {
        if (cancelled) return;
        toast({
          title: "خطأ",
          description: "فشل في جلب عربة التسوق",
          variant: "destructive",
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchCart();
    return () => { cancelled = true; };
  }, [user, toast, cartVersion]);

  const fetchSavedItems = async () => {
    if (!user) {
      setSavedLoading(false);
      return;
    }
    try {
      const { data, error } = await supabase
        .from("saved_for_later")
        .select(`
          id,
          quantity,
          variant_id,
          product:products(id, name, price, currency, image_url, stock_quantity)
        `)
        .eq("user_id", user.id)
        .order("created_at", { ascending: false });

      if (error) throw error;
      setSavedItems((data as any) || []);
    } catch (error) {
      toast({
        title: "خطأ",
        description: "فشل في جلب المنتجات المحفوظة",
        variant: "destructive",
      });
    } finally {
      setSavedLoading(false);
    }
  };

  useEffect(() => {
    fetchSavedItems();
  }, [user]);

  useEffect(() => {
    const loadDefault = async () => {
      if (!user) return;
      const { data } = await supabase
        .from("delivery_addresses")
        .select("id, label, recipient_name, city, phone")
        .eq("user_id", user.id)
        .eq("is_default", true)
        .maybeSingle();
      setDefaultAddress(data);
    };
    void loadDefault();
  }, [user]);

  const getApplicableDiscount = (productId: string, quantity: number): number => {
    const productDiscounts = discounts[productId] || [];
    let maxDiscount = 0;

    for (const discount of productDiscounts) {
      if (quantity >= discount.min_quantity) {
        maxDiscount = Math.max(maxDiscount, discount.discount_percentage);
      }
    }

    return maxDiscount;
  };

  const getNextDiscountTier = (productId: string, quantity: number): QuantityDiscount | null => {
    const productDiscounts = discounts[productId] || [];
    
    for (const discount of productDiscounts) {
      if (quantity < discount.min_quantity) {
        return discount;
      }
    }
    
    return null;
  };

  const calculateItemsWithDiscounts = (): CartItemWithDiscount[] => {
    return cartItems.map(item => {
      // Wholesale lines already carry the server price (tiers and deals included).
      const discount = item.product.listing_section === "wholesale" ? 0 : getApplicableDiscount(item.product.id, item.quantity);
      const originalTotal = Number(item.product.price) * item.quantity;
      const discountAmount = (originalTotal * discount) / 100;
      const discountedTotal = originalTotal - discountAmount;

      return {
        ...item,
        appliedDiscount: discount,
        discountedPrice: discountedTotal,
        savings: discountAmount,
      };
    });
  };

  const updateQuantity = async (itemId: string, newQuantity: number) => {
    const item = cartItems.find(row => row.id === itemId);
    if (!item || !user || quantityLocks.current.has(itemId)) return;
    quantityLocks.current.add(itemId);
    setUpdatingItems(new Set(quantityLocks.current));

    try {
      const stock = await readCartStock(item.product.id, item.variant_id);
      setCartItems(items => items.map(row => row.id === itemId
        ? { ...row, product: { ...row.product, stock_quantity: stock } } : row));
      validateCartQuantity(newQuantity, stock);
      const { error } = await supabase
        .from("cart_items")
        .update({ quantity: newQuantity })
        .eq("id", itemId)
        .eq("user_id", user.id);

      if (error) throw error;

      const q = item.product.listing_section === "wholesale" ? await quoteListingPrice(item.product.id, newQuantity, item.variant_id) : null;
      setCartItems(items => items.map(row => row.id === itemId ? { ...row, quantity: newQuantity, quoteError: false, product: { ...row.product, price: q?.unit_price ?? row.product.price } } : row));
      notifySync("cart");
    } catch (error) {
      toast({
        title: "خطأ",
        description: error instanceof Error ? error.message : "تعذر تحديث الكمية؛ تحقق من المخزون المتاح",
        variant: "destructive",
      });
      refreshCart();
    } finally {
      quantityLocks.current.delete(itemId);
      setUpdatingItems(new Set(quantityLocks.current));
    }
  };

  const removeItem = async (itemId: string) => {
    try {
      const { error } = await supabase
        .from("cart_items")
        .delete()
        .eq("id", itemId);

      if (error) throw error;

      setCartItems(items => items.filter(item => item.id !== itemId));
      notifySync("cart");

      toast({
        title: "تم الحذف",
        description: "تم حذف المنتج من السلة",
      });
    } catch (error) {
      toast({
        title: "خطأ",
        description: "فشل في حذف المنتج",
        variant: "destructive",
      });
    }
  };

  const saveForLater = async (item: CartItem) => {
    if (!user) return;
    setSavingItemId(item.id);
    try {
      const variantId = item.variant_id ?? null;
      const { data: existingRows, error: fetchError } = await supabase
        .from("saved_for_later")
        .select("id, quantity, variant_id")
        .eq("user_id", user.id)
        .eq("product_id", item.product.id);
      const existing =
        (existingRows || []).find((r: any) => (r.variant_id ?? null) === variantId) || null;

      if (fetchError) throw fetchError;

      if (existing) {
        const { error: updateError } = await supabase
          .from("saved_for_later")
          .update({ quantity: existing.quantity + item.quantity })
          .eq("id", existing.id);
        if (updateError) throw updateError;
      } else {
        const { error: insertError } = await supabase.from("saved_for_later").insert({
          user_id: user.id,
          product_id: item.product.id,
          quantity: item.quantity,
          variant_id: variantId,
        });
        if (insertError) throw insertError;
      }


      const { error: deleteError } = await supabase
        .from("cart_items")
        .delete()
        .eq("id", item.id);
      if (deleteError) throw deleteError;

      setCartItems(items => items.filter(i => i.id !== item.id));
      notifySync("cart");
      await fetchSavedItems();

      toast({
        title: "تم الحفظ",
        description: "تم نقل المنتج إلى المحفوظات لوقت لاحق",
      });
    } catch (error) {
      toast({
        title: "خطأ",
        description: "فشل في حفظ المنتج لوقت لاحق",
        variant: "destructive",
      });
    } finally {
      setSavingItemId(null);
    }
  };

  const moveToCart = async (item: SavedItem) => {
    if (!user) return;
    setProcessingSavedId(item.id);
    try {
      const variantId = item.variant_id ?? null;
      const { data: cartRows, error: fetchError } = await supabase
        .from("cart_items")
        .select("id, quantity, variant_id")
        .eq("user_id", user.id)
        .eq("product_id", item.product.id);

      if (fetchError) throw fetchError;

      const existingCartItem =
        (cartRows || []).find((r) => (r.variant_id ?? null) === variantId) || null;

      const stock = await readCartStock(item.product.id, variantId);
      validateCartQuantity((existingCartItem?.quantity ?? 0) + item.quantity, stock);

      if (existingCartItem) {
        const { error: updateError } = await supabase
          .from("cart_items")
          .update({ quantity: existingCartItem.quantity + item.quantity })
          .eq("id", existingCartItem.id);
        if (updateError) throw updateError;
      } else {
        const { error: insertError } = await supabase.from("cart_items").insert({
          user_id: user.id,
          product_id: item.product.id,
          quantity: item.quantity,
          variant_id: variantId,
        });
        if (insertError) throw insertError;
      }


      const { error: deleteError } = await supabase
        .from("saved_for_later")
        .delete()
        .eq("id", item.id);
      if (deleteError) throw deleteError;

      setSavedItems(items => items.filter(i => i.id !== item.id));

      const { data, error } = await supabase
        .from("cart_items")
        .select(CART_SELECT)
        .eq("user_id", user.id);
      if (error) throw error;
      setCartItems(await withDeals(withVariant(data as any)));

      notifySync("cart");

      toast({
        title: "تم النقل",
        description: "تم نقل المنتج إلى عربة التسوق",
      });
    } catch (error) {
      toast({
        title: "خطأ",
        description: error instanceof Error ? error.message : "فشل في نقل المنتج إلى عربة التسوق",
        variant: "destructive",
      });
    } finally {
      setProcessingSavedId(null);
    }
  };

  const removeSaved = async (itemId: string) => {
    setProcessingSavedId(itemId);
    try {
      const { error } = await supabase
        .from("saved_for_later")
        .delete()
        .eq("id", itemId);
      if (error) throw error;

      setSavedItems(items => items.filter(i => i.id !== itemId));

      toast({
        title: "تم الحذف",
        description: "تم حذف المنتج من المحفوظات",
      });
    } catch (error) {
      toast({
        title: "خطأ",
        description: "فشل في حذف المنتج المحفوظ",
        variant: "destructive",
      });
    } finally {
      setProcessingSavedId(null);
    }
  };

  const itemsWithDiscounts = calculateItemsWithDiscounts();
  const TAX_RATE = 0; // الضريبة (VAT) — غير مطبّقة حالياً

  // Amounts are grouped per currency: USD and SYP are never summed together
  // and never converted.
  const rawCartCurrencies = itemsWithDiscounts.map((item) => (item.product as any).currency as string | null | undefined);
  const hasMissingCurrency = rawCartCurrencies.some((c) => !isKnownCurrency(c));
  const cartCurrencyList = Array.from(new Set(rawCartCurrencies.filter(isKnownCurrency).map((c) => normalizeCurrency(c))));
  const couponCurrency = cartCurrencyList[0] ?? COUPON_CURRENCY;
  const currencyTotals = totalsByCurrency(
    itemsWithDiscounts.map((item) => ({
      currency: (item.product as any).currency,
      lineSubtotal: Number(item.product.price) * item.quantity,
      savings: item.savings,
      shipping: Number(item.product.shipping_cost || 0),
    })),
    { couponDiscount, couponCurrency, taxRate: TAX_RATE },
  );
  const isMultiCurrency = currencyTotals.length > 1;
  const couponSupported = cartCurrencyList.length <= 1 && !hasMissingCurrency;

  // A coupon can only price a Syrian-pound order — drop it if the cart changes.
  useEffect(() => {
    if (appliedCoupon && !couponSupported) {
      setAppliedCoupon(null);
      setCouponDiscount(0);
    }
  }, [appliedCoupon, couponSupported]);

  const applyCoupon = async () => {
    if (!couponCode.trim()) {
      toast({ title: "خطأ", description: "يرجى إدخال كود الكوبون", variant: "destructive" });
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
    setValidatingCoupon(true);
    try {
      const data = await quoteCoupon(
        couponCode,
        itemsWithDiscounts.map((item: any) => ({ product_id: item.product.id, variant_id: item.variant_id ?? null, quantity: item.quantity })),
      );
      if (!data || data.error) {
        toast({ title: "الكوبون غير متاح", description: couponErrorMessage(data?.error), variant: "destructive" });
        return;
      }
      const discountAmount = Number(data.discount_amount) || 0;
      setAppliedCoupon(data);
      setCouponDiscount(discountAmount);
      saveAppliedCouponCode(data.code);
      toast({ title: "تم التطبيق", description: `تم تطبيق خصم ${formatPrice(discountAmount, couponCurrency, { maximumFractionDigits: 2 })} على منتجات المتجر المشمولة بالكوبون` });
    } catch (error) {
      toast({ title: "خطأ", description: error.message, variant: "destructive" });
    } finally {
      setValidatingCoupon(false);
    }
  };

  // Keep a saved coupon applied and re-priced by the server whenever the cart changes.
  const cartSignature = itemsWithDiscounts
    .map((i: any) => `${i.product.id}:${i.variant_id ?? ""}:${i.quantity}`)
    .join("|");
  useEffect(() => {
    const code = appliedCoupon?.code ?? loadAppliedCouponCode();
    if (!code || !couponSupported || itemsWithDiscounts.length === 0) return;
    let cancelled = false;
    void quoteCoupon(
      code,
      itemsWithDiscounts.map((item: any) => ({ product_id: item.product.id, variant_id: item.variant_id ?? null, quantity: item.quantity })),
    )
      .then((data) => {
        if (cancelled) return;
        if (!data || data.error) {
          if (appliedCoupon) {
            toast({ title: "تم إلغاء الكوبون", description: couponErrorMessage(data?.error), variant: "destructive" });
          }
          setAppliedCoupon(null);
          setCouponDiscount(0);
          saveAppliedCouponCode(null);
          return;
        }
        setCouponCode(data.code);
        setAppliedCoupon(data);
        setCouponDiscount(Number(data.discount_amount) || 0);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartSignature, couponSupported]);

  const removeCoupon = () => {
    saveAppliedCouponCode(null);
    setAppliedCoupon(null);
    setCouponDiscount(0);
    setCouponCode("");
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

  if (!user) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <div className="flex-1 flex items-center justify-center">
          <Card className="max-w-md w-full mx-4">
            <CardContent className="pt-6 text-center space-y-4">
              <ShoppingCart className="h-16 w-16 mx-auto text-muted-foreground" />
              <h2 className="text-2xl font-bold">سجل الدخول أولاً</h2>
              <p className="text-muted-foreground">
                يجب تسجيل الدخول لعرض عربة التسوق
              </p>
              <Button onClick={() => navigate("/auth", { state: { from: "/cart" } })} className="w-full">
                تسجيل الدخول
              </Button>
            </CardContent>
          </Card>
        </div>
        <Footer />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main className="container flex-1 px-3 py-5 sm:px-4 sm:py-8">
        <h1 className="mb-5 text-2xl font-bold sm:mb-8 sm:text-3xl">عربة التسوق</h1>

        {cartItems.length === 0 ? (
          <Card>
            <CardContent className="pt-6 text-center space-y-4">
              <ShoppingCart className="h-16 w-16 mx-auto text-muted-foreground" />
              <h2 className="text-2xl font-bold">عربة التسوق فارغة</h2>
              <p className="text-muted-foreground">
                ابدأ بإضافة منتجات إلى عربة التسوق
              </p>
              <Button onClick={() => navigate("/")}>
                تصفح المنتجات
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid lg:grid-cols-3 gap-8">
            <div className="lg:col-span-2 space-y-4">
              {itemsWithDiscounts.map((item) => {
                const nextTier = getNextDiscountTier(item.product.id, item.quantity);
                
                return (
                  <Card key={item.id}>
                    <CardContent className="p-3 sm:p-6">
                      <div className="grid min-w-0 grid-cols-[5rem_minmax(0,1fr)] gap-3 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-4">
                        <Link to={`/product/${item.product.id}`} aria-label={item.product.name}>
                          <img loading="lazy" decoding="async"
                            src={item.product.image_url}
                            alt={item.product.name}
                            className="aspect-square h-auto w-full rounded-lg object-cover"
                          />
                        </Link>
                        <div className="min-w-0 space-y-2">
                          <div className="flex min-w-0 items-start justify-between gap-1">
                            <div className="min-w-0">
                              <h3 className="text-sm font-bold leading-snug sm:text-lg"><Link to={`/product/${item.product.id}`} className="hover:text-primary">{item.product.name}</Link></h3>
                              {item.variantLabel && (
                                <p className="text-xs text-muted-foreground">{item.variantLabel}</p>
                              )}
                              <p className="text-sm text-muted-foreground">
                                {formatPrice(item.product.price, (item.product as any).currency)} للقطعة
                              </p>

                              <p className="text-sm inline-flex items-center gap-1 mt-0.5">
                                <Truck className="h-3.5 w-3.5 text-primary" />
                                {shippingDetailLabel(
                                  item.product.shipping_mode,
                                  item.product.shipping_cost,
                                  (item.product as any).currency,
                                )}
                              </p>
                              {item.product.shipping_duration_text && (
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  مدة الشحن: {item.product.shipping_duration_text}
                                </p>
                              )}
                            </div>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => removeItem(item.id)}
                            >
                              <Trash2 className="h-4 w-4 text-destructive" />
                            </Button>
                          </div>

                          {/* Quantity discount badge */}
                          {item.appliedDiscount > 0 && (
                            <Badge className="bg-green-500 hover:bg-green-600">
                              <Percent className="h-3 w-3 ml-1" />
                              خصم {item.appliedDiscount}% على الكمية
                            </Badge>
                          )}

                          {/* Next discount tier info */}
                          {nextTier && (
                            <p className="text-xs text-muted-foreground">
                              🎁 اشتر {nextTier.min_quantity - item.quantity} إضافية واحصل على خصم {nextTier.discount_percentage}%
                            </p>
                          )}

                          <div className="flex flex-col gap-2 min-[360px]:flex-row min-[360px]:items-center min-[360px]:justify-between">
                            <div className="flex items-center gap-1 sm:gap-2">
                              <Button
                                size="icon"
                                variant="outline"
                                onClick={() => updateQuantity(item.id, item.quantity - 1)}
                                aria-label="تقليل الكمية"
                                disabled={item.quantity <= (item.product.min_order_quantity ?? 1) || updatingItems.has(item.id)}
                              >
                                <Minus className="h-4 w-4" />
                              </Button>
                              <span className="w-8 text-center font-bold sm:w-12">
                                {item.quantity}
                              </span>
                              <Button
                                size="icon"
                                variant="outline"
                                onClick={() => updateQuantity(item.id, item.quantity + 1)}
                                aria-label="زيادة الكمية"
                                disabled={item.quantity >= item.product.stock_quantity || updatingItems.has(item.id)}
                              >
                                <Plus className="h-4 w-4" />
                              </Button>
                            </div>
                            <div className="text-end">
                              {item.appliedDiscount > 0 && (
                                <p className="text-sm text-muted-foreground line-through">
                                  {formatPrice(Number(item.product.price) * item.quantity, (item.product as any).currency, { maximumFractionDigits: 2 })}
                                </p>
                              )}
                              <p className="font-bold text-lg text-primary">
                                {formatPrice(item.discountedPrice, (item.product as any).currency, { maximumFractionDigits: 2 })}
                              </p>
                              {item.appliedDiscount > 0 && (
                                <p className="text-xs text-green-600">
                                  وفرت {formatPrice(item.savings, (item.product as any).currency, { maximumFractionDigits: 2 })}
                                </p>
                              )}
                            </div>
                          </div>

                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-muted-foreground"
                            onClick={() => saveForLater(item)}
                            disabled={savingItemId === item.id}
                          >
                            {savingItemId === item.id ? (
                              <Loader2 className="h-4 w-4 animate-spin ml-1" />
                            ) : (
                              <Bookmark className="h-4 w-4 ml-1" />
                            )}
                            حفظ لوقت لاحق
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>

            <div className="lg:col-span-1">
              <Card className="sticky top-4">
                <CardContent className="p-6 space-y-5">
                  <h2 className="text-xl font-bold">ملخص الطلب</h2>

                  {/* Delivery address */}
                  <div className="rounded-lg border p-3 space-y-2 bg-muted/30">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium flex items-center gap-1.5">
                        <MapPin className="h-4 w-4 text-primary" />
                        عنوان التوصيل
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        onClick={() => navigate("/account/addresses")}
                      >
                        <Pencil className="h-3 w-3 ml-1" />
                        {defaultAddress ? "تغيير" : "إضافة"}
                      </Button>
                    </div>
                    {defaultAddress ? (
                      <div className="text-xs text-muted-foreground leading-relaxed">
                        <p className="font-semibold text-foreground">{defaultAddress.recipient_name}</p>
                        <p>{defaultAddress.city}</p>
                        <p dir="ltr">{defaultAddress.phone}</p>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">لم يتم تحديد عنوان افتراضي. سيتم طلبه عند إتمام الطلب.</p>
                    )}
                  </div>

                  {/* Coupon section */}
                  <div className="space-y-2">
                    <Label htmlFor="cart-coupon" className="flex items-center gap-1.5">
                      <Tag className="h-3.5 w-3.5" />
                      كود الخصم
                    </Label>
                    {appliedCoupon ? (
                      <div className="flex items-center justify-between gap-2 rounded-md border border-green-500/40 bg-green-50 dark:bg-green-950/30 px-3 py-2">
                        <div className="flex items-center gap-2 text-sm font-medium text-green-700 dark:text-green-300">
                          <CheckCircle2 className="h-4 w-4" />
                          <span dir="ltr">{appliedCoupon.code}</span>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          onClick={removeCoupon}
                          aria-label="إزالة الكوبون"
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                    ) : (
                      <div className="flex gap-2">
                        <Input
                          id="cart-coupon"
                          value={couponCode}
                          onChange={(e) => setCouponCode(e.target.value)}
                          placeholder="أدخل الكود"
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              applyCoupon();
                            }
                          }}
                        />
                        <Button
                          type="button"
                          variant="outline"
                          onClick={applyCoupon}
                          disabled={validatingCoupon || !couponCode.trim() || !couponSupported}
                        >
                          {validatingCoupon ? <Loader2 className="h-4 w-4 animate-spin" /> : "تطبيق"}
                        </Button>
                      </div>
                    )}
                    {!couponSupported && (
                      <p className="text-xs text-muted-foreground">
                        لا يمكن تطبيق كوبون على سلة تجمع عملتين. كل كوبون يخص منتجات بائع محدد فقط.
                      </p>
                    )}
                  </div>

                  {/* Totals breakdown — one independent block per currency */}
                  {currencyTotals.map((t) => (
                    <div key={t.currency} className="space-y-2 border-t pt-4">
                      {isMultiCurrency && (
                        <p className="text-sm font-semibold">
                          إجمالي منتجات {currencyName(t.currency)} ({currencySymbol(t.currency)})
                        </p>
                      )}
                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground">المجموع الفرعي</span>
                        <span>{formatPrice(t.subtotal, t.currency, { maximumFractionDigits: 2 })}</span>
                      </div>

                      {t.savings > 0 && (
                        <div className="flex justify-between text-sm">
                          <span className="text-green-600 flex items-center gap-1">
                            <Percent className="h-3 w-3" />
                            خصم الكمية
                          </span>
                          <span className="text-green-600 font-medium">
                            -{formatPrice(t.savings, t.currency, { maximumFractionDigits: 2 })}
                          </span>
                        </div>
                      )}

                      {t.couponDiscount > 0 && (
                        <div className="flex justify-between text-sm">
                          <span className="text-green-600 flex items-center gap-1">
                            <Tag className="h-3 w-3" />
                            خصم الكوبون
                          </span>
                          <span className="text-green-600 font-medium">
                            -{formatPrice(t.couponDiscount, t.currency, { maximumFractionDigits: 2 })}
                          </span>
                        </div>
                      )}

                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground flex items-center gap-1">
                          <Truck className="h-3.5 w-3.5" />
                          تكلفة التوصيل
                        </span>
                        <span className={cartItems.filter((i) => normalizeCurrency(i.product.currency) === t.currency).every((i) => isFreeShipping(i.product.shipping_mode, i.product.shipping_cost)) ? "text-success font-medium" : ""}>
                          {shippingSummaryLabel(cartItems.filter((i) => normalizeCurrency(i.product.currency) === t.currency).map((i) => i.product), t.shipping, t.currency)}
                        </span>
                      </div>

                      <div className="flex justify-between text-sm">
                        <span className="text-muted-foreground flex items-center gap-1">
                          <Receipt className="h-3.5 w-3.5" />
                          الضريبة {TAX_RATE > 0 ? `(${(TAX_RATE * 100).toFixed(0)}%)` : ""}
                        </span>
                        <span>{formatPrice(t.tax, t.currency, { maximumFractionDigits: 2 })}</span>
                      </div>

                      <div className="border-t pt-3 mt-2">
                        <div className="flex justify-between font-bold text-lg">
                          <span>الإجمالي النهائي</span>
                          <span className="text-primary">
                            {formatPrice(t.total, t.currency, { maximumFractionDigits: 2 })}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}

                  {isMultiCurrency && (
                    <div className="rounded-lg border border-primary/20 bg-primary/5 p-3">
                      <p className="text-sm text-muted-foreground">
                        سلتك تحتوي منتجات بعملتين مختلفتين، ولا يتم جمع المبالغ أو تحويلها بين العملات.
                        يرجى إتمام منتجات كل عملة في طلب منفصل.
                      </p>
                    </div>
                  )}

                  {currencyTotals.some((t) => t.savings > 0 || t.couponDiscount > 0) && (
                    <div className="bg-green-50 dark:bg-green-950/40 p-3 rounded-lg space-y-0.5">
                      {currencyTotals
                        .filter((t) => t.savings > 0 || t.couponDiscount > 0)
                        .map((t) => (
                          <p
                            key={t.currency}
                            className="text-sm text-green-800 dark:text-green-200 font-medium"
                          >
                            🎉 لقد وفرت{" "}
                            {formatPrice(t.savings + t.couponDiscount, t.currency, {
                              maximumFractionDigits: 2,
                            })}{" "}
                            على هذا الطلب!
                          </p>
                        ))}
                    </div>
                  )}

                  {cartItems.some(i => i.quoteError) && <p className="text-sm text-destructive">تعذر احتساب سعر الجملة؛ أعد المحاولة قبل إتمام الطلب</p>}
                  <Button
                    className="w-full"
                    size="lg"
                    disabled={cartItems.some(i => i.quoteError) || updatingItems.size > 0}
                    onClick={() =>
                      navigate("/checkout", {
                        state: appliedCoupon
                          ? { couponCode: appliedCoupon.code, couponDiscount }
                          : undefined,
                      })
                    }
                  >
                    <ShoppingCart className="ml-2 h-5 w-5" />
                    إتمام الطلب
                  </Button>

                  <p className="text-xs text-muted-foreground text-center">
                    الدفع آمن ومحمي. يمكنك مراجعة الطلب قبل التأكيد.
                  </p>
                </CardContent>
              </Card>
            </div>
          </div>
        )}

        {/* Saved for later */}
        {savedItems.length > 0 && (
          <div className="mt-10 space-y-4">
            <h2 className="text-2xl font-bold flex items-center gap-2">
              <Bookmark className="h-5 w-5 text-primary" />
              محفوظ لوقت لاحق
            </h2>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {savedItems.map((item) => (
                <Card key={item.id}>
                  <CardContent className="p-4">
                    <div className="flex gap-3">
                      <Link to={`/product/${item.product.id}`} className="shrink-0" aria-label={item.product.name}>
                        <img loading="lazy" decoding="async"
                          src={item.product.image_url}
                          alt={item.product.name}
                          className="w-20 h-20 object-cover rounded-lg shrink-0"
                        />
                      </Link>
                      <div className="flex-1 min-w-0 space-y-1">
                        <h3 className="font-bold truncate"><Link to={`/product/${item.product.id}`} className="hover:text-primary">{item.product.name}</Link></h3>
                        <p className="text-sm text-muted-foreground">
                          {formatPrice(item.product.price, (item.product as any).currency)} للقطعة
                        </p>
                        <p className="text-xs text-muted-foreground">
                          الكمية: {item.quantity}
                        </p>
                        {item.product.stock_quantity <= 0 && (
                          <Badge variant="destructive">غير متوفر</Badge>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 mt-3">
                      <Button
                        size="sm"
                        className="flex-1"
                        onClick={() => moveToCart(item)}
                        disabled={processingSavedId === item.id || item.product.stock_quantity <= 0}
                      >
                        {processingSavedId === item.id ? (
                          <Loader2 className="h-4 w-4 animate-spin ml-1" />
                        ) : (
                          <ShoppingCart className="h-4 w-4 ml-1" />
                        )}
                        نقل إلى السلة
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => removeSaved(item.id)}
                        disabled={processingSavedId === item.id}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                        إزالة
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </div>
        )}

        {/* Smart Recommendations */}
        {cartItems.length > 0 && (
          <CartRecommendations
            cartProductIds={cartItems.map((item) => item.product.id)}
            cartCategoryIds={[...new Set(cartItems.map((item) => item.product.category_id).filter(Boolean))]}
          />
        )}
      </main>
      <Footer />
    </div>
  );
};

export default Cart;
