import {
  Contract,
  rpc as SorobanRpc,
  Transaction,
  TransactionBuilder,
  BASE_FEE,
  nativeToScVal,
  scValToNative,
  Address,
  xdr,
} from "@stellar/stellar-sdk";

import { NETWORKS, DEFAULT_NETWORK } from "@/lib/networks";
import { describeDepositRejection } from "@/lib/stellar/contract-errors";
import { assertNetworkMatchesBuild } from "@/lib/stellar/network-guard";
import { readNetworkId, type NetworkId } from "@/lib/storageKeys";
import { assertValidContractId, getContractId } from "@/lib/contracts";
import { depositAmountToStroops } from "@/lib/decimal";
import { applySlippage, resolveFreshQuote, type TimedQuote } from "@/lib/slippage";
import {
  getSubmittedTransactions,
  hasAmbiguousTransaction,
  recordSubmittedTransaction,
  updateSubmittedTransactionStatus,
} from "@/lib/stellar/transaction-history";

// ── Config ────────────────────────────────────────────────────────────────────

/**
 * Resolve the active network. Exported so every module that builds or signs a
 * transaction agrees on it: a builder reading a different source than the
 * signer produces a transaction signed for the wrong passphrase.
 *
 * Routed through safeStorage (#1233) rather than raw localStorage: a
 * throwing storage accessor (private browsing, full quota) must fall back to
 * the safe explicit DEFAULT_NETWORK, never leave this undefined or crash the
 * caller — every deposit/withdraw transaction is built against this value.
 */
export const getCurrentNetwork = () => {
  const savedNetwork = readNetworkId();
  if (savedNetwork === "mainnet") return NETWORKS.mainnet;
  if (savedNetwork === "testnet") return NETWORKS.testnet;
  return DEFAULT_NETWORK;
};

/**
 * Validity window for built transactions. Hardware wallets, WalletConnect and
 * mobile signers routinely need well over 30s, so keep this generous.
 */
export const TX_TIMEOUT_SECONDS = 180;

/**
 * The network to build a transaction for. Throws NetworkNotAvailableError when the
 * selected network is not the one this build's contract ids belong to, so the
 * money path never signs for one network against contracts on another.
 */
export const getTransactionNetwork = () => {
  const network = getCurrentNetwork();
  assertNetworkMatchesBuild(network);
  return network;
};

// Contract addresses come from lib/contracts.ts, which validates them and
// never substitutes "" for a missing value (#1094). These resolve to null when
// unconfigured; a caller that must have one calls requireContractId instead.
export const VAULT_CONTRACT_ID = getContractId("vault");

export const VAULT_XLM_CONTRACT_ID = getContractId("vaultXlm");

export const USDC_CONTRACT_ID = getContractId("usdc");

// ── Types ─────────────────────────────────────────────────────────────────────

export interface DepositParams {
  /** Stellar public key of the depositing user. */
  walletAddress: string;
  /** Vault contract ID on Soroban. */
  contractId: string;
  /**
   * Amount as bigint stroops, or a decimal string in whole units (e.g. "0.3",
   * at most 7 decimals). Numbers are not accepted: float * 1e7 misrounds.
   */
  amount: bigint | string;
  /**
   * Minimum vault shares the user accepts (slippage guard), in the contract's
   * share units. Derived from preview_deposit minus the user's tolerance.
   */
  minSharesOut: bigint;
}

export type DepositQuoteParams = Omit<DepositParams, "minSharesOut">;

export interface WithdrawParams {
  walletAddress: string;
  contractId: string;
  /** Number of nVault shares to burn (as bigint stroops or number). */
  shares: bigint | number;
  /**
   * Minimum underlying assets to receive in stroops (slippage guard). Defaults to 0.
   * Pass a non-zero value to reject withdrawals where the exchange rate slips too far.
   */
  minAssetsOut?: bigint | number;
}

export interface BuiltTransaction {
  /** Base64-encoded unsigned transaction XDR ready for signing. */
  xdr: string;
  /** The assembled transaction object (used for submission after signing). */
  transaction: Transaction;
}

export interface NetworkFeeEstimate {
  /** Total fee in stroops (1 XLM = 10_000_000 stroops). */
  feeStroops: bigint;
  /** Human-readable XLM amount. */
  feeXlm: number;
  /** Whether estimation succeeded. */
  available: boolean;
  /** Error message when unavailable. */
  error?: string;
}

