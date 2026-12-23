"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useWallet } from "@/components/wallet-provider";
import { CopyFeedback } from "@/components/ui/copy-feedback";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { NotificationBell } from "@/components/notification-bell";
import { ConnectionStatusBadge } from "@/components/connection-status-badge";
import { truncateAddress, cn } from "@/lib/utils";
import { LogOut, Copy, Check, ChevronDown, Menu, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNetwork } from "@/hooks/useNetwork";
import { motion, AnimatePresence } from "framer-motion";

const NAV_LINKS = [
    { label: "Dashboard", href: "/dashboard" },
    { label: "Vaults", href: "/vaults" },
    { label: "Savings", href: "/savings" },
    { label: "Portfolio", href: "/portfolio" },
];

export function Navbar() {
    const pathname = usePathname();
    const { address, isConnected, disconnect } = useWallet();
    const { currentNetwork } = useNetwork();
    const { copy, status: copyStatus } = useCopyToClipboard();
    const copied = copyStatus === "copied";
    const copyRef = useRef<HTMLDivElement>(null);
    const [showMenu, setShowMenu] = useState(false);
    const [mobileOpen, setMobileOpen] = useState(false);
    const [isScrolled, setIsScrolled] = useState(false);

    useEffect(() => {
        const handleScroll = () => setIsScrolled(window.scrollY > 20);
        window.addEventListener("scroll", handleScroll, { passive: true });
        return () => window.removeEventListener("scroll", handleScroll);
    }, []);

    // Close wallet menu on outside click
    useEffect(() => {
        if (!showMenu) return;
        // Copying leaves the menu open, so its result stays visible.
        const handleClick = (event: MouseEvent) => {
            if (!copyRef.current?.contains(event.target as Node)) setShowMenu(false);
        };
        document.addEventListener("click", handleClick);
        return () => document.removeEventListener("click", handleClick);
    }, [showMenu]);

    // Lock body scroll when mobile menu is open
    useEffect(() => {
        if (mobileOpen) {
            document.documentElement.classList.add("menu-open");
        } else {
            document.documentElement.classList.remove("menu-open");
        }
        return () => document.documentElement.classList.remove("menu-open");
    }, [mobileOpen]);

    // Use prev path state to detect changes instead of effect
    const [prevPath, setPrevPath] = useState(pathname);
    if (pathname !== prevPath) {
        setPrevPath(pathname);
        if (mobileOpen) setMobileOpen(false);
    }

    const copyAddress = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (address) void copy(address);
    };

    return (
        <>
            <nav
                className={cn(
                    "fixed left-0 right-0 z-50 transition-all duration-300 border-b",
                    currentNetwork.id === 'testnet' ? "top-10" : "top-0",
                    isScrolled
                        ? "bg-white/90 backdrop-blur-md border-border shadow-sm py-3"
                        : "bg-white/70 backdrop-blur-sm border-transparent py-4"
                )}
            >
                <div className="mx-auto max-w-7xl px-4 md:px-8 lg:px-12 xl:px-16">
                    <div className="flex items-center justify-between">
                        {/* Logo */}
                        <Link href="/" className="flex items-center gap-2.5">
                            <Image
                                src="/logo.png"
                                alt="Nester"
                                width={36}
                                height={36}
                                className="rounded-xl"
                            />
                            <span className="font-heading text-[15px] font-medium text-foreground">
                                Nester
                            </span>
                        </Link>

                        {/* Desktop nav */}
                        {isConnected && (
                            <div className="hidden md:flex items-center gap-8">
                                {NAV_LINKS.map((item) => (
                                    <Link
                                        key={item.label}
                                        href={item.href}
                                        data-tour={undefined}
                                        className={cn(
                                            "text-[15px] font-medium transition-colors relative py-2",
                                            pathname === item.href
                                                ? "text-foreground"
                                                : "text-foreground/50 hover:text-foreground/80"
                                        )}
                                    >
                                        {item.label}
                                        {pathname === item.href && (
                                            <span className="absolute bottom-0 left-0 right-0 h-0.5 rounded-full bg-foreground/80" />
                                        )}
                                    </Link>
                                ))}
                            </div>
                        )}

                        {/* Right side */}
                        <div className="flex items-center gap-2">
                            {isConnected && address ? (
                                <>
                                    <ConnectionStatusBadge className="hidden md:flex" />
                                    <NotificationBell />

                                    {/* Wallet dropdown (desktop) */}
                                    <div
                                        className="relative hidden md:block"
                                        onClick={(e) => e.stopPropagation()}
                                    >
                                        <button
                                            onClick={() => setShowMenu(!showMenu)}
                                            className="flex items-center gap-2 rounded-full border border-border bg-white dark:bg-[#100F0F] px-4 py-2 transition-all hover:border-black/20 dark:hover:border-white/20 hover:shadow-sm"
                                        >
                                            <div className="h-2 w-2 rounded-full bg-emerald-500" />
                                            <span className="text-sm font-medium text-foreground font-mono">
                                                {truncateAddress(address, 5)}
                                            </span>
                                            <ChevronDown
                                                className={cn(
                                                    "h-3.5 w-3.5 text-muted-foreground transition-transform",
                                                    showMenu && "rotate-180"
                                                )}
                                            />
                                        </button>

                                        <AnimatePresence>
                                            {showMenu && (
                                                <motion.div
                                                    initial={{ opacity: 0, y: 8, scale: 0.96 }}
                                                    animate={{ opacity: 1, y: 0, scale: 1 }}
                                                    exit={{ opacity: 0, y: 8, scale: 0.96 }}
                                                    transition={{ duration: 0.15 }}
                                                    className="absolute right-0 top-full mt-2 w-64 rounded-2xl border border-border bg-white dark:bg-[#100F0F] p-2 shadow-xl shadow-black/8"
                                                >
                                                    <div className="px-3 py-2 mb-1">
                                                        <p className="text-xs text-muted-foreground mb-1">Connected Wallet</p>
                                                        <p className="text-sm font-mono text-foreground/70 break-all">
                                                            {truncateAddress(address, 10)}
                                                        </p>
                                                    </div>
                                                    <div ref={copyRef}>
                                                        <button
                                                            onClick={copyAddress}
                                                            className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-foreground/70 hover:bg-secondary hover:text-foreground transition-colors"
                                                        >
                                                            {copied ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
                                                            {copied ? "Copied!" : "Copy Address"}
                                                        </button>
                                                        <CopyFeedback status={copyStatus} value={address} className="px-3 pb-2.5" />
                                                    </div>
                                                    <Link
                                                        href="/portfolio"
                                                        className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-foreground/70 hover:bg-secondary hover:text-foreground transition-colors"
                                                        onClick={() => setShowMenu(false)}
                                                    >
                                                        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/><polyline points="7 10 10 13 13 10 17 14"/></svg>
                                                        Portfolio
                                                    </Link>
                                                    <button
                                                        onClick={() => { disconnect(); setShowMenu(false); }}
                                                        className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm text-destructive hover:bg-destructive/10 transition-colors"
                                                    >
                                                        <LogOut className="h-4 w-4" />
                                                        Disconnect
                                                    </button>
                                                </motion.div>
                                            )}
                                        </AnimatePresence>
                                    </div>

                                    {/* Mobile hamburger */}
                                    <button
                                        onClick={() => setMobileOpen(!mobileOpen)}
                                        className="md:hidden flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-white dark:bg-[#100F0F] text-foreground/70 transition-colors hover:text-foreground"
                                        aria-label="Toggle menu"
                                    >
                                        {mobileOpen ? <X className="h-4.5 w-4.5" /> : <Menu className="h-4.5 w-4.5" />}
                                    </button>
                                </>
                            ) : (
                                <Link href="/">
                                    <div className="p-0.5 rounded-full border border-black/15 dark:border-white/15">
                                        <button className="rounded-full bg-brand-dark hover:bg-brand-dark/90 px-5 py-2 text-sm font-medium text-white transition-all">
                                            Connect Wallet
                                        </button>
                                    </div>
                                </Link>
                            )}
                        </div>
                    </div>
                </div>
            </nav>

            {/* Mobile drawer */}
            <AnimatePresence>
                {mobileOpen && isConnected && (
                    <>
                        {/* Backdrop */}
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.2 }}
                            className="fixed inset-0 z-40 bg-black/20 backdrop-blur-sm md:hidden"
                            onClick={() => setMobileOpen(false)}
                        />

                        {/* Drawer panel */}
                        <motion.div
                            initial={{ opacity: 0, y: -12 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -12 }}
                            transition={{ duration: 0.2, ease: "easeOut" }}
                            className="fixed left-4 right-4 top-26 z-50 md:hidden rounded-2xl border border-border bg-white dark:bg-[#100F0F] shadow-2xl shadow-black/10 overflow-hidden"
                        >
                            {/* Address */}
                            <div className="px-5 py-4 border-b border-border">
                                <p className="text-[10px] uppercase tracking-widest text-black/40 dark:text-white/40 mb-1">Wallet</p>
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                        <div className="h-2 w-2 rounded-full bg-emerald-500" />
                                        <span className="font-mono text-sm text-black/70 dark:text-white/70">
                                            {address ? truncateAddress(address, 8) : ""}
                                        </span>
                                    </div>
                                    <button onClick={copyAddress} className="text-black/30 dark:text-white/30 hover:text-black/60 dark:hover:text-white/60 transition-colors">
                                        {copied ? <Check className="h-4 w-4 text-emerald-500" /> : <Copy className="h-4 w-4" />}
                                    </button>
                                </div>
                                <CopyFeedback status={copyStatus} value={address ?? ""} className="mt-2" />
                            </div>

                            {/* Nav links */}
                            <div className="px-3 py-3 space-y-0.5">
                                {NAV_LINKS.map((item) => (
                                    <Link
                                        key={item.label}
                                        href={item.href}
                                        className={cn(
                                            "flex items-center justify-between rounded-xl px-4 py-3 text-sm font-medium transition-colors",
                                            pathname === item.href
                                                ? "bg-black dark:bg-blue-600 text-white"
                                                : "text-black/60 dark:text-white/60 hover:bg-black/5 dark:hover:bg-white/5 hover:text-black dark:hover:text-white"
                                        )}
                                    >
                                        {item.label}
                                        {pathname === item.href && (
                                            <span className="h-1.5 w-1.5 rounded-full bg-white/70" />
                                        )}
                                    </Link>
                                ))}
                            </div>

                            {/* Disconnect */}
                            <div className="px-3 pb-3 pt-1 border-t border-border mt-1">
                                <button
                                    onClick={() => { disconnect(); setMobileOpen(false); }}
                                    className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-sm font-medium text-red-500 hover:bg-red-50 transition-colors"
                                >
                                    <LogOut className="h-4 w-4" />
                                    Disconnect
                                </button>
                            </div>
                        </motion.div>
                    </>
                )}
            </AnimatePresence>
        </>
    );
}
