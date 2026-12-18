"use client";

import { AlertTriangle } from "lucide-react";
import { useWallet } from "@/components/wallet-provider";
import { useNetwork } from "@/hooks/useNetwork";
import { networkNameForPassphrase } from "@/lib/stellar/wallet-network";

/**
 * Blocking notice when the connected wallet is on a different network than
 * the app (nester #1773). Deposit and withdraw are disabled while it shows.
 */
export function WalletNetworkBanner() {
  const { networkMismatch, walletPassphrase, recheckWalletNetwork } = useWallet();
  const { currentNetwork } = useNetwork();

  if (!networkMismatch || !walletPassphrase) return null;

  const walletNetwork = networkNameForPassphrase(walletPassphrase);
  const appNetwork = currentNetwork.name;

  return (
    <div
      role="alert"
      data-testid="wallet-network-banner"
      className="mb-6 flex flex-col gap-3 rounded-2xl border border-red-300 bg-red-50 px-5 py-4 text-sm text-red-900 dark:border-red-500/40 dark:bg-red-950/40 dark:text-red-100 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <p>
          Your wallet is on <strong>{walletNetwork}</strong>, but this app is on{" "}
          <strong>{appNetwork}</strong>. Deposits and withdrawals are disabled until the networks match.
          Switch your wallet to {appNetwork}, then check again.
        </p>
      </div>
      <button
        type="button"
        onClick={recheckWalletNetwork}
        className="shrink-0 self-start rounded-full border border-red-400 px-4 py-2 font-medium hover:bg-red-100 dark:hover:bg-red-900/40 sm:self-auto"
      >
        Check again
      </button>
    </div>
  );
}