export interface TransactionReceipt {
  txHash: string;
  explorerUrl: string;
  ledger: number;
}

// ── Custom errors ─────────────────────────────────────────────────────────────

/**
 * Thrown when the user dismisses the Freighter signing popup.
 * Callers should show a friendly "You cancelled the transaction" message
 * rather than a generic error.
 */
export class UserRejectedError extends Error {
  constructor() {
    super("Transaction signing was cancelled by the user.");
    this.name = "UserRejectedError";
  }
}

/**
 * Thrown when the transaction is submitted but fails on-chain.
 * `reason` contains the Soroban result code string for display.
 */
export class TransactionFailedError extends Error {
  constructor(public readonly reason: string) {
    super(`Transaction failed on-chain: ${reason}`);
    this.name = "TransactionFailedError";
  }
}

/**
 * Thrown when the wallet's network does not match the app's configured network.
 */
export class NetworkMismatchError extends Error {
  constructor(walletNetwork: string, appNetwork: string) {
    super(`Wallet is on ${walletNetwork} but the app is on ${appNetwork}. Please switch your wallet network.`);
    this.name = "NetworkMismatchError";
  }
}

/**
 * Thrown when the wallet disconnects between building and signing a transaction.
 */
export class WalletDisconnectedError extends Error {
  constructor() {
    super("Wallet disconnected. Please reconnect your wallet and try again.");
    this.name = "WalletDisconnectedError";
  }
}

/**
 * Thrown when the submission times out waiting for ledger confirmation.
 */
export class TransactionTimeoutError extends Error {
  constructor() {
    super("Transaction timed out waiting for on-chain confirmation.");
    this.name = "TransactionTimeoutError";
  }
}

/**
 * Thrown when the wallet is on a different network than the dapp.
 */
export class WalletNetworkMismatchError extends Error {
  constructor(public readonly expectedNetworkName: string) {
    super(`Switch your wallet to ${expectedNetworkName}`);
    this.name = "WalletNetworkMismatchError";
  }
}

/**
 * Thrown when the transaction's time bounds elapsed before it could be
 * submitted (e.g. slow hardware/mobile signing, or a txTooLate rejection).
 */
export class TransactionExpiredError extends Error {
  constructor() {
    super("Signing took too long, try again");
    this.name = "TransactionExpiredError";
  }
}

export class AmbiguousTransactionError extends Error {
  constructor(
    public readonly txHash: string,
    public readonly explorerUrl: string
  ) {
    super(
      `A previous transaction is still awaiting confirmation. Check ${txHash} on the explorer before retrying.`
    );
    this.name = "AmbiguousTransactionError";
  }
}

export class TransactionAlreadyResolvedError extends Error {
  constructor(public readonly txHash: string, public readonly status: string) {
    super(`Transaction ${txHash} is already ${status}. Create a new transaction before retrying.`);
    this.name = "TransactionAlreadyResolvedError";
  }
}

// ── Soroban RPC client ────────────────────────────────────────────────────────

function getServer(rpcUrl: string): SorobanRpc.Server {
  const isProd = process.env.NODE_ENV === "production";

  if (isProd && !rpcUrl.startsWith("https://")) {
    throw new Error(
      `Production Soroban RPC URL must use HTTPS. Got: ${rpcUrl}. ` +
        `Set NEXT_PUBLIC_STELLAR_RPC_URL to a valid https:// endpoint.`
    );
  }

  return new SorobanRpc.Server(rpcUrl, { allowHttp: !isProd });
}

// ── Fee estimation ────────────────────────────────────────────────────────────

function stroopsToXlm(stroops: bigint): number {
  return Number(stroops) / 10_000_000;
}

/**
 * Estimate Stellar network fee for a deposit via simulateTransaction.
 */
export async function estimateDepositFee(
  params: DepositQuoteParams & { minSharesOut?: bigint }
): Promise<NetworkFeeEstimate> {
  try {
    const { transaction } = await buildDepositTransaction({
      minSharesOut: BigInt(0),
      ...params,
    });
    const total = BigInt(transaction.fee) || BigInt(BASE_FEE);
    return { feeStroops: total, feeXlm: stroopsToXlm(total), available: true };
  } catch (err) {
    return {
      feeStroops: BigInt(0),
      feeXlm: 0,
      available: false,
      error: err instanceof Error ? err.message : "Fee estimation unavailable",
    };
  }
}

