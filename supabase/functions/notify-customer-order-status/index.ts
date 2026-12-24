import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { emailNote } from "./emailNote.ts";

const RESEND_API_KEY = (Deno.env.get("RESEND_API_KEY") ?? "").trim().replace(/^["']|["']$/g, "");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const esc = (s: unknown): string =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

interface OrderStatusPayload {
  order_id: string;
  new_status: string;
  notes?: string;
}

// Only these saved order statuses can appear in an email; anything else is refused,
// so the caller can never choose the wording the customer reads.
const STATUS_LABELS: Record<string, string> = {
  pending: "قيد الانتظار",
  confirmed: "تم التأكيد",
  processing: "قيد المعالجة",
  preparing: "قيد التجهيز",
  ready_for_shipping: "جاهز للشحن",
  shipped: "تم الشحن",
  out_for_delivery: "تم تسليم الطلب إلى مركز الشحن",
  delivered: "تم التوصيل",
  completed: "تم الاستلام",
  cancelled: "ملغى",
  return_requested: "طلب إرجاع",
  returning: "قيد الإرجاع",
  returned: "مرتجع",
  refunded: "تم استرداد المبلغ",
};
const normalizeStatus = (status: unknown): string => {
  const s = String(status ?? "").trim().toLowerCase();
  return s === "processing" ? "preparing" : s;
};

const getStatusLabel = (status: string): string => STATUS_LABELS[status] ?? "";

const getStatusColor = (status: string): string => {
  const colorMap: Record<string, string> = {
    pending: "#f59e0b",
    confirmed: "#3b82f6",
    processing: "#8b5cf6",
    shipped: "#06b6d4",
    out_for_delivery: "#10b981",
    delivered: "#22c55e",
    cancelled: "#ef4444",
  };
  return colorMap[status] || "#6b7280";
};

const getStatusIcon = (status: string): string => {
  const iconMap: Record<string, string> = {
    pending: "⏳",
    confirmed: "✅",
    processing: "🔄",
    shipped: "📦",
    out_for_delivery: "🚚",
    delivered: "🎉",
    cancelled: "❌",
  };
  return iconMap[status] || "📋";
};

const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // --- Authentication: caller must be signed in ---
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(
        JSON.stringify({ error: "Unauthorized" }),
        { status: 401, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const authClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const token = authHeader.replace("Bearer ", "");
    const { data: claimsData, error: claimsError } = await authClient.auth.getClaims(token);
    if (claimsError || !claimsData?.claims) {
      return new Response(
        JSON.stringify({ error: "Unauthorized" }),
        { status: 401, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }
    const callerId = claimsData.claims.sub as string;

    const body = (await req.json().catch(() => null)) as Partial<OrderStatusPayload> | null;
    const order_id = typeof body?.order_id === "string" ? body.order_id : "";
    const new_status = typeof body?.new_status === "string" ? body.new_status.trim().toLowerCase() : "";
    const requestedNotes = typeof body?.notes === "string" ? body.notes : "";

    if (!/^[0-9a-f-]{36}$/i.test(order_id) || !STATUS_LABELS[new_status]) {
      return new Response(
        JSON.stringify({ error: "Invalid payload" }),
        { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }

    // Service-role client for cross-table reads/writes
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // --- Authorization: caller must be admin OR a vendor with an item in this order ---
    const [{ data: isAdminRole }, { data: vendorItem }] = await Promise.all([
      supabase.rpc("has_role", { _user_id: callerId, _role: "admin" }),
      supabase
        .from("order_items")
        .select("id")
        .eq("order_id", order_id)
        .eq("vendor_id", callerId)
        .limit(1)
        .maybeSingle(),
    ]);

    // Only staff wording reaches the customer's inbox; a seller's note stays in
    // the order history inside the store and is never emailed.
    const notes = emailNote(requestedNotes, Boolean(isAdminRole));

    if (!isAdminRole && !vendorItem) {
      return new Response(
        JSON.stringify({ error: "Forbidden" }),
        { status: 403, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }

    // Get order details with customer info
    const { data: order, error: orderError } = await supabase
      .from("orders")
      .select(`
        id,
        total_amount,
        currency,
        shipping_address,
        customer_id,
        courier_name,
        status,
        parent_order_id
      `)
      .eq("id", order_id)
      .single();

    if (orderError || !order) {
      console.log("Order not found:", orderError);
      return new Response(
        JSON.stringify({ message: "Order not found" }),
        { status: 404, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }

    // The email may only announce a status this order (or one of its seller
    // parts) really has now; a made-up or outdated status is never sent.
    const { data: relatedOrders } = await supabase
      .from("orders")
      .select("status")
      .or(`parent_order_id.eq.${order_id}${order.parent_order_id ? `,id.eq.${order.parent_order_id}` : ""}`);
    const savedStatuses = new Set(
      [order.status, ...(relatedOrders ?? []).map((o: { status: string }) => o.status)].map(normalizeStatus),
    );
    if (!savedStatuses.has(normalizeStatus(new_status))) {
      return new Response(
        JSON.stringify({ error: "Status does not match the order" }),
        { status: 409, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }

    // Get customer profile
    const { data: customerProfile } = await supabase
      .from("profiles")
      .select("full_name")
      .eq("id", order.customer_id)
      .single();

    // Get customer email
    const { data: customerData, error: customerError } = await supabase.auth.admin.getUserById(order.customer_id);
    
    if (customerError || !customerData?.user?.email) {
      console.log("Could not find customer email");
      return new Response(
        JSON.stringify({ message: "Customer email not found" }),
        { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders } }
      );
    }

    const customerEmail = customerData.user.email;
    const customerName = customerProfile?.full_name || "العميل الكريم";
    const statusLabel = getStatusLabel(new_status);
    const statusColor = getStatusColor(new_status);
    const statusIcon = getStatusIcon(new_status);

    const updateDate = new Date().toLocaleDateString('ar-SY', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });

    // Build tracking info section if available
    let trackingHtml = '';
    if (order.courier_name) {
      trackingHtml = `
        <div style="background-color: #f0f9ff; border-radius: 8px; padding: 15px; margin: 20px 0; border-right: 4px solid #0ea5e9;">
          <h4 style="margin: 0 0 10px 0; color: #0369a1;">معلومات الشحن</h4>
          ${order.courier_name ? `<p style="margin: 5px 0;"><strong>شركة الشحن:</strong> ${esc(order.courier_name)}</p>` : ''}
        </div>
      `;
    }

    // Build notes section if available
    let notesHtml = '';
    if (notes) {
      notesHtml = `
        <div style="background-color: #fefce8; border-radius: 8px; padding: 15px; margin: 20px 0; border-right: 4px solid #eab308;">
          <p style="margin: 0;"><strong>ملاحظات:</strong> ${esc(notes)}</p>
        </div>
      `;
    }

    // Send email to customer
    const emailResponse = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${RESEND_API_KEY}`,
      },
      body: JSON.stringify({
        from: "Trendingsy <onboarding@resend.dev>",
        to: [customerEmail],
        subject: `${statusIcon} تحديث حالة طلبك #${order_id.slice(0, 8)}`,
        html: `
          <!DOCTYPE html>
          <html dir="rtl" lang="ar">
          <head>
            <meta charset="UTF-8">
            <style>
              body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f4f4; margin: 0; padding: 20px; }
              .container { max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1); }
              .header { background: linear-gradient(135deg, ${statusColor} 0%, ${statusColor}dd 100%); color: white; padding: 30px; text-align: center; }
              .header h1 { margin: 0; font-size: 24px; }
              .status-icon { font-size: 48px; margin-bottom: 10px; }
              .content { padding: 30px; }
              .status-badge { display: inline-block; background-color: ${statusColor}20; color: ${statusColor}; padding: 8px 20px; border-radius: 20px; font-weight: 600; font-size: 16px; border: 2px solid ${statusColor}; }
              .order-info { background-color: #f8f9fa; border-radius: 8px; padding: 20px; margin: 20px 0; }
              .info-row { display: flex; justify-content: space-between; margin: 10px 0; padding: 8px 0; border-bottom: 1px solid #e5e7eb; }
              .info-row:last-child { border-bottom: none; }
              .label { color: #6c757d; }
              .value { font-weight: 600; color: #212529; }
              .footer { background-color: #f8f9fa; padding: 20px; text-align: center; color: #6c757d; font-size: 12px; }
              .btn { display: inline-block; background: linear-gradient(135deg, #10b981 0%, #059669 100%); color: white; padding: 12px 30px; text-decoration: none; border-radius: 6px; margin-top: 20px; }
            </style>
          </head>
          <body>
            <div class="container">
              <div class="header">
                <div class="status-icon">${statusIcon}</div>
                <h1>تحديث حالة الطلب</h1>
              </div>
              <div class="content">
                <p>مرحباً ${esc(customerName)}،</p>
                <p>نود إعلامك بأن حالة طلبك قد تم تحديثها:</p>
                
                <div style="text-align: center; margin: 25px 0;">
                  <span class="status-badge">${esc(statusLabel)}</span>
                </div>

                <div class="order-info">
                  <div class="info-row">
                    <span class="label">رقم الطلب:</span>
                    <span class="value">#${esc(order_id.slice(0, 8))}</span>
                  </div>
                  <div class="info-row">
                    <span class="label">تاريخ التحديث:</span>
                    <span class="value">${updateDate}</span>
                  </div>
                  <div class="info-row">
                    <span class="label">قيمة الطلب:</span>
                    <span class="value">${esc(order.total_amount)} ${esc(String((order as any).currency ?? "").trim().toUpperCase() === "USD" ? "$" : "ل.س")}</span>
                  </div>
                  <div class="info-row">
                    <span class="label">عنوان التوصيل:</span>
                    <span class="value">${esc(order.shipping_address || 'غير محدد')}</span>
                  </div>
                </div>

                ${trackingHtml}
                ${notesHtml}

                ${new_status === 'delivered' ? `
                  <div style="background-color: #f0fdf4; border-radius: 8px; padding: 20px; margin: 20px 0; text-align: center; border: 2px solid #22c55e;">
                    <p style="font-size: 18px; color: #15803d; margin: 0;">🎉 شكراً لتسوقك معنا!</p>
                    <p style="color: #166534; margin: 10px 0 0 0;">نأمل أن تكون قد استمتعت بتجربة التسوق</p>
                  </div>
                ` : ''}

                ${new_status === 'cancelled' ? `
                  <div style="background-color: #fef2f2; border-radius: 8px; padding: 20px; margin: 20px 0; text-align: center; border: 2px solid #ef4444;">
                    <p style="color: #991b1b; margin: 0;">إذا كان لديك أي استفسار حول إلغاء الطلب، يرجى التواصل معنا</p>
                  </div>
                ` : ''}
              </div>
              <div class="footer">
                <p>هذه رسالة آلية من نظام Trendingsy</p>
                <p>لا ترد على هذا البريد الإلكتروني</p>
              </div>
            </div>
          </body>
          </html>
        `,
      }),
    });

    const emailResult = await emailResponse.json().catch(() => null);
    const emailSent = emailResponse.ok;
    if (emailSent) {
      console.log("Customer notification email sent successfully:", emailResult);
    } else {
      console.error(
        `Customer notification email FAILED (status ${emailResponse.status}):`,
        emailResult,
      );
    }

    return new Response(
      JSON.stringify({ success: true, emailSent }),
      { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders } }
    );
  } catch (error: any) {
    console.error("Error in notify-customer-order-status function:", error);
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { "Content-Type": "application/json", ...corsHeaders } }
    );
  }
};

serve(handler);
