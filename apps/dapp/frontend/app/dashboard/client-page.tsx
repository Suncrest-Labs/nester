"use client";

import Link from "next/link";
import Image from "next/image";
import { useWallet } from "@/components/wallet-provider";
import { useRequireWallet } from "@/hooks/useRequireWallet";
import { useAuth } from "@/components/auth-provider";
import { useEffect, useMemo, useState, useCallback, useRef } from "react";
import { motion } from "framer-motion";
import {
    AlertTriangle,
    ArrowDownToLine,
    ArrowUpRight,
    BarChart3,
    Layers,
    LogIn,
    PiggyBank,
    RefreshCw,
    Shield,
    TrendingUp,
    Vault,
    Wallet,
} from "lucide-react";
import { WithdrawModal } from "@/components/vault-action-modals";
import { cn } from "@/lib/utils";
import { RebalanceSuggestionCard } from "@/components/dashboard/RebalanceSuggestionCard";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { useNetwork } from "@/hooks/useNetwork";
import { AppShell } from "@/components/app-shell";
import { useOfflineStatus } from "@/hooks/useOfflineStatus";
import { LiveValue } from "@/components/live-value";
import { useWebSocketContext } from "@/components/websocket-provider";
import { useRelativeAge } from "@/hooks/useRelativeAge";
import { useLocale, useTranslations } from "@/context/locale-context";
import { useVaults, type VaultWithPerf } from "@/hooks/useVaults";
import { useVaultHistory } from "@/hooks/useVaultHistory";
import { useVaultPositions } from "@/hooks/useVaultPositions";
import {
    sumUsd,
    summarizeEarnings,
    usdValue,
    weightedApy,
    type EarningsSummary,
    type PriceMap,
} from "@/lib/portfolio/aggregate";
import {
    SkeletonStatCard,
    SkeletonPositionsTable,
} from "@/components/ui/skeletons";
// import { usePortfolio } from "@/components/portfolio-provider"; // unused — wallet balance section commented out
import type { PortfolioPosition } from "@/components/portfolio-provider";

// ── Constants ─────────────────────────────────────────────────────────────────

const CHART_PERIODS = ["1W", "1M", "3M", "All"] as const;
type ChartPeriod = (typeof CHART_PERIODS)[number];

