"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  ExternalLink,
  Loader2,
  Sparkles,
  X,
} from "lucide-react";

import {
  usePortfolio,
  type PortfolioPosition,
} from "@/components/portfolio-provider";
import { useWallet } from "@/components/wallet-provider";
import { vaultsApi } from "@/lib/api/vaults";
import { cn } from "@/lib/utils";
import { useOfflineStatus } from "@/hooks/useOfflineStatus";
import { useSlippage } from "@/hooks/useSlippage";
import { useQuoteTimestamp } from "@/hooks/useQuoteTimestamp";
import { SlippageControl } from "@/components/slippage-control";
import { applySlippageToAmount, minReceivedUnits, resolveFreshQuote } from "@/lib/slippage";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useWithdrawalFeePreview } from "@/hooks/useWithdrawalFeePreview";
import {
  formatBps,
  formatTierDate,
  getNextLowerTierDate,
  resolveCurrentTierLabel,
  SECONDS_PER_DAY,
} from "@/lib/fees";
import { TransactionAnnouncer } from "@/components/vault/transactionAnnouncer";
import {
  executeVaultWithdraw,
  previewWithdrawalFee,
  UserRejectedError,
  TransactionFailedError,
  TransactionTimeoutError,
  truncateTxHash,
  type TransactionReceipt,
} from "@/lib/stellar/transaction";
import type { Vault as VaultDefinition } from "@/lib/types/vault";
import { getVaultContractById as getVaultById } from "@/lib/vault-contracts";

// ── Types ─────────────────────────────────────────────────────────────────────

