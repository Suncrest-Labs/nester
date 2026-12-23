/**
 * Largest deposit the Max button may fill in (#1819).
 *
 * Like `maxWithdrawDisplayAmount`, the result is only ever rounded down, so it
 * always passes the modal's own balance and capacity checks. The math runs on
 * integer stroops: a float `toFixed(2)` turns 10.0051234 into 10.01.
 */
import Decimal from "decimal.js";

import { BASE_RESERVE_XLM, ESTIMATED_FEE_XLM } from "@/lib/stellar/preflight";

const STELLAR_DECIMALS = 7;
const ZERO = BigInt(0);

function toStroopsFloor(value: number | string): bigint {
  const stroops = new Decimal(value).times(10 ** STELLAR_DECIMALS).floor();
  return stroops.isPositive() ? BigInt(stroops.toFixed(0)) : ZERO;
}

function stroopsToAmount(stroops: bigint): string {
  const digits = stroops.toString().padStart(STELLAR_DECIMALS + 1, "0");
  const whole = digits.slice(0, -STELLAR_DECIMALS);
  const fraction = digits.slice(-STELLAR_DECIMALS).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

/** XLM the network locks for an account: two base reserves plus one per subentry. */
export function xlmReserve(subentryCount: number): number {
  return (2 + subentryCount) * BASE_RESERVE_XLM;
}

export function maxDepositAmount({
  balance,
  remainingCapacity,
  asset,
  subentryCount,
}: {
  balance: number | string;
  /** Room left under the vault's deposit cap; Infinity when it has none. */
  remainingCapacity: number;
  asset: "USDC" | "XLM";
  subentryCount: number;
}): string {
  let max = toStroopsFloor(balance);
  if (asset === "XLM") {
    max -= toStroopsFloor(xlmReserve(subentryCount)) + toStroopsFloor(ESTIMATED_FEE_XLM);
  }
  if (Number.isFinite(remainingCapacity)) {
    const capacity = toStroopsFloor(remainingCapacity);
    if (capacity < max) max = capacity;
  }
  return max > ZERO ? stroopsToAmount(max) : "0";
}