/**
 * Preview expected vault shares for a deposit amount, via the vault
 * contract's read-only `preview_deposit` (Issue #1129) — simulated against
 * the live contract instead of assuming a 1:1 amount-to-shares ratio.
 */
export async function previewDeposit(params: DepositQuoteParams): Promise<{
  sharesExpected: bigint;
  available: boolean;
  error?: string;
}> {
  try {
    const { walletAddress, contractId, amount: rawAmount } = params;
    const network = getTransactionNetwork();
    const server = getServer(network.rpcUrl);
    const account = await server.getAccount(walletAddress);

    const amountStroops = depositAmountToStroops(rawAmount);

    const contract = new Contract(assertValidContractId(contractId, "vault contract"));
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: network.networkPassphrase,
    })
      .addOperation(
        contract.call("preview_deposit", nativeToScVal(amountStroops, { type: "i128" }))
      )
      .setTimeout(30)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(sim)) {
      throw new TransactionFailedError(
        (sim as SorobanRpc.Api.SimulateTransactionErrorResponse).error
      );
    }
    const result = (sim as SorobanRpc.Api.SimulateTransactionSuccessResponse).result;
    const sharesExpected: bigint = result ? BigInt(scValToNative(result.retval)) : BigInt(0);
    return { sharesExpected, available: true };
  } catch (err) {
    return {
      sharesExpected: BigInt(0),
      available: false,
      error: err instanceof Error ? err.message : "Deposit preview unavailable",
    };
  }
}

export interface WithdrawalFeePreviewParams {
  walletAddress: string;
  contractId: string;
  shares: number | bigint;
}

export interface WithdrawalFeePreviewResult {
  grossAssetValue: number;
  managementFeeDeducted: number;
  performanceFeeDeducted: number;
  earlyWithdrawalFeeDeducted: number;
  netAmountReceived: number;
  available: boolean;
  error?: string;
}

/**
 * Preview exact withdrawal fees and net amount received by simulating the
 * vault contract's `withdrawal_fee_preview(user, shares)`.
 */
export async function previewWithdrawalFee(
  params: WithdrawalFeePreviewParams
): Promise<WithdrawalFeePreviewResult> {
  try {
    const { walletAddress, contractId, shares: rawShares } = params;
    const network = getCurrentNetwork();
    const server = getServer(network.rpcUrl);
    const account = await server.getAccount(walletAddress);

    const sharesStroops =
      typeof rawShares === "bigint"
        ? rawShares
        : BigInt(Math.round(Number(rawShares) * 10_000_000));

    const contract = new Contract(assertValidContractId(contractId, "vault contract"));
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: network.networkPassphrase,
    })
      .addOperation(
        contract.call(
          "withdrawal_fee_preview",
          new Address(walletAddress).toScVal(),
          nativeToScVal(sharesStroops, { type: "i128" })
        )
      )
      .setTimeout(30)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(sim)) {
      throw new TransactionFailedError(
        (sim as SorobanRpc.Api.SimulateTransactionErrorResponse).error
      );
    }
    const result = (sim as SorobanRpc.Api.SimulateTransactionSuccessResponse).result;
    if (!result) {
      return {
        grossAssetValue: 0,
        managementFeeDeducted: 0,
        performanceFeeDeducted: 0,
        earlyWithdrawalFeeDeducted: 0,
        netAmountReceived: 0,
        available: false,
        error: "Withdrawal fee preview unavailable",
      };
    }

    const raw = scValToNative(result.retval) as Record<string, bigint | number>;
    const grossStroops = BigInt(raw.gross_asset_value ?? 0);
    if (sharesStroops > BigInt(0) && grossStroops === BigInt(0)) {
      return {
        grossAssetValue: 0,
        managementFeeDeducted: 0,
        performanceFeeDeducted: 0,
        earlyWithdrawalFeeDeducted: 0,
        netAmountReceived: 0,
        available: false,
        error: "Withdrawal fee preview unavailable",
      };
    }

    return {
      grossAssetValue: stroopsToXlm(grossStroops),
      managementFeeDeducted: stroopsToXlm(BigInt(raw.management_fee_deducted ?? 0)),
      performanceFeeDeducted: stroopsToXlm(BigInt(raw.performance_fee_deducted ?? 0)),
      earlyWithdrawalFeeDeducted: stroopsToXlm(BigInt(raw.early_withdrawal_fee_deducted ?? 0)),
      netAmountReceived: stroopsToXlm(BigInt(raw.net_amount_received ?? 0)),
      available: true,
    };
  } catch (err) {
    return {
      grossAssetValue: 0,
      managementFeeDeducted: 0,
      performanceFeeDeducted: 0,
      earlyWithdrawalFeeDeducted: 0,
      netAmountReceived: 0,
      available: false,
      error: err instanceof Error ? err.message : "Withdrawal fee preview unavailable",
    };
  }
}

