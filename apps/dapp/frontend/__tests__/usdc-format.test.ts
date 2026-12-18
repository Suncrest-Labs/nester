/** One formatter for USDC amounts (nester #1772). */
import { describe, expect, it } from "vitest";
import { formatUsdcDetail, formatUsdcSummary } from "@/lib/i18n/format";

describe("formatUsdcSummary", () => {
  it("always shows 2 decimals", () => {
    expect(formatUsdcSummary("5")).toBe("5.00");
    expect(formatUsdcSummary("123.4")).toBe("123.40");
    expect(formatUsdcSummary("123.456789")).toBe("123.46");
  });
});

describe("formatUsdcDetail", () => {
  it("shows at least 2 and at most 7 decimals", () => {
    expect(formatUsdcDetail("5")).toBe("5.00");
    expect(formatUsdcDetail("0.1234567")).toBe("0.1234567");
    expect(formatUsdcDetail("0.12345678")).toBe("0.1234568");
  });
});
