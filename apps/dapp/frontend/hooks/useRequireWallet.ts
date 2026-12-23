"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useWallet, type WalletStatus } from "@/components/wallet-provider";
import { buildReturnToHref } from "@/lib/return-to";

export interface RequireWalletResult {
    /** True once a wallet is connected; protected content may render. */
    isConnected: boolean;
    status: WalletStatus;
}

/**
 * Guards a page behind a connected wallet.
 *
 * While a saved session is still being restored it does nothing, so a hard
 * refresh or a deep link keeps the user where they are. Once restore has
 * finished without a wallet, it replaces the current entry with the landing
 * page and remembers the current path and query in `returnTo`.
 */
export function useRequireWallet(): RequireWalletResult {
    const { isConnected, status } = useWallet();
    const router = useRouter();
    const pathname = usePathname();

    useEffect(() => {
        if (status !== "disconnected") return;
        const search = typeof window === "undefined" ? "" : window.location.search;
        router.replace(buildReturnToHref(`${pathname ?? "/"}${search}`));
    }, [status, pathname, router]);

    return { isConnected, status };
}
