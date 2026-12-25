"use client";

import { useWallet, type WalletInfo } from "@/components/wallet-provider";
import { resolvePostConnectPath } from "@/lib/return-to";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowRight, Loader2, AlertCircle, ChevronDown, CheckCircle2, Wallet } from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { config } from "@/lib/config";
import { truncateAddress } from "@/lib/utils";
import { usePortfolio } from "@/components/portfolio-provider";
import { useNotifications } from "@/components/notifications-provider";
import { useNetwork } from "@/hooks/useNetwork";
import { useTokenPrices } from "@/hooks/useTokenPrices";
import { useLocale } from "@/context/locale-context";
import { calculatePortfolioUsdSummary } from "@/lib/portfolio";

const FEATURED_IDS = config.featuredWallets;

function WalletGridCard({
    wallet,
    onSelect,
    isConnecting,
    connectingId,
}: {
    wallet: WalletInfo;
    onSelect: (id: string) => void;
    isConnecting: boolean;
    connectingId: string | null;
}) {
    const isThisConnecting = isConnecting && connectingId === wallet.id;

    return (
        <button
            onClick={() => onSelect(wallet.id)}
            disabled={isConnecting}
            className="group flex h-[84px] w-full flex-col items-center justify-center gap-2 rounded-xl border border-border bg-white dark:bg-[#100F0F] transition-all hover:-translate-y-[2px] hover:border-black/20 dark:hover:border-white/20 hover:shadow-sm disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.97]"
        >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-secondary/60 overflow-hidden">
                {isThisConnecting ? (
                    <Loader2 className="h-4 w-4 animate-spin text-brand-purple" />
                ) : wallet.icon ? (
                    <img
                        src={wallet.icon}
                        alt={wallet.name}
                        width={22}
                        height={22}
                        className="h-5.5 w-5.5 object-contain"
                    />
                ) : (
                    <div className="h-5 w-5 rounded-full bg-muted" />
                )}
            </div>
            <p className="text-sm font-medium text-foreground">{wallet.name}</p>
        </button>
    );
}

function WalletListItem({
    wallet,
    onSelect,
    isConnecting,
    connectingId,
}: {
    wallet: WalletInfo;
    onSelect: (id: string) => void;
    isConnecting: boolean;
    connectingId: string | null;
}) {
    const isThisConnecting = isConnecting && connectingId === wallet.id;

    return (
        <button
            onClick={() => onSelect(wallet.id)}
            disabled={isConnecting}
            className="group flex w-full items-center gap-3 rounded-xl border border-border bg-white dark:bg-[#100F0F] p-3 transition-all hover:border-black/20 dark:hover:border-white/20 hover:shadow-sm disabled:opacity-50 disabled:cursor-not-allowed min-h-[52px] active:scale-[0.98]"
        >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-secondary overflow-hidden">
                {wallet.icon ? (
                    <img
                        src={wallet.icon}
                        alt={wallet.name}
                        width={20}
                        height={20}
                        className="h-5 w-5 object-contain"
                    />
                ) : (
                    <div className="h-5 w-5 rounded-full bg-muted" />
                )}
            </div>
            <p className="flex-1 text-left text-sm font-medium text-foreground">
                {wallet.name}
            </p>
            <div className="shrink-0">
                {isThisConnecting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-purple" />
                ) : (
                    <ArrowRight className="h-3.5 w-3.5 text-muted-foreground/40 transition-all group-hover:translate-x-0.5 group-hover:text-foreground" />
                )}
            </div>
        </button>
    );
}

