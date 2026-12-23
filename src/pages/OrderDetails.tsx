import { LISTING_SECTIONS, CONDITIONS } from "@/lib/listingSections";
import { useEffect, useState, useCallback, useRef } from "react";
import { orderPaymentMethodLabel } from "@/lib/productPaymentMethods";
import { mergeSavedProductTracking } from "@/lib/liveProductTracking";
import { useParams, useNavigate, Link } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { formatPrice } from "@/lib/currency";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, ArrowRight, Package, MapPin, Phone, Calendar, Receipt, XCircle, Truck, History, MessageSquare, Send } from "lucide-react";
import { format } from "date-fns";
import { ar } from "date-fns/locale";
import CancelOrderDialog, { canCancelOrder } from "@/components/CancelOrderDialog";
import OrderStatusTimeline from "@/components/OrderStatusTimeline";
import OrderTimelineLog from "@/components/orders/OrderTimelineLog";
import OrderHelpActions from "@/components/orders/OrderHelpActions";
import CustomerInvoice from "@/components/orders/CustomerInvoice";
import OrderProductImage from "@/components/orders/OrderProductImage";
import OrderItemTrackingCard from "@/components/orders/OrderItemTrackingCard";
import { useToast } from "@/hooks/use-toast";
import { orderChatSellers } from "@/lib/orderChatSellers";

const statusMap: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  pending: { label: "قيد الانتظار", variant: "secondary" },
  confirmed: { label: "تم التأكيد", variant: "default" },
  preparing: { label: "قيد التجهيز", variant: "secondary" },
  processing: { label: "قيد التجهيز", variant: "secondary" },
  ready_for_shipping: { label: "جاهز للشحن", variant: "outline" },
  shipped: { label: "تم الشحن", variant: "outline" },
  out_for_delivery: { label: "تم تسليم الطلب إلى مركز الشحن", variant: "outline" },
  delivered: { label: "تم الاستلام", variant: "default" },
  completed: { label: "تم الاستلام", variant: "default" },
  cancelled: { label: "ملغي", variant: "destructive" },
  returned: { label: "مرتجع", variant: "outline" },
  refunded: { label: "تم رد المبلغ", variant: "outline" },
};

interface OrderNote {
  id: string;
  note: string;
  author_role: string;
  author_name: string | null;
  is_internal: boolean;
  created_at: string;
}

const ROLE_LABELS: Record<string, string> = {
  buyer: "أنت",
  seller: "البائع",
  admin: "SiloShop",
  system: "النظام",
};

const orderDisplayNumber = (order: any) =>
  order?.order_number || `#${String(order?.id || "").slice(0, 8).toUpperCase()}`;

