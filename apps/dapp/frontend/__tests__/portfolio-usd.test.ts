import { describe, it, expect } from "vitest";
import {
    calculatePortfolioUsdSummary,
    isWalletEmpty,
    usdValue,
} from "@/lib/portfolio";

describe("portfolio USD helpers", () => {
    it("converts priced balances to USD and returns null for unpriced positive balances", () => {
        expect(usdValue(10_000, 0.1)).toBeCloseTo(1000, 6);
        expect(usdValue(0, undefined)).toBe(0);
        expect(usdValue(50, undefined)).toBeNull();
        expect(usdValue(50, 0)).toBeNull();
        expect(usdValue(50, Number.NaN)).toBeNull();
    });

    it("computes 10,000 XLM at $0.10 as $1,000.00 instead of $10,000.00", () => {
        const summary = calculatePortfolioUsdSummary(
            { USDC: 0, XLM: 10_000, USDT: 0 },
            { XLM: 0.1, USDC: 1.0 }
        );

        expect(summary.totalUsd).toBeCloseTo(1000, 6);
        expect(summary.assets).toEqual([
            { symbol: "XLM", balance: 10_000, priceUsd: 0.1, usdValue: 1000 },
        ]);
        expect(summary.unpricedAssets).toEqual([]);
        expect(summary.isEmpty).toBe(false);
    });

    it("sums mixed priced assets and excludes unpriced assets with a notice list", () => {
        const summary = calculatePortfolioUsdSummary(
            { USDC: 250, XLM: 10_000, USDT: 50 },
            { XLM: 0.1, USDC: 1.0 }
        );

        expect(summary.totalUsd).toBeCloseTo(1250, 6);
        expect(summary.unpricedAssets).toEqual(["USDT"]);
        expect(summary.assets).toEqual([
            { symbol: "USDC", balance: 250, priceUsd: 1.0, usdValue: 250 },
            { symbol: "XLM", balance: 10_000, priceUsd: 0.1, usdValue: 1000 },
            { symbol: "USDT", balance: 50, priceUsd: null, usdValue: null },
        ]);
        expect(summary.isEmpty).toBe(false);
    });

    it("treats wallet with only unpriced assets as non-empty even when USD total is 0", () => {
        const summary = calculatePortfolioUsdSummary(
            { USDC: 0, XLM: 10_000, USDT: 0 },
            { XLM: 0, USDC: 1.0 }
        );

        expect(summary.totalUsd).toBe(0);
        expect(summary.unpricedAssets).toEqual(["XLM"]);
        expect(summary.isEmpty).toBe(false);
        expect(isWalletEmpty({ USDC: 0, XLM: 10_000, USDT: 0 })).toBe(false);
    });

    it("reports isEmpty true only when all raw balances are zero", () => {
        const summary = calculatePortfolioUsdSummary(
            { USDC: 0, XLM: 0, USDT: 0 },
            { XLM: 0.1, USDC: 1.0 }
        );

        expect(summary.totalUsd).toBe(0);
        expect(summary.assets).toEqual([]);
        expect(summary.unpricedAssets).toEqual([]);
        expect(summary.isEmpty).toBe(true);
    });
});