export interface FeeSchedulePreviewParams {
  walletAddress: string;
  contractId: string;
}

export interface FeeSchedulePreviewResult {
  tenureSecs: number;
  currentExitFeeBps: number;
  currentPerformanceFeeBps: number;
  nextBoundarySecs: number | null;
  nextBoundaryExitFeeBps: number;
  nextBoundaryPerfFeeBps: number;
  available: boolean;
  error?: string;
}

/**
 * Read the vault's configured exit-fee tiers (`get_fee_tiers(Exit)`).
 * Returns null when they cannot be read, so callers fall back to defaults.
 */
export async function fetchExitFeeTiers(params: {
  walletAddress: string;
  contractId: string;
}): Promise<{ thresholdSecs: number; rateBps: number }[] | null> {
  try {
    const network = getCurrentNetwork();
    const server = getServer(network.rpcUrl);
    const account = await server.getAccount(params.walletAddress);
    const contract = new Contract(assertValidContractId(params.contractId, "vault contract"));
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: network.networkPassphrase,
    })
      .addOperation(contract.call("get_fee_tiers", xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Exit")])))
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(sim)) return null;
    const result = (sim as SorobanRpc.Api.SimulateTransactionSuccessResponse).result;
    if (!result) return null;
    const raw = scValToNative(result.retval) as { threshold: bigint | number; rate_bps: number }[];
    if (!Array.isArray(raw) || raw.length === 0) return null;
    return raw.map((tier) => ({ thresholdSecs: Number(tier.threshold), rateBps: Number(tier.rate_bps) }));
  } catch {
    return null;
  }
}

/**
 * Preview a user's current fee tier and next lower tier boundary by simulating
 * the vault contract's `fee_schedule_preview(user)`.
 */
export async function previewFeeSchedule(
  params: FeeSchedulePreviewParams
): Promise<FeeSchedulePreviewResult> {
  try {
    const { walletAddress, contractId } = params;
    const network = getCurrentNetwork();
    const server = getServer(network.rpcUrl);
    const account = await server.getAccount(walletAddress);

    const contract = new Contract(assertValidContractId(contractId, "vault contract"));
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: network.networkPassphrase,
    })
      .addOperation(
        contract.call("fee_schedule_preview", new Address(walletAddress).toScVal())
      )
      .setTimeout(30)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(sim)) {
      throw new TransactionFailedError(
        (sim as SorobanRpc.Api.SimulateTransactionErrorResponse).error
      );
    }
    const result = (sim as SorobanRpc.Api.SimulateTransactionSuccessResponse).result;
    if (!result) {
      return {
        tenureSecs: 0,
        currentExitFeeBps: 0,
        currentPerformanceFeeBps: 0,
        nextBoundarySecs: null,
        nextBoundaryExitFeeBps: 0,
        nextBoundaryPerfFeeBps: 0,
        available: false,
        error: "Fee schedule preview unavailable",
      };
    }

    const raw = scValToNative(result.retval) as Record<string, bigint | number | null | undefined>;
    const nextBoundary =
      raw.next_boundary_secs !== null && raw.next_boundary_secs !== undefined
        ? Number(raw.next_boundary_secs)
        : null;

    return {
      tenureSecs: Number(raw.tenure_secs ?? 0),
      currentExitFeeBps: Number(raw.current_exit_fee_bps ?? 0),
      currentPerformanceFeeBps: Number(raw.current_performance_fee_bps ?? 0),
      nextBoundarySecs: nextBoundary,
      nextBoundaryExitFeeBps: Number(raw.next_boundary_exit_fee_bps ?? 0),
      nextBoundaryPerfFeeBps: Number(raw.next_boundary_perf_fee_bps ?? 0),
      available: true,
    };
  } catch (err) {
    return {
      tenureSecs: 0,
      currentExitFeeBps: 0,
      currentPerformanceFeeBps: 0,
      nextBoundarySecs: null,
      nextBoundaryExitFeeBps: 0,
      nextBoundaryPerfFeeBps: 0,
      available: false,
      error: err instanceof Error ? err.message : "Fee schedule preview unavailable",
    };
  }
}

