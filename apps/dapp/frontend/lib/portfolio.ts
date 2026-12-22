export type AssetPrices =
    | Partial<Record<string, number>>
    | { readonly XLM?: number; readonly USDC?: number; readonly USDT?: number };

export interface AssetBalanceItem {
    symbol: string;
    balance: number;
    priceUsd: number | null;
    usdValue: number | null;
}

export interface PortfolioUsdSummary {
    /** Sum of `balance * priceUsd` across all priced assets. */
    totalUsd: number;
    /** Per-asset breakdown for assets with a positive balance. */
    assets: AssetBalanceItem[];
    /** Symbols with a positive balance that have no valid USD price and are excluded from `totalUsd`. */
    unpricedAssets: string[];
    /** True when every raw asset balance is 0 (never inferred from `totalUsd`). */
    isEmpty: boolean;
}

function isValidPrice(price: unknown): price is number {
    return typeof price === "number" && Number.isFinite(price) && price > 0;
}

/** Convert a single asset balance to USD, or return null when its price is unavailable. */
export function usdValue(
    balance: number,
    priceUsd: number | null | undefined
): number | null {
    if (!Number.isFinite(balance) || balance <= 0) return 0;
    if (!isValidPrice(priceUsd)) return null;
    return balance * priceUsd;
}

/** True when all raw balances in the wallet are zero (or non-positive). */
export function isWalletEmpty(balances: Record<string, number>): boolean {
    return Object.values(balances).every(
        (amount) => !Number.isFinite(amount) || amount <= 0
    );
}

/** Compute USD total, per-asset breakdown, unpriced exclusions, and raw empty state. */
export function calculatePortfolioUsdSummary(
    balances: Record<string, number>,
    prices: AssetPrices
): PortfolioUsdSummary {
    const priceMap = new Map<string, number>();
    for (const [key, value] of Object.entries(prices)) {
        if (isValidPrice(value)) {
            priceMap.set(key.toUpperCase(), value);
        }
    }

    let totalUsd = 0;
    const assets: AssetBalanceItem[] = [];
    const unpricedAssets: string[] = [];

    for (const [rawSymbol, rawBalance] of Object.entries(balances)) {
        const symbol = rawSymbol.toUpperCase();
        const balance = Number.isFinite(rawBalance) && rawBalance > 0 ? rawBalance : 0;
        if (balance <= 0) continue;

        const priceUsd = priceMap.get(symbol) ?? null;
        const valueUsd = usdValue(balance, priceUsd);

        if (valueUsd === null) {
            unpricedAssets.push(symbol);
        } else {
            totalUsd += valueUsd;
        }

        assets.push({
            symbol,
            balance,
            priceUsd,
            usdValue: valueUsd,
        });
    }

    return {
        totalUsd,
        assets,
        unpricedAssets,
        isEmpty: isWalletEmpty(balances),
    };
}
