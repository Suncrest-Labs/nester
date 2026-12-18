/** Activity CSV export (nester #1771). */
import { describe, expect, it } from "vitest";
import { ACTIVITY_CSV_HEADERS, buildActivityCsv, escapeCsvCell } from "@/lib/export/csv";

const BOM = "\uFEFF";

describe("buildActivityCsv", () => {
  it("starts with a UTF-8 BOM so Excel reads it as UTF-8", () => {
    expect(buildActivityCsv([]).startsWith(BOM)).toBe(true);
  });

  it("writes the issue's columns in order", () => {
    const [header] = buildActivityCsv([]).slice(1).split("\r\n");
    expect(header).toBe(ACTIVITY_CSV_HEADERS.map((h) => `"${h}"`).join(","));
    expect(ACTIVITY_CSV_HEADERS).toEqual(["Date", "Type", "USDC Amount", "Shares", "Share Price", "Transaction Hash"]);
  });

  it("exports exact decimals and leaves blanks for yield rows without shares", () => {
    const csv = buildActivityCsv([
      {
        date: "2026-12-01T10:00:00Z",
        type: "Deposit",
        usdcAmount: "123.4567891",
        shares: "120.00000000",
        sharePrice: "1.02500000",
        txHash: "abc123",
      },
      { date: "2026-12-02T10:00:00Z", type: "Yield Earned", usdcAmount: "0.50" },
    ]);
    const [, deposit, yieldRow] = csv.slice(1).split("\r\n");
    expect(deposit).toBe('"2026-12-01T10:00:00Z","Deposit","123.4567891","120.00000000","1.02500000","abc123"');
    expect(yieldRow).toBe('"2026-12-02T10:00:00Z","Yield Earned","0.50","","",""');
  });

  it("keeps commas and quotes in cells intact", () => {
    expect(escapeCsvCell('Vault, "Main"')).toBe('"Vault, ""Main"""');
  });

  it("neutralises text that spreadsheets would read as a formula", () => {
    expect(escapeCsvCell("=HYPERLINK(\"http://x\")")).toBe("\"'=HYPERLINK(\"\"http://x\"\")\"");
    expect(escapeCsvCell("@SUM(A1)")).toBe("\"'@SUM(A1)\"");
    expect(escapeCsvCell("+1")).toBe("\"'+1\"");
  });

  it("does not prefix plain negative numbers", () => {
    expect(escapeCsvCell("-1.5")).toBe('"-1.5"');
  });
});