/**
 * Estimate Stellar network fee for a withdrawal via simulateTransaction.
 */
export async function estimateWithdrawFee(
  params: WithdrawParams
): Promise<NetworkFeeEstimate> {
  try {
    const { transaction } = await buildWithdrawTransaction(params);
    const total = BigInt(transaction.fee) || BigInt(BASE_FEE);
    return { feeStroops: total, feeXlm: stroopsToXlm(total), available: true };
  } catch (err) {
    return {
      feeStroops: BigInt(0),
      feeXlm: 0,
      available: false,
      error: err instanceof Error ? err.message : "Fee estimation unavailable",
    };
  }
}

// ── Transaction builders ──────────────────────────────────────────────────────

/**
 * Build a Soroban `deposit` contract invocation transaction.
 *
 * The vault contract's `deposit(user, amount, min_shares_out)` function is
 * called. Amount is bigint stroops or a decimal string, parsed without
 * floating point.
 */
export async function buildDepositTransaction(
  params: DepositParams
): Promise<BuiltTransaction> {
  const { walletAddress, contractId, amount: rawAmount, minSharesOut } = params;
  const network = getTransactionNetwork();

  const server = getServer(network.rpcUrl);
  const account = await server.getAccount(walletAddress);

  const amountStroops = depositAmountToStroops(rawAmount);

  const contract = new Contract(assertValidContractId(contractId, "vault contract"));

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(
      contract.call(
        "deposit",
        new Address(walletAddress).toScVal(),
        nativeToScVal(amountStroops, { type: "i128" }),
        nativeToScVal(minSharesOut, { type: "i128" })
      )
    )
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build();

  // Simulate to populate the transaction's footprint (Soroban requirement)
  const sim = await server.simulateTransaction(tx);

  if (SorobanRpc.Api.isSimulationError(sim)) {
    const rawReason = (sim as SorobanRpc.Api.SimulateTransactionErrorResponse).error;
    throw new TransactionFailedError(describeDepositRejection(rawReason) ?? rawReason);
  }

  const assembled = SorobanRpc.assembleTransaction(tx, sim).build();

  return { xdr: assembled.toXDR(), transaction: assembled };
}

/**
 * Build a Soroban `withdraw` contract invocation transaction.
 *
 * The vault contract's `withdraw(from, shares)` function is called.
 * Amounts can be provided as bigint stroops (recommended) or as human-readable numbers.
 */
export async function buildWithdrawTransaction(
  params: WithdrawParams
): Promise<BuiltTransaction> {
  const { walletAddress, contractId, shares: rawShares, minAssetsOut: rawMinAssets = 0 } = params;
  const network = getTransactionNetwork();

  const server = getServer(network.rpcUrl);
  const account = await server.getAccount(walletAddress);

  // Convert amounts to stroops if they're numbers
  const sharesStroops = typeof rawShares === "bigint"
    ? rawShares
    : BigInt(Math.round(Number(rawShares) * 10_000_000));

  const minAssetsStroops = typeof rawMinAssets === "bigint"
    ? rawMinAssets
    : BigInt(Math.round(Number(rawMinAssets) * 10_000_000));

  const contract = new Contract(assertValidContractId(contractId, "vault contract"));

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(
      contract.call(
        "withdraw",
        new Address(walletAddress).toScVal(),
        nativeToScVal(sharesStroops, { type: "i128" }),
        nativeToScVal(minAssetsStroops, { type: "i128" })
      )
    )
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build();

  const sim = await server.simulateTransaction(tx);

  if (SorobanRpc.Api.isSimulationError(sim)) {
    throw new TransactionFailedError(
      (sim as SorobanRpc.Api.SimulateTransactionErrorResponse).error
    );
  }

  const assembled = SorobanRpc.assembleTransaction(tx, sim).build();

  return { xdr: assembled.toXDR(), transaction: assembled };
}

// ── Wallet signing ────────────────────────────────────────────────────────────

/**
 * Compare the connected wallet's network with the dapp's selected network.
 * Wallets that cannot report their network are not blocked.
 *
 * @throws {WalletNetworkMismatchError} on a definite passphrase mismatch.
 */
