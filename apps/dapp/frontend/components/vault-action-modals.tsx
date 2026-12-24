"use client";

import Link from "next/link";
import { useCallback, useMemo, useRef, useState } from "react";
import { useStellarFeeEstimate } from "@/hooks/useStellarFeeEstimate";
import { useDepositPreview } from "@/hooks/useDepositPreview";
import { useSlippage } from "@/hooks/useSlippage";
import { useQuoteTimestamp } from "@/hooks/useQuoteTimestamp";
import { SlippageControl } from "@/components/slippage-control";
import { applySlippage, applySlippageToAmount, minReceivedUnits, resolveFreshQuote } from "@/lib/slippage";
import { ReportProblemButton } from "@/components/report-problem-button";
import { TransactionProgress } from "@/components/vault/transaction-progress";
import { NetworkFeeDisplay } from "@/components/stellar/NetworkFeeEstimate";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { motion, AnimatePresence } from "framer-motion";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { validateAmount } from "@/lib/validation";
import { parseAmountToStroops, formatStroopsToDisplay } from "@/lib/decimal";
import {
    AlertCircle,
    CheckCircle2,
    Clock3,
    ExternalLink,
    Loader2,
    ShieldCheck,
    Sparkles,
    X,
} from "lucide-react";

import {
    usePortfolio,
    type PortfolioPosition,
} from "@/components/portfolio-provider";
import {
    assertWalletOnDappNetwork,
    buildDepositTransaction,
    buildWithdrawTransaction,
    resolveDepositMinSharesOut,
    signTransaction,
    submitTransaction,
    UserRejectedError,
    TransactionFailedError,
    TransactionTimeoutError,
    NetworkMismatchError,
    WalletDisconnectedError,
    type TxProgress,
} from "@/lib/stellar/transaction";
import { cn } from "@/lib/utils";
import { type VaultContract as VaultDefinition, type SupportedAsset, vaultContracts as vaultDefinitions, getVaultContractById as getVaultById } from "@/lib/vault-contracts";
import { requireContractId } from "@/lib/contracts";
import { maxWithdrawDisplayAmount } from "@/lib/withdrawal-quote";
import { useWallet } from "@/components/wallet-provider";
import { useNetwork } from "@/hooks/useNetwork";
import { useLocale } from "@/context/locale-context";
import Decimal from "decimal.js";

type ActionState = "input" | "confirming" | "submitting" | "success" | "error";

function floorAssetAmount(amount: number, decimals = 7): string {
    const stroops = new Decimal(amount.toString())
        .times(new Decimal(10).pow(decimals))
        .floor()
        .toFixed(0);
    return formatStroopsToDisplay(BigInt(stroops), decimals);
}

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
                            initial={{ opacity: 0, y: 24, scale: 0.98 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: 12, scale: 0.98 }}
                            transition={{ duration: 0.2 }}
                            className="w-full max-w-2xl overflow-hidden rounded-[28px] border border-white/10 bg-[#fafafa] shadow-2xl max-h-[90vh] flex flex-col"
                        >
                            <div className="flex items-start justify-between border-b border-border px-6 py-5">
                                <div>
                                    <p className="text-xs font-mono uppercase tracking-[0.18em] text-muted-foreground">
                                        Vault Action
                                    </p>
                                    <h2 className="mt-2 font-heading text-2xl font-light text-foreground">
                                        {title}
                                    </h2>
                                    <p className="mt-1 text-sm text-muted-foreground">
                                        {subtitle}
                                    </p>
                                </div>
                                <button
                                    onClick={onClose}
                                    className="rounded-full border border-border bg-white dark:bg-[#100F0F] p-2 text-muted-foreground transition-colors hover:text-foreground"
                                >
                                    <X className="h-4 w-4" />
                                </button>
                            </div>
                            <div className="overflow-y-auto flex-1">
                                {children}
                            </div>
                        </motion.div>
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    );
}

