"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { NETWORKS, DEFAULT_NETWORK } from "@/lib/networks";
import { readNetworkId } from "@/lib/storageKeys";
import { reportError } from "@/lib/observability/report-error";

interface StellarBalance {
    asset_type: "native" | "credit_alphanum4" | "credit_alphanum12";
    asset_code?: string;
    balance: string;
}

export interface WalletAsset {
    code: string;
    balance: number;
}

function getHorizonUrl(): string {
    // #1233: readNetworkId routes through safeStorage, so a throwing
    // accessor (private browsing, full quota) falls back to
    // DEFAULT_NETWORK's horizonUrl rather than an unguarded read crashing
    // the page.
    const saved = readNetworkId();
    if (saved) return NETWORKS[saved].horizonUrl;
    return DEFAULT_NETWORK.horizonUrl;
}

/** Balances of a Stellar account from Horizon. An unfunded account (404) holds nothing. */
export async function fetchWalletAssets(address: string): Promise<WalletAsset[]> {
    const res = await fetch(`${getHorizonUrl()}/accounts/${address}`);
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`Horizon error: ${res.status}`);
    const data = await res.json();
    return (data.balances ?? []).map((b: StellarBalance) => ({
        code: b.asset_type === "native" ? "XLM" : (b.asset_code ?? "?"),
        balance: parseFloat(b.balance),
    })).sort((a: WalletAsset, b: WalletAsset) => b.balance - a.balance);
}

/**
 * Wallet balances for the connected address.
 *
 * A failed load is reported and surfaced as `error`, never as an empty
 * wallet: React Query keeps the last successful `assets` while a refresh
 * fails, and `refetch` retries.
 */
export function useWalletAssets(address: string | null, networkId: string) {
    const query = useQuery({
        queryKey: ["wallet-assets", networkId, address],
        queryFn: () => fetchWalletAssets(address as string),
        enabled: !!address,
    });

    const { error } = query;
    useEffect(() => {
        if (error) reportError({ error, boundary: "portfolio-wallet-assets" });
    }, [error]);

    return {
        assets: query.data ?? [],
        isFetching: query.isFetching,
        error: query.isError ? "Couldn't load wallet balances." : null,
        refetch: query.refetch,
    };
}
