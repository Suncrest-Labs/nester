/**
 * Pure withdrawal-quote math shared by the portfolio provider and the
 * withdraw modals.
 *
 * A partial withdrawal converts the requested asset amount into shares at the
 * current share price. MAX must not go through that conversion: rounding the
 * position value (e.g. `currentValue.toFixed(2)`) either leaves unredeemable
 * dust shares (rounded down) or asks for more than the position is worth
 * (rounded up). A full exit therefore quotes by share count, burning exactly
 * `position.shares` (#1730).
 */

export interface QuotablePosition {
    shares: number;
    currentValue: number;
    isMatured: boolean;
    daysRemaining: number;
    earlyWithdrawalPenaltyPct: number;
}

export interface WithdrawalQuoteOptions {
    /** Redeem every share in the position. The requested amount is ignored. */
    allShares?: boolean;
}

export interface WithdrawalQuote {
    grossAmount: number;
    penaltyPct: number;
    penaltyAmount: number;
    netAmount: number;
    sharesBurned: number;
    /** Asset value of one share at quote time (currentValue / shares). */
    sharePrice: number;
    /** True when the quote redeems every share in the position. */
    allShares: boolean;
    isMatured: boolean;
    daysRemaining: number;
}

export function computeWithdrawalQuote(
    position: QuotablePosition,
    requestedAmount: number,
    options: WithdrawalQuoteOptions = {}
): WithdrawalQuote | null {
    const allShares = options.allShares === true;
    let grossAmount: number;
    let sharesBurned: number;

    if (allShares) {
        if (!(position.shares > 0) || !(position.currentValue > 0)) return null;
        grossAmount = position.currentValue;
        sharesBurned = position.shares;
    } else {
        if (!(requestedAmount > 0) || requestedAmount > position.currentValue) return null;
        grossAmount = requestedAmount;
        sharesBurned = position.shares * (grossAmount / position.currentValue);
    }

    const sharePrice = position.shares > 0 ? position.currentValue / position.shares : 0;
    const penaltyPct = position.isMatured ? 0 : position.earlyWithdrawalPenaltyPct;
    const penaltyAmount = grossAmount * (penaltyPct / 100);

    return {
        grossAmount,
        penaltyPct,
        penaltyAmount,
        netAmount: grossAmount - penaltyAmount,
        sharesBurned,
        sharePrice,
        allShares,
        isMatured: position.isMatured,
        daysRemaining: position.daysRemaining,
    };
}

/**
 * The amount shown in the input when MAX is pressed: the position value
 * truncated (never rounded up) to `decimals`, so it always passes the
 * "amount <= balance" check. It is display only; the transaction itself burns
 * the exact share count.
 */
export function maxWithdrawDisplayAmount(currentValue: number, decimals = 6): string {
    if (!(currentValue > 0)) return "0";
    const factor = 10 ** decimals;
    const truncated = Math.floor(currentValue * factor) / factor;
    const fixed = truncated.toFixed(decimals);
    // toFixed can round a float like 1.2999999 back up; never exceed the value.
    const safe = Number(fixed) > currentValue ? (truncated - 1 / factor).toFixed(decimals) : fixed;
    return safe.includes(".") ? safe.replace(/\.?0+$/, "") : safe;
}
