import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const calls: { table: string; patch: Record<string, unknown>; filter: unknown }[] = [];
const cats = [
  { id: "c1", name_ar: "أزياء", is_active: true, homepage_enabled: false },
  { id: "c2", name_ar: "هدايا", is_active: true, homepage_enabled: false },
];
const reload = vi.fn(async () => {});

vi.mock("@/components/admin/AdminLayout", () => ({ default: ({ title, children }: { title: string; children: ReactNode }) => <div><h1>{title}</h1>{children}</div> }));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));
vi.mock("@/hooks/useFeatureFlags", () => ({ useFeatureFlags: () => ({ flags: {}, loading: false, reload }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => ({
      select: () => ({ order: () => ({ order: async () => ({ data: cats, error: null }) }) }),
      update: (patch: Record<string, unknown>) => {
        const done = (filter: unknown, rows: unknown[]) => { calls.push({ table, patch, filter }); return { select: async () => ({ data: rows, error: null }) }; };
        return { eq: (_c: string, v: string) => done(v, [{ key: v }]), in: (_c: string, ids: string[]) => done(ids, ids.map((id) => ({ id }))) };
      },
    }),
  },
}));

import StorefrontFeatures from "@/pages/admin/StorefrontFeatures";

const open = () => render(<QueryClientProvider client={new QueryClient()}><StorefrontFeatures /></QueryClientProvider>);

describe("Storefront Features Management page", () => {
  beforeEach(() => { calls.length = 0; });

  it("shows every section, Shop by Category and every category switched off", async () => {
    open();
    for (const name of ["منتجات جديدة", "منتجات مستعملة", "بيع بالجملة", "تسوّق حسب الفئة", "أزياء", "هدايا"]) {
      expect(await screen.findByRole("switch", { name })).toHaveAttribute("aria-checked", "false");
    }
    expect(screen.getByText("الفئات (0 مفعّلة من 2)")).toBeInTheDocument();
  });

  it("saves a section switch and a single category switch independently", async () => {
    open();
    fireEvent.click(await screen.findByRole("switch", { name: "منتجات مستعملة" }));
    await waitFor(() => expect(calls).toContainEqual({ table: "feature_flags", patch: { enabled: true }, filter: "listing_used" }));
    fireEvent.click(await screen.findByRole("switch", { name: "هدايا" }));
    await waitFor(() => expect(calls).toContainEqual({ table: "categories", patch: { homepage_enabled: true }, filter: ["c2"] }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "هدايا" })).toHaveAttribute("aria-checked", "true"));
    expect(screen.getByRole("switch", { name: "أزياء" })).toHaveAttribute("aria-checked", "false");
    expect(calls).toHaveLength(2);
  });
});
