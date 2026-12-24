/**
 * Portfolio totals across vaults that hold different tokens.
 *
 * Vault amounts are decimal strings in the vault's own token, so they can only
 * be added together after conversion to USD. Every total here goes through
 * `usdValue`, which keeps balance, yield, earnings and APY in the same units.
 */

/** USD price per token, keyed by upper-case currency code. */
export type PriceMap = Readonly<Record<string, number>>;

export interface UsdTotal {
    /** Sum of the amounts that could be priced. */
    total: number;
    /** Currencies left out of `total` because they have no price. */
    unpriced: string[];
}

interface FundedVault {
    currency: string;
    current_balance: string;
    performance?: { apy_30d: number };
}

/** The API's cost-basis fields. Despite the names, they are in vault tokens. */
interface CostBasis {
    total_deposited_usdc: string;
    current_value_usdc: string;
    unrealized_pnl_usdc: string;
}

export interface EarningsSummary {
    deposited: number;
    currentValue: number;
    /** Negative when the positions are worth less than was put in. */
    earnings: number;
    /** Earnings over net invested capital, or null when there is none. */
    earningsPct: number | null;
    /** Positions left out because their currency has no price. */
    excluded: number;
}

function toAmount(value: string | number): number {
    const n = typeof value === "number" ? value : parseFloat(value);
    return Number.isFinite(n) ? n : 0;
}

function normalizeCurrency(currency: string): string {
    return currency.trim().toUpperCase();
}

/**
 * USD price of a currency, or undefined when it is not known. The price feed
 * reports 0 when it has no quote, so 0 means "unknown", not "worthless".
 */
export function priceOf(currency: string, prices: PriceMap): number | undefined {
    const price: number | undefined = prices[normalizeCurrency(currency)];
    return price !== undefined && Number.isFinite(price) && price > 0 ? price : undefined;
}

export function usdValue(
    amount: string | number,
    currency: string,
    prices: PriceMap
): number | undefined {
    const price = priceOf(currency, prices);
    return price === undefined ? undefined : toAmount(amount) * price;
}

/**
 * Sum one amount per vault in USD. A zero amount is worth $0 at any price, so
 * it never makes its currency count as unpriced.
 */
export function sumUsd<T extends { currency: string }>(
    vaults: readonly T[],
    amountOf: (vault: T) => string,
    prices: PriceMap
): UsdTotal {
    let total = 0;
    const unpriced = new Set<string>();
    for (const vault of vaults) {
        const amount = toAmount(amountOf(vault));
        if (amount === 0) continue;
        const value = usdValue(amount, vault.currency, prices);
        if (value === undefined) unpriced.add(normalizeCurrency(vault.currency));
        else total += value;
    }
    return { total, unpriced: [...unpriced] };
}

/**
 * 30-day APY weighted by the USD value of each funded vault, as a fraction.
 * Funded vaults earning 0% count. Unpriced vaults cannot be weighted and are
 * left out. Null when nothing is left to weight.
 */
export function weightedApy(vaults: readonly FundedVault[], prices: PriceMap): number | null {
    let weighted = 0;
    let totalValue = 0;
    for (const vault of vaults) {
        const value = usdValue(vault.current_balance, vault.currency, prices);
        if (value === undefined || value <= 0) continue;
        weighted += (vault.performance?.apy_30d ?? 0) * value;
        totalValue += value;
    }
    return totalValue > 0 ? weighted / totalValue : null;
}

/**
 * Combine the API's per-vault cost basis into one USD summary. Null when no
 * position could be loaded and priced.
 *
 * The API measures profit against deposits minus withdrawals, so the
 * percentage uses that base too. It is recovered as value minus profit.
 */
export function summarizeEarnings(
    positions: readonly { currency: string; costBasis: CostBasis }[],
    prices: PriceMap
): EarningsSummary | null {
    const priced = positions.filter((p) => priceOf(p.currency, prices) !== undefined);
    if (priced.length === 0) return null;

    const sum = (field: keyof CostBasis) =>
        sumUsd(priced, (p) => p.costBasis[field], prices).total;
    const currentValue = sum("current_value_usdc");
    const earnings = sum("unrealized_pnl_usdc");
    const netInvested = currentValue - earnings;

    return {
        deposited: sum("total_deposited_usdc"),
        currentValue,
        earnings,
        earningsPct: netInvested > 0 ? (earnings / netInvested) * 100 : null,
        excluded: positions.length - priced.length,
    };
}
