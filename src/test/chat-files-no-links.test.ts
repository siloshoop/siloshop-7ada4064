import { beforeEach, describe, expect, it, vi } from "vitest";

// Rule: private chat files are read with the signed-in account every time; the
// app never creates a link that could keep working after access is removed.
const download = vi.fn();
const createSignedUrl = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { storage: { from: () => ({ download, createSignedUrl }) } },
}));

import { clearChatFileCache, downloadChatFile, getChatImageUrl } from "@/lib/chatFiles";
import { emailNote } from "../../supabase/functions/notify-customer-order-status/emailNote";

describe("private chat files", () => {
  beforeEach(() => {
    download.mockReset();
    createSignedUrl.mockReset();
    clearChatFileCache();
    URL.createObjectURL = vi.fn(() => "blob:local-picture");
    URL.revokeObjectURL = vi.fn();
  });

  it("shows a picture from an in-page copy and never asks for a link", async () => {
    download.mockResolvedValue({ data: new Blob(["x"], { type: "image/png" }), error: null });
    expect(await getChatImageUrl("conv/1-a.png")).toBe("blob:local-picture");
    expect(await getChatImageUrl("conv/1-a.png")).toBe("blob:local-picture");
    expect(download).toHaveBeenCalledTimes(1);
    expect(createSignedUrl).not.toHaveBeenCalled();
  });

  it("returns nothing when the server refuses the file, and asks again next time", async () => {
    download.mockResolvedValue({ data: null, error: { message: "Unauthorized" } });
    expect(await getChatImageUrl("conv/2-b.png")).toBeNull();
    expect(await downloadChatFile("conv/2-b.png")).toBeNull();
    expect(await getChatImageUrl("conv/2-b.png")).toBeNull();
    expect(download).toHaveBeenCalledTimes(3);
  });

  it("re-reads a file on every open", async () => {
    download.mockResolvedValue({ data: new Blob(["pdf"], { type: "application/pdf" }), error: null });
    await downloadChatFile("conv/3-c.pdf");
    await downloadChatFile("conv/3-c.pdf");
    expect(download).toHaveBeenCalledTimes(2);
  });
});

// Rule: only a staff note is emailed to the customer; a seller's note never is.
describe("order email note", () => {
  it("drops a seller's note and keeps a staff note, capped at 500 characters", () => {
    expect(emailNote("اتصل بي على هذا الرقم", false)).toBe("");
    expect(emailNote("  تم التواصل مع العميل  ", true)).toBe("تم التواصل مع العميل");
    expect(emailNote("x".repeat(900), true)).toHaveLength(500);
    expect(emailNote(undefined, true)).toBe("");
  });
});