const PERIOD_API_MAP: Record<ChartPeriod, string> = {
    "1W": "7d",
    "1M": "30d",
    "3M": "90d",
    All: "all",
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function getVaultIcon(currency: string) {
    const c = currency.toLowerCase();
    if (c === "usdc") return <PiggyBank className="h-4 w-4" />;
    if (c === "xlm") return <Layers className="h-4 w-4" />;
    return <Vault className="h-4 w-4" />;
}

const TWO_DECIMALS = { minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;

/** An em-dash for sighted users, with the reason for everyone. */
function NoValue({ reason }: { reason: string }) {
    return (
        <span title={reason}>
            <span aria-hidden="true">—</span>
            <span className="sr-only">{reason}</span>
        </span>
    );
}

/** Says that a USD total leaves out assets with no price. */
function UnpricedNote({ count, className }: { count: number; className?: string }) {
    const t = useTranslations();
    if (count === 0) return null;
    const message = t(count === 1 ? "dashboard.unpricedOne" : "dashboard.unpricedOther");
    return (
        <p role="status" className={cn("flex items-center gap-1.5 text-[11px]", className)}>
            <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
            {message.replace("{count}", String(count))}
        </p>
    );
}
// Convert ApiVault → PortfolioPosition shape for the existing WithdrawModal
function vaultToPosition(v: VaultWithPerf): PortfolioPosition {
    const balance = parseFloat(v.current_balance) || 0;
    const apy = v.performance?.apy_30d ?? 0;
    const yieldEarned = parseFloat(v.yield_earned) || 0;
    const depositedAt = v.created_at;
    // No lock for now — assume flexible
    return {
        id: v.id,
        vaultId: v.id,
        vaultName: `${v.currency} Vault`,
        asset: v.currency as "USDC" | "XLM",
        principal: parseFloat(v.total_deposited) || 0,
        shares: balance,
        apy,
        depositedAt,
        maturityAt: depositedAt, // flexible — already matured
        earlyWithdrawalPenaltyPct: 0,
        currentValue: balance,
        yieldEarned,
        isMatured: true,
        daysRemaining: 0,
    };
}

// ── Portfolio chart ───────────────────────────────────────────────────────────

function PortfolioChart({
    vaultIds,
    period,
}: {
    vaultIds: string[];
    period: ChartPeriod;
}) {
    const { history, isLoading } = useVaultHistory(vaultIds, PERIOD_API_MAP[period]);

    if (isLoading || history.length === 0) {
        // Render a static placeholder curve when no data yet
        return (
            <svg viewBox="0 0 400 120" className="w-full h-full" preserveAspectRatio="none">
                <defs>
                    <linearGradient id="chartGradFallback" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="rgb(99,102,241)" stopOpacity="0.10" />
                        <stop offset="100%" stopColor="rgb(99,102,241)" stopOpacity="0" />
                    </linearGradient>
                </defs>
                <path
                    d="M0,95 C40,90 70,80 110,75 C150,70 190,82 240,60 C290,38 340,42 370,36 L400,32 L400,120 L0,120Z"
                    fill="url(#chartGradFallback)"
                />
                <path
                    d="M0,95 C40,90 70,80 110,75 C150,70 190,82 240,60 C290,38 340,42 370,36 L400,32"
                    fill="none"
                    stroke="rgb(99,102,241)"
                    strokeWidth="2"
                    strokeDasharray={isLoading ? "4 4" : undefined}
                    opacity={isLoading ? 0.4 : 1}
                />
            </svg>
        );
    }

    // Normalise to SVG coords
    const values = history.map((p) => p.value);
    const minV = Math.min(...values);
    const maxV = Math.max(...values);
    const range = maxV - minV || 1;
    const W = 400;
    const H = 120;
    const pad = 10;

    // Handle single-point case
    const isSinglePoint = history.length === 1;
    const pts = history.map((p, i) => {
        const x = isSinglePoint ? pad : (i / (history.length - 1)) * (W - pad * 2) + pad;
        const y = H - pad - ((p.value - minV) / range) * (H - pad * 2);
        return { x, y };
    });

    // For single point, render a horizontal line; otherwise use normal path
    const pathPoints = isSinglePoint
        ? [`${pad},${pts[0].y}`, `${W - pad},${pts[0].y}`]
        : pts.map(({ x, y }) => `${x},${y}`);

    const linePath = `M${pathPoints.join(" L")}`;
    const areaPath = `M${pathPoints[0]} L${pathPoints.join(" L")} L${W - pad},${H} L${pad},${H}Z`;

    return (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-full" preserveAspectRatio="none">
            <defs>
                <linearGradient id="chartGradLive" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="rgb(99,102,241)" stopOpacity="0.15" />
                    <stop offset="100%" stopColor="rgb(99,102,241)" stopOpacity="0" />
                </linearGradient>
            </defs>
            <path d={areaPath} fill="url(#chartGradLive)" />
            <path d={linePath} fill="none" stroke="rgb(99,102,241)" strokeWidth="2" />
        </svg>
    );
}

// ── Sign-in nudge ─────────────────────────────────────────────────────────────

function SignInBanner({
    onSignIn,
    isLoading,
}: {
    onSignIn: () => void;
    isLoading: boolean;
}) {
    return (
        <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            className="mb-6 flex items-center justify-between rounded-2xl border border-indigo-100 bg-indigo-50 px-6 py-4"
        >
            <div className="flex items-center gap-3">
                <LogIn className="h-4 w-4 text-indigo-500" />
                <p className="text-[13px] text-indigo-700">
                    Sign in with your wallet to see live vault data.
                </p>
            </div>
            <button
                onClick={onSignIn}
                disabled={isLoading}
                className="flex items-center gap-1.5 rounded-full bg-indigo-600 px-4 py-2 text-[12px] font-medium text-white transition-opacity hover:opacity-80 disabled:opacity-50"
            >
                {isLoading ? (
                    <RefreshCw className="h-3 w-3 animate-spin" />
                ) : (
                    <LogIn className="h-3 w-3" />
                )}
                {isLoading ? "Signing in…" : "Sign in"}
            </button>
        </motion.div>
    );
}

// ── Earnings breakdown ────────────────────────────────────────────────────────

function EarningsBreakdown({
    summary,
    incomplete,
    isLoading,
}: {
    summary: EarningsSummary | null;
    incomplete: boolean;
    isLoading: boolean;
}) {
    const { formatCurrency, formatNumber } = useLocale();
    const t = useTranslations();

    const earningsText = (s: EarningsSummary) => {
        const amount = `${s.earnings > 0 ? "+" : ""}${formatCurrency(s.earnings, "USD")}`;
        if (s.earningsPct === null) return amount;
        const pct = formatNumber(s.earningsPct, { ...TWO_DECIMALS, signDisplay: "exceptZero" });
        return `${amount} (${pct}%)`;
    };
    const rows = [
        { key: "deposited", render: (s: EarningsSummary) => formatCurrency(s.deposited, "USD") },
        { key: "currentValue", render: (s: EarningsSummary) => formatCurrency(s.currentValue, "USD") },
        { key: "earnings", render: earningsText },
    ];

    return (
        <div className="space-y-3 border-t border-black/[0.06] dark:border-white/[0.06] pt-5">
            <dl className="space-y-3">
                {rows.map(({ key, render }) => (
                    <div key={key} className="flex items-center justify-between text-[13px]">
                        <dt className="text-black/60 dark:text-white/60">{t(`dashboard.${key}`)}</dt>
                        <dd className="font-medium text-black dark:text-white">
                            {isLoading ? (
                                <div className="h-4 w-16 animate-pulse rounded bg-black/[0.06] dark:bg-white/[0.06]" />
                            ) : summary ? (
                                render(summary)
                            ) : (
                                <NoValue reason={t("dashboard.unavailable")} />
                            )}
                        </dd>
                    </div>
                ))}
            </dl>
            {!isLoading && summary && (incomplete || summary.excluded > 0) && (
                <p role="status" className="text-[11px] text-black/50 dark:text-white/50">
                    {t("dashboard.positionsMissing")}
                </p>
            )}
        </div>
    );
}

// ── Positions table ───────────────────────────────────────────────────────────

function PositionsTable({
    vaults,
    prices,
    pricesLoading,
    isLoading,
    onWithdraw,
}: {
    vaults: VaultWithPerf[];
    prices: PriceMap;
    pricesLoading: boolean;
    isLoading: boolean;
    onWithdraw: (v: VaultWithPerf) => void;
}) {
    const { formatCurrency, formatNumber } = useLocale();
    const t = useTranslations();

    if (isLoading) {
        return <SkeletonPositionsTable />;
    }

    if (vaults.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center py-14 text-center">
                <p className="text-[14px] font-medium text-black/50 dark:text-white/50">No Positions</p>
                <p className="mt-1.5 text-[13px] text-black/30 dark:text-white/30">
                    Create a position by depositing an asset from your wallet.
                </p>
            </div>
        );
    }

    return (
        <div className="overflow-x-auto">
            <table className="w-full text-left">
                <thead>
                    <tr className="border-b border-black/[0.05] dark:border-white/[0.05] text-[11px] text-black/35 dark:text-white/35">
                        <th className="pb-3.5 pr-6 font-medium">Vault</th>
                        <th className="pb-3.5 pr-6 font-medium">Balance</th>
                        <th className="pb-3.5 pr-6 font-medium">APY (30d)</th>
                        <th className="pb-3.5 pr-6 font-medium">Yield</th>
                        <th className="pb-3.5 pr-6 font-medium">Status</th>
                        <th className="pb-3.5 font-medium" />
                    </tr>
                </thead>
                <tbody>
                    {vaults.map((v) => {
                        const balance = parseFloat(v.current_balance) || 0;
                        const yieldEarned = parseFloat(v.yield_earned) || 0;
                        const apy = (v.performance?.apy_30d ?? 0) * 100;
                        const currency = v.currency.toUpperCase();
                        const balanceUsd = usdValue(balance, v.currency, prices);
                        return (
                            <tr key={v.id} className="border-b border-black/[0.04] dark:border-white/[0.04] last:border-0">
                                <td className="py-4 pr-6">
                                    <div className="flex items-center gap-3">
                                        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-black/[0.04] dark:bg-white/[0.04] text-black/40 dark:text-white/40">
                                            {getVaultIcon(v.currency)}
                                        </div>
                                        <div>
                                            <p className="text-[14px] text-black dark:text-white">{v.currency} Vault</p>
                                            <p className="mt-0.5 text-[11px] text-black/30 dark:text-white/30 font-mono">
                                                {v.contract_address.slice(0, 8)}…
                                            </p>
                                        </div>
                                    </div>
                                </td>
                                <td className="py-4 pr-6 font-mono text-[14px] text-black dark:text-white">
                                    {formatNumber(balance, TWO_DECIMALS)} {currency}
                                    {!pricesLoading && (
                                        <p className="mt-0.5 text-[11px] text-black/50 dark:text-white/50">
                                            {balanceUsd === undefined ? (
                                                <NoValue reason={t("dashboard.priceUnavailable")} />
                                            ) : (
                                                `≈ ${formatCurrency(balanceUsd, "USD")}`
                                            )}
                                        </p>
                                    )}
                                </td>
                                <td className="py-4 pr-6 text-[14px] text-black dark:text-white">
                                    {apy.toFixed(1)}%
                                </td>
                                <td className="py-4 pr-6 font-mono text-[14px] text-black/60 dark:text-white/60">
                                    {formatNumber(yieldEarned, { ...TWO_DECIMALS, signDisplay: "always" })} {currency}
                                </td>
                                <td className="py-4 pr-6">
                                    <span
                                        className={cn(
                                            "inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-medium",
                                            v.status === "active"
                                                ? "bg-emerald-50 text-emerald-600"
                                                : v.status === "paused"
                                                ? "bg-amber-50 text-amber-600"
                                                : "bg-black/[0.04] dark:bg-white/[0.04] text-black/50 dark:text-white/50"
                                        )}
                                    >
                                        {v.status.charAt(0).toUpperCase() + v.status.slice(1)}
                                    </span>
                                </td>
                                <td className="py-4">
                                    <button
                                        onClick={() => onWithdraw(v)}
                                        className="rounded-lg border border-black/[0.08] dark:border-white/[0.08] px-3.5 py-1.5 text-[12px] text-black/50 dark:text-white/50 transition-colors hover:border-black/20 dark:hover:border-white/20 hover:text-black dark:hover:text-white"
                                    >
                                        Withdraw
                                    </button>
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}

// ── Wallet Balance Table ──────────────────────────────────────────────────────

function WalletBalanceTable({
    balances,
    tokenPrices,
}: {
    balances: Record<string, number>;
    tokenPrices: { XLM: number; USDC: number };
}) {
    const { formatCurrency, formatNumber } = useLocale();
    const assets = [
        { code: "XLM", name: "Stellar Lumens", logo: "/xlm.png", balance: balances.XLM ?? 0, price: tokenPrices.XLM },
        { code: "USDC", name: "USD Coin", logo: "/usdc.png", balance: balances.USDC ?? 0, price: tokenPrices.USDC },
    ];

    const hasBalance = assets.some((a) => a.balance > 0);

    if (!hasBalance) {
        return (
            <div className="flex flex-col items-center justify-center py-14 text-center">
                <p className="text-[14px] font-medium text-black/50 dark:text-white/50">No Wallet Balance</p>
                <p className="mt-1.5 text-[13px] text-black/30 dark:text-white/30">
                    Fund your wallet to start depositing into vaults.
                </p>
            </div>
        );
    }

    return (
        <table className="w-full text-left">
            <thead>
                <tr className="border-b border-black/[0.05] dark:border-white/[0.05] text-[11px] text-black/35 dark:text-white/35">
                    <th className="pb-3.5 pr-6 font-medium">Asset</th>
                    <th className="pb-3.5 pr-6 font-medium text-right">Balance</th>
                    <th className="pb-3.5 pr-6 font-medium text-right">Price</th>
                    <th className="pb-3.5 font-medium text-right">USD Value</th>
                </tr>
            </thead>
            <tbody>
                {assets.map((asset) => (
                    <tr key={asset.code} className="border-b border-black/[0.04] dark:border-white/[0.04] last:border-0">
                        <td className="py-4 pr-6">
                            <div className="flex items-center gap-3">
                                <Image src={asset.logo} alt={asset.code} width={32} height={32} className="rounded-full" />
                                <div>
                                    <p className="text-[14px] text-black dark:text-white">{asset.code}</p>
                                    <p className="text-[11px] text-black/30 dark:text-white/30 mt-0.5">{asset.name}</p>
                                </div>
                            </div>
                        </td>
                        <td className="py-4 pr-6 text-right font-mono text-[14px] text-black dark:text-white">
                            {formatNumber(asset.balance, { minimumFractionDigits: 2, maximumFractionDigits: 7 })}
                        </td>
                        <td className="py-4 pr-6 text-right text-[13px] text-black/40 dark:text-white/40">
                            ${asset.price.toFixed(4)}
                        </td>
                        <td className="py-4 text-right font-mono text-[14px] text-black dark:text-white">
                            {formatCurrency(asset.balance * asset.price, "USD")}
                        </td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function Dashboard() {
    const { isConnected, address } = useWallet();
    useRequireWallet();
    const { isAuthenticated, userId, isSigningIn, signIn } = useAuth();
    const { prices: tokenPrices, loading: pricesLoading } = useTokenPrices();
    const { formatCurrency, formatNumber } = useLocale();
    const t = useTranslations();
    const [selectedVault, setSelectedVault] = useState<VaultWithPerf | null>(null);
    const [chartPeriod, setChartPeriod] = useState<ChartPeriod>("1M");
    const { isOffline, lastSynced } = useOfflineStatus();
    const { lastUpdatedAt: wsLastUpdatedAt } = useWebSocketContext();

    // Prefer the socket's own freshness stamp — it is set by the events and
    // HTTP reconciles that actually produced these numbers. useOfflineStatus
    // only knows about browser connectivity, which can look fine while the
    // socket is blackholed.
    const balanceAsOf = useMemo(
        () => (wsLastUpdatedAt !== null ? wsLastUpdatedAt : lastSynced?.getTime() ?? null),
        [wsLastUpdatedAt, lastSynced]
    );

    // Ticks on a timer rather than formatting during render. Without it the
    // line freezes at whatever it said when the socket dropped — which is the
    // one moment it needs to be accurate.
    const balanceAge = useRelativeAge(balanceAsOf, true, 30_000);

    // Live data
    const { vaults, isLoading: vaultsLoading } = useVaults(userId);
    const {
        positions: costBases,
        failed: failedPositions,
        isLoading: positionsLoading,
    } = useVaultPositions(vaults);

    // Wallet balances still come from portfolio-provider (Horizon direct)
    // Wallet balance section commented out — unused for now
    // const { balances } = usePortfolio();

    const positions = useMemo(() => vaults.map(vaultToPosition), [vaults]);


    // Auto sign-in when wallet connects and we have no token yet.
    // Fires at most once per connected address — a failure (rejected signature,
    // network error) must not re-trigger the wallet's sign prompt in a loop.
    // The banner's manual "Sign in" button is the retry path after that.
    const autoSignInAttempted = useRef<string | null>(null);
    useEffect(() => {
        if (!isConnected || !address) {
            autoSignInAttempted.current = null;
            return;
        }
        if (isAuthenticated || isSigningIn) return;
        if (autoSignInAttempted.current === address) return;
        autoSignInAttempted.current = address;
        signIn().catch(() => {}); // non-blocking — banner shows on failure
    }, [isConnected, address, isAuthenticated, isSigningIn, signIn]);

    // Aggregate portfolio metrics from live vaults
    const { balance, yieldEarned, apy } = useMemo(
        () => ({
            balance: sumUsd(vaults, (v) => v.current_balance, tokenPrices),
            yieldEarned: sumUsd(vaults, (v) => v.yield_earned, tokenPrices),
            apy: weightedApy(vaults, tokenPrices),
        }),
        [vaults, tokenPrices]
    );
    const earnings = useMemo(
        () => summarizeEarnings(costBases, tokenPrices),
        [costBases, tokenPrices]
    );
    const totalsLoading = vaultsLoading || pricesLoading;

    const vaultIds = useMemo(() => vaults.map((v) => v.id), [vaults]);

    const greeting = useMemo(() => {
        const hour = new Date().getHours();
        if (hour < 12) return t("dashboard.greeting.morning");
        if (hour < 18) return t("dashboard.greeting.afternoon");
        return t("dashboard.greeting.evening");
    }, [t]);

    if (!isConnected) return null;

    return (
        <AppShell>
            {/* ── Greeting + actions ── */}
            <motion.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3 }}
                className="my-4 flex flex-wrap items-center justify-between gap-4"
            >
                <h1 className="text-[30px] font-semibold text-black dark:text-white tracking-[-0.02em]">
                    {greeting}
                </h1>
                <div className="flex items-center gap-2.5">
                    <Link
                        href="/vaults"
                        className="flex items-center gap-2 rounded-full border border-black/[0.1] dark:border-white/[0.1] bg-white dark:bg-[#100F0F] px-5 py-2.5 text-[13px] font-medium text-black/65 dark:text-white/65 transition-all hover:border-black/20 dark:hover:border-white/20 hover:shadow-sm"
                    >
                        <ArrowDownToLine className="h-3.5 w-3.5" />
                        Deposit
                    </Link>
                    <Link
                        href="/savings"
                        className="flex items-center gap-2 rounded-full border border-black/[0.1] dark:border-white/[0.1] bg-white dark:bg-[#100F0F] px-5 py-2.5 text-[13px] font-medium text-black/65 dark:text-white/65 transition-all hover:border-black/20 dark:hover:border-white/20 hover:shadow-sm"
                    >
                        <PiggyBank className="h-3.5 w-3.5" />
                        Save
                    </Link>
                </div>
            </motion.div>

            {/* Sign-in nudge when wallet connected but not yet signed in */}
            {isConnected && !isAuthenticated && (
                <SignInBanner onSignIn={signIn} isLoading={isSigningIn} />
            )}

            {/* ── Balance + Chart ── */}
            <motion.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3, delay: 0.05 }}
                className="mb-10 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-0 rounded-2xl border border-black/[0.06] dark:border-white/[0.06] bg-white dark:bg-[#100F0F] overflow-hidden"
            >
                {/* Left — balance + stats */}
                <div className="p-8 lg:p-10 flex flex-col justify-between">
                    {totalsLoading ? (
                        <div className="space-y-3">
                            <div className="h-10 w-40 animate-pulse rounded-md bg-black/[0.06] dark:bg-white/[0.06]" />
                            <div className="h-3 w-24 animate-pulse rounded-md bg-black/[0.06] dark:bg-white/[0.06]" />
                        </div>
                    ) : (
                        <div>
                            <p className="text-[42px] font-light leading-none text-black dark:text-white tracking-[-0.02em]" aria-live="polite">
                                <LiveValue label={t("dashboard.totalBalance")}>
                                    {formatCurrency(balance.total, "USD")}
                                </LiveValue>
                            </p>
                            <p className="mt-2 text-[12px] text-black/35 dark:text-white/35 tracking-wide">{t("dashboard.totalBalance")}</p>
                            <UnpricedNote
                                count={balance.unpriced.length}
                                className="mt-1.5 text-amber-700 dark:text-amber-400"
                            />
                            {balanceAge && (
                                <p className="mt-1.5 text-[11px] text-black/25 dark:text-white/25" data-testid="balance-last-updated">
                                    Last updated {balanceAge}
                                </p>
                            )}
                        </div>
                    )}
                    <div className="mt-8 space-y-5">
                        <div className="flex items-center justify-between" title={t("dashboard.positionApyHint")}>
                            <span className="text-[13px] text-black/60 dark:text-white/60">Position APY</span>
                            {totalsLoading ? (
                                <div className="h-4 w-12 animate-pulse rounded bg-black/[0.06] dark:bg-white/[0.06]" />
                            ) : (
                                <span className="text-[13px] font-medium text-black dark:text-white">
                                    {apy === null ? (
                                        <NoValue
                                            reason={t(
                                                balance.unpriced.length > 0
                                                    ? "dashboard.priceUnavailable"
                                                    : "dashboard.noFundedPositions"
                                            )}
                                        />
                                    ) : (
                                        `${formatNumber(apy * 100, TWO_DECIMALS)}%`
                                    )}
                                </span>
                            )}
                        </div>
                        <div className="flex items-center justify-between">
                            <span className="text-[13px] text-black/40 dark:text-white/40">{t("dashboard.totalYieldEarned")}</span>
                            {totalsLoading ? (
                                <div className="h-4 w-16 animate-pulse rounded bg-black/[0.06] dark:bg-white/[0.06]" />
                            ) : (
                                <span className="text-[13px] font-medium text-black dark:text-white">
                                    {formatCurrency(yieldEarned.total, "USD")}
                                </span>
                            )}
                        </div>
                        {!totalsLoading && (
                            <UnpricedNote
                                count={yieldEarned.unpriced.length}
                                className="!mt-1.5 justify-end text-black/50 dark:text-white/50"
                            />
                        )}
                        {vaults.length > 0 && (
                            <EarningsBreakdown
                                summary={earnings}
                                incomplete={failedPositions > 0}
                                isLoading={positionsLoading || pricesLoading}
                            />
                        )}
                    </div>
                </div>

                {/* Right — chart */}
                <div className="border-t lg:border-t-0 lg:border-l border-black/[0.06] dark:border-white/[0.06] p-8 lg:p-10 flex flex-col">
                    <div className="flex items-center justify-end gap-0.5 mb-6" role="tablist" aria-label="Chart period">
                        {CHART_PERIODS.map((p) => (
                            <button
                                key={p}
                                role="tab"
                                aria-selected={chartPeriod === p}
                                onClick={() => setChartPeriod(p)}
                                className={cn(
                                    "rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors",
                                    chartPeriod === p
                                        ? "bg-black/[0.06] dark:bg-white/[0.06] text-black dark:text-white"
                                        : "text-black/60 dark:text-white/60 hover:text-black/80 dark:hover:text-white/80"
                                )}
                            >
                                {p}
                            </button>
                        ))}
                    </div>
                    <div className="flex-1 min-h-[160px] flex items-end" role="img" aria-label="Protocol balance growth over time">
                        <PortfolioChart vaultIds={vaultIds} period={chartPeriod} />
                    </div>
                    <div className="flex items-center gap-2 mt-4">
                        <span className="h-2 w-2 rounded-full bg-indigo-600" aria-hidden="true" />
                        <span className="text-[11px] text-black/60 dark:text-white/60">Balance</span>
                    </div>
                </div>
            </motion.div>

            {positions.length > 0 && (
                <div className="mb-6 space-y-3">
                    {positions.slice(0, 3).map((p) => (
                        <RebalanceSuggestionCard
                            key={p.id}
                            vaultId={p.vaultId}
                            vaultName={p.vaultName}
                        />
                    ))}
                </div>
            )}

            {/* ── Positions ── */}
            <motion.div
                data-tour="vault-list"
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3, delay: 0.1 }}
                className="mb-8 rounded-2xl dash-border bg-white dark:bg-[#100F0F]"
            >
                <div className="flex items-center justify-between px-8 pt-7 pb-0">
                    <h2 className="text-[16px] font-semibold text-black dark:text-white">Positions</h2>
                    <Link
                        href="/vaults"
                        data-tour="deposit-cta"
                        className="text-[12px] text-black/60 dark:text-white/60 transition-colors hover:text-black dark:hover:text-white"
                    >
                        + New Position
                    </Link>
                </div>
                <div className="px-8 pb-8 pt-6">
                    <PositionsTable
                        vaults={vaults}
                        prices={tokenPrices}
                        pricesLoading={pricesLoading}
                        isLoading={vaultsLoading && isAuthenticated}
                        onWithdraw={setSelectedVault}
                    />
                </div>
            </motion.div>

            {/* ── Wallet balance ──
            <motion.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3, delay: 0.15 }}
                className="rounded-2xl dash-border bg-white dark:bg-[#100F0F]"
            >
                <div className="px-8 pt-7">
                    <h2 className="text-[16px] font-semibold text-black dark:text-white">Wallet balance</h2>
                </div>
                <div className="px-8 pb-8 pt-6">
                    <WalletBalanceTable balances={balances} tokenPrices={tokenPrices} />
                </div>
            </motion.div>
            */}

            {/* Withdraw modal — uses existing PortfolioPosition shape */}
            <WithdrawModal
                open={!!selectedVault}
                onClose={() => setSelectedVault(null)}
                position={selectedVault ? vaultToPosition(selectedVault) : null}
            />
        </AppShell>
    );
}

