"use client";

import { useEffect, useState } from "react";
import { AlertCircle, ExternalLink } from "lucide-react";

import { useWallet } from "@/components/wallet-provider";
import { useNetwork } from "@/hooks/useNetwork";
import { fetchPreflightAccount, lacksFeeXlm } from "@/lib/stellar/preflight";

/**
 * Warns on connect when the wallet has no XLM to pay network fees, so an
 * unfunded account learns why before it tries to deposit (#1754).
 */
export function FeeFundingBanner() {
  const { address } = useWallet();
  const { currentNetwork } = useNetwork();
  const [checked, setChecked] = useState<{ key: string; unfunded: boolean } | null>(null);

  const key = address ? `${currentNetwork.id}:${address}` : null;

  useEffect(() => {
    if (!address || !key) return;
    let cancelled = false;
    fetchPreflightAccount(currentNetwork.horizonUrl, address)
      .then((account) => {
        if (!cancelled) setChecked({ key, unfunded: lacksFeeXlm(account) });
      })
      .catch(() => {
        // An unreachable Horizon says nothing about the balance; stay quiet.
      });
    return () => {
      cancelled = true;
    };
  }, [address, key, currentNetwork.horizonUrl]);

  if (!address || !checked || checked.key !== key || !checked.unfunded) return null;

  const friendbotHref =
    currentNetwork.id === "testnet" && currentNetwork.friendbotUrl
      ? `${currentNetwork.friendbotUrl}?addr=${encodeURIComponent(address)}`
      : null;

  return (
    <div
      role="alert"
      data-testid="fee-funding-banner"
      className="mb-6 flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div>
        <p>
          Your wallet needs a small amount of XLM to pay Stellar network fees. Add some XLM before
          depositing.
        </p>
        {friendbotHref && (
          <a
            href={friendbotHref}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="fee-funding-friendbot"
            className="mt-2 inline-flex items-center gap-1.5 font-medium underline underline-offset-2"
          >
            Fund with testnet Friendbot
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        )}
      </div>
    </div>
  );
}