const OrderDetails = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const { toast } = useToast();
  const [order, setOrder] = useState<any>(null);
  const [items, setItems] = useState<any[]>([]);
  const [shipping, setShipping] = useState<any>(null);
  const [trackingItems, setTrackingItems] = useState<any[]>([]);
  const loadVersion = useRef(0);
  const [loading, setLoading] = useState(true);
  const [notes, setNotes] = useState<OrderNote[]>([]);
  const [notesLoading, setNotesLoading] = useState(true);
  const [newNote, setNewNote] = useState("");
  const [submittingNote, setSubmittingNote] = useState(false);

  useEffect(() => {
    if (!authLoading && !user) navigate("/auth", { replace: true });
  }, [user, authLoading, navigate]);

  const loadNotes = useCallback(async () => {
    if (!id) return;
    setNotesLoading(true);
    try {
      const { data, error } = await supabase.rpc("list_order_notes", { _order_id: id });
      if (error) throw error;
      setNotes((data || []) as OrderNote[]);
    } catch (error: any) {
      toast({
        title: "تعذر تحميل الملاحظات",
        description: error?.message || "حدث خطأ أثناء تحميل ملاحظات الطلب",
        variant: "destructive",
      });
    } finally {
      setNotesLoading(false);
    }
  }, [id, toast]);

  const load = useCallback(async (initial = false) => {
      if (!user || !id) return;
      const version = ++loadVersion.current;
      if (initial) setLoading(true);
      const { data: ord } = await supabase
        .from("orders")
        .select("*")
        .eq("id", id)
        .eq("customer_id", user.id)
        .maybeSingle();
      if (version !== loadVersion.current) return;
      if (!ord) { setLoading(false); return; }
      const { data: children } = await supabase.from("orders").select("id,vendor_id,shipment_tracking_enabled").eq("parent_order_id", id);
      const parentId = ord.parent_order_id;
      const { data: oi } = await supabase
        .from("order_items")
        .select("id, order_id, product_id, quantity, price, currency, vendor_id, variant_label, listing_section, product_condition, product_name, product_image, discount_amount, subtotal, tracking_status,tracking_number,shipping_carrier,tracking_updated_at, product:products(id, name, image_url)")
        .in("order_id", parentId ? [id, parentId] : [id, ...(children ?? []).map((child) => child.id)]);
      const ownItems = (oi ?? []).filter((item) => !parentId || item.order_id === id || item.vendor_id === ord.vendor_id);
      const { data: sd } = await supabase
        .from("shipping_details")
        .select("*")
        .eq("order_id", id)
        .maybeSingle();
      if (version !== loadVersion.current) return;
      setOrder(ord);
      setItems(ownItems);
      setTrackingItems(ownItems.filter((item) => ord.shipment_tracking_enabled || (children ?? []).some((child) => child.shipment_tracking_enabled && child.vendor_id === item.vendor_id)));
      setShipping(sd || null);
      setLoading(false);
  }, [id, user]);

  useEffect(() => {
    void load(true);
    void loadNotes();
  }, [load, loadNotes]);

  // Realtime: reflect status updates from vendor/admin immediately
  useEffect(() => {
    if (!user || !id) return;
    const channel = supabase
      .channel(`order-detail-${id}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "orders", filter: `id=eq.${id}` },
        (payload) => {
          setOrder((prev: any) => (prev ? { ...prev, ...(payload.new as any) } : prev));
          void load();
        }
      )
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "order_items" }, (payload) => {
        setItems((prev) => mergeSavedProductTracking(prev, payload.new));
        setTrackingItems((prev) => mergeSavedProductTracking(prev, payload.new));
        void load();
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "orders", filter: `parent_order_id=eq.${id}` }, () => { void load(); })
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "shipping_details", filter: `order_id=eq.${id}` },
        () => {
          void supabase
            .from("shipping_details")
            .select("*")
            .eq("order_id", id)
            .maybeSingle()
            .then(({ data }) => setShipping(data || null));
        }
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") void load();
      });
    return () => {
      loadVersion.current += 1;
      supabase.removeChannel(channel);
    };
  }, [id, user, load]);

  const submitNote = async () => {
    if (!newNote.trim() || !id) return;
    setSubmittingNote(true);
    try {
      const { error } = await supabase.rpc("add_order_note", {
        _order_id: id,
        _note: newNote.trim(),
        _is_internal: false,
      });
      if (error) throw error;
      setNewNote("");
      await loadNotes();
    } catch (error: any) {
      toast({
        title: "تعذر إرسال الملاحظة",
        description: error?.message || "حدث خطأ أثناء إرسال الملاحظة",
        variant: "destructive",
      });
    } finally {
      setSubmittingNote(false);
    }
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex flex-col"><Navbar />
        <div className="flex-1 flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
        <Footer />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="min-h-screen flex flex-col"><Navbar />
        <main className="flex-1 container px-4 py-12 text-center space-y-4">
          <Package className="h-16 w-16 mx-auto text-muted-foreground" />
          <h1 className="text-xl font-bold">الطلب غير موجود</h1>
          <Button onClick={() => navigate("/orders")}>العودة للطلبات</Button>
        </main>
        <Footer />
      </div>
    );
  }

  const status = statusMap[order.status || "pending"] || statusMap.pending;

  const itemsTotal = items.reduce((s, it) => s + Number(it.price) * it.quantity, 0);
  const itemsDiscount = items.reduce((s, it) => s + Number(it.discount_amount || 0), 0);

  const subtotal = Number(order.subtotal_amount || 0) || itemsTotal;
  const discount = Number(order.discount_amount || 0) || itemsDiscount;
  const shippingAmount = Number(order.shipping_amount || 0) ||
    Math.max(0, Number(order.total_amount) - itemsTotal + discount);
  const taxAmount = Number(order.tax_amount || 0);
  const total = Number(order.total_amount || 0) || (subtotal - discount + shippingAmount + taxAmount);

  const shippingCompany = shipping?.shipping_company || order.courier_name || null;
  const estimatedDelivery = shipping?.estimated_delivery || order.estimated_delivery || null;
  const shippedAt = shipping?.shipped_at || order.shipped_at || null;
  const deliveredAt = shipping?.delivered_at || order.delivered_at || null;
  const shippingNotes = shipping?.shipping_notes || order.shipping_notes || null;
  const shippingDuration = (order as any).shipping_duration_text as string | null;
  const paymentMethodLabel = orderPaymentMethodLabel(order.payment_method);
  const hasShippingInfo = !!(shippingDuration || shippingCompany || estimatedDelivery || shippedAt || deliveredAt || shippingNotes);

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main className="flex-1 container px-4 py-6 sm:py-8 space-y-4">
        <Button variant="ghost" size="sm" onClick={() => navigate("/orders")}>
          <ArrowRight className="h-4 w-4 ml-1" /> العودة للطلبات
        </Button>

        <Card>
          <CardHeader>
            <CardTitle className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="min-w-0 break-words">تفاصيل الطلب {orderDisplayNumber(order)}</span>
              <Badge variant={status.variant} className="max-w-full self-start whitespace-normal sm:max-w-[70%] sm:self-auto">
                {status.label}
              </Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <OrderStatusTimeline
              status={order.status || order.tracking_status || "pending"}
              className="pb-3"
            />
            {order.invoice_number && (
              <p className="flex items-center gap-2 text-muted-foreground">
                <Receipt className="h-4 w-4" /> رقم الفاتورة: <span className="font-mono">{order.invoice_number}</span>
              </p>
            )}
            <p className="flex items-center gap-2"><Calendar className="h-4 w-4 text-muted-foreground" />
              {format(new Date(order.created_at), "dd MMMM yyyy - HH:mm", { locale: ar })}
            </p>
            {(order as any).pickup_center_name ? (
              <div className="flex items-start gap-2">
                <MapPin className="mt-0.5 h-4 w-4 text-muted-foreground" />
                <span>
                  <span className="font-semibold">الاستلام من: {(order as any).pickup_center_name}</span>
                  {(order as any).pickup_center_address && (
                    <span className="block text-muted-foreground">{(order as any).pickup_center_address}</span>
                  )}
                  {(order as any).pickup_center_city && (
                    <span className="block text-muted-foreground">
                      {(order as any).pickup_center_governorate} - {(order as any).pickup_center_city}
                    </span>
                  )}

                </span>
              </div>
            ) : order.shipping_address ? (
              <p className="flex items-start gap-2"><MapPin className="h-4 w-4 text-muted-foreground mt-0.5" />{order.shipping_address}</p>
            ) : null}

            {order.phone && <p className="flex items-center gap-2" dir="ltr"><Phone className="h-4 w-4 text-muted-foreground" />{order.phone}</p>}
            {order.notes && <p className="text-muted-foreground bg-muted/50 p-2 rounded">{order.notes}</p>}
            <p className="flex items-center gap-2"><Receipt className="h-4 w-4 text-muted-foreground" />طريقة الدفع: <span className="font-semibold">{paymentMethodLabel}</span></p>
            {order.payment_method === "sham_cash" && !order.parent_order_id && (
              <Button asChild size="sm" variant={order.payment_status === "paid" ? "outline" : "default"}>
                <Link to={`/orders/${order.id}/sham-cash`}>
                  {order.payment_status === "paid" ? "تفاصيل دفع شام كاش" : "إتمام الدفع عبر شام كاش"}
                </Link>
              </Button>
            )}
            {order.confirmed_at && (
              <p className="flex items-center gap-2">
                <Calendar className="h-4 w-4 text-muted-foreground" />
                تاريخ التأكيد: <span className="font-semibold">{format(new Date(order.confirmed_at), "dd MMMM yyyy - HH:mm", { locale: ar })}</span>
              </p>
            )}
            {order.status === "cancelled" && order.cancellation_reason && (
              <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 space-y-1">
                <p className="flex items-center gap-2 font-semibold text-destructive">
                  <XCircle className="h-4 w-4" /> تم إلغاء الطلب
                </p>
                <p className="text-muted-foreground">
                  السبب: <span className="text-foreground">{order.cancellation_reason}</span>
                </p>
                {order.cancelled_at && (
                  <p className="text-xs text-muted-foreground">
                    بتاريخ {format(new Date(order.cancelled_at), "dd MMMM yyyy - HH:mm", { locale: ar })}
                    {order.cancelled_by_role ? ` — بواسطة ${
                      order.cancelled_by_role === "buyer" ? "المشتري" :
                      order.cancelled_by_role === "seller" ? "البائع" : "SiloShop"
                    }` : ""}
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>المنتجات</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {items.map((it, idx) => {
              const name = it.product_name || it.product?.name || "منتج";
              const lineSubtotal = it.subtotal != null ? Number(it.subtotal) : Number(it.price) * it.quantity;
              return (
                <Link to={(it.product_id || it.product?.id) ? `/product/${it.product_id || it.product?.id}` : "#"} key={idx}
                  className="flex items-center gap-3 p-3 rounded-lg bg-muted/30 hover:bg-muted/60 transition-colors">
                  <OrderProductImage
                    image={it.product_image}
                    fallbackImage={it.product?.image_url}
                    productId={it.product?.id}
                    orderItemId={it.id}
                    alt={name}
                    className="w-16 h-16 shrink-0 rounded object-cover"
                  />
                  <div className="flex-1">
                    <p className="font-medium">{name}</p>
                    {it.listing_section && <p className="text-xs text-muted-foreground">{LISTING_SECTIONS.find(s=>s.value===it.listing_section)?.label}{it.listing_section === "used" ? ` · ${CONDITIONS.find(c=>c.value===it.product_condition)?.label ?? ""}` : ""}</p>}
                    {it.variant_label && <p className="text-xs text-muted-foreground">{it.variant_label}</p>}
                    <p className="text-xs text-muted-foreground">{it.quantity} × {formatPrice(it.price, it.currency ?? order.currency, { maximumFractionDigits: 2 })}</p>
                  </div>
                  <p className="font-bold">{formatPrice(lineSubtotal, it.currency ?? order.currency, { maximumFractionDigits: 2 })}</p>
                </Link>
              );
            })}
          </CardContent>
        </Card>

        {trackingItems.length > 0 && <section className="space-y-3" dir="rtl">
          <h2 className="text-xl font-semibold">تتبع المنتجات</h2>
          {trackingItems.map((item) => <OrderItemTrackingCard key={item.id} item={item} />)}
        </section>}

        {hasShippingInfo && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Truck className="h-5 w-5" /> معلومات الشحن
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              {shippingDuration && <p>مدة الشحن: <span className="font-semibold">{shippingDuration}</span></p>}
              <p>طريقة الدفع: <span className="font-semibold">{paymentMethodLabel}</span></p>
              {shippingCompany && <p>شركة الشحن: <span className="font-semibold">{shippingCompany}</span></p>}
              {estimatedDelivery && (
                <p>موعد التسليم المتوقع: <span className="font-semibold">{format(new Date(estimatedDelivery), "dd MMMM yyyy", { locale: ar })}</span></p>
              )}
              {shippedAt && (
                <p>تاريخ الشحن: <span className="font-semibold">{format(new Date(shippedAt), "dd MMMM yyyy - HH:mm", { locale: ar })}</span></p>
              )}
              {deliveredAt && (
                <p>تاريخ التسليم: <span className="font-semibold">{format(new Date(deliveredAt), "dd MMMM yyyy - HH:mm", { locale: ar })}</span></p>
              )}
              {shippingNotes && <p className="text-muted-foreground">{shippingNotes}</p>}
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <History className="h-5 w-5" /> سجل تحديثات الطلب
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <OrderTimelineLog orderId={order.id} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><Receipt className="h-5 w-5" />ملخص الفاتورة</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">المنتجات</span><span>{formatPrice(subtotal, order.currency, { maximumFractionDigits: 2 })}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">الشحن</span><span>{shippingAmount > 0 ? formatPrice(shippingAmount, order.currency, { maximumFractionDigits: 2 }) : "مجاني"}</span></div>
            {discount > 0 && (
              <div className="flex justify-between text-green-600"><span>الخصم {order.coupon_code ? `(${order.coupon_code})` : ""}</span><span>-{formatPrice(discount, order.currency, { maximumFractionDigits: 2 })}</span></div>
            )}
            {taxAmount > 0 && (
              <div className="flex justify-between"><span className="text-muted-foreground">الضريبة</span><span>{formatPrice(taxAmount, order.currency, { maximumFractionDigits: 2 })}</span></div>
            )}
            <div className="border-t pt-2 mt-2 flex justify-between font-bold text-lg">
              <span>الإجمالي</span><span className="text-primary">{formatPrice(total, order.currency, { maximumFractionDigits: 2 })}</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <MessageSquare className="h-5 w-5" /> ملاحظات الطلب
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {notesLoading ? (
              <div className="flex justify-center py-4"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
            ) : notes.length === 0 ? (
              <p className="text-sm text-muted-foreground">لا توجد ملاحظات على هذا الطلب بعد.</p>
            ) : (
              <div className="space-y-3">
                {notes.map((n) => (
                  <div key={n.id} className="rounded-lg bg-muted/30 p-3 text-sm space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{n.author_name || ROLE_LABELS[n.author_role] || n.author_role}</span>
                      <Badge variant="outline" className="text-[0.625rem]">{ROLE_LABELS[n.author_role] || n.author_role}</Badge>
                      <span className="text-xs text-muted-foreground mr-auto">
                        {format(new Date(n.created_at), "dd MMMM yyyy - HH:mm", { locale: ar })}
                      </span>
                    </div>
                    <p>{n.note}</p>
                  </div>
                ))}
              </div>
            )}
            <div className="flex flex-col gap-2">
              <Textarea
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
                placeholder="أضف ملاحظة على الطلب..."
                maxLength={500}
              />
              <Button
                size="sm"
                className="self-end gap-2"
                onClick={submitNote}
                disabled={submittingNote || !newNote.trim()}
              >
                {submittingNote ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                إرسال
              </Button>
            </div>
          </CardContent>
        </Card>

        <Button variant="outline" className="w-full" onClick={() => navigate(`/orders/track/${order.id}`)}>
          تتبع الطلب
        </Button>
        {order.status !== "cancelled" && <CustomerInvoice orderId={order.id} />}
        <CancelOrderDialog
          orderId={order.id}
          status={order.status}
          trackingStatus={order.tracking_status}
          variant="destructive"
          size="default"
          onCancelled={() => {
            setOrder((prev: any) => prev ? { ...prev, status: "cancelled" } : prev);
          }}
        />
        {order.status !== "cancelled" && (
          <OrderHelpActions orderId={order.id} vendorIds={orderChatSellers(items)} />
        )}
      </main>
      <Footer />
    </div>
  );
};

export default OrderDetails;
