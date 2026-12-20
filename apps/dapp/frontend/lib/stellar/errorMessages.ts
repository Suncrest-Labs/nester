// Matched by error name, not by class: a runtime import from the transaction
// module would make every caller depend on it, and mocked modules in tests
// would throw on the missing class export.

export interface TransactionErrorDescription {
  /** Plain-language explanation of what happened. */
  message: string;
  /** What the user can do next. Empty when there is nothing to do. */
  nextStep: string;
  /** Short ID for support. Only set for the generic fallback. */
  errorId?: string;
}

/** Raw Soroban and Horizon codes mapped to the common cases users hit. */
const ON_CHAIN_CASES: Array<{ match: RegExp; message: string; nextStep: string }> = [
  {
    match: /insufficient|underfunded|balance/i,
    message: "Your wallet does not have enough balance for this transaction.",
    nextStep: "Lower the amount or add funds, then try again.",
  },
  {
    match: /no_trust|trustline/i,
    message: "Your wallet has no trustline for this asset.",
    nextStep: "Add the USDC trustline in your wallet, then try again.",
  },
  {
    match: /paused/i,
    message: "Deposits are paused for this vault right now.",
    nextStep: "Try again later, or check the status page for an update.",
  },
  {
    match: /cap|limit|capacity/i,
    message: "This vault has reached its deposit cap.",
    nextStep: "Try a smaller amount or another vault.",
  },
];

/**
 * Turn any error from a deposit, withdraw or wallet action into a plain
 * message with a next step. Unknown errors get a generic message and an
 * error ID the user can copy when contacting support. The raw error text is
 * never shown to the user.
 */
export function describeTransactionError(
  err: unknown,
  createErrorId: () => string = defaultErrorId,
): TransactionErrorDescription {
  const name = err instanceof Error ? err.name : "";
  if (name === "UserRejectedError") {
    return {
      message: "You cancelled the transaction in your wallet. No funds were moved.",
      nextStep: "",
    };
  }
  if (name === "WalletDisconnectedError") {
    return {
      message: "Your wallet disconnected before the transaction was signed.",
      nextStep: "Reconnect your wallet and try again.",
    };
  }
  if (name === "TransactionExpiredError") {
    return {
      message: "Signing took too long, so the transaction expired.",
      nextStep: "Try again and sign promptly.",
    };
  }
  if (name === "TransactionTimeoutError") {
    return {
      message: "We could not confirm the transaction in time.",
      nextStep: "Check the Stellar Explorer for its status before retrying, so you do not pay twice.",
    };
  }
  if (name === "NetworkMismatchError" || name === "WalletNetworkMismatchError") {
    return {
      message: "Your wallet is on a different network than this app.",
      nextStep: "Switch your wallet to the app's network, then try again.",
    };
  }
  if (name === "TransactionFailedError") {
    const reason = String((err as { reason?: unknown }).reason ?? "");
    const known = ON_CHAIN_CASES.find((c) => c.match.test(reason));
    if (known) return { message: known.message, nextStep: known.nextStep };
  }
  return {
    message: "Something went wrong and the transaction did not complete.",
    nextStep: "Try again. If it keeps failing, contact support with this error ID.",
    errorId: createErrorId(),
  };
}

function defaultErrorId(): string {
  return `ERR-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

/** Single user-facing string for an inline error line. */
export function formatTransactionError(err: unknown): string {
  const { message, nextStep, errorId } = describeTransactionError(err);
  const parts = [message, nextStep, errorId ? `Error ID: ${errorId}` : ""].filter(Boolean);
  return parts.join(" ");
}