export async function assertWalletOnDappNetwork(): Promise<void> {
  const { StellarWalletsKit } = await import("@creit.tech/stellar-wallets-kit");

  const walletModule = StellarWalletsKit.selectedModule;
  if (!walletModule || typeof walletModule.getNetwork !== "function") return;

  let walletPassphrase: string | undefined;
  try {
    walletPassphrase = (await walletModule.getNetwork())?.networkPassphrase;
  } catch {
    return;
  }

  const network = getCurrentNetwork();
  if (walletPassphrase && walletPassphrase !== network.networkPassphrase) {
    throw new WalletNetworkMismatchError(network.name);
  }
}

/**
 * Sign a freshly built transaction. If the signer takes so long that the
 * transaction's time bounds have passed, rebuild (and re-simulate) once and ask
 * for a new signature.
 *
 * @throws {TransactionExpiredError} if the rebuilt transaction also expires.
 */
export async function signWithExpiryRebuild(
  build: () => Promise<{ xdr: string; transaction: { timeBounds?: { maxTime: string } } }>,
  sign: (xdr: string) => Promise<string>
): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const built = await build();
    const signed = await sign(built.xdr);
    const maxTime = Number(built.transaction.timeBounds?.maxTime ?? 0);
    if (!maxTime || Math.floor(Date.now() / 1000) < maxTime) return signed;
  }
  throw new TransactionExpiredError();
}

function isTxTooLate(errorResult: unknown): boolean {
  try {
    const code = (
      errorResult as { result: () => { switch: () => { name: string } } }
    )
      .result()
      .switch().name;
    return code === "txTooLate";
  } catch {
    return false;
  }
}

/**
 * Request the user to sign a transaction via stellar-wallets-kit.
 * Returns the signed XDR string.
 *
 * @throws {UserRejectedError} if the user dismisses the wallet popup.
 */
export async function signTransaction(txXdr: string): Promise<string> {
  await assertWalletOnDappNetwork();

  const { StellarWalletsKit } = await import("@creit.tech/stellar-wallets-kit");

  const walletModule = StellarWalletsKit.selectedModule;
  if (!walletModule) {
    throw new WalletDisconnectedError();
  }

  const network = getTransactionNetwork();

  // Confirm the wallet is still connected (#1099). A locked, closed, or
  // switched-account wallet surfaces as getAddress() throwing, so a failure
  // here IS the disconnect case and must not be swallowed.
  try {
    const { address: currentAddress } = await walletModule.getAddress();
    if (!currentAddress) {
      throw new WalletDisconnectedError();
    }
  } catch (err) {
    if (err instanceof WalletDisconnectedError) throw err;
    throw new WalletDisconnectedError();
  }

  // Network mismatch check (#1095). Compare the wallet's actual network
  // against the one the transaction was built for. Signing a testnet
  // transaction while the wallet is on mainnet (or the reverse) means the
  // user approves something other than what they were shown.
  //
  // getNetwork() is not implemented by every wallet module; when it is
  // absent we cannot verify and deliberately proceed rather than blocking
  // signing on wallets that simply do not expose it.
  const getNetwork = (
    walletModule as unknown as {
      getNetwork?: () => Promise<{ networkPassphrase?: string; network?: string }>;
    }
  ).getNetwork;

  if (typeof getNetwork === "function") {
    let walletPassphrase: string | undefined;
    try {
      const net = await getNetwork.call(walletModule);
      walletPassphrase = net?.networkPassphrase;
    } catch {
      // Treat an unreadable network as unverifiable rather than mismatched.
      walletPassphrase = undefined;
    }

    if (walletPassphrase && walletPassphrase !== network.networkPassphrase) {
      throw new NetworkMismatchError(walletPassphrase, network.networkPassphrase);
    }
  }

  let result: { signedTxXdr: string };
  try {
    result = await walletModule.signTransaction(txXdr, {
      networkPassphrase: network.networkPassphrase,
    });
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
    if (
      msg.includes("user declined") ||
      msg.includes("user rejected") ||
      msg.includes("cancelled") ||
      msg.includes("canceled")
    ) {
      throw new UserRejectedError();
    }
    throw err;
  }

  return result.signedTxXdr;
}

// ── Submission + polling ──────────────────────────────────────────────────────

const POLL_INTERVAL_MS = 2_000;
const MAX_POLL_ATTEMPTS = 15; // 30 seconds total
const submissionLocks = new Map<string, Promise<void>>();

