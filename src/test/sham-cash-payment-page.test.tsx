import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import qrAsset from "@/assets/sham-cash-qr.jpeg.asset.json";

const ORDER = "11111111-1111-4111-8111-111111111111";
const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args), storage: { from: () => ({ upload: vi.fn() }) } },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "buyer-1" }, loading: false }) }));
vi.mock("@/components/Navbar", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));

import ShamCashPayment from "@/pages/ShamCashPayment";

const view = (over: Record<string, unknown> = {}) => ({
  ok: true, id: "attempt-1", order_id: ORDER, order_number: "SO-2612-000123", payment_reference: "SC-ABCDEF1234",
  status: "awaiting_customer_transfer", amount_syp: 247500, order_total: 22.5, order_currency: "USD", exchange_rate: 11000,
  amount_calculated_at: "2026-12-23T10:00:00Z", expires_at: "2026-12-24T10:00:00Z", has_receipt: false,
  transaction_reference: null, submitted_at: null, rejection_reason: null,
  account_name: "محمد عادل عبدالرحمن رشيد", account_number: "3c17f7761cfb6c088c9e6c750f7f8196", instructions: "", ...over,
});
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/orders/${ORDER}/sham-cash`]}>
        <Routes><Route path="/orders/:id/sham-cash" element={<ShamCashPayment />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("Sham Cash payment page", () => {
  beforeEach(() => rpc.mockReset());

  it("shows the owner's original QR image, the account holder, the exact pound amount and the order number", async () => {
    rpc.mockResolvedValue({ data: view(), error: null });
    show();
    expect(await screen.findByTestId("sham-cash-amount")).toHaveTextContent("247,500 ل.س");
    expect(screen.getByTestId("sham-cash-holder")).toHaveTextContent("محمد عادل عبدالرحمن رشيد");
    expect(screen.getByText("SO-2612-000123")).toBeInTheDocument();
    const qr = screen.getAllByRole("img")[0] as HTMLImageElement;
    expect(qr.getAttribute("src")).toBe(qrAsset.url);
    expect(screen.getByRole("button", { name: /إرسال الإيصال للتحقق/ })).toBeDisabled(); // no receipt chosen yet
  });

  it("after a receipt is sent it says the payment is waiting for verification, never that it succeeded", async () => {
    rpc.mockResolvedValue({ data: view({ status: "pending_admin_verification", has_receipt: true }), error: null });
    show();
    expect(await screen.findByText(/بانتظار تحقق الإدارة\./)).toBeInTheDocument();
    expect(screen.getByText(/لم يُؤكَّد الدفع بعد/)).toBeInTheDocument();
    expect(screen.queryByText(/اعتماد الدفع\./)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /إرسال الإيصال للتحقق/ })).not.toBeInTheDocument();
  });

  it("does not create a payment attempt when one is already saved", async () => {
    rpc.mockResolvedValue({ data: view(), error: null });
    show();
    await screen.findByTestId("sham-cash-amount");
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    expect(rpc).toHaveBeenCalledWith("sham_cash_get_payment", { _order_id: ORDER });
  });
});
