/**
 * Bug bounty programme definition (#1536) — single source of truth for the
 * website /security page. The full rules live in docs/security/bug-bounty.md;
 * keep the two in sync.
 *
 * GO-LIVE PATH: the programme must be funded before mainnet deposits open
 * (docs/LAUNCH_CHECKLIST.md, item 7). When it is, a maintainer:
 *   1. sets `status` to "live",
 *   2. fills in `platform` (Immunefi listing or the self-hosted intake URL),
 *   3. sets `fundedPoolUsd` and each tier's `minUsd` / `maxUsd`.
 * Until then the page shows the programme as "Pending funding" and never
 * advertises a reward amount that has not been committed.
 */

export type BountyStatus = "pending-funding" | "live";

export type BountySeverity = "Critical" | "High" | "Medium" | "Low";

export interface BountyTier {
  severity: BountySeverity;
  /** What qualifies for this tier. */
  impact: string;
  /** How the reward scales with funds at risk. */
  reward: string;
  /** Floor in USD once funded; null until the maintainers commit an amount. */
  minUsd: number | null;
  /** Ceiling in USD once funded; null until the maintainers commit an amount. */
  maxUsd: number | null;
}

export interface BugBountyProgram {
  status: BountyStatus;
  /** Where reports are submitted once live; null while pending. */
  platform: { name: string; url: string } | null;
  /** Committed reward pool in USD; null while pending. */
  fundedPoolUsd: number | null;
  /** Every payout is capped at this percentage of the affected vault's TVL. */
  tvlCapPercent: number;
  contractsInScope: string[];
  apiInScope: string[];
  outOfScope: string[];
  tiers: BountyTier[];
}

export const bugBounty: BugBountyProgram = {
  status: "pending-funding",
  platform: null,
  fundedPoolUsd: null,
  tvlCapPercent: 10,
  // The launch contract set — keep in sync with the audit scope.
  contractsInScope: [
    "vault",
    "vault_token",
    "allocation_strategy",
    "yield_registry",
    "nester",
    "treasury",
    "timelock",
  ],
  // The API money path: endpoints that move or account for user funds.
  apiInScope: [
    "POST /api/v1/vaults/{id}/deposit",
    "POST /api/v1/vaults/{id}/withdraw",
    "POST /api/v1/vaults/{id}/emergency-withdraw",
    "POST /api/v1/vaults/{id}/rebalance",
    "POST /api/v1/admin/vaults/{id}/rebalance",
    "POST /api/v1/users/savings-goals/deposit",
    "Transaction signing and submission (apps/api/internal/signing, internal/stellar)",
  ],
  outOfScope: [
    "Issues already known, reported, or listed in a published audit report",
    "Testnet-only deployments and third-party protocols Nester integrates with",
    "Attacks requiring a compromised Admin/Upgrader multisig or leaked private keys",
    "Front-end/UI bugs with no impact on funds, auth, or data",
    "Denial of service through volumetric traffic, spam, or social engineering",
  ],
  tiers: [
    {
      severity: "Critical",
      impact:
        "Direct theft or permanent freezing of user or treasury funds; unauthorised minting of vault shares; bypass of on-chain access control.",
      reward: "10% of funds directly at risk",
      minUsd: null,
      maxUsd: null,
    },
    {
      severity: "High",
      impact:
        "Temporary freezing of funds; theft of unclaimed yield; manipulation of accounting, fees, or APY/TVL attestations that misprices deposits or withdrawals.",
      reward: "5% of funds at risk",
      minUsd: null,
      maxUsd: null,
    },
    {
      severity: "Medium",
      impact:
        "Money-path API flaws that let a user act on another account without moving funds; griefing that blocks deposits/withdrawals without loss.",
      reward: "Flat reward",
      minUsd: null,
      maxUsd: null,
    },
    {
      severity: "Low",
      impact:
        "Contract or money-path behaviour that deviates from spec without putting funds at risk.",
      reward: "Flat reward",
      minUsd: null,
      maxUsd: null,
    },
  ],
};

/** Renders a tier's committed USD range, or a placeholder while pending. */
export function formatTierRange(tier: BountyTier): string {
  const usd = (n: number) => `$${n.toLocaleString("en-US")}`;
  if (tier.minUsd !== null && tier.maxUsd !== null) {
    return `${usd(tier.minUsd)} – ${usd(tier.maxUsd)}`;
  }
  if (tier.maxUsd !== null) return `up to ${usd(tier.maxUsd)}`;
  if (tier.minUsd !== null) return `from ${usd(tier.minUsd)}`;
  return "[amount when funded]";
}
