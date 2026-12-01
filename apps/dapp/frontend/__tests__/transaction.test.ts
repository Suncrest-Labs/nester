import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const sendTransaction = vi.fn();
const getTransaction = vi.fn();
const getLatestLedger = vi.fn();
const getNetwork = vi.fn();
const walletSign = vi.fn();

vi.mock("@stellar/stellar-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@stellar/stellar-sdk")>();
  class FakeServer {
    sendTransaction = sendTransaction;
    getTransaction = getTransaction;
    getLatestLedger = getLatestLedger;
  }
  return {
    ...actual,
    rpc: { ...actual.rpc, Server: FakeServer },
    Transaction: class FakeTransaction {
      source = "GTEST";
      timeBounds = { minTime: "0", maxTime: "1" };
      private readonly txHash: string;
      constructor(signedXdr: string) {
        this.txHash = signedXdr === "signed-second" ? "e".repeat(64) : "f".repeat(64);
      }
      hash() {
        return Buffer.from(this.txHash, "hex");
      }
    },
  };
});

vi.mock("@creit.tech/stellar-wallets-kit", () => ({
  StellarWalletsKit: {
    selectedModule: {
      getAddress: async () => ({ address: "GTEST" }),
      getNetwork: (...args: unknown[]) => getNetwork(...args),
      signTransaction: (...args: unknown[]) => walletSign(...args),
    },
  },
}));

import { NETWORKS } from "@/lib/networks";
import {
  TX_TIMEOUT_SECONDS,
  AmbiguousTransactionError,
  TransactionFailedError,
  TransactionExpiredError,
  TransactionAlreadyResolvedError,
  WalletNetworkMismatchError,
  refreshSubmittedTransactions,
  signTransaction,
  signWithExpiryRebuild,
  submitTransaction,
} from "@/lib/stellar/transaction";
import {
  getSubmittedTransactions,
  recordSubmittedTransaction,
} from "@/lib/stellar/transaction-history";

function builtTx(maxTime: number, xdr = "xdr") {
  return { xdr, transaction: { timeBounds: { minTime: "0", maxTime: String(maxTime) } } };
}

