"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  ExternalLink,
  Loader2,
  ShieldCheck,
  X,
} from "lucide-react";

import { usePortfolio } from "@/components/portfolio-provider";
import { useWallet } from "@/components/wallet-provider";
import { cn } from "@/lib/utils";
import { useOfflineStatus } from "@/hooks/useOfflineStatus";
import { useDepositPreview } from "@/hooks/useDepositPreview";
import { useSlippage } from "@/hooks/useSlippage";
import { SlippageControl } from "@/components/slippage-control";
import { applySlippage } from "@/lib/slippage";
import { useMoneyPathStatus } from "@/hooks/useMoneyPathStatus";
import { pauseMessage } from "@/lib/money-path";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { FEE_SCHEDULE_TIERS, exitTiersToSummary } from "@/lib/fees";
import { fetchExitFeeTiers } from "@/lib/stellar/transaction";
import { useDepositPreflight } from "@/hooks/useDepositPreflight";
import { addUsdcTrustline, preflightMessage } from "@/lib/stellar/preflight";
import { TransactionAnnouncer } from "@/components/vault/transactionAnnouncer";
import type { Vault as VaultDefinition, MarketStrategy } from "@/lib/types/vault";
import { vaultsApi } from "@/lib/api/vaults";
import {
  executeVaultDeposit,
  assertWalletOnDappNetwork,
  resolveDepositMinSharesOut,
  UserRejectedError,
  TransactionFailedError,
  TransactionTimeoutError,
  truncateTxHash,
  type TransactionReceipt,
} from "@/lib/stellar/transaction";

// ── Types ─────────────────────────────────────────────────────────────────────

