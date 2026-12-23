import { describe, expect, it } from "vitest";
import {
    priceOf,
    summarizeEarnings,
    sumUsd,
    usdValue,
    weightedApy,
} from "@/lib/portfolio/aggregate";

const PRICES = { XLM: 0.1, USDC: 1 };

const vault = (current_balance: string, apy_30d: number, currency = "USDC") => ({
    currency,
    current_balance,
    performance: { apy_30d },
});

const position = (currency: string, deposited: string, value: string, pnl: string) => ({
    currency,
    costBasis: {
        total_deposited_usdc: deposited,
        current_value_usdc: value,
        unrealized_pnl_usdc: pnl,
    },
});

describe("priceOf", () => {
    it("finds a price whatever the case of the currency", () => {
        expect(priceOf("USDC", PRICES)).toBe(1);
        expect(priceOf("usdc", PRICES)).toBe(1);
    });

    it("is undefined for a missing price and for the feed's 0 placeholder", () => {
        expect(priceOf("EURC", PRICES)).toBeUndefined();
        expect(priceOf("XLM", { XLM: 0, USDC: 1 })).toBeUndefined();
        expect(usdValue("5000", "XLM", { XLM: 0, USDC: 1 })).toBeUndefined();
    });
});

describe("sumUsd", () => {
    const yields = (...rows: [string, string][]) =>
        rows.map(([currency, yield_earned]) => ({ currency, yield_earned }));

    it("converts each currency before adding", () => {
        const result = sumUsd(yields(["XLM", "100"], ["USDC", "1"]), (v) => v.yield_earned, PRICES);
        expect(result.total).toBeCloseTo(11);
        expect(result.unpriced).toEqual([]);
    });

    it("leaves unpriced currencies out and reports each one once", () => {
        const rows = yields(["EURC", "50"], ["eurc", "5"], ["USDC", "1"]);
        expect(sumUsd(rows, (v) => v.yield_earned, PRICES)).toEqual({
            total: 1,
            unpriced: ["EURC"],
        });
    });

    it("does not report a currency whose amount is zero", () => {
        const rows = yields(["EURC", "0"], ["USDC", "1"]);
        expect(sumUsd(rows, (v) => v.yield_earned, PRICES).unpriced).toEqual([]);
    });
});

describe("weightedApy", () => {
    it("is the vault's own APY for a single vault", () => {
        expect(weightedApy([vault("500", 0.04)], PRICES)).toBeCloseTo(0.04);
    });

    it("weights by balance", () => {
        const apy = weightedApy([vault("10000", 0.02), vault("10", 0.15)], PRICES);
        expect(apy! * 100).toBeCloseTo(2.01, 2);
    });

    it("weights by USD value, not token units", () => {
        const apy = weightedApy([vault("1000", 0.1, "XLM"), vault("100", 0.02)], PRICES);
        expect(apy).toBeCloseTo(0.06);
    });

    it("lets a funded 0% vault pull the figure down", () => {
        expect(weightedApy([vault("100", 0.04), vault("100", 0)], PRICES)).toBeCloseTo(0.02);
    });

    it("ignores empty and unpriced vaults", () => {
        const vaults = [vault("100", 0.04), vault("0", 0.5), vault("100", 0.5, "EURC")];
        expect(weightedApy(vaults, PRICES)).toBeCloseTo(0.04);
    });

    it("is null when no vault is funded", () => {
        expect(weightedApy([], PRICES)).toBeNull();
        expect(weightedApy([vault("0", 0.05), vault("0", 0.1)], PRICES)).toBeNull();
    });
});

describe("summarizeEarnings", () => {
    it("matches the API's values for one USDC position", () => {
        const result = summarizeEarnings(
            [position("USDC", "1000.000000", "1050.000000", "+50.000000")],
            PRICES
        );
        expect(result).toMatchObject({ deposited: 1000, currentValue: 1050, earnings: 50 });
        expect(result!.earningsPct).toBeCloseTo(5);
    });

    it("reports a loss as negative", () => {
        const result = summarizeEarnings(
            [position("USDC", "1000.000000", "900.000000", "-100.000000")],
            PRICES
        );
        expect(result!.earnings).toBe(-100);
        expect(result!.earningsPct).toBeCloseTo(-10);
    });

    it("uses net invested capital for the percentage after a withdrawal", () => {
        // Deposited 1000, withdrew 500, now worth 550: 50 earned on 500.
        const result = summarizeEarnings(
            [position("USDC", "1000.000000", "550.000000", "+50.000000")],
            PRICES
        );
        expect(result!.earningsPct).toBeCloseTo(10);
    });

    it("converts token amounts and counts positions it cannot price", () => {
        const result = summarizeEarnings(
            [
                position("XLM", "1000.000000", "1100.000000", "+100.000000"),
                position("EURC", "10.000000", "11.000000", "+1.000000"),
            ],
            PRICES
        );
        expect(result!.deposited).toBeCloseTo(100);
        expect(result!.earnings).toBeCloseTo(10);
        expect(result!.excluded).toBe(1);
    });

    it("is null when nothing can be priced", () => {
        expect(summarizeEarnings([], PRICES)).toBeNull();
        expect(summarizeEarnings([position("EURC", "1", "1", "+0")], PRICES)).toBeNull();
    });
});
