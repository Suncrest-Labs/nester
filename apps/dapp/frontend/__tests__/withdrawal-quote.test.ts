import { describe, expect, it } from "vitest";
import { computeWithdrawalQuote, maxWithdrawDisplayAmount } from "@/lib/withdrawal-quote";

// #1730: MAX used to set the amount to currentValue.toFixed(2) and convert it
// back into shares, leaving dust (rounded down) or over-asking (rounded up).
const position = {
    shares: 1234.5678901,
    currentValue: 1300.1234567, // share price ≈ 1.0531...
    isMatured: true,
    daysRemaining: 0,
    earlyWithdrawalPenaltyPct: 2,
};

describe("computeWithdrawalQuote", () => {
    it("MAX burns exactly the full share balance so nothing is left", () => {
        const quote = computeWithdrawalQuote(position, 0, { allShares: true });
        expect(quote).not.toBeNull();
        expect(quote!.allShares).toBe(true);
        expect(quote!.sharesBurned).toBe(position.shares);
        expect(position.shares - quote!.sharesBurned).toBe(0);
    });

    it("MAX quotes the USDC received at the current share price", () => {
        const quote = computeWithdrawalQuote(position, 0, { allShares: true })!;
        expect(quote.sharePrice).toBeCloseTo(position.currentValue / position.shares, 12);
        expect(quote.grossAmount).toBe(position.currentValue);
        expect(quote.netAmount).toBe(position.currentValue);
        expect(quote.sharesBurned * quote.sharePrice).toBeCloseTo(quote.grossAmount, 9);
    });

    it("MAX ignores the typed amount", () => {
        const quote = computeWithdrawalQuote(position, 1, { allShares: true })!;
        expect(quote.sharesBurned).toBe(position.shares);
    });

    it("MAX applies the early-exit penalty before maturity", () => {
        const quote = computeWithdrawalQuote(
            { ...position, isMatured: false, daysRemaining: 5 },
            0,
            { allShares: true }
        )!;
        expect(quote.penaltyAmount).toBeCloseTo(position.currentValue * 0.02, 9);
        expect(quote.netAmount).toBeCloseTo(position.currentValue * 0.98, 9);
        expect(quote.sharesBurned).toBe(position.shares);
    });

    it("the old toFixed(2) path left dust shares behind", () => {
        const rounded = Number(position.currentValue.toFixed(2));
        const quote = computeWithdrawalQuote(position, rounded)!;
        expect(position.shares - quote.sharesBurned).toBeGreaterThan(0);
    });

    it("returns null for an empty position in MAX mode", () => {
        expect(computeWithdrawalQuote({ ...position, shares: 0 }, 0, { allShares: true })).toBeNull();
    });

    it("partial withdrawals still convert the amount to shares", () => {
        const quote = computeWithdrawalQuote(position, position.currentValue / 2)!;
        expect(quote.allShares).toBe(false);
        expect(quote.sharesBurned).toBeCloseTo(position.shares / 2, 9);
    });

    it("rejects partial amounts above the position value", () => {
        expect(computeWithdrawalQuote(position, position.currentValue + 0.01)).toBeNull();
    });
});

describe("maxWithdrawDisplayAmount", () => {
    it("never rounds above the position value", () => {
        for (const v of [1300.1234567, 0.1 + 0.2, 1.2999999999, 99.9999995, 1e-7]) {
            expect(Number(maxWithdrawDisplayAmount(v))).toBeLessThanOrEqual(v);
        }
    });

    it("truncates to 6 decimals and trims trailing zeros", () => {
        expect(maxWithdrawDisplayAmount(1300.1234567)).toBe("1300.123456");
        expect(maxWithdrawDisplayAmount(25)).toBe("25");
        expect(maxWithdrawDisplayAmount(25.5)).toBe("25.5");
        expect(maxWithdrawDisplayAmount(0)).toBe("0");
    });
});
