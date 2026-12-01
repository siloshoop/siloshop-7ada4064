import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { logAdminAction } from "@/lib/auditLog";
import AdminLayout from "@/components/admin/AdminLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Send, Bell } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { ar } from "date-fns/locale";

type Audience = "customers" | "vendors" | "all" | "single";

interface RecipientRow {
  id: string;
  full_name: string | null;
  role: "customer" | "vendor";
}

interface SentRow {
  broadcast_id: string;
  title: string;
  message: string;
  created_at: string;
  type: string;
  recipients: number;
  opened: number;
}

interface OrderOption { id: string; order_number: string | null; created_at: string; status: string | null }

const AUDIENCES: { value: Audience; label: string }[] = [
  { value: "customers", label: "جميع المشترين" },
  { value: "vendors", label: "جميع البائعين" },
  { value: "all", label: "جميع المستخدمين" },
  { value: "single", label: "عميل محدد" },
];

type Kind = "admin" | "promotion" | "order";

// «إعلان مهم» reaches everyone; «عرض أو كوبون» respects each user's «العروض والتخفيضات» switch for phone alerts.
const KINDS: { value: Kind; label: string }[] = [
  { value: "admin", label: "إعلان مهم من SiloShop" },
  { value: "promotion", label: "عرض أو كوبون أو تخفيض" },
  { value: "order", label: "تحديث طلب (لعميل محدد)" },
];

const AdminNotifications = () => {
  const { toast } = useToast();
  const [audience, setAudience] = useState<Audience>("customers");
  const [kind, setKind] = useState<Kind>("admin");
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [recipients, setRecipients] = useState<RecipientRow[]>([]);
  const [recent, setRecent] = useState<SentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [orders, setOrders] = useState<OrderOption[]>([]);
  const [orderId, setOrderId] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    const [{ data: profiles }, { data: sent }] = await Promise.all([
      supabase.from("profiles").select("id, full_name, role").limit(5000),
      supabase.rpc("admin_notification_receipts", { _limit: 20 }),
    ]);
    setRecipients((profiles ?? []) as RecipientRow[]);
    setRecent((sent ?? []) as SentRow[]);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (kind === "order") setAudience("single");
  }, [kind]);

  useEffect(() => {
    setOrderId("");
    setOrders([]);
    if (!customerId || kind !== "order") return;
    void supabase
      .from("orders")
      .select("id, order_number, created_at, status")
      .eq("customer_id", customerId)
      .is("parent_order_id", null)
      .order("created_at", { ascending: false })
      .limit(30)
      .then(({ data }) => setOrders((data ?? []) as OrderOption[]));
  }, [customerId, kind]);

  const customerMatches = useMemo(() => {
    const q = customerQuery.trim();
    if (!q) return [];
    return recipients.filter((r) => (r.full_name ?? "").includes(q)).slice(0, 8);
  }, [recipients, customerQuery]);

  const targets = useMemo(() => {
    if (audience === "single") return recipients.filter((r) => r.id === customerId);
    if (audience === "all") return recipients;
    return recipients.filter((r) =>
      audience === "customers" ? r.role === "customer" : r.role === "vendor",
    );
  }, [recipients, audience]);

  const send = async () => {
    if (!title.trim() || !message.trim()) {
      toast({ title: "العنوان والنص مطلوبان", variant: "destructive" });
      return;
    }
    if (targets.length === 0) {
      toast({ title: "لا يوجد مستلمون", variant: "destructive" });
      return;
    }
    if (kind === "order" && !orderId) {
      toast({ title: "اختر الطلب", variant: "destructive" });
      return;
    }
    setSending(true);
    const { error } = await supabase.rpc("admin_send_notification", {
      _user_ids: targets.map((t) => t.id),
      _title: title.trim(),
      _message: message.trim(),
      _type: kind,
      _related_id: kind === "order" ? orderId : null,
    });
    setSending(false);
    if (error) {
      toast({ title: "تعذر إرسال الإشعار", description: error.message.includes("ORDER_NOT_FOR_CUSTOMER") ? "هذا الطلب لا يخص العميل المختار" : undefined, variant: "destructive" });
      return;
    }
    toast({ title: "تم الإرسال", description: `أُرسل إلى ${targets.length} مستخدم` });
    void logAdminAction("broadcast_notification_sent", { audience, kind, recipients: targets.length, title: title.trim() });
    setTitle("");
    setMessage("");
    void load();
  };

  return (
    <AdminLayout
      title="الإشعارات"
      description="إرسال إشعارات داخلية للمشترين أو البائعين، ومتابعة آخر الإشعارات المُرسلة."
    >
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Bell className="h-4 w-4" /> إشعار جديد
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Select value={audience} onValueChange={(v) => setAudience(v as Audience)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {AUDIENCES.map((a) => (
                  <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={kind} onValueChange={(v) => setKind(v as Kind)}>
              <SelectTrigger aria-label="نوع الإشعار"><SelectValue /></SelectTrigger>
              <SelectContent>
                {KINDS.map((k) => (
                  <SelectItem key={k.value} value={k.value}>{k.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {audience === "single" && (
              <div className="space-y-2">
                <Input value={customerQuery} onChange={(e) => setCustomerQuery(e.target.value)} placeholder="ابحث باسم العميل" aria-label="ابحث باسم العميل" />
                {customerMatches.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {customerMatches.map((c) => (
                      <Button key={c.id} type="button" size="sm" variant={c.id === customerId ? "default" : "outline"} onClick={() => setCustomerId(c.id)}>
                        {c.full_name}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {kind === "order" && customerId && (
              <Select value={orderId} onValueChange={setOrderId}>
                <SelectTrigger aria-label="الطلب"><SelectValue placeholder={orders.length ? "اختر الطلب" : "لا توجد طلبات لهذا العميل"} /></SelectTrigger>
                <SelectContent>
                  {orders.map((o) => (
                    <SelectItem key={o.id} value={o.id}>{o.order_number ?? o.id.slice(0, 8)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <p className="text-xs text-muted-foreground">
              عدد المستلمين: {loading ? "..." : targets.length}
            </p>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="عنوان الإشعار"
              maxLength={120}
            />
            <Textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="نص الإشعار"
              maxLength={500}
              rows={4}
            />
            <Button onClick={send} disabled={sending || loading} className="w-full">
              {sending ? (
                <Loader2 className="me-2 h-4 w-4 animate-spin" />
              ) : (
                <Send className="me-2 h-4 w-4" />
              )}
              إرسال
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">آخر الإشعارات وتأكيد الاستلام</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {loading ? (
              <div className="flex justify-center py-8">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            ) : recent.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">لا توجد إشعارات بعد</p>
            ) : (
              recent.map((n) => (
                <div key={n.broadcast_id} className="rounded-md border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate font-medium">{n.title}</p>
                    <Badge variant="secondary" className="shrink-0 text-[0.625rem]">
                      {formatDistanceToNow(new Date(n.created_at), { addSuffix: true, locale: ar })}
                    </Badge>
                  </div>
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{n.message}</p>
                  <div className="mt-2 flex flex-wrap gap-2 text-xs">
                    <Badge variant="outline">{KINDS.find((k) => k.value === n.type)?.label ?? n.type}</Badge>
                    <Badge variant="outline">وصل إلى {Number(n.recipients)}</Badge>
                    <Badge variant="outline">فتحه {Number(n.opened)} من {Number(n.recipients)}</Badge>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </AdminLayout>
  );
};

export default AdminNotifications;