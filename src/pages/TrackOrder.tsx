import OrderProductImage from "@/components/orders/OrderProductImage";
import { formatPrice } from "@/lib/currency";
import { orderPaymentMethodLabel } from "@/lib/productPaymentMethods";
import { mergeSavedProductTracking } from "@/lib/liveProductTracking";
import { useFeatureFlags } from "@/hooks/useFeatureFlags";
import { useEffect, useRef, useState } from "react";
import { Link, useParams, useNavigate } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import OrderItemTrackingCard from "@/components/orders/OrderItemTrackingCard";
import { buildTrackingShipments, type SavedShipment, type TrackingProduct } from "@/lib/orderShipments";
import { type ProductTrackingHistory } from "@/lib/productTracking";
import { useVendorNames } from "@/hooks/useVendorNames";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Loader2, Package, MapPin, Clock, Truck, ExternalLink, RefreshCw, Wifi, WifiOff,
  XCircle, RotateCcw, FileText, CreditCard, StickyNote,
} from "lucide-react";
import { format, formatDistanceToNow } from "date-fns";
import { ar } from "date-fns/locale";
import { ORDER_STATUS_LABELS, ACTOR_ROLE_LABELS } from "@/lib/orderStatus";


// حالات إضافية لا يغطيها الشريط الأساسي (مسار الإرجاع/الاسترداد)
const EXTRA_STATUS_LABELS: Record<string, string> = {
  return_requested: "طلب إرجاع",
  returning: "جارٍ الإرجاع",
  refunded: "تم رد المبلغ",
};

const statusLabel = (status?: string | null): string => {
  const s = (status || "").trim().toLowerCase();
  const normalized = s === "processing" ? "preparing" : s;
  return ORDER_STATUS_LABELS[normalized] ?? EXTRA_STATUS_LABELS[normalized] ?? status ?? "";
};

const DESTRUCTIVE_STATUSES = new Set(["cancelled", "return_requested", "returning", "returned", "refunded"]);

const getBadgeVariant = (status: string): "default" | "outline" | "destructive" | "secondary" => {
  if (status === "cancelled") return "destructive";
  if (["return_requested", "returning", "returned", "refunded"].includes(status)) return "secondary";
  return "default";
};

interface OrderItem {
  id: string;
  order_id: string;
  vendor_id: string | null;
  product_id: string | null;
  quantity: number;
  price: number;
  product_name: string | null;
  product_image: string | null;
  variant_label: string | null;
}

interface ShippingDetails {
  shipping_company: string | null;
  estimated_delivery: string | null;
  shipped_at: string | null;
  delivered_at: string | null;
  shipping_notes: string | null;
}

interface Order {
  id: string;
  vendor_id: string | null;
  updated_at: string | null;
  order_number: string | null;
  invoice_number: string | null;
  created_at: string;
  total_amount: number;
  subtotal_amount: number | null;
  shipping_amount: number | null;
  discount_amount: number | null;
  tax_amount: number | null;
  payment_method: string | null;
  status: string;
  tracking_status: string;
  courier_name: string | null;
  estimated_delivery: string | null;
  shipping_address: string | null;
  shipping_notes: string | null;
  current_location_lat: number | null;
  current_location_lng: number | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
  confirmed_at: string | null;
  shipped_at: string | null;
  delivered_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  order_items: OrderItem[];
  shipping_details: ShippingDetails | ShippingDetails[] | null;
}

interface TrackingHistoryRow {
  status: string;
  description: string | null;
  actor_role: string | null;
  created_at: string;
}

const formatMoney = (n: number | null | undefined, currency?: string | null) =>
  formatPrice(n, currency);