type ActionState = "input" | "building" | "signing" | "submitting" | "pending" | "success" | "error";

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatCurrency(n: number) {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function humanizeError(err: unknown): string {
  if (err instanceof UserRejectedError) {
    return "You cancelled the transaction in your wallet. No funds were moved.";
  }
  if (err instanceof TransactionFailedError) {
    return `Transaction failed on-chain: ${err.reason}`;
  }
  if (err instanceof TransactionTimeoutError) {
    return "Transaction timed out. Check Stellar Explorer for the current status, then retry if needed.";
  }
  if (err instanceof Error) return err.message;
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
  const titleId = 'withdraw-modal-title';
  const subtitleId = 'withdraw-modal-subtitle';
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
                  <p id={subtitleId} className="mt-1 text-sm text-muted-foreground">{subtitle}</p>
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

const TX_STEPS: { label: string; activeStates: ActionState[] }[] = [
  { label: "Build contract call", activeStates: ["building", "signing", "submitting", "pending", "success"] },
  { label: "Sign with wallet",    activeStates: ["signing", "submitting", "pending", "success"] },
  { label: "Submit and confirm",  activeStates: ["submitting", "pending", "success"] },
];

// ── WithdrawModal ─────────────────────────────────────────────────────────────

interface WithdrawModalProps {
  open: boolean;
  onClose: () => void;
  position: PortfolioPosition | null;
}

/**
 * WithdrawModal
 *
 * Full on-chain withdrawal flow:
 * 1. User enters withdrawal amount → preview of shares burned, penalty, net amount
 * 2. Warning shown if vault is still in lock period
 * 3. Soroban transaction built + simulated
 * 4. Freighter signing popup
 * 5. Submit + poll for confirmation
 * 6. Receipt with explorer link
 */
export function WithdrawModal({ open, onClose, position }: WithdrawModalProps) {
  const { address } = useWallet();
  const { getWithdrawalQuote, recordWithdrawal, refreshBalances } = usePortfolio();
  const { isOffline } = useOfflineStatus();

  const [amountInput, setAmountInput] = useState("");
  const [state, setState] = useState<ActionState>("input");
  const [errorMsg, setErrorMsg] = useState("");
  const [receipt, setReceipt] = useState<(TransactionReceipt & { penaltyAmount: number; netAmount: number }) | null>(null);
  const submittingRef = useRef(false);

  const amount = Number(amountInput) || 0;

  const quote = useMemo(
    () => (position ? getWithdrawalQuote(position.id, amount) : null),
    [amount, getWithdrawalQuote, position]
  );
  const quotedAt = useQuoteTimestamp(quote);
  const { bps: slippageBps, setBps: setSlippageBps } = useSlippage();

  const vaultDef = useMemo(
    () => (position ? getVaultById(position.vaultId) : null),
    [position]
  );

  const feePreviewParams = useMemo(() => {
    if (!address || !vaultDef?.contractAddress || !quote || quote.sharesBurned <= 0) {
      return null;
    }
    return {
      walletAddress: address,
      contractId: vaultDef.contractAddress,
      shares: quote.sharesBurned,
    };
  }, [address, vaultDef?.contractAddress, quote]);

  const {
    feePreview,
    previewedShares,
    schedulePreview,
    loading: feePreviewLoading,
  } = useWithdrawalFeePreview(
    feePreviewParams,
    open && !!position && amount > 0 && state === "input"
  );

  const hasMatchingFeePreview =
    !!feePreview?.available && previewedShares === quote?.sharesBurned;

  const grossAmount = hasMatchingFeePreview
    ? feePreview.grossAssetValue
    : (quote?.grossAmount ?? 0);
  const exitFeeAmount = hasMatchingFeePreview
    ? feePreview.earlyWithdrawalFeeDeducted
    : (quote ? quote.grossAmount - quote.netAmount : 0);
  const performanceFeeAmount = hasMatchingFeePreview
    ? feePreview.performanceFeeDeducted
    : 0;
  const netAmount = hasMatchingFeePreview
    ? feePreview.netAmountReceived
    : (quote?.netAmount ?? 0);

  const currentTierDisplay = useMemo(() => {
    if (schedulePreview?.available) {
      const label = resolveCurrentTierLabel(
        schedulePreview.tenureSecs,
        schedulePreview.currentExitFeeBps,
        schedulePreview.nextBoundarySecs
      );
      return `${label} (${formatBps(schedulePreview.currentExitFeeBps)})`;
    }
    if (!position) return "—";
    if (position.isMatured) return "No exit fee (Matured) (0.00%)";
    return `Early exit (${position.earlyWithdrawalPenaltyPct.toFixed(2)}%)`;
  }, [schedulePreview, position]);

  const nextLowerTierDisplay = useMemo(() => {
    if (schedulePreview?.available) {
      const nextDate = getNextLowerTierDate(
        schedulePreview.tenureSecs,
        schedulePreview.nextBoundarySecs
      );
      if (!nextDate) return "Lowest tier reached";
      return `${formatBps(schedulePreview.nextBoundaryExitFeeBps)} on ${formatTierDate(nextDate)}`;
    }
    if (!position || position.isMatured || position.daysRemaining <= 0) {
      return "Lowest tier reached";
    }
    const maturityDate = new Date(Date.now() + position.daysRemaining * SECONDS_PER_DAY * 1000);
    return `0.00% on ${formatTierDate(maturityDate)}`;
  }, [schedulePreview, position]);

  const validationError = useMemo(() => {
    if (!amount) return null;
    if (!position) return null;
    if (amount <= 0) return "Amount must be greater than 0.";
    if (amount > position.currentValue)
      return `Maximum withdrawal is ${formatCurrency(position.currentValue)} ${position.asset ?? "USDC"}.`;
    return null;
  }, [amount, position]);

  const canSubmit =
    !!position &&
    !!address &&
    amount > 0 &&
    !validationError &&
    !!quote &&
    state === "input" &&
    !isOffline;

  const reset = () => {
    setAmountInput("");
    setState("input");
    setErrorMsg("");
    setReceipt(null);
    onClose();
  };

  const handleWithdraw = async () => {
    if (!position || !address || !quote || submittingRef.current) return;
    submittingRef.current = true;

    setErrorMsg("");

    try {
      const vaultDef = getVaultById(position.vaultId);
      // Enter the pending state before awaiting. Setting it afterwards
      // batches it with setState("success") into one render, so the user
      // never sees "waiting for confirmation".
      setState("pending");
      const { value: freshQuote } = await resolveFreshQuote(
        { value: quote, fetchedAt: quotedAt.current },
        () => {
          const next = getWithdrawalQuote(position.id, amount);
          if (!next) throw new Error("Unable to refresh the withdrawal quote. Please try again.");
          return next;
        }
      );
      // Re-simulate at submit: a cached preview can predate a fee-tier
      // boundary or a fee accrual even when the share count is unchanged.
      let effectiveNet = freshQuote.netAmount;
      if (vaultDef?.contractAddress) {
        const freshFeePreview = await previewWithdrawalFee({
          walletAddress: address,
          contractId: vaultDef.contractAddress,
          shares: freshQuote.sharesBurned,
        });
        if (freshFeePreview.available) {
          effectiveNet = freshFeePreview.netAmountReceived;
        }
      }
      const txReceipt = await executeVaultWithdraw({
        walletAddress: address,
        vaultId: position.vaultId,
        contractId: vaultDef?.contractAddress || "",
        asset: position.asset?.toUpperCase() === "XLM" ? "XLM" : "USDC",
        shares: freshQuote.sharesBurned,
        minAssetsOut: applySlippageToAmount(effectiveNet, slippageBps),
      });

      const result = recordWithdrawal({
        positionId: position.id,
        grossAmount: freshQuote.grossAmount,
        txHash: txReceipt.txHash,
        isOnChain: true,
      });

      if (!result) throw new Error("Unable to record the withdrawal locally.");

      // Mirror the withdrawal to the API so the server-derived position stays
      // in step with the chain. Not fatal for the same reason as the deposit
      // path: the transaction is already signed and submitted, so a failure
      // here must not be reported to the user as a failed withdrawal.
      try {
        await vaultsApi.registerTransaction({
          vault_id: position.vaultId,
          type: "withdrawal",
          amount: String(freshQuote.grossAmount),
          currency: position.asset?.toUpperCase() === "XLM" ? "XLM" : "USDC",
          tx_hash: txReceipt.txHash,
        });
      } catch (registerErr) {
        console.error("withdrawal submitted on-chain but not registered with the API", registerErr);
      }

      setReceipt({
        ...txReceipt,
        penaltyAmount: result.penaltyAmount,
        netAmount: result.netAmount,
      });
      setState("success");
      refreshBalances();
    } catch (err) {
      setErrorMsg(humanizeError(err));
      setState("error");
    } finally {
      submittingRef.current = false;
    }
  };

  return (
    <ModalShell
      open={open && !!position}
      onClose={state === "signing" || state === "submitting" || state === "pending" ? () => {} : reset}
      title={`Withdraw from ${position?.vaultName ?? "Vault"}`}
      subtitle="Review shares, lock period, and net proceeds before signing."
    >
      <TransactionAnnouncer
        phase={state}
        errorMessage={errorMsg}
        amountLabel={
          amount > 0 ? `${formatCurrency(amount)} ${position?.asset ?? "USDC"}` : undefined
        }
        action="Withdrawal"
      />
      {position && (
        <div className="grid gap-0 lg:grid-cols-[1.05fr_0.95fr]">
          {/* ── Left: position summary + amount ── */}
          <div className="border-b border-border p-6 lg:border-b-0 lg:border-r">
            <div className="rounded-3xl border border-border bg-white dark:bg-[#100F0F] p-5">
              {/* Position stats */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border border-border bg-secondary/20 p-4">
                  <p className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                    Current value
                  </p>
                  <p className="mt-2 font-heading text-3xl font-light text-foreground">
                    {formatCurrency(position.currentValue)}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {formatCurrency(position.shares)} nVault shares
                  </p>
                </div>
                <div className="rounded-2xl border border-border bg-secondary/20 p-4">
                  <p className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                    Yield earned
                  </p>
                  <p className="mt-2 font-heading text-3xl font-light text-emerald-600">
                    {formatCurrency(position.yieldEarned)}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">Since deposit</p>
                </div>
              </div>

              {/* Lock period warning */}
              {!position.isMatured && (
                <div className="mt-4 flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <div className="text-xs text-amber-800">
                    <p className="font-medium">Early withdrawal penalty applies</p>
                    <p className="mt-0.5">
                      {position.daysRemaining} day{position.daysRemaining !== 1 ? "s" : ""} until maturity.
                      A {position.earlyWithdrawalPenaltyPct.toFixed(1)}% fee will be deducted from your gross proceeds.
                    </p>
                  </div>
                </div>
              )}

              {/* Amount input */}
              <div className="mt-4">
                <label className="mb-2 block text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
                  Withdrawal Amount
                </label>
                <div
                  className={cn(
                    "flex items-center gap-3 rounded-2xl border bg-[#fafafa] px-4 py-4 transition-colors",
                    validationError ? "border-destructive/50" : "border-border"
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
                    <span className="rounded-full bg-secondary px-3 py-2 text-sm font-medium text-foreground">
                      {position.asset ?? "USDC"}
                    </span>
                    <button
                      onClick={() => setAmountInput(position.currentValue.toFixed(2))}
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

              {/* Quote preview */}
              <div className="mt-4 space-y-2.5 rounded-2xl border border-border bg-secondary/20 p-4 text-sm">
                {[
                  {
                    label: "Gross proceeds",
                    value: `${formatCurrency(grossAmount)} ${position.asset ?? "USDC"}`,
                    testId: "withdrawal-gross-amount",
                  },
                  {
                    label: "Current tier",
                    value: feePreviewLoading ? "Loading…" : currentTierDisplay,
                    testId: "withdrawal-current-tier",
                  },
                  {
                    label: "Next lower tier",
                    value: feePreviewLoading ? "Loading…" : nextLowerTierDisplay,
                    testId: "withdrawal-next-tier-date",
                  },
                  {
                    label: "Exit fee",
                    value: `${formatCurrency(exitFeeAmount)} ${position.asset ?? "USDC"}`,
                    testId: "withdrawal-fee-amount",
                  },
                  ...(hasMatchingFeePreview
                    ? [
                        {
                          label: "Performance fee",
                          value: `${formatCurrency(performanceFeeAmount)} ${position.asset ?? "USDC"}`,
                          testId: "withdrawal-performance-fee",
                        },
                      ]
                    : []),
                  {
                    label: "Net received",
                    value: `${formatCurrency(netAmount)} ${position.asset ?? "USDC"}`,
                    highlight: true,
                    testId: "withdrawal-net-received",
                  },
                  {
                    label: "Minimum received",
                    value: `${formatCurrency(quote ? minReceivedUnits(netAmount, slippageBps) : 0)} ${position.asset ?? "USDC"}`,
                    testId: "withdrawal-min-received",
                  },
                  {
                    label: "Shares burned",
                    value: formatCurrency(quote?.sharesBurned ?? 0),
                    testId: "withdrawal-shares-burned",
                  },
                ].map(({ label, value, highlight, testId }) => (
                  <div key={label} className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{label}</span>
                    <span
                      data-testid={testId}
                      className={cn(
                        "text-right font-medium",
                        highlight ? "text-emerald-600" : "text-foreground"
                      )}
                    >
                      {value}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* ── Right: transaction flow + actions ── */}
          <div className="p-6">
            <div className="rounded-3xl border border-border bg-white dark:bg-[#100F0F] p-5">
              <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">
                Transaction Flow
              </p>

              <div className="mt-4 space-y-3">
                {TX_STEPS.map(({ label, activeStates }) => {
                  const done = activeStates.includes(state);
                  const active =
                    (label === "Build contract call" && state === "building") ||
                    (label === "Sign with wallet" && state === "signing") ||
                    (label === "Submit and confirm" && state === "submitting");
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
                              : "border-border bg-secondary/40 text-muted-foreground"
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

              {/* Info note */}
              {state === "input" && (
                <div className="mt-5 rounded-2xl border border-border bg-secondary/20 p-4">
                  <div className="flex items-start gap-3">
                    <Sparkles className="mt-0.5 h-4 w-4 text-foreground/50" />
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      Partial withdrawals burn shares proportionally. Full withdrawals
                      close the position entirely and return all remaining funds.
                    </p>
                  </div>
                </div>
              )}

              {/* Success receipt */}
              {state === "success" && receipt && (
                <div className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
                  <div className="flex items-center gap-2 text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" />
                    <p className="text-sm font-medium">Withdrawal confirmed</p>
                  </div>
                  <p className="mt-2 text-sm text-emerald-800/80">
                    {formatCurrency(receipt.netAmount)} {position.asset ?? "USDC"} is on its way to your wallet.
                  </p>
                  {receipt.penaltyAmount > 0 && (
                    <p className="mt-1 text-xs text-emerald-800/60">
                      Penalty applied: {formatCurrency(receipt.penaltyAmount)} {position.asset ?? "USDC"}
                    </p>
                  )}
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

              {/* Error state */}
              {state === "error" && errorMsg && (
                <div className="mt-5 rounded-2xl border border-destructive/20 bg-destructive/10 p-4">
                  <div className="flex items-start gap-2 text-sm text-destructive">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{errorMsg}</span>
                  </div>
                </div>
              )}

              {/* Offline guard */}
              {isOffline && state === "input" && (
                <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4">
                  <div className="flex items-start gap-2 text-sm text-amber-700">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>You need an internet connection to complete this transaction.</span>
                  </div>
                </div>
              )}

              {/* Actions */}
              <div className="mt-5 flex gap-3">
                <button
                  onClick={reset}
                  disabled={state === "signing" || state === "submitting" || state === "pending"}
                  className="flex-1 rounded-full border border-border bg-white dark:bg-[#100F0F] px-5 py-3 text-sm font-medium text-foreground transition-colors hover:border-black/15 dark:hover:border-white/15 disabled:opacity-40"
                >
                  {state === "success" ? "Close" : "Cancel"}
                </button>

                {state !== "success" && (
                  <button
                    onClick={state === "error" ? () => { setState("input"); setErrorMsg(""); } : handleWithdraw}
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
                    {state === "input" && "Confirm Withdrawal"}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </ModalShell>
  );
}