async function withSubmissionAdmissionLock<T>(
  walletAddress: string,
  networkId: NetworkId,
  callback: () => Promise<T>
): Promise<T> {
  const lockName = `nester-transaction-admission:${networkId}:${walletAddress}`;
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(lockName, callback);
  }

  const previous = submissionLocks.get(lockName) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  submissionLocks.set(lockName, current);
  await previous;
  try {
    return await callback();
  } finally {
    release();
    if (submissionLocks.get(lockName) === current) submissionLocks.delete(lockName);
  }
}

/**
 * Submit a signed transaction to the Soroban RPC and poll until it is
 * confirmed or fails.
 *
 * @throws {TransactionFailedError}  if the transaction fails on-chain.
 * @throws {TransactionTimeoutError} if confirmation is not received in time.
 */
export async function submitTransaction(
  signedXdr: string
): Promise<TransactionReceipt> {
  const network = getTransactionNetwork();
  const server = getServer(network.rpcUrl);

  // Re-parse from signed XDR so we have a Transaction object to submit
  const tx = new Transaction(signedXdr, network.networkPassphrase);
  const txHash = tx.hash().toString("hex");
  const walletAddress = tx.source;
  const existing = await withSubmissionAdmissionLock(walletAddress, network.id, async () => {
    const unresolved = await refreshPendingSubmissions(walletAddress, network.id, server);
    if (hasAmbiguousTransaction(unresolved)) {
      const pending = unresolved.find((record) => record.status === "pending");
      if (pending) {
        throw new AmbiguousTransactionError(
          pending.txHash,
          `${network.explorerUrl}/tx/${pending.txHash}`
        );
      }
    }

    const alreadyRecorded = getSubmittedTransactions(walletAddress, network.id).find(
      (record) => record.txHash === txHash
    );
    if (alreadyRecorded) return alreadyRecorded;

    const latestLedger = await server.getLatestLedger();
    const submissionLedger = parseRpcInteger(latestLedger.sequence);
    if (submissionLedger === null || submissionLedger === 0) {
      throw new Error("Unable to establish a safe pre-submission RPC ledger boundary.");
    }

    recordSubmittedTransaction(walletAddress, network.id, {
      txHash,
      minTime: tx.timeBounds ? Number(tx.timeBounds.minTime) : null,
      maxTime: tx.timeBounds ? Number(tx.timeBounds.maxTime) : null,
      submissionLedger,
    });
    return null;
  });
  if (existing) throw new TransactionAlreadyResolvedError(txHash, existing.status);

  const sendResult = await server.sendTransaction(tx);

  if (sendResult.status === "ERROR") {
    if (isTxTooLate(sendResult.errorResult)) {
      updateSubmittedTransactionStatus(walletAddress, network.id, txHash, "archived");
      throw new TransactionExpiredError();
    }
    updateSubmittedTransactionStatus(walletAddress, network.id, txHash, "failed");
    throw new TransactionFailedError(
      sendResult.errorResult?.toXDR("base64") ?? "unknown error"
    );
  }

  // Poll for confirmation
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
    await sleep(POLL_INTERVAL_MS);

    const getResult = await server.getTransaction(txHash);

    if (getResult.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
      updateSubmittedTransactionStatus(walletAddress, network.id, txHash, "confirmed");
      return {
        txHash,
        explorerUrl: `${network.explorerUrl}/tx/${txHash}`,
        ledger: getResult.ledger,
      };
    }

    if (getResult.status === SorobanRpc.Api.GetTransactionStatus.FAILED) {
      updateSubmittedTransactionStatus(walletAddress, network.id, txHash, "failed");
      throw new TransactionFailedError(
        getResult.resultMetaXdr?.toXDR("base64") ?? "on-chain execution failed"
      );
    }

    // NOT_FOUND means still pending — keep polling
  }

  throw new TransactionTimeoutError();
}

export async function refreshSubmittedTransactions(
  walletAddress: string,
  networkId: NetworkId = getCurrentNetwork().id
) {
  const network = networkId === "mainnet" ? NETWORKS.mainnet : NETWORKS.testnet;
  const server = getServer(network.rpcUrl);
  return refreshPendingSubmissions(walletAddress, networkId, server);
}