export function ConnectWallet() {
    const router = useRouter();
    const { currentNetwork } = useNetwork();
    const { connect, isConnecting, wallets, walletsLoaded, isConnected, address, disconnect } = useWallet();
    const { balances, applyBalanceUpdate } = usePortfolio();
    const { addNotification } = useNotifications();
    const { prices: tokenPrices, loading: pricesLoading } = useTokenPrices();
    const { formatCurrency, formatNumber } = useLocale();

    const [error, setError] = useState<string | null>(null);
    const [connectingId, setConnectingId] = useState<string | null>(null);
    const [showAll, setShowAll] = useState(false);
    const [isFunding, setIsFunding] = useState(false);
    // The disconnected screen offers one Connect button; the wallet picker is
    // revealed only after the user asks for it, so a first-time visitor is not
    // handed a grid of wallets they may not have installed.
    const [pickerOpen, setPickerOpen] = useState(false);

    const isTestnet = currentNetwork.id === 'testnet';
    const portfolioSummary = calculatePortfolioUsdSummary(balances, tokenPrices);

    const handleSelect = async (walletId: string) => {
        setError(null);
        setConnectingId(walletId);
        try {
            await connect(walletId);
        } catch (err) {
            setError(
                err instanceof Error ? err.message : "Failed to connect wallet"
            );
        } finally {
            setConnectingId(null);
        }
    };

    const fundTestnetAccount = async () => {
        if (!address) return;
        setIsFunding(true);
        try {
            const friendbotUrl = currentNetwork.friendbotUrl || 'https://friendbot.stellar.org';
            const response = await fetch(`${friendbotUrl}?addr=${address}`);
            if (!response.ok) throw new Error("Failed to fund account");
            
            // Give 10000 USDC and 1000 XLM for testing
            applyBalanceUpdate("USDC", balances.USDC + 10000);
            applyBalanceUpdate("XLM", balances.XLM + 1000);
            
            addNotification({
                title: "Account Funded",
                message: "Account funded successfully via Friendbot",
                type: "deposit_confirmed"
            });
        } catch (err) {
            addNotification({
                title: "Funding Failed",
                message: "Failed to fund account. Please try again later.",
                type: "deposit_confirmed"
            });
            console.error(err);
        } finally {
            setIsFunding(false);
        }
    };

    const handleContinue = () => {
        router.push(resolvePostConnectPath(window.location.search));
    };

    const sorted = [...wallets].sort((a, b) => {
        if (a.isAvailable && !b.isAvailable) return -1;
        if (!a.isAvailable && b.isAvailable) return 1;
        return 0;
    });

    const featured = FEATURED_IDS.map((id) => sorted.find((w) => w.id === id)).filter(
        (w): w is WalletInfo => !!w
    );

    const remaining = sorted.filter((w) => !FEATURED_IDS.includes(w.id));

    return (
        <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden px-4 bg-background">
            <div className="pointer-events-none absolute inset-0">
                <div className="absolute -left-40 -top-40 h-[600px] w-[600px] rounded-full bg-brand-purple/[0.04] blur-[120px]" />
                <div className="absolute -bottom-40 -right-40 h-[500px] w-[500px] rounded-full bg-brand-cyan/[0.04] blur-[120px]" />
                <div
                    className="absolute inset-0 opacity-[0.025]"
                    style={{
                        backgroundImage:
                            "linear-gradient(hsl(var(--foreground)) 1px, transparent 1px), linear-gradient(90deg, hsl(var(--foreground)) 1px, transparent 1px)",
                        backgroundSize: "60px 60px",
                    }}
                />
            </div>

            <motion.div
                initial={{ opacity: 0, y: 30 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.8, ease: [0.25, 1, 0.5, 1] }}
                className="relative z-10 flex w-full max-w-sm sm:max-w-md flex-col items-center"
            >
                <motion.h1
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.6, delay: 0.2 }}
                    className="mb-3 text-center font-heading text-2xl font-light tracking-tight text-foreground sm:text-3xl md:text-4xl"
                >
                    Connect wallet
                    <br />
                    to start earning
                </motion.h1>

                <motion.p
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.6, delay: 0.3 }}
                    className="mb-6 sm:mb-8 max-w-sm text-center text-sm sm:text-base text-muted-foreground leading-relaxed px-2"
                >
                    Deposit into a Smart Vault and earn optimized on-chain
                    yield. Non-custodial — you keep your keys.
                </motion.p>

                {/* Wallet Card */}
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.6, delay: 0.4 }}
                    className="w-full"
                >
                    <div className="rounded-2xl sm:rounded-3xl border border-border bg-white dark:bg-[#100F0F] px-4 sm:px-6 py-5 shadow-xl shadow-black/[0.03]">
                        {isConnected ? (
                            <div className="flex flex-col items-center">
                                <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-emerald-50 text-emerald-500">
                                    <CheckCircle2 className="h-8 w-8" />
                                </div>
                                <h3 className="text-lg font-medium text-foreground mb-1">Wallet Connected</h3>
                                <div className="flex items-center gap-2 mb-6">
                                    <span className="text-sm font-mono text-muted-foreground bg-secondary px-3 py-1 rounded-full">
                                        {address ? truncateAddress(address) : ""}
                                    </span>
                                    <span className="text-xs font-medium text-brand-purple bg-brand-purple/10 px-2 py-1 rounded-full uppercase tracking-wider">
                                        {isTestnet ? "Testnet" : "Mainnet"}
                                    </span>
                                </div>

                                <div className="w-full rounded-2xl border border-border bg-secondary/30 p-4 mb-6 text-center">
                                    <p className="text-sm text-muted-foreground mb-1">Available Balance</p>
                                    <p className="text-2xl font-light font-heading text-foreground" data-testid="wallet-total-usd">
                                        {pricesLoading && !portfolioSummary.isEmpty
                                            ? "Loading..."
                                            : formatCurrency(portfolioSummary.totalUsd, "USD")}
                                    </p>
                                    {portfolioSummary.assets.length > 0 && (
                                        <ul className="mt-3 space-y-1 border-t border-border/60 pt-3 text-xs text-muted-foreground" data-testid="wallet-asset-balances">
                                            {portfolioSummary.assets.map((asset) => (
                                                <li key={asset.symbol} className="flex items-center justify-between">
                                                    <span className="font-mono text-foreground">
                                                        {formatNumber(asset.balance, { maximumFractionDigits: 7 })} {asset.symbol}
                                                    </span>
                                                    <span>
                                                        {asset.usdValue !== null
                                                            ? formatCurrency(asset.usdValue, "USD")
                                                            : pricesLoading
                                                                ? "Loading..."
                                                                : "Price unavailable"}
                                                    </span>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                    {!pricesLoading && portfolioSummary.unpricedAssets.length > 0 && (
                                        <p className="mt-2 text-xs text-amber-600 dark:text-amber-400" data-testid="unpriced-assets-notice">
                                            Excludes unpriced assets: {portfolioSummary.unpricedAssets.join(", ")}
                                        </p>
                                    )}
                                </div>

                                {portfolioSummary.isEmpty && isTestnet && (
                                    <div className="w-full mb-4">
                                        <button
                                            onClick={fundTestnetAccount}
                                            disabled={isFunding}
                                            className="w-full flex items-center justify-center gap-2 rounded-xl border border-brand-purple/30 bg-brand-purple/5 px-4 py-3 text-sm font-medium text-brand-purple transition-colors hover:bg-brand-purple/10 disabled:opacity-50"
                                        >
                                            {isFunding ? (
                                                <Loader2 className="h-4 w-4 animate-spin" />
                                            ) : (
                                                <Wallet className="h-4 w-4" />
                                            )}
                                            {isFunding ? "Funding..." : "Fund with Friendbot"}
                                        </button>
                                    </div>
                                )}

                                <div className="flex w-full gap-3">
                                    <button
                                        onClick={disconnect}
                                        className="flex-1 rounded-xl border border-border bg-white dark:bg-[#100F0F] px-4 py-3 text-sm font-medium text-foreground transition-colors hover:bg-secondary"
                                    >
                                        Disconnect
                                    </button>
                                    <button
                                        onClick={handleContinue}
                                        className="flex-1 rounded-xl bg-foreground px-4 py-3 text-sm font-medium text-background transition-transform hover:scale-[1.02] active:scale-[0.98]"
                                    >
                                        Continue
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <>
                                {!pickerOpen ? (
                                    <button
                                        type="button"
                                        onClick={() => setPickerOpen(true)}
                                        className="flex w-full items-center justify-center gap-2 rounded-xl bg-foreground px-5 py-3.5 text-sm font-medium text-background transition-transform hover:scale-[1.02] active:scale-[0.98] min-h-[44px]"
                                    >
                                        <Wallet className="h-4 w-4" />
                                        Connect
                                    </button>
                                ) : !walletsLoaded ? (
                            <div className="flex items-center justify-center py-12">
                                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                            </div>
                        ) : (
                            <>

                                <div className="grid w-full grid-cols-3 gap-2 sm:gap-3 mb-3">
                                    {featured.map((wallet, i) => (
                                        <motion.div
                                            key={wallet.id}
                                            initial={{ opacity: 0, y: 8 }}
                                            animate={{ opacity: 1, y: 0 }}
                                            transition={{
                                                duration: 0.3,
                                                delay: 0.5 + i * 0.06,
                                            }}
                                        >
                                            <WalletGridCard
                                                wallet={wallet}
                                                onSelect={handleSelect}
                                                isConnecting={isConnecting}
                                                connectingId={connectingId}
                                            />
                                        </motion.div>
                                    ))}
                                </div>

                                {remaining.length > 0 && (
                                    <motion.button
                                        initial={{ opacity: 0 }}
                                        animate={{ opacity: 1 }}
                                        transition={{ delay: 0.7 }}
                                        onClick={() => setShowAll(!showAll)}
                                        className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-border py-3 text-xs font-medium text-muted-foreground transition-all hover:border-black/20 dark:hover:border-white/20 hover:text-foreground min-h-[44px]"
                                    >
                                        {showAll
                                            ? "Show less"
                                            : `More wallets (${remaining.length})`}
                                        <ChevronDown
                                            className={`h-3.5 w-3.5 transition-transform ${showAll ? "rotate-180" : ""
                                                }`}
                                        />
                                    </motion.button>
                                )}

                                {/* Expanded list */}
                                <AnimatePresence>
                                    {showAll && (
                                        <motion.div
                                            initial={{ opacity: 0, height: 0 }}
                                            animate={{ opacity: 1, height: "auto" }}
                                            exit={{ opacity: 0, height: 0 }}
                                            transition={{ duration: 0.25 }}
                                            className="overflow-hidden"
                                        >
                                            <div className="mt-3 space-y-2">
                                                {remaining.map((wallet, i) => (
                                                    <motion.div
                                                        key={wallet.id}
                                                        initial={{ opacity: 0, y: 6 }}
                                                        animate={{ opacity: 1, y: 0 }}
                                                        transition={{
                                                            duration: 0.2,
                                                            delay: i * 0.03,
                                                        }}
                                                    >
                                                        <WalletListItem
                                                            wallet={wallet}
                                                            onSelect={handleSelect}
                                                            isConnecting={isConnecting}
                                                            connectingId={connectingId}
                                                        />
                                                    </motion.div>
                                                ))}
                                            </div>
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </>
                        )}

                        {/* Error */}
                        <AnimatePresence>
                            {error && (
                                <motion.div
                                    initial={{ opacity: 0, height: 0 }}
                                    animate={{ opacity: 1, height: "auto" }}
                                    exit={{ opacity: 0, height: 0 }}
                                    className="overflow-hidden"
                                >
                                    <div className="mt-3 flex items-start gap-2 rounded-xl bg-destructive/10 border border-destructive/20 px-4 py-3">
                                        <AlertCircle className="h-4 w-4 shrink-0 text-destructive mt-0.5" />
                                        <p className="text-sm text-destructive">{error}</p>
                                    </div>
                                </motion.div>
                            )}
                        </AnimatePresence>
                            </>
                        )}
                    </div>
                </motion.div>

                {/* Footer */}
                <motion.p
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.6, delay: 0.9 }}
                    className="mt-6 text-center text-xs text-muted-foreground leading-relaxed px-4"
                >
                    By connecting, you agree to Nester&apos;s{" "}
                    <span className="text-foreground/70 hover:text-foreground cursor-pointer transition-colors">
                        Terms of Service
                    </span>
                </motion.p>
            </motion.div>
        </div>
    );
}