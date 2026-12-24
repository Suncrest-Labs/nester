"use client";

import { useEffect, useState } from "react";
import { vaultsApi, type UserVaultPosition } from "@/lib/api/vaults";
import type { ApiVault } from "@/lib/api/client";

export interface VaultCostBasis {
    currency: string;
    costBasis: UserVaultPosition;
}

/**
 * The signed-in user's cost basis in each vault. Reloads whenever `vaults` is
 * refreshed, so it follows the polling in useVaults, but only reports loading
 * when the set of vaults changes. `failed` counts vaults whose position could
 * not be loaded.
 */
export function useVaultPositions(vaults: ApiVault[]) {
    const [state, setState] = useState<{
        loadedFor: string | null;
        positions: VaultCostBasis[];
        failed: number;
    }>({ loadedFor: null, positions: [], failed: 0 });
    const vaultKey = vaults.map((v) => v.id).join(",");

    useEffect(() => {
        let cancelled = false;
        Promise.allSettled(
            vaults.map(async (v) => ({
                currency: v.currency,
                costBasis: await vaultsApi.getMyPosition(v.id),
            }))
        ).then((results) => {
            if (cancelled) return;
            const positions = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
            setState({
                loadedFor: vaultKey,
                positions,
                failed: results.length - positions.length,
            });
        });
        return () => {
            cancelled = true;
        };
    }, [vaults, vaultKey]);

    return {
        positions: state.positions,
        failed: state.failed,
        isLoading: state.loadedFor !== vaultKey,
    };
}
