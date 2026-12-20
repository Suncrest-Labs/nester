/**
 * Plain-language transaction errors (nester #1758).
 * Each mapped case has a message and a next step. Unknown errors show a
 * generic message and a copyable error ID, never the raw error text.
 */
import { describe, expect, it } from "vitest";
import {
  NetworkMismatchError,
  TransactionExpiredError,
  TransactionFailedError,
  TransactionTimeoutError,
  UserRejectedError,
  WalletDisconnectedError,
  WalletNetworkMismatchError,
} from "@/lib/stellar/transaction";
import { describeTransactionError, formatTransactionError } from "@/lib/stellar/errorMessages";

const fixedId = () => "ERR-TEST01";

describe("describeTransactionError", () => {
  it("explains a wallet cancellation without a next step", () => {
    const d = describeTransactionError(new UserRejectedError());
    expect(d.message).toMatch(/cancelled/i);
    expect(d.nextStep).toBe("");
  });

  it("maps insufficient balance on-chain failures", () => {
    const d = describeTransactionError(new TransactionFailedError("tx_insufficient_balance"));
    expect(d.message).toMatch(/enough balance/i);
    expect(d.nextStep).toMatch(/Lower the amount/);
  });

  it("maps a missing trustline", () => {
    const d = describeTransactionError(new TransactionFailedError("op_no_trust"));
    expect(d.message).toMatch(/trustline/i);
    expect(d.nextStep).toMatch(/trustline/i);
  });

  it("maps deposits paused", () => {
    const d = describeTransactionError(new TransactionFailedError("contract paused"));
    expect(d.message).toMatch(/paused/i);
  });

  it("maps a reached deposit cap", () => {
    const d = describeTransactionError(new TransactionFailedError("deposit cap reached"));
    expect(d.message).toMatch(/cap/i);
  });

  it("maps a disconnected wallet", () => {
    const d = describeTransactionError(new WalletDisconnectedError());
    expect(d.nextStep).toMatch(/Reconnect/);
  });

  it("maps an expired transaction", () => {
    const d = describeTransactionError(new TransactionExpiredError());
    expect(d.message).toMatch(/expired/i);
  });

  it("warns the user to check the explorer after a timeout so they do not pay twice", () => {
    const d = describeTransactionError(new TransactionTimeoutError());
    expect(d.nextStep).toMatch(/Explorer/);
    expect(d.nextStep).toMatch(/twice/);
  });

  it("maps both network mismatch errors to a switch-network step", () => {
    expect(describeTransactionError(new NetworkMismatchError("testnet", "mainnet")).nextStep).toMatch(/Switch/);
    expect(describeTransactionError(new WalletNetworkMismatchError("Testnet")).nextStep).toMatch(/Switch/);
  });

  it("falls back to a generic message with a copyable error ID for unknown errors", () => {
    const d = describeTransactionError(new Error("RPC 502 at internal-host-7"), fixedId);
    expect(d.message).toMatch(/Something went wrong/);
    expect(d.errorId).toBe("ERR-TEST01");
    expect(JSON.stringify(d)).not.toContain("internal-host-7");
  });

  it("uses the generic fallback for a non-Error thrown value", () => {
    expect(describeTransactionError("boom", fixedId).errorId).toBe("ERR-TEST01");
  });

  it("does not leak the raw on-chain reason for an unmapped failure", () => {
    const d = describeTransactionError(new TransactionFailedError("Error(Contract, #42)"), fixedId);
    expect(d.errorId).toBe("ERR-TEST01");
    expect(JSON.stringify(d)).not.toContain("#42");
  });
});

describe("formatTransactionError", () => {
  it("joins message, next step and error ID into one line", () => {
    const text = formatTransactionError(new Error("boom"));
    expect(text).toMatch(/^Something went wrong/);
    expect(text).toMatch(/Error ID: ERR-/);
  });
});
