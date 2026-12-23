"use client";

import { useWallet } from "@/components/wallet-provider";
import { ConnectWallet } from "@/components/connect-wallet";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { resolvePostConnectPath } from "@/lib/return-to";

export default function Home() {
    const { isConnected } = useWallet();
    const router = useRouter();

    // The connected wallet is the only gate. A separate "has onboarded" flag
    // in localStorage used to sit in front of this, which meant a returning
    // user with a live wallet was sent back to the welcome screen whenever
    // that flag was missing or written late.
    //
    // A protected page that found no wallet sends the user here with
    // `?returnTo=<path>`; once connected they go back there (validated as a
    // same-origin path) instead of the dashboard. `replace` keeps Back from
    // landing on this page and bouncing forward again.
    useEffect(() => {
        if (isConnected) {
            router.replace(resolvePostConnectPath(window.location.search));
        }
    }, [isConnected, router]);

    if (isConnected) return null;

    return <ConnectWallet />;
}
