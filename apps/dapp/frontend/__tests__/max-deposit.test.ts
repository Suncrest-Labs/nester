/** Deposit Max never exceeds what can be deposited (nester #1819). */
import { describe, expect, it, vi } from "vitest";
import { maxDepositAmount, xlmReserve } from "@/lib/max-deposit";
import { ESTIMATED_FEE_XLM, evaluatePreflight } from "@/lib/stellar/preflight";

vi.mock("@/lib/stellar/transaction", () => ({ signTransaction: vi.fn(), submitTransaction: vi.fn() }));

const usdc = { remainingCapacity: Infinity, asset: "USDC", subentryCount: 0 } as const;
const xlm = { remainingCapacity: Infinity, asset: "XLM", subentryCount: 0 } as const;

describe("maxDepositAmount", () => {
  it("keeps every decimal the ledger stores", () => {
    expect(maxDepositAmount({ ...usdc, balance: 10.0051234 })).toBe("10.0051234");
    expect(maxDepositAmount({ ...usdc, balance: "10.0051234" })).toBe("10.0051234");
    expect(maxDepositAmount({ ...usdc, balance: 0.0000001 })).toBe("0.0000001");
    expect(maxDepositAmount({ ...usdc, balance: 1000 })).toBe("1000");
  });

  it("rounds down, never up", () => {
    expect(maxDepositAmount({ ...usdc, balance: "10.00512349" })).toBe("10.0051234");
    expect(maxDepositAmount({ ...usdc, balance: "0.99999999" })).toBe("0.9999999");
  });

  it("uses the vault's remaining capacity when it is smaller", () => {
    expect(maxDepositAmount({ ...usdc, balance: 100, remainingCapacity: 25.5 })).toBe("25.5");
    expect(maxDepositAmount({ ...usdc, balance: 100, remainingCapacity: 0 })).toBe("0");
  });

  it("keeps the reserve and fee back for XLM", () => {
    expect(xlmReserve(2)).toBe(2);
    expect(maxDepositAmount({ ...xlm, balance: 10, subentryCount: 2 })).toBe(
      String(10 - 2 - ESTIMATED_FEE_XLM),
    );
  });

  it("returns 0 when nothing can be deposited", () => {
    expect(maxDepositAmount({ ...usdc, balance: 0 })).toBe("0");
    expect(maxDepositAmount({ ...xlm, balance: 1.05 })).toBe("0");
  });

  it("always passes the balance and preflight checks", () => {
    for (let i = 0; i < 2000; i++) {
      const balance = Number((3 + i * 7.1234567).toFixed(7));
      const subentryCount = i % 5;
      expect(Number(maxDepositAmount({ ...usdc, balance }))).toBeLessThanOrEqual(balance);

      const amount = Number(maxDepositAmount({ ...xlm, balance, subentryCount }));
      const account = {
        xlmBalance: balance,
        subentryCount,
        numSponsoring: 0,
        numSponsored: 0,
        sellingLiabilitiesXlm: 0,
        usdc: null,
      };
      if (amount > 0) {
        expect(evaluatePreflight({ account, asset: "XLM", amount }).status).toBe("ready");
      }
    }
  });
});