type ActionState =
  | "input"
  | "building"
  | "signing"
  | "submitting"
  | "pending"
  | "success"
  | "error";

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatCurrency(amount: number) {
  return amount.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function humanizeError(err: unknown): string {
  if (err instanceof UserRejectedError) {
    return "You cancelled the transaction in your wallet. No funds were moved.";
  }
  if (err instanceof TransactionFailedError) {
    return `Transaction failed on-chain: ${err.reason}`;
  }
  if (err instanceof TransactionTimeoutError) {
    return "Transaction timed out. Check Stellar Explorer for the current status.";
  }
  if (err instanceof Error) {
    return err.message;
  }
  return "An unexpected error occurred. Please try again.";
}

// ── ModalShell ────────────────────────────────────────────────────────────────

function ModalShell({
  open,
  onClose,
  title,
  subtitle,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  const titleId = 'deposit-modal-title';
  const subtitleId = 'deposit-modal-subtitle';
  const dialogRef = useRef<HTMLDivElement>(null);

  // Escape must cancel without submitting, and focus must return to the
  // trigger on close (nester#1128). Both live in the hook so the deposit and
  // withdraw shells cannot drift apart.
  useFocusTrap(dialogRef, open, { onEscape: onClose });

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[100] bg-black/45 px-4 py-8 backdrop-blur-sm"
        >
          <div className="flex min-h-full items-center justify-center">
            <motion.div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              aria-describedby={subtitleId}
              tabIndex={-1}
              initial={{ opacity: 0, y: 24, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.98 }}
              transition={{ duration: 0.2 }}
              className="w-full max-w-2xl overflow-hidden rounded-[28px] border border-white/10 bg-[#fafafa] shadow-2xl"
            >
              <div className="flex items-start justify-between border-b border-border px-6 py-5">
                <div>
                  <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted-foreground">
                    Vault Action
                  </p>
                  <h2 id={titleId} className="mt-2 font-heading text-2xl font-light text-foreground">
                    {title}
                  </h2>
                  <p id={subtitleId} className="mt-1 text-sm text-muted-foreground">
                    {subtitle}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close dialog"
                  className="rounded-full border border-border bg-white dark:bg-[#100F0F] p-2 text-muted-foreground transition-colors hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              {children}
            </motion.div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// ── Transaction steps ─────────────────────────────────────────────────────────

// executeVaultDeposit builds, signs and submits in one call without exposing
// intermediate stages, so "signing" and "submitting" are never assigned. Keep
// the steps mapped to states that actually occur; listing unreachable ones
// leaves the indicator permanently stuck on the first step.
const TX_STEPS: {
  label: string;
  /** States in which this step counts as already done. */
  activeStates: ActionState[];
  /** The single state in which this step is the one currently running. */
  currentState: ActionState;
}[] = [
  {
    label: "Build and sign",
    activeStates: ["building", "pending", "success"],
    currentState: "building",
  },
  {
    label: "Submit to network",
    activeStates: ["pending", "success"],
    currentState: "pending",
  },
  {
    label: "Confirmed on-chain",
    activeStates: ["success"],
    currentState: "success",
  },
];

// ── DepositModal ──────────────────────────────────────────────────────────────

interface DepositModalProps {
  open: boolean;
  onClose: () => void;
  vault: VaultDefinition | null;
}

function getVaultMeta(vault: VaultDefinition) {
  const lockMatch = vault.maturityTerms.match(/(\d+)/);
  return {
    apy: vault.currentApy / 100,
    apyLabel: vault.apyRange,
    lockDays: lockMatch ? Number(lockMatch[1]) : 0,
    managementFeePct: 0.5,
    performanceFeePct: 10,
    asset: (vault.supportedAssets[0] ?? "USDC") as "USDC" | "XLM",
  };
}

/**
 * DepositModal
 *
 * Full on-chain deposit flow:
 * 1. User enters amount → validation against wallet balance
 * 2. Soroban transaction built + simulated via RPC
 * 3. Freighter signing popup
 * 4. Transaction submitted and polled until confirmed
 * 5. Receipt shown with explorer link
 *
 * Error handling:
 * - Freighter rejection → friendly "you cancelled" message
 * - On-chain failure → reason shown with retry option
 * - Network timeout → retry option with explorer link suggestion
 * - Missing Freighter → install prompt
 */
export function DepositModal({ open, onClose, vault }: DepositModalProps) {
  const { address } = useWallet();
  const { getAvailableBalance, recordPendingDeposit, confirmPendingDeposit, failPendingDeposit, refreshBalances } = usePortfolio();
  const { isOffline } = useOfflineStatus();
  const { deposit: depositPause } = useMoneyPathStatus();

  const [amountInput, setAmountInput] = useState("");
  const [state, setState] = useState<ActionState>("input");
  const [errorMsg, setErrorMsg] = useState("");
  const [receipt, setReceipt] = useState<TransactionReceipt | null>(null);
  const [userAssetOverride, setUserAssetOverride] = useState<"USDC" | "XLM" | null>(null);
  const [selectedStrategy, setSelectedStrategy] = useState<MarketStrategy | null>(
    vault?.strategies?.[0] ?? null
  );
  const submittingRef = useRef(false);

  const supportedAssets = (vault?.supportedAssets ?? ["USDC"]) as ("USDC" | "XLM")[];
  const strategies = vault?.strategies ?? [];

  // Always derive the token from vault; only honour user's pick if vault supports it
  const vaultDefaultAsset = (vault?.supportedAssets?.[0] as "USDC" | "XLM") ?? "USDC";
  const selectedAsset =
    userAssetOverride && vault?.supportedAssets?.includes(userAssetOverride)
      ? userAssetOverride
      : vaultDefaultAsset;

  // Avoid setState in effect by keeping state in sync with a key,
  // but for simplicity we will handle the vault switch in the parent or track the previous vault id.
  const [prevVaultId, setPrevVaultId] = useState(vault?.id);
  
  if (vault?.id !== prevVaultId) {
      setPrevVaultId(vault?.id);
      setUserAssetOverride(null);
      setSelectedStrategy(vault?.strategies?.[0] ?? null);
  }


  const amount = Number(amountInput) || 0;
  const meta = vault ? getVaultMeta(vault) : null;
  const [exitTiers, setExitTiers] = useState<typeof FEE_SCHEDULE_TIERS | null>(null);
  useEffect(() => {
    if (!open || !address || !vault?.contractAddress) return;
    let cancelled = false;
    fetchExitFeeTiers({ walletAddress: address, contractId: vault.contractAddress }).then((tiers) => {
      if (!cancelled) setExitTiers(tiers ? exitTiersToSummary(tiers) : null);
    });
    return () => {
      cancelled = true;
    };
  }, [open, address, vault?.contractAddress]);
  const balance = getAvailableBalance(selectedAsset);

  const validationError = useMemo(() => {
    if (!amount) return null;
    if (amount <= 0) return "Amount must be greater than 0.";
    if (amount > balance)
      return `Insufficient balance. You have ${formatCurrency(balance)} ${selectedAsset} available.`;
    return null;
  }, [amount, balance, selectedAsset]);

  const { result: preflight, refresh: refreshPreflight, horizonUrl, networkPassphrase } =
    useDepositPreflight({ address, asset: selectedAsset, amount, enabled: open && !!vault });
  const [addingTrustline, setAddingTrustline] = useState(false);
  const [trustlineError, setTrustlineError] = useState("");
  const preflightBlocked = !!preflight && preflight.status !== "ready";
  const preflightCopy = preflight ? preflightMessage(preflight) : null;

  const handleAddTrustline = async () => {
    if (!address) return;
    setAddingTrustline(true);
    setTrustlineError("");
    try {
      await addUsdcTrustline({ horizonUrl, networkPassphrase, address });
      refreshPreflight();
    } catch (err) {
      setTrustlineError(humanizeError(err));
    } finally {
      setAddingTrustline(false);
    }
  };

  const canSubmit =
    !!vault && !!address && amount > 0 && !validationError && state === "input" && !isOffline && !preflightBlocked &&
    !depositPause.paused;

  const { bps: slippageBps, setBps: setSlippageBps } = useSlippage();
  const previewParams = useMemo(() => {
    if (!vault || !address || amount <= 0 || !/^C[A-Z0-9]{55}$/.test(vault.contractAddress ?? "")) {
      return null;
    }
    return {
      walletAddress: address,
      contractId: vault.contractAddress as string,
      amount: amountInput.trim(),
    };
  }, [vault, address, amount, amountInput]);
  const { preview: depositPreview } = useDepositPreview(
    previewParams,
    open && state === "input" && !validationError
  );
  const sharesExpected =
    depositPreview?.available && depositPreview.sharesExpected > BigInt(0)
      ? Number(depositPreview.sharesExpected) / 1e7
      : amount;
  const minSharesReceived =
    depositPreview?.available && depositPreview.sharesExpected > BigInt(0)
      ? Number(applySlippage(depositPreview.sharesExpected, slippageBps)) / 1e7
      : null;

  const effectiveApy = selectedStrategy ? selectedStrategy.apy / 100 : (meta ? meta.apy : 0);
  const estimatedYield = amount * effectiveApy;

  const reset = () => {
    setAmountInput("");
    setState("input");
    setErrorMsg("");
    setReceipt(null);
    onClose();
  };

  const handleDeposit = async () => {
    if (!vault || !address || !canSubmit || submittingRef.current) return;

    setErrorMsg("");

    // Validate before claiming the submit flag. Setting it first and then
    // returning here latches it for the lifetime of the modal, so every
    // later deposit attempt is silently dropped by the guard above.
    if (!vault.contractAddress || !/^C[A-Z0-9]{55}$/.test(vault.contractAddress)) {
      setErrorMsg("This vault is not yet deployed on testnet. Check back soon.");
      return;
    }

    submittingRef.current = true;

    // Record the pending row and enter the pending state BEFORE awaiting.
    // Setting them after the await batches them with setState("success") in a
    // single render, so the "waiting for confirmation" state never paints —
    // which is the whole point of this change.
    const pendingTxId = recordPendingDeposit({
      vault: {
        id: vault.id,
        name: vault.name,
        asset: selectedAsset,
        apy: meta?.apy || 0,
        lockDays: meta?.lockDays || 0,
        earlyWithdrawalPenaltyPct: 0.1,
      },
      amount,
      isOnChain: true,
    });

    try {
      setState("pending");
      const quoteParams = {
        walletAddress: address,
        contractId: vault.contractAddress,
        amount: amountInput.trim(),
      };
      // A wrong-network wallet is knowable locally; surface it before the
      // quote's RPC round trip, which would otherwise mask it on failure.
      await assertWalletOnDappNetwork();
      const { minSharesOut } = await resolveDepositMinSharesOut(
        quoteParams,
        slippageBps,
        depositPreview?.available
          ? { value: depositPreview.sharesExpected, fetchedAt: depositPreview.fetchedAt }
          : null
      );
      const txReceipt = await executeVaultDeposit({
        ...quoteParams,
        vaultId: vault.id,
        asset: selectedAsset,
        minSharesOut,
      });

      setReceipt(txReceipt);

      // Confirmation creates the position and deducts the balance. Until the
      // chain confirms, the user holds no shares and their balance is intact.
      confirmPendingDeposit(pendingTxId, txReceipt.txHash);

      // Register the signed transaction with the API so the position outlives
      // this browser. The local record above is a cache; the server derives
      // the authoritative position from rows like this one, and its poller
      // confirms the hash against Horizon before crediting anything.
      //
      // Deliberately not fatal: the deposit is already on-chain by this point,
      // so failing the UI here would tell the user their money did not move
      // when it did. The reconciler picks the transaction up from the chain
      // regardless; this call only makes it visible sooner.
      try {
        await vaultsApi.registerTransaction({
          vault_id: vault.id,
          type: "deposit",
          amount: String(amount),
          currency: selectedAsset,
          tx_hash: txReceipt.txHash,
        });
      } catch (registerErr) {
        console.error("deposit registered on-chain but not with the API", registerErr);
      }

      setState("success");
      refreshBalances();
    } catch (err) {
      // Without this the pending row is orphaned and persists to
      // localStorage as "Pending" forever.
      failPendingDeposit(pendingTxId);
      setErrorMsg(humanizeError(err));
      setState("error");
    } finally {
      submittingRef.current = false;
    }
  };

  return (
    <ModalShell
      open={open && !!vault}
      onClose={state === "signing" || state === "submitting" || state === "pending" ? () => {} : reset}
      title={`Deposit into ${vault?.name ?? "Vault"}`}
      subtitle={`Build and sign a Soroban transaction to deposit ${selectedAsset} into this vault.`}
    >
      <TransactionAnnouncer
        phase={state}
        errorMessage={errorMsg}
        amountLabel={amount > 0 ? `${formatCurrency(amount)} ${selectedAsset}` : undefined}
        action="Deposit"
      />
      {vault && (
        <>
        <div className="grid gap-0 lg:grid-cols-[1.05fr_0.95fr]">
          {/* ── Left: amount + preview ── */}
          <div className="border-b border-border p-6 lg:border-b-0 lg:border-r">
            <div className="rounded-3xl border border-border bg-white dark:bg-[#100F0F] p-5">
              <div className="flex items-start justify-between">
                <div>
                  <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">
                    {vault.name}
                  </p>
                  <p className="mt-2 font-heading text-3xl font-light text-emerald-600">
                    {meta?.apyLabel}
                  </p>
                </div>
                <div className="rounded-2xl bg-secondary px-3 py-2 text-right">
                  <p className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                    Balance
                  </p>
                  <p className="mt-1 text-sm font-medium text-foreground">
                    {formatCurrency(balance)} {selectedAsset}
                  </p>
                </div>
              </div>

              {/* Strategy selector */}
              {strategies.length > 0 && (
                <div className="mt-5">
                  <label className="mb-2 block text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
                    Strategy
                  </label>
                  <div className="space-y-1.5">
                    {strategies.map((strat) => (
                      <button
                        key={strat.id}
                        type="button"
                        onClick={() => setSelectedStrategy(strat)}
                        className={cn(
                          "w-full rounded-xl border px-4 py-3 text-left transition-all",
                          selectedStrategy?.id === strat.id
                            ? "border-foreground/20 bg-secondary/50 shadow-sm"
                            : "border-border hover:border-border/80 hover:bg-secondary/20"
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-medium text-foreground">{strat.name}</span>
                          <div className="flex items-center gap-2">
                            <span className={cn(
                              "rounded-full px-2 py-0.5 text-[10px] font-medium",
                              strat.risk === "low" ? "bg-emerald-50 text-emerald-600" :
                              strat.risk === "medium" ? "bg-amber-50 text-amber-600" :
                              "bg-red-50 text-red-500"
                            )}>
                              {strat.risk}
                            </span>
                            <span className="font-mono text-sm text-foreground">{strat.apy}%</span>
                          </div>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground leading-relaxed">{strat.description}</p>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Amount input */}
              <div className="mt-5">
                <label className="mb-2 block text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
                  Deposit Amount
                </label>
                <div
                  className={cn(
                    "flex items-center gap-3 rounded-2xl border bg-[#fafafa] px-4 py-4 transition-colors",
                    validationError ? "border-destructive/50" : "border-border",
                  )}
                >
                  <input
                    type="text"
                    inputMode="decimal"
                    value={amountInput}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (/^\d*\.?\d*$/.test(next)) {
                        setAmountInput(next);
                        if (state === "error") setState("input");
                      }
                    }}
                    placeholder="0.00"
                    disabled={state !== "input" && state !== "error"}
                    className="min-w-0 flex-1 bg-transparent font-heading text-3xl font-light outline-none placeholder:text-muted-foreground/40 disabled:opacity-50"
                  />
                  <div className="flex items-center gap-2">
                    {supportedAssets.length > 1 ? (
                      <div className="flex rounded-full border border-border bg-white dark:bg-[#100F0F] p-0.5 shadow-sm">
                        {supportedAssets.map((a) => (
                          <button
                            key={a}
                            type="button"
                            onClick={() => {
                              setUserAssetOverride(a);
                              setAmountInput("");
                              if (state === "error") setState("input");
                            }}
                            disabled={state !== "input" && state !== "error"}
                            className={cn(
                              "rounded-full px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-40",
                              selectedAsset === a
                                ? "bg-foreground text-background"
                                : "text-foreground/60 hover:text-foreground"
                            )}
                          >
                            {a}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <span className="rounded-full bg-white dark:bg-[#100F0F] px-3 py-2 text-sm font-medium text-foreground shadow-sm">
                        {selectedAsset}
                      </span>
                    )}
                    <button
                      onClick={() => setAmountInput(balance.toFixed(2))}
                      disabled={state !== "input" && state !== "error"}
                      className="rounded-full border border-border bg-white dark:bg-[#100F0F] px-3 py-2 text-xs font-medium text-foreground transition-colors hover:border-black/15 dark:hover:border-white/15 disabled:opacity-40"
                    >
                      Max
                    </button>
                  </div>
                </div>
                {validationError && (
                  <p className="mt-1.5 flex items-center gap-1.5 text-xs text-destructive">
                    <AlertCircle className="h-3 w-3" />
                    {validationError}
                  </p>
                )}
              </div>

              <SlippageControl
                bps={slippageBps}
                onChange={setSlippageBps}
                disabled={state !== "input" && state !== "error"}
              />

              {/* Preview */}
              <div className="mt-5 space-y-3 rounded-2xl border border-border bg-secondary/30 p-4">
                {[
                  ...(selectedStrategy ? [
                    { label: "Strategy", value: selectedStrategy.name },
                    { label: "Strategy APY", value: `${selectedStrategy.apy}%` },
                  ] : []),
                  {
                    label: "Estimated annual yield",
                    value: `${formatCurrency(estimatedYield)} ${selectedAsset}`,
                  },
                  {
                    label: "nVault shares to receive",
                    value: formatCurrency(sharesExpected),
                  },
                  {
                    label: "Minimum received",
                    value: minSharesReceived !== null ? `${formatCurrency(minSharesReceived)} nVault shares` : "—",
                  },
                  {
                    label: "Lock period",
                    value: selectedStrategy?.lockDays
                      ? `${selectedStrategy.lockDays} days`
                      : vault.maturityTerms,
                  },
                  ...(selectedStrategy?.penaltyPct ? [
                    { label: "Early exit penalty", value: `${selectedStrategy.penaltyPct}%` },
                  ] : []),
                ].map(({ label, value }) => (
                  <div
                    key={label}
                    className="flex items-center justify-between text-sm"
                  >
                    <span className="text-muted-foreground">{label}</span>
                    <span className="font-medium text-foreground">{value}</span>
                  </div>
                ))}
              </div>

              {/* Fee schedule summary before deposit */}
              <div
                data-testid="fee-schedule-summary"
                className="mt-4 rounded-2xl border border-border bg-secondary/20 p-4 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="font-medium uppercase tracking-[0.14em] text-muted-foreground">
                    Fee Schedule Summary
                  </p>
                  {!exitTiers && (
                    <span data-testid="fee-schedule-default-note" className="text-muted-foreground">
                      Default schedule
                    </span>
                  )}
                </div>
                <div className="mt-2.5 space-y-1.5 text-muted-foreground">
                  {(exitTiers ?? FEE_SCHEDULE_TIERS).map((tier) => (
                    <div key={tier.id} className="flex items-center justify-between">
                      <span>
                        {tier.label} ({tier.tenureRange})
                      </span>
                      <span className="font-medium text-foreground">{tier.exitFeeRate} exit fee</span>
                    </div>
                  ))}
                  {meta && (
                    <div className="flex items-center justify-between border-t border-border/60 pt-1.5">
                      <span>Performance / Management fee</span>
                      <span className="font-medium text-foreground">
                        {meta.performanceFeePct}% yield · {meta.managementFeePct}%/yr
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* ── Right: transaction flow (lg+ only) ── */}
          <div className="hidden lg:block p-6">
            <div className="rounded-3xl border border-border bg-white dark:bg-[#100F0F] p-5 h-full">
              <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">
                Transaction Flow
              </p>
              <div className="mt-4 space-y-3">
                {TX_STEPS.map(({ label, activeStates, currentState }) => {
                  const done = activeStates.includes(state);
                  // Match on the state, not the label. Comparing against
                  // label strings silently breaks the moment a label is
                  // reworded.
                  const active = state === currentState;
                  return (
                    <div
                      key={label}
                      className="flex items-center gap-3 rounded-2xl border border-border px-4 py-3"
                    >
                      <div
                        className={cn(
                          "flex h-8 w-8 items-center justify-center rounded-full border",
                          done && !active
                            ? "border-emerald-200 bg-emerald-50 text-emerald-600"
                            : active
                              ? "border-blue-200 bg-blue-50 text-blue-600"
                              : "border-border bg-secondary/40 text-muted-foreground",
                        )}
                      >
                        {active ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : done ? (
                          <CheckCircle2 className="h-4 w-4" />
                        ) : (
                          <Clock3 className="h-4 w-4" />
                        )}
                      </div>
                      <span className="text-sm text-foreground/80">{label}</span>
                    </div>
                  );
                })}
              </div>
              {state === "input" && (
                <div className="mt-5 rounded-2xl border border-border bg-secondary/20 p-4">
                  <div className="flex items-start gap-3">
                    <ShieldCheck className="mt-0.5 h-4 w-4 text-emerald-600" />
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      A Freighter popup will appear to confirm signing. No funds
                      leave your wallet until you approve the transaction.
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ── Bottom: status + actions (always visible) ── */}

        <div className="border-t border-border px-6 pb-6 pt-5">
          {state === "success" && receipt && (
            <div className="mb-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
              <div className="flex items-center gap-2 text-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
                <p className="text-sm font-medium">Deposit confirmed</p>
              </div>
              <p className="mt-2 text-sm text-emerald-800/80">
                {formatCurrency(amount)} {selectedAsset} deposited into the {vault?.name} vault.
              </p>
              <p className="mt-1 font-mono text-[11px] text-emerald-800/60">
                {truncateTxHash(receipt.txHash)}
              </p>
              <div className="mt-3">
                <Link
                  href={receipt.explorerUrl}
                  target="_blank"
                  className="inline-flex items-center gap-1.5 rounded-full bg-white dark:bg-[#100F0F] px-3 py-2 text-xs font-medium text-foreground shadow-sm hover:shadow"
                >
                  View on Stellar Explorer
                  <ExternalLink className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          )}

          {state === "error" && errorMsg && (
            <div className="mb-4 rounded-2xl border border-destructive/20 bg-destructive/10 p-4">
              <div className="flex items-start gap-2 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            </div>
          )}

          {state === "input" && preflightBlocked && preflightCopy && (
            <div
              role="alert"
              data-testid="preflight-banner"
              data-status={preflight?.status}
              className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4"
            >
              <div className="flex items-start gap-2 text-sm text-amber-700">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{preflightCopy}</span>
              </div>
              {preflight?.status === "no_trustline" && (
                <button
                  type="button"
                  onClick={handleAddTrustline}
                  disabled={addingTrustline}
                  className="mt-3 rounded-full bg-[#0a0a0a] px-4 py-2 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
                >
                  {addingTrustline ? "Adding trustline…" : "Add USDC trustline"}
                </button>
              )}
              {trustlineError && (
                <p className="mt-2 text-xs text-destructive">{trustlineError}</p>
              )}
            </div>
          )}

          {depositPause.paused && state === "input" && (
            <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
              <div className="flex items-start gap-2 text-sm text-amber-700">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{pauseMessage("deposit", depositPause.reason)}</span>
              </div>
            </div>
          )}

          {isOffline && state === "input" && (
            <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4">
              <div className="flex items-start gap-2 text-sm text-amber-700">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>You need an internet connection to complete this transaction.</span>
              </div>
            </div>
          )}

          <div className="flex gap-3">
            <button
              onClick={reset}
              disabled={state === "signing" || state === "submitting" || state === "pending"}
              className="flex-1 rounded-full border border-border bg-white dark:bg-[#100F0F] px-5 py-3 text-sm font-medium text-foreground transition-colors hover:border-black/15 dark:hover:border-white/15 disabled:opacity-40"
            >
              {state === "success" ? "Close" : "Cancel"}
            </button>

            {state !== "success" && (
              <button
                onClick={
                  state === "error"
                    ? () => { setState("input"); setErrorMsg(""); }
                    : handleDeposit
                }
                disabled={
                  state === "building" ||
                  state === "signing" ||
                  state === "submitting" ||
                  state === "pending" ||
                  (state === "input" && !canSubmit)
                }
                className="flex-1 rounded-full bg-[#0a0a0a] px-5 py-3 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {state === "building" && (
                  <span className="inline-flex items-center justify-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Building
                  </span>
                )}
                {state === "signing" && (
                  <span className="inline-flex items-center justify-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Awaiting Signature
                  </span>
                )}
                {state === "submitting" && (
                  <span className="inline-flex items-center justify-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Submitting
                  </span>
                )}
                {state === "pending" && (
                  <span className="inline-flex items-center justify-center gap-2">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Waiting for confirmation
                  </span>
                )}
                {state === "error" && "Try Again"}
                {state === "input" && "Confirm Deposit"}
              </button>
            )}
          </div>
        </div>
        </>
      )}
    </ModalShell>
  );
}
