"use client";

import { useWallet, type WalletInfo } from "@/components/wallet-provider";
import { resolvePostConnectPath } from "@/lib/return-to";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowRight, Loader2, AlertCircle, ChevronDown, CheckCircle2, Wallet, ExternalLink } from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { config } from "@/lib/config";
import { truncateAddress } from "@/lib/utils";
import { usePortfolio } from "@/components/portfolio-provider";
import { useNotifications } from "@/components/notifications-provider";
import { useNetwork } from "@/hooks/useNetwork";
import { useDepositPreflight } from "@/hooks/useDepositPreflight";
import { addUsdcTrustline } from "@/lib/stellar/preflight";
import { formatTransactionError } from "@/lib/stellar/errorMessages";

const FEATURED_IDS = config.featuredWallets;
const TESTNET_USDC_FAUCET_URL = "https://faucet.circle.com/";

async function extractFriendbotError(response: Response): Promise<string> {
    try {
        const text = await response.text();
        if (text) {
            try {
                const body = JSON.parse(text) as {
                    detail?: unknown;
                    title?: unknown;
                    message?: unknown;
                };
                const detail =
                    typeof body.detail === "string" && body.detail.trim()
                        ? body.detail.trim()
                        : typeof body.message === "string" && body.message.trim()
                          ? body.message.trim()
                          : typeof body.title === "string" && body.title.trim()
                            ? body.title.trim()
                            : null;
                if (detail) {
                    if (/createAccountAlreadyExist|op_already_exists/i.test(detail)) {
                        return `Account is already funded on testnet (${detail}).`;
                    }
                    return detail;
                }
            } catch {
                return text.trim();
            }
        }
    } catch {
        // Fall back to HTTP status message below
    }
    return `Failed to fund account (HTTP ${response.status}).`;
}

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
    const { balances, refreshBalances } = usePortfolio();
    const { addNotification } = useNotifications();

    const [error, setError] = useState<string | null>(null);
    const [connectingId, setConnectingId] = useState<string | null>(null);
    const [showAll, setShowAll] = useState(false);
    const [isFunding, setIsFunding] = useState(false);
    const [addingTrustline, setAddingTrustline] = useState(false);
    const [trustlineError, setTrustlineError] = useState<string | null>(null);
    // The disconnected screen offers one Connect button; the wallet picker is
    // revealed only after the user asks for it, so a first-time visitor is not
    // handed a grid of wallets they may not have installed.
    const [pickerOpen, setPickerOpen] = useState(false);

    const isTestnet = currentNetwork.id === 'testnet';
    const totalBalance = balances.USDC + balances.XLM + balances.USDT;

    const {
        result: usdcPreflight,
        refresh: refreshPreflight,
        horizonUrl,
        networkPassphrase,
    } = useDepositPreflight({
        address,
        asset: "USDC",
        amount: 0,
        enabled: isConnected && isTestnet && !!address,
    });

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
        if (!address || !isTestnet) return;
        setIsFunding(true);
        try {
            const friendbotUrl = currentNetwork.friendbotUrl || 'https://friendbot.stellar.org';
            const response = await fetch(`${friendbotUrl}?addr=${encodeURIComponent(address)}`);
            if (!response.ok) {
                const reason = await extractFriendbotError(response);
                throw new Error(reason);
            }

            await refreshBalances();
            refreshPreflight();

            addNotification({
                title: "Account Funded",
                message: "Testnet account funded with XLM via Friendbot. Balances refreshed from Horizon.",
                type: "account_funded",
            });
        } catch (err) {
            const message =
                err instanceof Error && err.message
                    ? err.message
                    : "Failed to fund account. Please try again later.";
            addNotification({
                title: "Funding Failed",
                message,
                type: "system_error",
            });
        } finally {
            setIsFunding(false);
        }
    };

    const handleAddUsdcTrustline = async () => {
        if (!address || !isTestnet) return;
        setAddingTrustline(true);
        setTrustlineError(null);
        try {
            await addUsdcTrustline({ horizonUrl, networkPassphrase, address });
            refreshPreflight();
            await refreshBalances();
        } catch (err) {
            setTrustlineError(formatTransactionError(err));
        } finally {
            setAddingTrustline(false);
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
                                    <p className="text-2xl font-light font-heading text-foreground">
                                        ${totalBalance.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </p>
                                </div>

                                {isTestnet && totalBalance === 0 && (
                                    <div className="w-full mb-4">
                                        <button
                                            type="button"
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

                                {isTestnet && usdcPreflight?.status === "no_trustline" && (
                                    <div
                                        data-testid="testnet-usdc-onboarding"
                                        className="w-full mb-4 rounded-xl border border-amber-200 bg-amber-50/80 dark:border-amber-800/60 dark:bg-amber-950/30 p-3.5 text-left"
                                    >
                                        <p className="text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
                                            Friendbot funds XLM only. Add a USDC trustline to receive and deposit testnet USDC.
                                        </p>
                                        <div className="mt-2.5 flex flex-wrap items-center gap-2">
                                            <button
                                                type="button"
                                                onClick={handleAddUsdcTrustline}
                                                disabled={addingTrustline}
                                                className="rounded-lg bg-foreground px-3 py-1.5 text-xs font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-50"
                                            >
                                                {addingTrustline ? "Adding trustline…" : "Add USDC trustline"}
                                            </button>
                                            <a
                                                href={TESTNET_USDC_FAUCET_URL}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="inline-flex items-center gap-1 text-xs font-medium text-brand-purple hover:underline"
                                            >
                                                Get testnet USDC
                                                <ExternalLink className="h-3 w-3" />
                                            </a>
                                        </div>
                                        {trustlineError && (
                                            <p className="mt-2 text-xs text-destructive">{trustlineError}</p>
                                        )}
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