describe("signTransaction wallet network guard", () => {
  beforeEach(() => {
    window.localStorage.setItem("nester_network_id", "mainnet");
    vi.stubEnv("NEXT_PUBLIC_STELLAR_NETWORK", "Public Global Stellar Network ; September 2015");
    getNetwork.mockReset();
    walletSign.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("blocks signing when the wallet is on testnet and the dapp on mainnet", async () => {
    getNetwork.mockResolvedValue({
      network: "TESTNET",
      networkPassphrase: NETWORKS.testnet.networkPassphrase,
    });

    const err = await signTransaction("xdr").catch((e) => e);

    expect(err).toBeInstanceOf(WalletNetworkMismatchError);
    expect(err.message).toBe("Switch your wallet to Mainnet");
    expect(walletSign).not.toHaveBeenCalled();
  });

  it("signs when the wallet network matches", async () => {
    getNetwork.mockResolvedValue({
      network: "PUBLIC",
      networkPassphrase: NETWORKS.mainnet.networkPassphrase,
    });
    walletSign.mockResolvedValue({ signedTxXdr: "signed" });

    await expect(signTransaction("xdr")).resolves.toBe("signed");
  });

  it("does not block when the wallet cannot report its network", async () => {
    getNetwork.mockRejectedValue(new Error("not supported"));
    walletSign.mockResolvedValue({ signedTxXdr: "signed" });

    await expect(signTransaction("xdr")).resolves.toBe("signed");
  });
});

describe("signing expiry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  const nowSec = () => Math.floor(Date.now() / 1000);

  it("uses a 180 second validity window", () => {
    expect(TX_TIMEOUT_SECONDS).toBe(180);
  });

  it("does not rebuild when the signer finishes before expiry", async () => {
    const build = vi.fn(async () => builtTx(nowSec() + TX_TIMEOUT_SECONDS));
    const sign = vi.fn(async () => "signed-1");

    await expect(signWithExpiryRebuild(build, sign)).resolves.toBe("signed-1");
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("rebuilds and re-signs when a delayed signer outlives the first transaction", async () => {
    const build = vi
      .fn()
      .mockImplementationOnce(async () => builtTx(nowSec() + TX_TIMEOUT_SECONDS, "first"))
      .mockImplementationOnce(async () => builtTx(nowSec() + TX_TIMEOUT_SECONDS, "second"));
    let calls = 0;
    const sign = vi.fn(async (xdr: string) => {
      calls++;
      if (calls === 1) await vi.advanceTimersByTimeAsync((TX_TIMEOUT_SECONDS + 5) * 1000);
      return `signed-${xdr}`;
    });

    await expect(signWithExpiryRebuild(build, sign)).resolves.toBe("signed-second");
    expect(build).toHaveBeenCalledTimes(2);
    expect(sign).toHaveBeenNthCalledWith(1, "first");
    expect(sign).toHaveBeenNthCalledWith(2, "second");
  });

  it("throws TransactionExpiredError when the rebuilt transaction also expires", async () => {
    const build = vi.fn(async () => builtTx(nowSec() + TX_TIMEOUT_SECONDS));
    const sign = vi.fn(async () => {
      await vi.advanceTimersByTimeAsync((TX_TIMEOUT_SECONDS + 5) * 1000);
      return "signed";
    });

    const err = await signWithExpiryRebuild(build, sign).catch((e) => e);

    expect(err).toBeInstanceOf(TransactionExpiredError);
    expect(err.message).toBe("Signing took too long, try again");
    expect(build).toHaveBeenCalledTimes(2);
  });
});

describe("submitTransaction txTooLate", () => {
  beforeEach(() => {
    window.localStorage.clear();
    sendTransaction.mockReset();
    getTransaction.mockReset();
    getLatestLedger.mockReset().mockResolvedValue({ sequence: 29 });
  });

  afterEach(() => vi.useRealTimers());

  it("maps a txTooLate rejection to TransactionExpiredError", async () => {
    sendTransaction.mockResolvedValue({
      status: "ERROR",
      errorResult: {
        result: () => ({ switch: () => ({ name: "txTooLate" }) }),
        toXDR: () => "raw",
      },
    });

    await expect(submitTransaction("signed")).rejects.toBeInstanceOf(TransactionExpiredError);
  });

  it("persists a submission and marks it confirmed after RPC success", async () => {
    vi.useFakeTimers();
    sendTransaction.mockResolvedValue({
      status: "PENDING",
      hash: "f".repeat(64),
      latestLedger: 30,
    });
    getTransaction.mockResolvedValue({ status: "SUCCESS", ledger: 42 });

    const submission = submitTransaction("signed");
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(submission).resolves.toMatchObject({ txHash: "f".repeat(64), ledger: 42 });
    expect(getSubmittedTransactions("GTEST", "testnet")[0]).toMatchObject({
      status: "confirmed",
      submissionLedger: 29,
    });
  });

  it("marks on-chain failures as failed", async () => {
    vi.useFakeTimers();
    sendTransaction.mockResolvedValue({ status: "PENDING", hash: "f".repeat(64) });
    getTransaction.mockResolvedValue({
      status: "FAILED",
      resultMetaXdr: { toXDR: () => "failed-result" },
    });

    const submission = submitTransaction("signed");
    const failure = expect(submission).rejects.toBeInstanceOf(TransactionFailedError);
    await vi.advanceTimersByTimeAsync(2_000);
    await failure;
    expect(getSubmittedTransactions("GTEST", "testnet")[0].status).toBe("failed");
  });

  it("records the pre-send ledger so an ambiguous send rejection can later expire safely", async () => {
    sendTransaction.mockRejectedValue(new Error("RPC connection interrupted"));

    await expect(submitTransaction("signed")).rejects.toThrow("RPC connection interrupted");
    expect(getSubmittedTransactions("GTEST", "testnet")[0]).toMatchObject({
      status: "pending",
      minTime: 0,
      maxTime: 1,
      submissionLedger: 29,
    });

    getTransaction.mockResolvedValue({
      status: "NOT_FOUND",
      latestLedgerCloseTime: "2",
      oldestLedger: 29,
      oldestLedgerCloseTime: "1",
    });
    await refreshSubmittedTransactions("GTEST", "testnet");

    expect(getSubmittedTransactions("GTEST", "testnet")[0].status).toBe("archived");
  });

  it("does not broadcast when it cannot persist a pre-send ledger boundary", async () => {
    getLatestLedger.mockRejectedValue(new Error("RPC ledger lookup failed"));

    await expect(submitTransaction("signed")).rejects.toThrow("RPC ledger lookup failed");
    expect(sendTransaction).not.toHaveBeenCalled();
    expect(getSubmittedTransactions("GTEST", "testnet")).toEqual([]);
  });

  it("archives NOT_FOUND only after time bounds expire", async () => {
    const record = recordSubmittedTransaction("GTEST", "testnet", {
      txHash: "e".repeat(64),
      minTime: 10,
      maxTime: 20,
    });
    getTransaction.mockResolvedValue({
      status: "NOT_FOUND",
      latestLedgerCloseTime: "21",
      oldestLedgerCloseTime: "10",
    });

    await refreshSubmittedTransactions("GTEST", "testnet");

    expect(getSubmittedTransactions("GTEST", "testnet")[0]).toMatchObject({
      txHash: record.txHash,
      status: "archived",
    });
  });

  it.each([
    ["unsafe latest ledger close time", "9007199254740992", "10"],
    ["malformed latest ledger close time", "not-a-time", "10"],
    ["unsafe oldest ledger close time", "21", "9007199254740992"],
    ["malformed oldest ledger close time", "21", "not-a-time"],
  ])("keeps NOT_FOUND unresolved for %s", async (_description, latest, oldest) => {
    recordSubmittedTransaction("GTEST", "testnet", {
      txHash: "7".repeat(64),
      minTime: 10,
      maxTime: 20,
    });
    getTransaction.mockResolvedValue({
      status: "NOT_FOUND",
      latestLedgerCloseTime: latest,
      oldestLedgerCloseTime: oldest,
    });

    await refreshSubmittedTransactions("GTEST", "testnet");

    expect(getSubmittedTransactions("GTEST", "testnet")[0].status).toBe("pending");
  });

  it("keeps NOT_FOUND unresolved when RPC retention does not cover its time bounds", async () => {
    recordSubmittedTransaction("GTEST", "testnet", {
      txHash: "d".repeat(64),
      minTime: 10,
      maxTime: 20,
    });
    getTransaction.mockResolvedValue({
      status: "NOT_FOUND",
      latestLedgerCloseTime: 21,
      oldestLedgerCloseTime: 11,
    });

    await refreshSubmittedTransactions("GTEST", "testnet");

    expect(getSubmittedTransactions("GTEST", "testnet")[0].status).toBe("pending");
  });

  it("archives minTime=0 only when RPC retention covers the recorded submission ledger", async () => {
    const record = recordSubmittedTransaction("GTEST", "testnet", {
      txHash: "b".repeat(64),
      minTime: 0,
      maxTime: 20,
      submissionLedger: 30,
    });
    getTransaction.mockResolvedValue({
      status: "NOT_FOUND",
      latestLedgerCloseTime: 21,
      oldestLedger: 30,
      oldestLedgerCloseTime: 20,
    });

    await refreshSubmittedTransactions("GTEST", "testnet");

    expect(getSubmittedTransactions("GTEST", "testnet")[0]).toMatchObject({
      txHash: record.txHash,
      status: "archived",
    });
  });

  it("keeps minTime=0 unresolved when no trusted submission-ledger boundary exists", async () => {
    recordSubmittedTransaction("GTEST", "testnet", {
      txHash: "9".repeat(64),
      minTime: 0,
      maxTime: 20,
    });
    getTransaction.mockResolvedValue({
      status: "NOT_FOUND",
      latestLedgerCloseTime: 21,
      oldestLedger: 30,
      oldestLedgerCloseTime: 20,
    });

    await refreshSubmittedTransactions("GTEST", "testnet");

    expect(getSubmittedTransactions("GTEST", "testnet")[0].status).toBe("pending");
  });

  it("does not expire an unbounded or legacy zero-maxTime submission", async () => {
    const record = recordSubmittedTransaction("GTEST", "testnet", {
      txHash: "c".repeat(64),
      minTime: 10,
      maxTime: 0,
    });
    window.localStorage.setItem(
      "nester_submitted_transactions_v1:testnet:GTEST",
      JSON.stringify([{ ...record, maxTime: 0 }])
    );
    getTransaction.mockResolvedValue({
      status: "NOT_FOUND",
      latestLedgerCloseTime: 100,
      oldestLedgerCloseTime: 0,
    });

    await refreshSubmittedTransactions("GTEST", "testnet");

    expect(getSubmittedTransactions("GTEST", "testnet")[0]).toMatchObject({
      txHash: record.txHash,
      status: "pending",
      maxTime: 0,
    });
  });

  it("serializes concurrent admissions for the same wallet and network", async () => {
    let notifySendStarted!: () => void;
    let finishSend!: (result: unknown) => void;
    const sendStarted = new Promise<void>((resolve) => {
      notifySendStarted = resolve;
    });
    sendTransaction.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishSend = resolve;
          notifySendStarted();
        })
    );
    getTransaction.mockResolvedValue({ status: "NOT_FOUND" });

    const firstSubmission = submitTransaction("signed-first");
    const secondSubmission = submitTransaction("signed-second");
    await sendStarted;
    await expect(secondSubmission).rejects.toBeInstanceOf(AmbiguousTransactionError);
    expect(sendTransaction).toHaveBeenCalledTimes(1);

    finishSend({
      status: "ERROR",
      errorResult: {
        result: () => ({ switch: () => ({ name: "txFailed" }) }),
        toXDR: () => "raw",
      },
    });
    await expect(firstSubmission).rejects.toBeInstanceOf(TransactionFailedError);
  });

  it("keeps a previously resolved hash instead of resubmitting it", async () => {
    recordSubmittedTransaction("GTEST", "testnet", {
      txHash: "f".repeat(64),
      minTime: 0,
      maxTime: 1,
    });
    const records = getSubmittedTransactions("GTEST", "testnet");
    records[0].status = "confirmed";
    window.localStorage.setItem(
      "nester_submitted_transactions_v1:testnet:GTEST",
      JSON.stringify(records)
    );

    await expect(submitTransaction("signed")).rejects.toBeInstanceOf(
      TransactionAlreadyResolvedError
    );
    expect(sendTransaction).not.toHaveBeenCalled();
    expect(getSubmittedTransactions("GTEST", "testnet")[0].status).toBe("confirmed");
  });

  it("blocks another submission while the previous hash remains ambiguous", async () => {
    const pending = recordSubmittedTransaction("GTEST", "testnet", {
      txHash: "a".repeat(64),
      minTime: 0,
      maxTime: Math.floor(Date.now() / 1000) + 60,
    });
    getTransaction.mockResolvedValue({ status: "NOT_FOUND" });

    await expect(submitTransaction("signed")).rejects.toMatchObject({
      name: AmbiguousTransactionError.name,
      txHash: pending.txHash,
    });
    expect(sendTransaction).not.toHaveBeenCalled();
  });
});
