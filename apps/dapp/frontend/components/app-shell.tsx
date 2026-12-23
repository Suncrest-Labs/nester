"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
    BarChart3,
    CandlestickChart,
    ChevronDown,
    Copy,
    ExternalLink,
    Globe,
    LayoutDashboard,
    LogOut,
    Menu,
    PiggyBank,
    Settings,
    TrendingUp,
    User,
    Vault,
    X,
} from "lucide-react";
import { useWallet } from "@/components/wallet-provider";
import { CopyFeedback } from "@/components/ui/copy-feedback";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { useNetwork } from "@/hooks/useNetwork";
import { truncateAddress, cn } from "@/lib/utils";
import { AnimatePresence, motion } from "framer-motion";
import { SiteFooter } from "@/components/site-footer";
import { NotificationBell } from "@/components/notification-bell";
import { ThemeToggle } from "@/components/theme-toggle";
import { WalletNetworkBanner } from "@/components/wallet-network-banner";

// ── Nav items ────────────────────────────────────────────────────────────────

const SIDEBAR_NAV = [
    { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
    { label: "Savings", href: "/savings", icon: PiggyBank },
    { label: "Yields", href: "/yields", icon: TrendingUp },
    { label: "Markets", href: "/vaults", icon: Vault },
    { label: "Stocks", href: "/stocks", icon: CandlestickChart },
    { label: "Portfolio", href: "/portfolio", icon: BarChart3 },
    { label: "Settings", href: "/settings", icon: Settings },
];

// ── Sidebar ──────────────────────────────────────────────────────────────────

function Sidebar({ bannerOffset }: { bannerOffset: boolean }) {
    const pathname = usePathname();

    return (
        <aside
            className={cn(
                "fixed left-0 bottom-0 z-40 hidden w-[240px] flex-col border-r border-black/[0.06] dark:border-white/10 bg-white dark:bg-[#0A0A0A] lg:flex",
                bannerOffset ? "top-10" : "top-0"
            )}
        >
            {/* Logo */}
            <Link href="/" className="flex items-center gap-3 px-7 pt-7 pb-8">
                <Image
                    src="/logo.png"
                    alt="Nester"
                    width={30}
                    height={30}
                    className="rounded-lg"
                />
                <span className="text-[15px] font-semibold text-black dark:text-white tracking-[-0.01em]">
                    Nester
                </span>
            </Link>

            {/* Nav links */}
            <nav className="flex-1 px-4 space-y-1">
                {SIDEBAR_NAV.map((item) => {
                    const active = pathname === item.href || pathname.startsWith(item.href + "/");
                    return (
                        <Link
                            key={item.href}
                            href={item.href}
                            className={cn(
                                "flex items-center gap-3 rounded-xl px-4 py-3 text-[14px] font-medium transition-colors",
                                active
                                    ? "bg-black/[0.04] text-black dark:bg-white/10 dark:text-white"
                                    : "text-black/60 hover:bg-black/[0.02] hover:text-black/80 dark:text-white/60 dark:hover:bg-white/5 dark:hover:text-white/80"
                            )}
                        >
                            <item.icon className="h-[18px] w-[18px] shrink-0" />
                            {item.label}
                        </Link>
                    );
                })}
            </nav>

            {/* Bottom links */}
            <div className="border-t border-black/[0.06] dark:border-white/10 px-4 py-5 space-y-1">
                <Link
                    href="https://docs.nester.finance"
                    target="_blank"
                    className="flex items-center gap-3 rounded-xl px-4 py-3 text-[14px] font-medium text-black/60 hover:bg-black/[0.02] hover:text-black/80 dark:text-white/60 dark:hover:bg-white/5 dark:hover:text-white/80 transition-colors"
                >
                    <ExternalLink className="h-[18px] w-[18px] shrink-0" />
                    Developer Docs
                </Link>
            </div>
        </aside>
    );
}

// ── TopBar ────────────────────────────────────────────────────────────────────

function TopBar({ bannerOffset }: { bannerOffset: boolean }) {
    const { address, disconnect } = useWallet();
    const [mobileOpen, setMobileOpen] = useState(false);
    const [walletMenuOpen, setWalletMenuOpen] = useState(false);
    const { copy, status: copyStatus } = useCopyToClipboard();
    const copyRef = useRef<HTMLDivElement>(null);
    const pathname = usePathname();

    useEffect(() => {
        if (!walletMenuOpen) return;
        // Copying leaves the menu open, so its result stays visible.
        const handleClick = (event: MouseEvent) => {
            if (!copyRef.current?.contains(event.target as Node)) setWalletMenuOpen(false);
        };
        document.addEventListener("click", handleClick);
        return () => document.removeEventListener("click", handleClick);
    }, [walletMenuOpen]);

    const copyAddress = () => {
        if (address) void copy(address);
    };

    return (
        <>
            <header
                className={cn(
                    "sticky z-30 flex items-center justify-between gap-6 border-b border-black/[0.06] dark:border-white/10 bg-white/80 dark:bg-[#0A0A0A]/90 backdrop-blur-md px-6 py-4 lg:px-10",
                    bannerOffset ? "top-10" : "top-0"
                )}
            >
                {/* Mobile: logo + hamburger */}
                <div className="flex items-center gap-3 lg:hidden">
                    <Link href="/" className="flex items-center gap-2">
                        <Image src="/logo.png" alt="Nester" width={28} height={28} className="rounded-lg" />
                        <span className="text-[14px] font-semibold text-black dark:text-white">Nester</span>
                    </Link>
                </div>

                {/* Spacer so right-side items push to the end */}
                <div className="hidden lg:block flex-1" />

                <div className="flex items-center gap-3">
                    <ThemeToggle />
                    {/* Notification bell */}
                    <NotificationBell />

                    {/* Wallet pill + dropdown */}
                    {address && (
                        <div className="relative" onClick={(e) => e.stopPropagation()}>
                            <button
                                onClick={() => setWalletMenuOpen((prev) => !prev)}
                                className="flex items-center gap-2 rounded-full border border-black/[0.08] dark:border-white/15 px-4 py-2 shrink-0 transition-colors hover:border-black/20 dark:hover:border-white/30"
                            >
                                <div className="h-2 w-2 rounded-full bg-emerald-500" />
                                <span className="text-[13px] font-medium text-black/60 dark:text-white/70 font-mono">
                                    {truncateAddress(address, 5)}
                                </span>
                                <ChevronDown className={cn("h-3 w-3 text-black/30 dark:text-white/40 transition-transform", walletMenuOpen && "rotate-180")} />
                            </button>

                            <AnimatePresence>
                                {walletMenuOpen && (
                                    <motion.div
                                        initial={{ opacity: 0, y: 6, scale: 0.97 }}
                                        animate={{ opacity: 1, y: 0, scale: 1 }}
                                        exit={{ opacity: 0, y: 6, scale: 0.97 }}
                                        transition={{ duration: 0.12 }}
                                        className="absolute right-0 top-full mt-2 w-56 overflow-hidden rounded-xl border border-black/[0.08] dark:border-white/15 bg-white dark:bg-[#0A0A0A] shadow-lg z-50"
                                    >
                                        <div className="px-4 py-3 border-b border-black/[0.06] dark:border-white/10">
                                            <p className="text-[11px] text-black/35 dark:text-white/40">Connected Wallet</p>
                                            <p className="mt-0.5 text-[12px] font-mono text-black/60 dark:text-white/70 truncate">{address}</p>
                                        </div>
                                        <div className="py-1">
                                            <div ref={copyRef}>
                                                <button
                                                    onClick={copyAddress}
                                                    className="flex w-full items-center gap-2.5 px-4 py-2.5 text-[13px] text-black/60 dark:text-white/70 transition-colors hover:bg-black/[0.03] hover:text-black dark:hover:bg-white/10 dark:hover:text-white"
                                                >
                                                    <Copy className="h-3.5 w-3.5" />
                                                    {copyStatus === "copied" ? "Copied!" : "Copy Address"}
                                                </button>
                                                <CopyFeedback status={copyStatus} value={address} className="px-4 pb-2.5" />
                                            </div>
                                            <Link
                                                href="/portfolio"
                                                className="flex w-full items-center gap-2.5 px-4 py-2.5 text-[13px] text-black/60 dark:text-white/70 transition-colors hover:bg-black/[0.03] hover:text-black dark:hover:bg-white/10 dark:hover:text-white"
                                            >
                                                <User className="h-3.5 w-3.5" />
                                                Portfolio
                                            </Link>
                                            <Link
                                                href="/settings"
                                                className="flex w-full items-center gap-2.5 px-4 py-2.5 text-[13px] text-black/60 dark:text-white/70 transition-colors hover:bg-black/[0.03] hover:text-black dark:hover:bg-white/10 dark:hover:text-white"
                                            >
                                                <Settings className="h-3.5 w-3.5" />
                                                Settings
                                            </Link>
                                            <button
                                                onClick={() => disconnect()}
                                                className="flex w-full items-center gap-2.5 px-4 py-2.5 text-[13px] text-red-500/70 transition-colors hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10 dark:hover:text-red-400"
                                            >
                                                <LogOut className="h-3.5 w-3.5" />
                                                Disconnect
                                            </button>
                                        </div>
                                    </motion.div>
                                )}
                            </AnimatePresence>
                        </div>
                    )}
                    {/* Mobile hamburger */}
                    <button
                        onClick={() => setMobileOpen(!mobileOpen)}
                        className="lg:hidden flex h-9 w-9 items-center justify-center rounded-xl border border-black/[0.08] dark:border-white/15 text-black/50 dark:text-white/60"
                    >
                        {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
                    </button>
                </div>
            </header>

            {/* Mobile nav drawer */}
            <AnimatePresence>
                {mobileOpen && (
                    <>
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="fixed inset-0 z-40 bg-black/20 backdrop-blur-sm lg:hidden"
                            onClick={() => setMobileOpen(false)}
                        />
                        <motion.div
                            initial={{ opacity: 0, y: -8 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -8 }}
                            className="fixed left-4 right-4 top-24 z-50 rounded-2xl border border-black/[0.06] dark:border-white/10 bg-white dark:bg-[#0A0A0A] shadow-xl lg:hidden"
                        >
                            <nav className="p-3 space-y-0.5">
                                {SIDEBAR_NAV.map((item) => {
                                    const active = pathname === item.href;
                                    return (
                                        <Link
                                            key={item.href}
                                            href={item.href}
                                            onClick={() => setMobileOpen(false)}
                                            className={cn(
                                                "flex items-center gap-3 rounded-xl px-4 py-3 text-[14px] font-medium transition-colors",
                                                active
                                                    ? "bg-black text-white dark:bg-blue-600"
                                                    : "text-black/60 hover:bg-black/5 dark:text-white/60 dark:hover:bg-white/10"
                                            )}
                                        >
                                            <item.icon className="h-[18px] w-[18px]" />
                                            {item.label}
                                        </Link>
                                    );
                                })}
                            </nav>
                        </motion.div>
                    </>
                )}
            </AnimatePresence>
        </>
    );
}

// ── AppShell ─────────────────────────────────────────────────────────────────

export function AppShell({ children }: { children: React.ReactNode }) {
    const { currentNetwork } = useNetwork();
    const bannerOffset = currentNetwork.id === "testnet";

    return (
        <div className="min-h-screen bg-[#fafafa] dark:bg-[#0A0A0A]">
            <Sidebar bannerOffset={bannerOffset} />
            <div className="flex min-h-screen flex-col lg:ml-[240px]">
                <TopBar bannerOffset={bannerOffset} />
                <main className="mx-auto w-full max-w-[1120px] flex-1 px-8 pt-10 pb-8 lg:px-16 lg:pt-14 lg:pb-12">
                    <WalletNetworkBanner />
                    {children}
                </main>
                <SiteFooter />
            </div>
        </div>
    );
}
