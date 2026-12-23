import { describe, expect, it } from "vitest";
import { formatSyp, receiptFileProblem, receiptStoragePath, shamCashErrorMessage } from "@/lib/shamCash";

describe("Sham Cash screen helpers", () => {
  it("shows Sham Cash amounts in whole Syrian pounds only", () => {
    expect(formatSyp(247500)).toBe("247,500 ل.س");
    expect(formatSyp("150000")).toBe("150,000 ل.س");
  });

  it("accepts only receipt images or PDF up to 5 MB", () => {
    expect(receiptFileProblem({ size: 1000, type: "image/jpeg" })).toBeNull();
    expect(receiptFileProblem({ size: 1000, type: "application/pdf" })).toBeNull();
    expect(receiptFileProblem({ size: 1000, type: "video/mp4" })).not.toBeNull();
    expect(receiptFileProblem({ size: 5 * 1024 * 1024 + 1, type: "image/png" })).not.toBeNull();
    expect(receiptFileProblem({ size: 0, type: "image/png" })).not.toBeNull();
  });

  it("stores each receipt under the customer's own folder and payment attempt", () => {
    const path = receiptStoragePath("user-1", "attempt-9", { name: "IMG 1.JPEG", type: "image/jpeg" });
    expect(path.startsWith("user-1/attempt-9/")).toBe(true);
    expect(path.endsWith(".jpg")).toBe(true);
  });

  it("explains under- and overpayment refusals instead of a raw error", () => {
    expect(shamCashErrorMessage(new Error("UNDERPAYMENT"))).toContain("أقل من المطلوب");
    expect(shamCashErrorMessage({ message: "x OVERPAYMENT y" })).toContain("أكبر من المطلوب");
    expect(shamCashErrorMessage("DUPLICATE_REFERENCE")).toContain("مستخدم لطلب آخر");
  });
});