export function DepositModal({
    open,
    onClose,
    vault,
}: {
    open: boolean;
    onClose: () => void;
    vault: VaultDefinition | null;
}) {
    const { currentNetwork } = useNetwork();
    const { address, networkMismatch } = useWallet();
    const { getAvailableBalance, recordDeposit } = usePortfolio();
    const { formatNumber } = useLocale();
    const formatCurrency = useCallback(
        (amount: number) =>
            formatNumber(amount, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        [formatNumber]
    );
    const [state, setState] = useState<ActionState>("input");
    const [error, setError] = useState("");
    const [receipt, setReceipt] = useState<{
        txHash: string;
        explorerUrl: string;
        walletPopupUsed: boolean;
    } | null>(null);

    const [selectedAsset, setSelectedAsset] = useState<SupportedAsset>(
        vault?.supportedAssets?.[0] ?? "USDC"
    );
    const submittingRef = useRef(false);

    // Reset selected asset when vault changes
    const assets = vault?.supportedAssets ?? ["USDC"];
    const balance = getAvailableBalance(selectedAsset);

    const formSchema = useMemo(() => z.object({
        amount: validateAmount({
            min: 0.000001,
            balance: balance,
            maxDecimals: 6,
            minMessage: "Amount must be greater than 0",
            balanceMessage: `Amount exceeds your balance of ${formatCurrency(balance)} USDC`
        })
    }), [balance, formatCurrency]);

    type FormValues = z.infer<typeof formSchema>;

    const {
        control,
        handleSubmit,
        watch,
        formState: { errors, isValid, isDirty },
        trigger,
        reset: resetForm
    } = useForm<FormValues>({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        resolver: zodResolver(formSchema as any),
        mode: "onBlur",
        defaultValues: { amount: "" }
    });

    const amountInput = watch("amount");
    const amountStroops = useMemo(() => {
        if (!amountInput || !vault) return null;
        const result = parseAmountToStroops(amountInput, 6); // USDC has 6 decimals
        return result.valid ? result.stroops : null;
    }, [amountInput, vault]);

    const amount = amountStroops ? Number(formatStroopsToDisplay(amountStroops, 6)) : 0;
    const [showLargeWarning, setShowLargeWarning] = useState(false);
    const [restoreNotice, setRestoreNotice] = useState("");
    const { prices: tokenPrices } = useTokenPrices();

    const depositFeeParams = useMemo(() => {
        if (!vault || !address || amount <= 0 || !amountStroops) return null;
        const contractId =
            selectedAsset === "XLM"
                ? vault.contractXlmAddress || vault.contractAddress
                : vault.contractAddress;
        // An unconfigured vault has no address to estimate against (#1094).
        // Previously this passed "" and the estimate failed inside the SDK
        // with nothing pointing at the missing environment variable.
        if (!contractId) return null;
        return { walletAddress: address, contractId, amount: amountStroops };
    }, [vault, address, amount, amountStroops, selectedAsset]);

    const { estimate: depositFee, loading: depositFeeLoading } = useStellarFeeEstimate(
        "deposit",
        depositFeeParams,
        open && state === "input" && amount > 0
    );

    // Issue #1129: simulated expected shares via the vault's preview_deposit,
    // instead of assuming a 1:1 amount-to-shares ratio.
    const { preview: depositPreview, loading: depositPreviewLoading } = useDepositPreview(
        depositFeeParams,
        open && state === "input" && amount > 0
    );

    const { bps: slippageBps, setBps: setSlippageBps } = useSlippage();
    const minSharesReceived =
        depositPreview?.available && depositPreview.sharesExpected > BigInt(0)
            ? Number(formatStroopsToDisplay(applySlippage(depositPreview.sharesExpected, slippageBps), 6))
            : null;

    const canSubmit = !!vault && !!address && isValid && amount > 0;
    const estimatedYield = vault ? amount * vault.apy : 0;
    const sharesReceived =
        depositPreview?.available && depositPreview.sharesExpected > BigInt(0)
            ? Number(formatStroopsToDisplay(depositPreview.sharesExpected, 6))
            : amount;

    const reset = () => {
        resetForm();
        setState("input");
        setError("");
        setReceipt(null);
        setShowLargeWarning(false);
        setRestoreNotice("");
        onClose();
    };

    const processDeposit = async () => {
        if (!vault || !address || !canSubmit || submittingRef.current) return;
        submittingRef.current = true;

        setError("");
        setState("confirming");
        setShowLargeWarning(false);
        setRestoreNotice("");

        try {
            // Refuse to build a deposit against an unconfigured vault (#1094).
            // requireContractId throws naming the exact environment variable,
            // and the catch below surfaces that message — previously this
            // passed "" straight into the transaction builder.
            const contractId =
                (selectedAsset === "XLM"
                    ? vault.contractXlmAddress || vault.contractAddress
                    : vault.contractAddress) ??
                requireContractId(selectedAsset === "XLM" ? "vaultXlm" : "vault");

            // Pass the exact stroop value. Routing through the display
            // float and letting the builder do Math.round(x * 1e7)
            // reintroduces the precision loss this parsing work exists
            // to remove.
            const depositAmount = amountStroops ?? BigInt(0);
            const { minSharesOut } = await resolveDepositMinSharesOut(
                { walletAddress: address, contractId, amount: depositAmount },
                slippageBps,
                depositPreview?.available
                    ? { value: depositPreview.sharesExpected, fetchedAt: depositPreview.fetchedAt }
                    : null
            );
            await assertWalletOnDappNetwork();

            const { xdr } = await buildDepositTransaction(
                {
                    walletAddress: address,
                    contractId,
                    amount: depositAmount,
                    minSharesOut,
                },
                {
                    onRestoreNeeded: () =>
                        setRestoreNotice("Your position needs to be reactivated first. Please confirm the restore transaction in your wallet."),
                }
            );
            const signedXdr = await signTransaction(xdr);

            setState("submitting");
            const txReceipt = await submitTransaction(signedXdr);

            recordDeposit({
                vault: { ...vault, asset: selectedAsset },
                amount,
                txHash: txReceipt.txHash,
                isOnChain: true,
            });

            setReceipt({
                txHash: txReceipt.txHash,
                explorerUrl: txReceipt.explorerUrl,
                walletPopupUsed: true,
            });
            setState("success");
        } catch (err) {
            if (err instanceof UserRejectedError) {
                setError("You cancelled the transaction. No funds were moved.");
            } else if (err instanceof NetworkMismatchError) {
                setError(err.message);
            } else if (err instanceof WalletDisconnectedError) {
                setError(err.message);
            } else if (err instanceof TransactionFailedError) {
                setError(`Transaction failed on-chain: ${err.reason}`);
            } else if (err instanceof TransactionTimeoutError) {
                setError("Transaction timed out. Check Stellar Explorer for the current status.");
            } else {
                setError(err instanceof Error ? err.message : "Deposit failed");
            }
            setState("error");
        } finally {
            submittingRef.current = false;
        }
    };

    const handleDeposit = handleSubmit(() => {
        if (amount > 10000 && !showLargeWarning) {
            setShowLargeWarning(true);
            return;
        }
        processDeposit();
    });

    return (
        <ModalShell
            open={open && !!vault}
            onClose={reset}
            title={`Deposit into ${vault?.name ?? "Vault"}`}
            subtitle="Review expected yield, lock terms, and the signing flow before committing funds."
        >
            {vault && (
                <div className="grid gap-0 lg:grid-cols-[1.05fr_0.95fr]">
                    <div className="border-b border-border p-6 lg:border-b-0 lg:border-r">
                        <div className="rounded-3xl border border-border bg-white dark:bg-[#100F0F] p-5">
                            <div className="mb-4">
                                <span className={cn(
                                    "text-xs font-medium px-2 py-1 rounded-full uppercase tracking-wider",
                                    currentNetwork.id === 'testnet' ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"
                                )}>
                                    {currentNetwork.id.toUpperCase()} TRANSACTION
                                </span>
                            </div>
                            <div className="flex items-start justify-between">
                                <div>
                                    <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">
                                        {vault.name}
                                    </p>
                                    <p className="mt-2 font-heading text-3xl font-light text-emerald-600">
                                        {vault.apyLabel}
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

                            <div className="mt-6">
                                <label className="mb-2 block text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
                                    Deposit Amount
                                </label>
                                <Controller
                                    name="amount"
                                    control={control}
                                    render={({ field: { onChange, onBlur, value } }) => (
                                        <>
                                            <div className={cn(
                                                "flex items-center gap-3 rounded-2xl border bg-[#fafafa] px-4 py-4",
                                                errors.amount ? "border-red-500" : "border-border"
                                            )}>
                                                <input
                                                    type="text"
                                                    inputMode="decimal"
                                                    aria-invalid={Boolean(errors.amount)}
                                                    aria-describedby="deposit-amount-error"
                                                    value={value}
                                                    onChange={(event) => {
                                                        const next = event.target.value;
                                                        if (/^\d*\.?\d*$/.test(next)) {
                                                            onChange(next);
                                                            if (isDirty) trigger("amount");
                                                            setState("input");
                                                            setShowLargeWarning(false);
                                                        }
                                                    }}
                                                    onBlur={onBlur}
                                                    onPaste={() => setTimeout(() => trigger("amount"), 0)}
                                                    placeholder="0.00"
                                                    className={cn(
                                                        "min-w-0 flex-1 bg-transparent font-heading text-3xl font-light outline-none placeholder:text-muted-foreground/40",
                                                        errors.amount && "text-red-500"
                                                    )}
                                                />
                                                <div className="flex items-center gap-2">
                                                    {assets.length > 1 ? (
                                                        <div className="flex rounded-full border border-border bg-white dark:bg-[#100F0F] p-0.5 shadow-sm">
                                                            {assets.map((a) => (
                                                                <button
                                                                    key={a}
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setSelectedAsset(a);
                                                                        onChange("");
                                                                        setShowLargeWarning(false);
                                                                    }}
                                                                    className={cn(
                                                                        "rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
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
                                                        type="button"
                                                        onClick={() => {
                                                            onChange(floorAssetAmount(balance));
                                                            trigger("amount");
                                                            setShowLargeWarning(false);
                                                        }}
                                                        className="rounded-full border border-border bg-white dark:bg-[#100F0F] px-3 py-2 text-xs font-medium text-foreground transition-colors hover:border-black/15 dark:hover:border-white/15"
                                                    >
                                                        Max
                                                    </button>
                                                </div>
                                            </div>
                                            <div className="flex justify-between mt-2">
                                                {errors.amount ? (
                                                    <span id="deposit-amount-error" role="alert" className="text-xs text-red-500 font-medium">{errors.amount.message}</span>
                                                ) : (
                                                    <span></span>
                                                )}
                                                <p className="text-xs text-muted-foreground">
                                                    Available from connected wallet: {formatCurrency(balance)} USDC
                                                </p>
                                            </div>
                                        </>
                                    )}
                                />
                            </div>

                            <NetworkFeeDisplay
                                estimate={depositFee}
                                loading={depositFeeLoading}
                                amount={amount}
                                xlmUsdPrice={tokenPrices.XLM}
                            />

                            <SlippageControl
                                bps={slippageBps}
                                onChange={setSlippageBps}
                                disabled={state === "confirming" || state === "submitting"}
                            />

                            <div className="mt-6 space-y-3 rounded-2xl border border-border bg-secondary/30 p-4">
                                <div className="flex items-center justify-between text-sm">
                                    <span className="text-muted-foreground">Estimated annual yield</span>
                                    <span className="font-medium text-foreground">
                                        {formatCurrency(estimatedYield)} USDC
                                    </span>
                                </div>
                                <div className="flex items-center justify-between text-sm">
                                    <span className="text-muted-foreground">nVault shares to receive</span>
                                    <span className="font-medium text-foreground">
                                        {formatCurrency(sharesReceived)}
                                    </span>
                                </div>
                                <div className="flex items-center justify-between text-sm">
                                    <span className="text-muted-foreground">Minimum received</span>
                                    <span className="font-medium text-foreground">
                                        {minSharesReceived !== null ? `${formatCurrency(minSharesReceived)} nVault shares` : "—"}
                                    </span>
                                </div>
                                <div className="flex items-center justify-between text-sm">
                                    <span className="text-muted-foreground">Lock period</span>
                                    <span className="font-medium text-foreground">
                                        {vault.lockDays} days
                                    </span>
                                </div>
                                <div className="flex items-center justify-between text-sm">
                                    <span className="text-muted-foreground">Management fee (annual)</span>
                                    <span className="font-medium text-foreground">
                                        {vault.managementFeePct}%
                                    </span>
                                </div>
                                <div className="flex items-center justify-between text-sm">
                                    <span className="text-muted-foreground">Performance fee (on yield)</span>
                                    <span className="font-medium text-foreground">
                                        {vault.performanceFeePct}%
                                    </span>
                                </div>
                                {currentNetwork.id === 'mainnet' && (
                                    <div className="flex items-center justify-between text-sm">
                                        <span className="text-muted-foreground">Estimated Network Fee</span>
                                        <span className="font-medium text-foreground">
                                            ~0.00001 XLM
                                        </span>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>

                    <div className="p-6">
                        <div className="rounded-3xl border border-border bg-white dark:bg-[#100F0F] p-5">
                            {restoreNotice && (
                                <p className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                                    {restoreNotice}
                                </p>
                            )}
                            <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">
                                Transaction Flow
                            </p>
                            <div className="mt-4 space-y-3">
                                {[
                                    {
                                        label: "Prepare contract call",
                                        done: state !== "input",
                                    },
                                    {
                                        label: "Request wallet signature",
                                        done: state === "submitting" || state === "success",
                                    },
                                    {
                                        label: "Submit and confirm",
                                        done: state === "success",
                                    },
                                ].map((step) => (
                                    <div
                                        key={step.label}
                                        className="flex items-center gap-3 rounded-2xl border border-border px-4 py-3"
                                    >
                                        <div
                                            className={cn(
                                                "flex h-8 w-8 items-center justify-center rounded-full border",
                                                step.done
                                                    ? "border-emerald-200 bg-emerald-50 text-emerald-600"
                                                    : "border-border bg-secondary/40 text-muted-foreground"
                                            )}
                                        >
                                            {step.done ? (
                                                <CheckCircle2 className="h-4 w-4" />
                                            ) : (
                                                <Clock3 className="h-4 w-4" />
                                            )}
                                        </div>
                                        <span className="text-sm text-foreground/80">
                                            {step.label}
                                        </span>
                                    </div>
                                ))}
                            </div>

                            {state === "success" && receipt ? (
                                <div className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
                                    <div className="flex items-center gap-2 text-emerald-700">
                                        <CheckCircle2 className="h-4 w-4" />
                                        <p className="text-sm font-medium">
                                            Deposit confirmed
                                        </p>
                                    </div>
                                    <p className="mt-2 text-sm text-emerald-800/80">
                                        {formatCurrency(amount)} USDC was deposited into the {vault.name} vault.
                                    </p>
                                    <div className="mt-4 flex flex-wrap gap-2">
                                        <Link
                                            href={receipt.explorerUrl}
                                            target="_blank"
                                            className="inline-flex items-center gap-1.5 rounded-full bg-white dark:bg-[#100F0F] px-3 py-2 text-xs font-medium text-foreground shadow-sm"
                                        >
                                            View on Explorer
                                            <ExternalLink className="h-3.5 w-3.5" />
                                        </Link>
                                        <span className="inline-flex items-center rounded-full border border-emerald-200 bg-white dark:bg-[#100F0F] px-3 py-2 text-xs text-emerald-700">
                                            Wallet signature captured
                                        </span>
                                    </div>
                                </div>
                            ) : (
                                <div className="mt-5 rounded-2xl border border-border bg-secondary/20 p-4">
                                    <div className="flex items-start gap-3">
                                        <ShieldCheck className="mt-0.5 h-4 w-4 text-emerald-600" />
                                        <div className="space-y-2 text-sm text-muted-foreground">
                                            <p>
                                                Your wallet will prompt you to sign a Soroban transaction. Review the details carefully before approving.
                                            </p>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {error && (
                                <div className="mt-4 rounded-2xl border border-destructive/20 bg-destructive/10 p-4 text-sm text-destructive">
                                    <div className="flex items-start gap-2">
                                        <AlertCircle className="mt-0.5 h-4 w-4" />
                                        <span>{error}</span>
                                    </div>
                                    <div className="mt-2">
                                        <ReportProblemButton
                                            lastError={error}
                                            lastTransactionHash={receipt?.txHash}
                                        />
                                    </div>
                                </div>
                            )}

                            {showLargeWarning && (
                                <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                                    <div className="flex items-start gap-2">
                                        <AlertCircle className="mt-0.5 h-4 w-4" />
                                        <span>
                                            You&apos;re about to deposit ${formatCurrency(amount)} — are you sure?
                                        </span>
                                    </div>
                                </div>
                            )}

                            <div className="mt-5 flex gap-3">
                                <button
                                    onClick={reset}
                                    className="flex-1 rounded-full border border-border bg-white dark:bg-[#100F0F] px-5 py-3 text-sm font-medium text-foreground transition-colors hover:border-black/15 dark:hover:border-white/15"
                                >
                                    {state === "success" ? "Close" : "Cancel"}
                                </button>
                                {state !== "success" && (
                                    <button
                                        onClick={handleDeposit}
                                        disabled={networkMismatch || !canSubmit || state === "confirming" || state === "submitting"}
                                        className="flex-1 rounded-full bg-brand-dark px-5 py-3 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                                    >
                                        {state === "confirming" && (
                                            <span className="inline-flex items-center gap-2">
                                                <Loader2 className="h-4 w-4 animate-spin" />
                                                Awaiting Signature
                                            </span>
                                        )}
                                        {state === "submitting" && (
                                            <span className="inline-flex items-center gap-2">
                                                <Loader2 className="h-4 w-4 animate-spin" />
                                                Submitting
                                            </span>
                                        )}
                                        {(state === "input" || state === "error") &&
                                            (showLargeWarning ? "Yes, confirm deposit" : "Confirm Deposit")}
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

export function WithdrawModal({
    open,
    onClose,
    position,
}: {
    open: boolean;
    onClose: () => void;
    position: PortfolioPosition | null;
}) {
    const { address, networkMismatch } = useWallet();
    const { getWithdrawalQuote, recordWithdrawal } = usePortfolio();
    const { formatNumber } = useLocale();
    const formatCurrency = useCallback(
        (amount: number) =>
            formatNumber(amount, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        [formatNumber]
    );
    // Share counts and share prices need more precision than a 2-decimal
    // currency amount, or a MAX withdrawal's "all shares" figure would read as
    // rounded when it is exact (#1730).
    const formatShares = (shares: number) =>
        formatNumber(shares, { minimumFractionDigits: 2, maximumFractionDigits: 7 });
    const formatSharePrice = (price: number) =>
        formatNumber(price, { minimumFractionDigits: 2, maximumFractionDigits: 6 });

    const formSchema = useMemo(() => z.object({
        amount: validateAmount({
            min: 0.000001,
            balance: position?.currentValue || 0,
            maxDecimals: 6,
            minMessage: "Amount must be greater than 0",
            balanceMessage: `Amount exceeds your owned shares of ${formatCurrency(position?.currentValue || 0)}`
        })
    }), [position?.currentValue, formatCurrency]);

    type FormValues = z.infer<typeof formSchema>;

    const {
        control,
        handleSubmit,
        watch,
        formState: { errors, isValid, isDirty },
        trigger,
        reset: resetForm
    } = useForm<FormValues>({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        resolver: zodResolver(formSchema as any),
        mode: "onBlur",
        defaultValues: { amount: "" }
    });

    const amountInput = watch("amount");
    const amountStroops = useMemo(() => {
        if (!amountInput || !position) return null;
        const result = parseAmountToStroops(amountInput, 6); // USDC has 6 decimals
        return result.valid ? result.stroops : null;
    }, [amountInput, position]);

    const typedAmount = amountStroops ? Number(formatStroopsToDisplay(amountStroops, 6)) : 0;
    // MAX redeems the whole position by share count (#1730). The input still
    // shows the position value, but the quote and the transaction use the exact
    // share balance instead of a rounded asset amount.
    const [withdrawAll, setWithdrawAll] = useState(false);
    const [showLargeWarning, setShowLargeWarning] = useState(false);
    const [restoreNotice, setRestoreNotice] = useState("");
    const [state, setState] = useState<ActionState>("input");
    const [error, setError] = useState("");
    const [progress, setProgress] = useState<TxProgress | null>(null);
    const { prices: tokenPrices } = useTokenPrices();
    const [receipt, setReceipt] = useState<{
        txHash: string;
        explorerUrl: string;
        walletPopupUsed: boolean;
        penaltyAmount: number;
        netAmount: number;
    } | null>(null);

    const quote = useMemo(
        () =>
            position
                ? getWithdrawalQuote(position.id, typedAmount, { allShares: withdrawAll })
                : null,
        [typedAmount, withdrawAll, getWithdrawalQuote, position]
    );
    // The asset amount being withdrawn: the full position value at the current
    // share price for MAX, otherwise what the user typed.
    const amount = withdrawAll ? (quote?.grossAmount ?? 0) : typedAmount;
    const quotedAt = useQuoteTimestamp(quote);
    const { bps: slippageBps, setBps: setSlippageBps } = useSlippage();

    const withdrawFeeParams = useMemo(() => {
        if (!position || !address || amount <= 0 || !quote) return null;
        const vaultDef = getVaultById(position.vaultId);
        const contractId =
            position.asset === "XLM"
                ? vaultDef?.contractXlmAddress || vaultDef?.contractAddress || ""
                : vaultDef?.contractAddress || "";
        if (!contractId) return null;
        return {
            walletAddress: address,
            contractId,
            shares: quote.sharesBurned,
        };
    }, [position, address, amount, quote]);

    const { estimate: withdrawFee, loading: withdrawFeeLoading } = useStellarFeeEstimate(
        "withdraw",
        withdrawFeeParams,
        open && state === "input" && amount > 0
    );

    // Guards double submission. A ref rather than render state: a fast second
    // click or an Enter keypress fires before React has re-rendered with the
    // disabled button, so state alone does not prevent a duplicate send.
    const submittingRef = useRef(false);

    const canSubmit =
        !!position &&
        !!address &&
        isValid &&
        amount > 0 &&
        !!quote;

    const reset = () => {
        resetForm();
        setWithdrawAll(false);
        setState("input");
        setError("");
        setReceipt(null);
        setProgress(null);
        setShowLargeWarning(false);
        setRestoreNotice("");
        onClose();
    };

    const processWithdrawal = async () => {
        if (!position || !address || !quote || !canSubmit || submittingRef.current) return;
        submittingRef.current = true;

        setError("");
        setState("confirming");
        setShowLargeWarning(false);
        setRestoreNotice("");

        try {
            const vaultDef = getVaultById(position.vaultId);
            const contractId = position.asset === "XLM"
                ? (vaultDef?.contractXlmAddress || vaultDef?.contractAddress || "")
                : (vaultDef?.contractAddress || "");

            const { value: freshQuote } = await resolveFreshQuote(
                { value: quote, fetchedAt: quotedAt.current },
                () => {
                    const next = getWithdrawalQuote(position.id, typedAmount, { allShares: withdrawAll });
                    if (!next) throw new Error("Unable to refresh the withdrawal quote. Please try again.");
                    return next;
                }
            );
            await assertWalletOnDappNetwork();

            const { xdr } = await buildWithdrawTransaction(
                {
                    walletAddress: address,
                    contractId,
                    shares: freshQuote.sharesBurned,
                    minAssetsOut: applySlippageToAmount(freshQuote.netAmount, slippageBps),
                },
                {
                    onRestoreNeeded: () =>
                        setRestoreNotice("Your position needs to be reactivated first. Please confirm the restore transaction in your wallet."),
                }
            );
            const signedXdr = await signTransaction(xdr);

            setState("submitting");
            const txReceipt = await submitTransaction(signedXdr, setProgress);

            const result = recordWithdrawal({
                positionId: position.id,
                grossAmount: freshQuote.grossAmount,
                txHash: txReceipt.txHash,
                isOnChain: true,
                allShares: freshQuote.allShares,
            });

            if (!result) {
                throw new Error("Unable to record the withdrawal locally.");
            }

            setReceipt({
                txHash: txReceipt.txHash,
                explorerUrl: txReceipt.explorerUrl,
                walletPopupUsed: true,
                penaltyAmount: result.penaltyAmount,
                netAmount: result.netAmount,
            });
            setState("success");
        } catch (err) {
            if (err instanceof UserRejectedError) {
                setError("You cancelled the transaction. No funds were moved.");
            } else if (err instanceof NetworkMismatchError) {
                setError(err.message);
            } else if (err instanceof WalletDisconnectedError) {
                setError(err.message);
            } else if (err instanceof TransactionFailedError) {
                setError(`Transaction failed on-chain: ${err.reason}`);
            } else if (err instanceof TransactionTimeoutError) {
                setError("Transaction timed out. Check Stellar Explorer for the current status.");
            } else {
                setError(err instanceof Error ? err.message : "Withdrawal failed");
            }
            setState("error");
        } finally {
            submittingRef.current = false;
        }
    };

    const handleWithdraw = handleSubmit(() => {
        if (amount > 10000 && !showLargeWarning) {
            setShowLargeWarning(true);
            return;
        }
        processWithdrawal();
    });

    return (
        <ModalShell
            open={open && !!position}
            onClose={reset}
            title={`Withdraw from ${position?.vaultName ?? "Vault"}`}
            subtitle="Review maturity, penalty, and expected net proceeds before signing."
        >
            {position && (
                <div className="p-6 space-y-4">
                    {/* Position stats */}
                    <div className="grid gap-3 sm:grid-cols-2">
                        <div className="rounded-2xl border border-border bg-white dark:bg-[#100F0F] p-4">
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
                        <div className="rounded-2xl border border-border bg-white dark:bg-[#100F0F] p-4">
                            <p className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                                Yield earned
                            </p>
                            <p className="mt-2 font-heading text-3xl font-light text-emerald-600">
                                {formatCurrency(position.yieldEarned)}
                            </p>
                            <p className="mt-1 text-xs text-muted-foreground">
                                Since deposit
                            </p>
                        </div>
                    </div>

                    {/* Maturity */}
                    {!position.isMatured && (
                        <div className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3">
                            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                            <div className="text-xs text-amber-800">
                                <p className="font-medium">Early withdrawal penalty applies</p>
                                <p className="mt-0.5">
                                    {position.daysRemaining} day{position.daysRemaining !== 1 ? "s" : ""} until maturity.
                                    A {position.earlyWithdrawalPenaltyPct.toFixed(1)}% fee will be deducted.
                                </p>
                            </div>
                        </div>
                    )}

                    {/* Amount input */}
                    <div>
                        <label className="mb-2 block text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
                            Withdrawal Amount
                        </label>
                        <Controller
                            name="amount"
                            control={control}
                            render={({ field: { onChange, onBlur, value } }) => (
                                <>
                                    <div className={cn(
                                        "flex items-center gap-3 rounded-2xl border bg-white dark:bg-[#100F0F] px-4 py-4",
                                        errors.amount ? "border-red-500" : "border-border"
                                    )}>
                                        <input
                                            type="text"
                                            inputMode="decimal"
                                            aria-invalid={Boolean(errors.amount)}
                                            aria-describedby="withdrawal-amount-error"
                                            value={value}
                                            onChange={(event) => {
                                                const next = event.target.value;
                                                if (/^\d*\.?\d*$/.test(next)) {
                                                    // Typing an amount leaves MAX mode.
                                                    setWithdrawAll(false);
                                                    onChange(next);
                                                    if (isDirty) trigger("amount");
                                                    setState("input");
                                                    setShowLargeWarning(false);
                                                }
                                            }}
                                            onBlur={onBlur}
                                            onPaste={() => setTimeout(() => trigger("amount"), 0)}
                                            placeholder="0.00"
                                            className={cn(
                                                "min-w-0 flex-1 bg-transparent font-heading text-3xl font-light outline-none placeholder:text-muted-foreground/40",
                                                errors.amount && "text-red-500"
                                            )}
                                        />
                                        <div className="flex items-center gap-2">
                                            <span className="rounded-full bg-secondary px-3 py-2 text-sm font-medium text-foreground">
                                                {position.asset ?? "USDC"}
                                            </span>
                                            <button
                                                onClick={() => {
                                                    onChange(maxWithdrawDisplayAmount(position.currentValue));
                                                    setWithdrawAll(true);
                                                    trigger("amount");
                                                    setShowLargeWarning(false);
                                                }}
                                                className="rounded-full border border-border bg-white dark:bg-[#100F0F] px-3 py-2 text-xs font-medium text-foreground transition-colors hover:border-black/15 dark:hover:border-white/15"
                                            >
                                                Max
                                            </button>
                                        </div>
                                    </div>
                                    {errors.amount && (
                                        <span className="text-xs text-red-500 font-medium mt-2 block">{errors.amount.message}</span>
                                    )}
                                    {quote?.allShares && (
                                        <p className="mt-2 text-xs text-muted-foreground" data-testid="withdraw-all-summary">
                                            Withdrawing all {formatShares(quote.sharesBurned)} nVault shares. At the current
                                            share price of {formatSharePrice(quote.sharePrice)} {position.asset ?? "USDC"}, you
                                            will receive {formatCurrency(quote.netAmount)} {position.asset ?? "USDC"}.
                                        </p>
                                    )}
                                </>
                            )}
                        />
                    </div>

                    <NetworkFeeDisplay
                        estimate={withdrawFee}
                        loading={withdrawFeeLoading}
                        amount={amount}
                        xlmUsdPrice={tokenPrices.XLM}
                    />

                    {restoreNotice && (
                        <p className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                            {restoreNotice}
                        </p>
                    )}

                    {/* Breakdown */}
                    <div className="space-y-2.5 rounded-2xl border border-border bg-white dark:bg-[#100F0F] p-4 text-sm">
                        {[
                            { label: "Gross proceeds", value: `${formatCurrency(quote?.grossAmount ?? 0)} ${position.asset ?? "USDC"}` },
                            { label: "Early exit penalty", value: `${formatCurrency(quote ? quote.grossAmount - quote.netAmount : 0)} ${position.asset ?? "USDC"}` },
                            { label: "Net to wallet", value: `${formatCurrency(quote?.netAmount ?? 0)} ${position.asset ?? "USDC"}`, highlight: true },
                            { label: "Minimum received", value: `${formatCurrency(quote ? minReceivedUnits(quote.netAmount, slippageBps) : 0)} ${position.asset ?? "USDC"}` },
                            { label: "Shares burned", value: quote?.allShares ? `${formatShares(quote.sharesBurned)} (all shares)` : formatCurrency(quote?.sharesBurned ?? 0) },
                            ...(quote?.allShares
                                ? [{ label: "Share price", value: `${formatSharePrice(quote.sharePrice)} ${position.asset ?? "USDC"} / share` }]
                                : []),
                        ].map(({ label, value, highlight }) => (
                            <div key={label} className="flex items-center justify-between">
                                <span className="text-muted-foreground">{label}</span>
                                <span className={cn("font-medium", highlight ? "text-emerald-600" : "text-foreground")}>
                                    {value}
                                </span>
                            </div>
                        ))}
                    </div>

                    {state !== "input" && progress && (
                        <TransactionProgress progress={progress} failed={state === "error"} />
                    )}

                    {/* Success receipt */}
                    {state === "success" && receipt && (
                        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
                            <div className="flex items-center gap-2 text-emerald-700">
                                <CheckCircle2 className="h-4 w-4" />
                                <p className="text-sm font-medium">Withdrawal confirmed</p>
                            </div>
                            <p className="mt-2 text-sm text-emerald-800/80">
                                {formatCurrency(receipt.netAmount)} {position.asset ?? "USDC"} is on its way back to your wallet.
                            </p>
                            <div className="mt-3 flex flex-wrap gap-2">
                                <Link
                                    href={receipt.explorerUrl}
                                    target="_blank"
                                    className="inline-flex items-center gap-1.5 rounded-full bg-white dark:bg-[#100F0F] px-3 py-2 text-xs font-medium text-foreground shadow-sm"
                                >
                                    View on Explorer
                                    <ExternalLink className="h-3.5 w-3.5" />
                                </Link>
                            </div>
                        </div>
                    )}

                    {/* Error */}
                    {error && state === "error" && (
                        <div className="rounded-2xl border border-destructive/20 bg-destructive/10 p-4 text-sm text-destructive">
                            <div className="flex items-start gap-2">
                                <AlertCircle className="mt-0.5 h-4 w-4" />
                                <span>{error}</span>
                            </div>
                        </div>
                    )}

                    {/* Large amount warning */}
                    {showLargeWarning && (
                        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                            <div className="flex items-start gap-2">
                                <AlertCircle className="mt-0.5 h-4 w-4" />
                                <span>
                                    You&apos;re about to withdraw {formatCurrency(amount)} {position.asset ?? "USDC"} — are you sure?
                                </span>
                            </div>
                        </div>
                    )}

                    {/* Action buttons — always visible */}
                    <div className="flex gap-3 pt-2">
                        <button
                            onClick={reset}
                            className="flex-1 rounded-full border border-border bg-white dark:bg-[#100F0F] px-5 py-3 text-sm font-medium text-foreground transition-colors hover:border-black/15 dark:hover:border-white/15"
                        >
                            {state === "success" ? "Close" : "Cancel"}
                        </button>
                        {state !== "success" && (
                            <button
                                onClick={handleWithdraw}
                                disabled={networkMismatch || !canSubmit || state === "confirming" || state === "submitting"}
                                className="flex-1 rounded-full bg-[#0a0a0a] px-5 py-3 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                                {state === "confirming" && (
                                    <span className="inline-flex items-center gap-2">
                                        <Loader2 className="h-4 w-4 animate-spin" />
                                        Awaiting Signature
                                    </span>
                                )}
                                {state === "submitting" && (
                                    <span className="inline-flex items-center gap-2">
                                        <Loader2 className="h-4 w-4 animate-spin" />
                                        Submitting
                                    </span>
                                )}
                                {(state === "input" || state === "error") &&
                                    (showLargeWarning ? "Yes, confirm withdrawal" : "Confirm Withdrawal")}
                            </button>
                        )}
                    </div>
                </div>
            )}
        </ModalShell>
    );
}

// ---------------------------------------------------------------------------
// TransferModal — move funds from one vault to another
// ---------------------------------------------------------------------------

export function TransferModal({
    open,
    onClose,
    position,
}: {
    open: boolean;
    onClose: () => void;
    position: PortfolioPosition | null;
}) {
    const { recordTransfer } = usePortfolio();
    const { currentNetwork } = useNetwork();
    const { address } = useWallet();
    const { formatNumber } = useLocale();
    const formatCurrency = useCallback(
        (amount: number) =>
            formatNumber(amount, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        [formatNumber]
    );
    const [state, setState] = useState<ActionState>("input");
    const [error, setError] = useState<string | null>(null);
    const [selectedVaultId, setSelectedVaultId] = useState<string>("");
    const [receipt, setReceipt] = useState<{
        amount: number;
        toVaultName: string;
        explorerUrl: string;
        walletPopupUsed: boolean;
    } | null>(null);

    const destinationVaults = useMemo(
        () => vaultDefinitions.filter((v) => v.id !== position?.vaultId),
        [position?.vaultId]
    );

    const selectedVault = destinationVaults.find((v) => v.id === selectedVaultId) ?? null;

    const transferSchema = useMemo(() => z.object({
        amount: validateAmount({
            min: 0.000001,
            balance: position?.currentValue ?? 0,
            maxDecimals: 6,
            minMessage: "Amount must be greater than 0",
            balanceMessage: `Amount exceeds your position value of ${formatCurrency(position?.currentValue ?? 0)}`,
        }),
    }), [position?.currentValue, formatCurrency]);

    type TransferFormValues = z.infer<typeof transferSchema>;

    const {
        control,
        handleSubmit,
        formState: { errors, isDirty },
        trigger,
        reset: resetForm,
        watch,
    } = useForm<TransferFormValues>({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        resolver: zodResolver(transferSchema as any),
        defaultValues: { amount: "" },
        mode: "onBlur",
    });

    const amount = parseFloat(watch("amount") || "0");
    const amountStroops = useMemo(() => {
        const amountStr = watch("amount") || "0";
        if (!amountStr || parseFloat(amountStr) <= 0 || !position) return null;
        const result = parseAmountToStroops(amountStr, 6); // USDC has 6 decimals
        return result.valid ? result.stroops : null;
    }, [watch("amount"), position]);

    const finalAmount = amountStroops ? Number(formatStroopsToDisplay(amountStroops, 6)) : 0;

    // See the note in DepositModal: guards against a duplicate submit that
    // render state cannot catch.
    const submittingRef = useRef(false);
    const canSubmit =
        !isNaN(finalAmount) &&
        finalAmount > 0 &&
        selectedVault !== null &&
        position !== null &&
        finalAmount <= position.currentValue;

    function reset() {
        resetForm();
        setState("input");
        setError(null);
        setReceipt(null);
        setSelectedVaultId("");
        onClose();
    }

    const handleTransfer = handleSubmit(async ({ amount: rawAmount }) => {
        if (!position || !selectedVault || submittingRef.current) return;
        const amt = parseFloat(rawAmount);
        if (isNaN(amt) || amt <= 0) return;
        submittingRef.current = true;

        setError(null);
        setState("confirming");

        try {
            // A transfer is a withdrawal from the source vault; the protocol
            // handles reallocation into the destination vault off-chain.
            const srcVaultDef = getVaultById(position.vaultId);
            const contractId = position.asset === "XLM"
                ? (srcVaultDef?.contractXlmAddress || srcVaultDef?.contractAddress || "")
                : (srcVaultDef?.contractAddress || "");

            await assertWalletOnDappNetwork();

            const { xdr } = await buildWithdrawTransaction({
                walletAddress: address ?? "",
                contractId,
                shares: amt,
            });
            const signedXdr = await signTransaction(xdr);

            setState("submitting");
            const txReceipt = await submitTransaction(signedXdr);

            recordTransfer({
                fromPositionId: position.id,
                toVault: {
                    id: selectedVault.id,
                    name: selectedVault.name,
                    asset: selectedVault.asset,
                    apy: selectedVault.apy,
                    lockDays: selectedVault.lockDays,
                    earlyWithdrawalPenaltyPct: selectedVault.earlyWithdrawalPenaltyPct,
                },
                amount: amt,
                txHash: txReceipt.txHash,
            });

            setReceipt({
                amount: amt,
                toVaultName: selectedVault.name,
                explorerUrl: txReceipt.explorerUrl,
                walletPopupUsed: true,
            });
            setState("success");
        } catch (err) {
            setState("error");
            if (err instanceof UserRejectedError) {
                setError("You cancelled the transaction. No funds were moved.");
            } else if (err instanceof TransactionFailedError) {
                setError(`Transaction failed on-chain: ${err.reason}`);
            } else if (err instanceof TransactionTimeoutError) {
                setError("Transaction timed out. Check Stellar Explorer for status.");
            } else {
                setError(err instanceof Error ? err.message : "Transfer failed. Please try again.");
            }
        } finally {
            submittingRef.current = false;
        }
    });

    if (!position) return null;

    return (
        <ModalShell
            open={open}
            onClose={reset}
            title="Transfer Funds"
            subtitle={`Move assets from ${position.vaultName}`}
        >
            {(state === "input" || state === "confirming" || state === "submitting" || state === "error" || state === "success") && (
                <div className="grid grid-cols-1 gap-0 md:grid-cols-2">
                    {/* Left — source info + destination picker */}
                    <div className="border-b border-border p-6 md:border-b-0 md:border-r">
                        <div className="rounded-3xl border border-border bg-white dark:bg-[#100F0F] p-5">
                            <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">
                                From Vault
                            </p>
                            <div className="mt-4 rounded-2xl border border-border bg-[#fafafa] p-4">
                                <p className="text-sm font-medium text-foreground">{position.vaultName}</p>
                                <p className="mt-1 text-xs text-muted-foreground">
                                    Current value:{" "}
                                    <span className="font-medium text-foreground">
                                        {formatCurrency(position.currentValue)} {position.asset}
                                    </span>
                                </p>
                                <p className="mt-0.5 text-xs text-muted-foreground">
                                    Yield earned:{" "}
                                    <span className="font-medium text-emerald-600">
                                        +{formatCurrency(position.yieldEarned)} {position.asset}
                                    </span>
                                </p>
                            </div>

                            <div className="mt-4">
                                <label className="mb-2 block text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
                                    To Vault
                                </label>
                                <div className="space-y-2">
                                    {destinationVaults.map((vault) => (
                                        <button
                                            key={vault.id}
                                            type="button"
                                            onClick={() => setSelectedVaultId(vault.id)}
                                            className={cn(
                                                "w-full rounded-2xl border px-4 py-3 text-left transition-colors",
                                                selectedVaultId === vault.id
                                                    ? "border-foreground bg-foreground/5"
                                                    : "border-border bg-white dark:bg-[#100F0F] hover:border-black/15 dark:hover:border-white/15"
                                            )}
                                        >
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="text-sm font-medium text-foreground">{vault.name}</p>
                                                    <p className="text-xs text-muted-foreground">
                                                        {vault.apyLabel} APY · {vault.risk} risk
                                                    </p>
                                                </div>
                                                {selectedVaultId === vault.id && (
                                                    <CheckCircle2 className="h-4 w-4 text-foreground" />
                                                )}
                                            </div>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Right — amount + confirm */}
                    <div className="p-6">
                        <div className="rounded-3xl border border-border bg-white dark:bg-[#100F0F] p-5">
                            <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">
                                Transfer Amount
                            </p>

                            <div className="mt-4 rounded-2xl border border-border bg-[#fafafa] p-4">
                                <Controller
                                    name="amount"
                                    control={control}
                                    render={({ field: { onChange, onBlur, value } }) => (
                                        <>
                                            <div className={cn(
                                                "flex items-center gap-3 rounded-2xl border bg-white dark:bg-[#100F0F] px-4 py-4",
                                                errors.amount ? "border-red-500" : "border-border"
                                            )}>
                                                <input
                                                    type="text"
                                                    inputMode="decimal"
                                                    value={value}
                                                    onChange={(e) => {
                                                        const next = e.target.value;
                                                        if (/^\d*\.?\d*$/.test(next)) {
                                                            onChange(next);
                                                            if (isDirty) trigger("amount");
                                                            setState("input");
                                                        }
                                                    }}
                                                    onBlur={onBlur}
                                                    onPaste={() => setTimeout(() => trigger("amount"), 0)}
                                                    placeholder="0.00"
                                                    className={cn(
                                                        "min-w-0 flex-1 bg-transparent font-heading text-3xl font-light outline-none placeholder:text-muted-foreground/40",
                                                        errors.amount && "text-red-500"
                                                    )}
                                                />
                                                <div className="flex items-center gap-2">
                                                    <span className="rounded-full bg-secondary px-3 py-2 text-sm font-medium text-foreground">
                                                        {position.asset}
                                                    </span>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            onChange(floorAssetAmount(position.currentValue));
                                                            trigger("amount");
                                                        }}
                                                        className="rounded-full border border-border bg-white dark:bg-[#100F0F] px-3 py-2 text-xs font-medium text-foreground transition-colors hover:border-black/15 dark:hover:border-white/15"
                                                    >
                                                        Max
                                                    </button>
                                                </div>
                                            </div>
                                        {errors.amount && (
                                            <span id="withdrawal-amount-error" role="alert" className="mt-2 block text-xs font-medium text-red-500">{errors.amount.message}</span>
                                            )}
                                        </>
                                    )}
                                />

                                <div className="mt-4 space-y-2">
                                    <div className="flex items-center justify-between text-sm">
                                        <span className="text-muted-foreground">Available to transfer</span>
                                        <span className="font-medium text-foreground">
                                            {formatCurrency(position.currentValue)} {position.asset}
                                        </span>
                                    </div>
                                    {selectedVault && (
                                        <div className="flex items-center justify-between text-sm">
                                            <span className="text-muted-foreground">Destination APY</span>
                                            <span className="font-medium text-emerald-600">{selectedVault.apyLabel}</span>
                                        </div>
                                    )}
                                    {currentNetwork.id === "mainnet" && (
                                        <div className="flex items-center justify-between text-sm">
                                            <span className="text-muted-foreground">Estimated network fee</span>
                                            <span className="font-medium text-foreground">~0.00001 XLM</span>
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="mt-4 rounded-2xl border border-border bg-secondary/20 p-4 text-sm text-muted-foreground">
                                <div className="flex items-start gap-3">
                                    <Sparkles className="mt-0.5 h-4 w-4 text-foreground/70" />
                                    <p>
                                        Funds move directly between vaults. No early-exit penalty applies, and a new lock period starts in the destination vault.
                                    </p>
                                </div>
                            </div>

                            {state === "success" && receipt ? (
                                <div className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
                                    <div className="flex items-center gap-2 text-emerald-700">
                                        <CheckCircle2 className="h-4 w-4" />
                                        <p className="text-sm font-medium">Transfer confirmed</p>
                                    </div>
                                    <p className="mt-2 text-sm text-emerald-800/80">
                                        {formatCurrency(receipt.amount)} {position.asset} moved to <strong>{receipt.toVaultName}</strong>.
                                    </p>
                                    <div className="mt-4 flex flex-wrap gap-2">
                                        <Link
                                            href={receipt.explorerUrl}
                                            target="_blank"
                                            className="inline-flex items-center gap-1.5 rounded-full bg-white dark:bg-[#100F0F] px-3 py-2 text-xs font-medium text-foreground shadow-sm"
                                        >
                                            View on Explorer
                                            <ExternalLink className="h-3.5 w-3.5" />
                                        </Link>
                                        <span className="inline-flex items-center rounded-full border border-emerald-200 bg-white dark:bg-[#100F0F] px-3 py-2 text-xs text-emerald-700">
                                            {"Wallet signature captured"}
                                        </span>
                                    </div>
                                </div>
                            ) : error ? (
                                <div className="mt-5 rounded-2xl border border-destructive/20 bg-destructive/10 p-4 text-sm text-destructive">
                                    <div className="flex items-start gap-2">
                                        <AlertCircle className="mt-0.5 h-4 w-4" />
                                        <span>{error}</span>
                                    </div>
                                </div>
                            ) : null}

                            <div className="mt-5 flex gap-3">
                                <button
                                    type="button"
                                    onClick={reset}
                                    className="flex-1 rounded-full border border-border bg-white dark:bg-[#100F0F] px-5 py-3 text-sm font-medium text-foreground transition-colors hover:border-black/15 dark:hover:border-white/15"
                                >
                                    {state === "success" ? "Close" : "Cancel"}
                                </button>
                                {state !== "success" && (
                                    <button
                                        onClick={handleTransfer}
                                        disabled={!canSubmit || state === "confirming" || state === "submitting"}
                                        className="flex-1 rounded-full bg-brand-dark px-5 py-3 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                                    >
                                        {state === "confirming" && (
                                            <span className="inline-flex items-center gap-2">
                                                <Loader2 className="h-4 w-4 animate-spin" />
                                                Awaiting Signature
                                            </span>
                                        )}
                                        {state === "submitting" && (
                                            <span className="inline-flex items-center gap-2">
                                                <Loader2 className="h-4 w-4 animate-spin" />
                                                Submitting
                                            </span>
                                        )}
                                        {(state === "input" || state === "error") && "Confirm Transfer"}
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