function parseRpcInteger(value: unknown): number | null {
  if (typeof value === "string" && !/^\d+$/.test(value)) return null;
  const parsed = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

async function refreshPendingSubmissions(
  walletAddress: string,
  networkId: NetworkId,
  server: SorobanRpc.Server
) {
  const records = getSubmittedTransactions(walletAddress, networkId);
  for (const record of records) {
    if (record.status !== "pending") continue;
    const result = await server.getTransaction(record.txHash);
    if (result.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
      updateSubmittedTransactionStatus(walletAddress, networkId, record.txHash, "confirmed");
    } else if (result.status === SorobanRpc.Api.GetTransactionStatus.FAILED) {
      updateSubmittedTransactionStatus(walletAddress, networkId, record.txHash, "failed");
    } else if (result.status === SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
      const latestLedgerCloseTime = parseRpcInteger(result.latestLedgerCloseTime);
      const oldestLedgerCloseTime = parseRpcInteger(result.oldestLedgerCloseTime);
      const oldestLedger = parseRpcInteger(result.oldestLedger);
      const hasSubmissionLedgerCoverage =
        record.submissionLedger !== null &&
        record.submissionLedger !== undefined &&
        oldestLedger !== null &&
        oldestLedger <= record.submissionLedger;
      const hasBoundedTimeCoverage =
        record.minTime !== null &&
        record.minTime > 0 &&
        oldestLedgerCloseTime !== null &&
        oldestLedgerCloseTime <= record.minTime;
      if (
        record.maxTime !== null &&
        record.maxTime !== 0 &&
        latestLedgerCloseTime !== null &&
        latestLedgerCloseTime > record.maxTime &&
        (hasSubmissionLedgerCoverage || hasBoundedTimeCoverage)
      ) {
        updateSubmittedTransactionStatus(
          walletAddress,
          networkId,
          record.txHash,
          "archived",
          latestLedgerCloseTime * 1000
        );
      }
    }
  }
  return getSubmittedTransactions(walletAddress, networkId);
}

// ── High-level vault flows ───────────────────────────────────────────────────

/**
 * Minimum shares to accept for a deposit: preview_deposit minus the user's
 * slippage tolerance. Re-quotes when the cached preview is older than
 * QUOTE_MAX_AGE_MS so a stale quote is never signed. Throws when no live quote
 * can be obtained rather than falling back to an unbounded deposit.
 */
export async function resolveDepositMinSharesOut(
  params: DepositQuoteParams,
  slippageBps: number,
  cached?: TimedQuote<bigint> | null
): Promise<{ minSharesOut: bigint; quote: TimedQuote<bigint> }> {
  const quote = await resolveFreshQuote(cached, async () => {
    const preview = await previewDeposit(params);
    if (!preview.available) {
      throw new Error("Unable to fetch a current deposit quote. Please try again.");
    }
    return preview.sharesExpected;
  });
  return { minSharesOut: applySlippage(quote.value, slippageBps), quote };
}

function isRealContractId(id: string): boolean {
  return /^C[A-Z0-9]{55}$/.test(id);
}

export async function executeVaultDeposit(params: {
  walletAddress: string;
  vaultId: string;
  contractId: string;
  asset: "USDC" | "XLM";
  amount: bigint | string;
  minSharesOut: bigint;
}): Promise<TransactionReceipt> {
  const { walletAddress, contractId, amount, minSharesOut } = params;

  if (!isRealContractId(contractId)) {
    throw new Error("Vault is not yet live. Deposits are currently disabled.");
  }

  await assertWalletOnDappNetwork();
  const signedXdr = await signWithExpiryRebuild(
    () => buildDepositTransaction({ walletAddress, contractId, amount, minSharesOut }),
    signTransaction
  );
  return submitTransaction(signedXdr);
}

export async function executeVaultWithdraw(params: {
  walletAddress: string;
  vaultId: string;
  contractId: string;
  asset: "USDC" | "XLM";
  shares: number;
  minAssetsOut?: bigint | number;
}): Promise<TransactionReceipt> {
  const { walletAddress, contractId, shares, minAssetsOut } = params;

  if (!isRealContractId(contractId)) {
    throw new Error("Vault is not yet live. Withdrawals are currently disabled.");
  }

  await assertWalletOnDappNetwork();
  const signedXdr = await signWithExpiryRebuild(
    () => buildWithdrawTransaction({ walletAddress, contractId, shares, minAssetsOut }),
    signTransaction
  );
  return submitTransaction(signedXdr);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Format a Stellar transaction hash for display (first 8 + last 8 chars).
 */
export function truncateTxHash(hash: string): string {
  if (hash.length <= 18) return hash;
  return `${hash.slice(0, 8)}…${hash.slice(-8)}`;
}