const TrackOrder = () => {
  const { id } = useParams();
  const { user, loading: authLoading } = useAuth();
  void useFeatureFlags;
  // Per-order switch set by the admin (hidden by default).
  const [trackingAllowed, setTrackingAllowed] = useState(false);
  const trackingOn = trackingAllowed;
  const [order, setOrder] = useState<Order | null>(null);
  const [shipments, setShipments] = useState<SavedShipment[]>([]);
  const [shipmentItems, setShipmentItems] = useState<TrackingProduct[]>([]);
  const [itemHistory, setItemHistory] = useState<ProductTrackingHistory[]>([]);
  const loadVersion = useRef(0);
  const visibleItemIds = useRef(new Set<string>());
  const [shipmentError, setShipmentError] = useState(false);
  const vendorNames = useVendorNames(shipments.length ? shipments.map((s) => s.vendor_id) : shipmentItems.map((i) => i.vendor_id));
  const [statusHistory, setStatusHistory] = useState<TrackingHistoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());
  const [isLive, setIsLive] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null);
  const [, forceTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const { toast } = useToast();
  const navigate = useNavigate();

  useEffect(() => {
    if (!authLoading && !user) {
      navigate("/auth", { replace: true });
    }
  }, [user, authLoading, navigate]);

  useEffect(() => {
    if (!user || !id) return;
    fetchOrder();
    fetchStatusHistory();

    let pollInterval: ReturnType<typeof setInterval> | null = null;
    let realtimeConnected = false;
    let highlightTimer: ReturnType<typeof setTimeout> | undefined;
    const highlight = () => {
      setHighlightedIndex(0);
      clearTimeout(highlightTimer);
      highlightTimer = setTimeout(() => setHighlightedIndex(null), 3000);
    };

    // Start polling as fallback - will be cancelled when realtime connects
    const startPolling = () => {
      if (pollInterval) return;
      pollInterval = setInterval(() => {
        fetchOrder();
        fetchStatusHistory();
      }, 30000);
    };

    const stopPolling = () => {
      if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
      }
    };

    // Subscribe to realtime updates across order-related tables
    const channel = supabase
      .channel(`order-updates-${id}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'order_status_history',
          filter: `order_id=eq.${id}`,
        },
        () => {
          fetchOrder();
          fetchStatusHistory();
          highlight();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'tracking_history',
          filter: `order_id=eq.${id}`,
        },
        () => {
          fetchOrder();
          fetchStatusHistory();
          highlight();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'orders',
          filter: `id=eq.${id}`,
        },
        () => {
          fetchOrder();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'shipping_details',
          filter: `order_id=eq.${id}`,
        },
        () => {
          fetchOrder();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'shipping_details',
          filter: `order_id=eq.${id}`,
        },
        () => {
          fetchOrder();
        }
      )
      // Product shipment statuses (RLS limits events to this customer's own items).
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'order_items' }, (payload) => {
        if (!visibleItemIds.current.has(String(payload.new.id))) return;
        setShipmentItems((prev) => mergeSavedProductTracking(prev, payload.new));
        setOrder((prev) => prev ? { ...prev, order_items: mergeSavedProductTracking(prev.order_items ?? [], payload.new) } : prev);
        setLastUpdated(new Date());
        highlight();
        void fetchOrder();
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'order_item_status_history' }, (payload) => {
        if (visibleItemIds.current.has(String(payload.new.order_item_id))) void fetchOrder();
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          // Realtime is live: stop polling
          realtimeConnected = true;
          setIsLive(true);
          stopPolling();
          // Catch changes committed during the initial query or a reconnection.
          void fetchOrder();
          void fetchStatusHistory();
        } else if (
          status === 'CHANNEL_ERROR' ||
          status === 'TIMED_OUT' ||
          status === 'CLOSED'
        ) {
          // Realtime unavailable: fall back to polling every 30s
          realtimeConnected = false;
          setIsLive(false);
          startPolling();
        }
      });

    // Initial safety net: if realtime hasn't connected within 5s, start polling
    const fallbackTimer = setTimeout(() => {
      if (!realtimeConnected) startPolling();
    }, 5000);

    return () => {
      clearTimeout(fallbackTimer);
      clearTimeout(highlightTimer);
      loadVersion.current += 1;
      stopPolling();
      supabase.removeChannel(channel);
    };
  }, [id, user]);

  const shipmentKey = shipments.map((shipment) => shipment.id).sort().join(",");
  useEffect(() => {
    if (!user || !shipmentKey) return;
    const channel = supabase.channel(`seller-shipment-updates-${id}`);
    for (const shipmentId of shipmentKey.split(",")) {
      channel.on("postgres_changes", { event: "UPDATE", schema: "public", table: "orders", filter: `id=eq.${shipmentId}` }, () => { fetchOrder(); fetchStatusHistory(); });
      channel.on("postgres_changes", { event: "INSERT", schema: "public", table: "tracking_history", filter: `order_id=eq.${shipmentId}` }, () => { fetchOrder(); fetchStatusHistory(); });
    }
    channel.subscribe();
    // Polling also covers child channels that reconnect independently.
    const timer = setInterval(() => { fetchOrder(); fetchStatusHistory(); }, 30000);
    return () => { clearInterval(timer); supabase.removeChannel(channel); };
  }, [shipmentKey, id, user]);

  // Tick every 30s to refresh "since" label
  useEffect(() => {
    const t = setInterval(() => forceTick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  const fetchOrder = async () => {
    if (!user || !id) return;
    const version = ++loadVersion.current;

    const { data, error } = await supabase
      .from("orders")
      .select("*")
      .eq("id", id)
      .eq("customer_id", user.id)
      .maybeSingle();

    if (version !== loadVersion.current) return;
    if (error) {
      console.error(error);
      setLoading(false);
      return;
    }

    if (!data) { setOrder(null); setLoading(false); return; }
    // A seller sub-order holds no items itself; its products live on the parent order, matched by seller.
    const parentId = (data as { parent_order_id?: string | null }).parent_order_id ?? null;
    const subVendor = (data as { vendor_id?: string | null }).vendor_id ?? null;
    const children = parentId
      ? { data: [] as { id: string; vendor_id: string | null; status: string; tracking_status: string | null; updated_at: string; shipment_tracking_enabled: boolean }[], error: null }
      : await supabase.from("orders")
          .select("id, vendor_id, status, tracking_status, updated_at, shipment_tracking_enabled")
          .eq("parent_order_id", id).eq("customer_id", user.id).order("created_at");
    const childRows = children.data ?? [];
    const itemOrderIds = parentId ? [id, parentId] : [id, ...childRows.map((child) => child.id)];
    const [items, shipping] = await Promise.all([
      supabase.from("order_items").select("id, order_id, vendor_id, product_id, quantity, price, currency, product_name, product_image, variant_label, tracking_status, tracking_number, shipping_carrier, tracking_updated_at")
        .in("order_id", itemOrderIds),
      supabase.from("shipping_details").select("shipping_company, estimated_delivery, shipped_at, delivered_at, shipping_notes").eq("order_id", id),
    ]);
    const allItems = (items.data ?? []).filter((item) => !parentId || item.order_id === id || item.vendor_id === subVendor);
    const history = allItems.length ? await supabase.from("order_item_status_history")
      .select("order_item_id,status,created_at").in("order_item_id", allItems.map((item) => item.id))
      .order("created_at", { ascending: false }) : { data: [], error: null };
    if (version !== loadVersion.current) return;
    visibleItemIds.current = new Set(allItems.map((item) => item.id));
    setItemHistory(history.data ?? []);
    // Tracking is visible only for shipments the admin enabled on that order.
    const visibleChildren = childRows.filter((c) => c.shipment_tracking_enabled || (data as any).shipment_tracking_enabled);
    setTrackingAllowed(Boolean((data as any).shipment_tracking_enabled) || visibleChildren.length > 0);
    setShipmentError(Boolean(children.error || items.error || history.error));
    setShipments(visibleChildren);
    setShipmentItems(allItems.filter((item) => (data as any).shipment_tracking_enabled || visibleChildren.some((c) => c.vendor_id === item.vendor_id)));
    setOrder({ ...data, order_items: parentId ? allItems : allItems.filter((item) => item.order_id === id), shipping_details: shipping.data ?? [] } as unknown as Order);
    setLoading(false);
    setLastUpdated(new Date());
  };

  const fetchStatusHistory = async () => {
    if (!id || !user) return;

    // Seller status changes are saved on child shipment orders; include them in the log.
    const { data: kids } = await supabase.from("orders").select("id")
      .eq("parent_order_id", id).eq("customer_id", user.id);
    const { data, error } = await supabase
      .from("tracking_history")
      .select("status, description, actor_role, created_at")
      .in("order_id", [id, ...(kids ?? []).map((k) => k.id)])
      .order("created_at", { ascending: false });

    if (!error && data) {
      setStatusHistory(data as TrackingHistoryRow[]);
      setLastUpdated(new Date());
    }
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <div className="flex-1 container px-4 py-8">
          <div className="max-w-6xl mx-auto space-y-6">
            <div className="h-8 w-64 bg-muted animate-pulse rounded" />
            <div className="h-4 w-40 bg-muted animate-pulse rounded" />
            <div className="grid lg:grid-cols-2 gap-6">
              <div className="space-y-6">
                <div className="h-64 bg-muted animate-pulse rounded-lg" />
                <div className="h-40 bg-muted animate-pulse rounded-lg" />
              </div>
              <div className="space-y-6">
                <div className="h-64 bg-muted animate-pulse rounded-lg" />
                <div className="h-40 bg-muted animate-pulse rounded-lg" />
              </div>
            </div>
          </div>
        </div>
        <Footer />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center">
            <h2 className="text-2xl font-bold mb-4">الطلب غير موجود</h2>
            <p className="text-muted-foreground">تأكد من رابط التتبع أو أنك مسجّل بالحساب الصحيح.</p>
          </div>
        </div>
        <Footer />
      </div>
    );
  }

  const currentStatus = (order.status || order.tracking_status || "pending").trim().toLowerCase();
  const normalizedStatus = currentStatus === "processing" ? "preparing" : currentStatus;
  const isDestructiveState = DESTRUCTIVE_STATUSES.has(normalizedStatus);

  const shippingInfo: ShippingDetails | null = Array.isArray(order.shipping_details)
    ? order.shipping_details[0] ?? null
    : order.shipping_details ?? null;

  const shippingCompany = shippingInfo?.shipping_company || order.courier_name;
  const estimatedDelivery = shippingInfo?.estimated_delivery || order.estimated_delivery;
  const shippingNotes = shippingInfo?.shipping_notes || order.shipping_notes;

  // Build the visible timeline: prefer tracking_history rows, fall back to order milestones.
  const timelineEntries: TrackingHistoryRow[] = statusHistory.length
    ? statusHistory
    : [
        order.completed_at && { status: "completed", description: null, actor_role: "system", created_at: order.completed_at },
        order.cancelled_at && { status: "cancelled", description: order.cancellation_reason, actor_role: "system", created_at: order.cancelled_at },
        order.delivered_at && { status: "delivered", description: null, actor_role: "system", created_at: order.delivered_at },
        order.shipped_at && { status: "shipped", description: null, actor_role: "system", created_at: order.shipped_at },
        order.confirmed_at && { status: "confirmed", description: null, actor_role: "system", created_at: order.confirmed_at },
        { status: "pending", description: null, actor_role: "system", created_at: order.created_at },
      ].filter(Boolean) as TrackingHistoryRow[];

  const focusItem = new URLSearchParams(window.location.search).get("item");
  const latestNote = timelineEntries[0]?.description ?? null;
  const allShipments = buildTrackingShipments(order, shipments, shipmentItems);
  const focused = focusItem ? allShipments.map((s) => ({ ...s, items: s.items.filter((i) => i.id === focusItem) })).filter((s) => s.items.length) : [];
  const trackingShipments = focused.length ? focused : allShipments;

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main className="flex-1 container px-4 py-5 sm:py-8" dir="rtl">
        <div className="max-w-6xl mx-auto">
          <div className="mb-8">
            <h1 className="text-3xl font-bold mb-2">تتبع الطلب</h1>
            <p className="text-sm sm:text-base text-muted-foreground break-words">
              رقم الطلب: {order.order_number || order.id.slice(0, 8)}
              {order.invoice_number && <span className="mx-2">· فاتورة: {order.invoice_number}</span>}
            </p>
            <div className="flex items-center gap-3 mt-2 flex-wrap">
              <Badge variant={isLive ? "default" : "outline"} className="gap-1">
                {isLive ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
                {isLive ? "تحديث فوري" : "تحديث دوري"}
              </Badge>
              <span className="text-xs text-muted-foreground flex items-center gap-1 font-medium">
                <RefreshCw className="h-3 w-3" />
                آخر تحديث: {formatDistanceToNow(lastUpdated, { addSuffix: true, locale: ar })}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                disabled={refreshing}
                onClick={async () => {
                  setRefreshing(true);
                  try {
                    await Promise.all([fetchOrder(), fetchStatusHistory()]);
                    toast({ title: "تم تحديث حالة الطلب" });
                  } catch {
                    toast({ title: "تعذر التحديث", variant: "destructive" });
                  } finally {
                    setRefreshing(false);
                  }
                }}
              >
                <RefreshCw className={`h-3 w-3 ml-1 ${refreshing ? "animate-spin" : ""}`} />
                تحديث الآن
              </Button>
            </div>
          </div>

          <div className="grid lg:grid-cols-2 gap-6 items-start">
            {trackingOn && <div className="min-w-0 space-y-4 lg:col-start-1" data-testid="seller-shipments">
              <h2 className="text-xl font-semibold">{focused.length ? "تتبع المنتج" : "تتبع الشحنات"}</h2>
              {focused.length > 0 && <Link to={`/orders/track/${order.id}`} className="text-sm text-primary underline">عرض كل منتجات الطلب</Link>}
              {shipmentError ? <p role="alert" className="text-sm text-destructive">تعذّر تحميل الشحنات. حاول التحديث مرة أخرى.</p> : trackingShipments.map((shipment, index) => (
                <Card key={shipment.id} className="min-w-0 rounded-lg" data-shipment-id={shipment.id}>
                  <CardHeader className="p-4 pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle className="min-w-0 text-base break-words">الشحنة {index + 1} · {vendorNames[shipment.vendor_id ?? ""] || "البائع"}</CardTitle>
                      <Badge variant={getBadgeVariant(shipment.status || shipment.tracking_status || "") } className="max-w-full whitespace-normal text-right">
                        {statusLabel(shipment.status || shipment.tracking_status) || "حالة الشحنة غير متاحة"}
                      </Badge>
                    </div>
                    {shipment.updated_at && <p className="text-xs text-muted-foreground">آخر تحديث: {format(new Date(shipment.updated_at), "dd MMM yyyy - HH:mm", { locale: ar })}</p>}
                  </CardHeader>
                  <CardContent className="p-4 pt-0 space-y-3">
                    {shipment.items.map((item, i) => (
                      <OrderItemTrackingCard key={item.id} item={item} history={itemHistory.filter((entry) => entry.order_item_id === item.id)} defaultOpen={Boolean(focused.length) || (shipment.items.length === 1 && i === 0)} />
                    ))}
                  </CardContent>
                </Card>
              ))}
            </div>}
            {/* Order Details */}
            <div className="min-w-0 space-y-6 lg:col-start-2">
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center justify-between">
                    <span>تفاصيل الطلب</span>
                    <Badge variant={getBadgeVariant(normalizedStatus)}>
                      {statusLabel(normalizedStatus)}
                    </Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  {isDestructiveState ? (
                    <div className="flex items-start gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4">
                      {normalizedStatus === "cancelled" ? (
                        <XCircle className="h-6 w-6 shrink-0 text-destructive" />
                      ) : (
                        <RotateCcw className="h-6 w-6 shrink-0 text-destructive" />
                      )}
                      <div>
                        <p className="font-semibold">
                          {normalizedStatus === "cancelled" && "تم إلغاء هذا الطلب"}
                          {normalizedStatus === "return_requested" && "تم تقديم طلب إرجاع"}
                          {normalizedStatus === "returning" && "الطلب قيد الإرجاع"}
                          {normalizedStatus === "returned" && "تم إرجاع هذا الطلب"}
                          {normalizedStatus === "refunded" && "تم رد المبلغ إلى العميل"}
                        </p>
                        {order.cancellation_reason && (
                          <p className="text-sm text-muted-foreground mt-1">
                            السبب: {order.cancellation_reason}
                          </p>
                        )}
                        {!order.cancellation_reason && latestNote && (
                          <p className="text-sm text-muted-foreground mt-1">{latestNote}</p>
                        )}
                      </div>
                    </div>
                  ) : null}

                  <div className="flex items-center gap-3 text-sm">
                    <Clock className="h-4 w-4 text-muted-foreground" />
                    <span className="text-muted-foreground">تاريخ الطلب:</span>
                    <span className="font-medium">
                      {format(new Date(order.created_at), "dd MMM yyyy - HH:mm", { locale: ar })}
                    </span>
                  </div>

                  {order.payment_method && (
                    <div className="flex items-center gap-3 text-sm">
                      <CreditCard className="h-4 w-4 text-muted-foreground" />
                      <span className="text-muted-foreground">طريقة الدفع:</span>
                      <span className="font-medium">{orderPaymentMethodLabel(order.payment_method)}</span>
                    </div>
                  )}

                  {shippingCompany && (
                    <div className="flex items-center gap-3 text-sm">
                      <Truck className="h-4 w-4 text-muted-foreground" />
                      <span className="text-muted-foreground">شركة الشحن:</span>
                      <span className="font-medium">{shippingCompany}</span>
                    </div>
                  )}


                  {estimatedDelivery && (
                    <div className="flex items-center gap-3 text-sm">
                      <Clock className="h-4 w-4 text-muted-foreground" />
                      <span className="text-muted-foreground">التسليم المتوقع:</span>
                      <span className="font-medium">
                        {format(new Date(estimatedDelivery), "dd MMM yyyy", { locale: ar })}
                      </span>
                    </div>
                  )}

                  {order.shipping_address && (
                    <div className="flex items-start gap-3 text-sm">
                      <MapPin className="h-4 w-4 text-muted-foreground mt-1" />
                      <div>
                        <span className="text-muted-foreground">عنوان التسليم:</span>
                        <p className="font-medium mt-1">{order.shipping_address}</p>
                      </div>
                    </div>
                  )}

                  {shippingNotes && (
                    <div className="flex items-start gap-3 text-sm">
                      <StickyNote className="h-4 w-4 text-muted-foreground mt-1" />
                      <div>
                        <span className="text-muted-foreground">ملاحظات الشحن:</span>
                        <p className="font-medium mt-1">{shippingNotes}</p>
                      </div>
                    </div>
                  )}

                  <Separator />

                  {/* Totals breakdown */}
                  <div className="space-y-1.5 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">منتجات:</span>
                      <span className="font-medium">{formatMoney(order.subtotal_amount ?? order.total_amount, (order as any).currency)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">الشحن:</span>
                      <span className="font-medium">{formatMoney(order.shipping_amount, (order as any).currency)}</span>
                    </div>
                    {!!order.discount_amount && (
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">الخصم:</span>
                        <span className="font-medium text-primary">- {formatMoney(order.discount_amount, (order as any).currency)}</span>
                      </div>
                    )}
                    {!!order.tax_amount && (
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">الضريبة:</span>
                        <span className="font-medium">{formatMoney(order.tax_amount, (order as any).currency)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-lg font-bold pt-2 border-t">
                      <span>الإجمالي:</span>
                      <span className="text-primary">{formatMoney(order.total_amount, (order as any).currency)}</span>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Status History */}
              <Card>
                <CardHeader>
                  <CardTitle>سجل التتبع</CardTitle>
                </CardHeader>
                <CardContent>
                  {timelineEntries.length === 0 ? (
                    <p className="text-center text-muted-foreground py-8">
                      لا توجد تحديثات بعد
                    </p>
                  ) : (
                    <div className="space-y-4">
                      {timelineEntries.map((update, index) => {
                        const uStatus = (update.status || "").trim().toLowerCase();
                        const uNormalized = uStatus === "processing" ? "preparing" : uStatus;
                        const isBad = DESTRUCTIVE_STATUSES.has(uNormalized);
                        return (
                          <div
                            key={index}
                            className={`flex gap-4 pb-4 border-b last:border-0 transition-colors rounded-md ${
                              highlightedIndex === index ? "bg-primary/10 animate-pulse" : ""
                            }`}
                          >
                            <div className="flex flex-col items-center">
                              <div
                                className={`h-3 w-3 rounded-full ${
                                  isBad ? "bg-destructive" : "bg-primary"
                                } ${index === 0 ? "ring-4 " + (isBad ? "ring-destructive/20" : "ring-primary/20") : ""}`}
                              />
                              {index < timelineEntries.length - 1 && (
                                <div className="w-px h-full bg-border mt-2" />
                              )}
                            </div>
                            <div className="flex-1 pb-4">
                              <div className="flex items-center gap-2 flex-wrap">
                                <Badge variant={getBadgeVariant(uNormalized)}>
                                  {statusLabel(uNormalized)}
                                </Badge>
                                {update.actor_role && (
                                  <span className="text-xs text-muted-foreground">
                                    {ACTOR_ROLE_LABELS[update.actor_role] ?? "النظام"}
                                  </span>
                                )}
                                {index === 0 && (
                                  <span className="text-xs text-primary font-medium">أحدث تحديث</span>
                                )}
                              </div>
                              {update.description && (
                                <p className="text-sm mt-2">{update.description}</p>
                              )}
                              <div className="flex items-center gap-2 mt-1 flex-wrap">
                                <span className="text-xs text-muted-foreground">
                                  {format(new Date(update.created_at), "dd MMM yyyy - HH:mm", { locale: ar })}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                  ({formatDistanceToNow(new Date(update.created_at), { addSuffix: true, locale: ar })})
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            <div className="space-y-6">
              {/* Order Items */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <FileText className="h-4 w-4" />
                    المنتجات ({order.order_items?.length ?? 0})
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    {(order.order_items ?? []).map((item, index) => (
                      <Link key={index} to={item.product_id ? `/product/${item.product_id}` : "#"} className="flex gap-4 rounded-md transition-colors hover:bg-muted/50">
                        {item.product_image ? (
                          <OrderProductImage image={item.product_image} productId={item.product_id ?? undefined} alt={item.product_name ?? ""}
                            className="w-16 h-16 object-cover rounded" />
                        ) : (
                          <div className="w-16 h-16 rounded bg-muted flex items-center justify-center">
                            <Package className="h-6 w-6 text-muted-foreground" />
                          </div>
                        )}
                        <div className="flex-1">
                          <h4 className="font-medium">{item.product_name ?? "منتج"}</h4>
                          {item.variant_label && (
                            <p className="text-xs text-muted-foreground">{item.variant_label}</p>
                          )}
                          <p className="text-sm text-muted-foreground">
                            الكمية: {item.quantity} × {formatMoney(item.price, (item as any).currency ?? (order as any).currency)}
                          </p>
                        </div>
                      </Link>
                    ))}
                    {(!order.order_items || order.order_items.length === 0) && (
                      <p className="text-center text-muted-foreground py-4 text-sm">لا توجد منتجات</p>
                    )}
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
};

export default TrackOrder;
