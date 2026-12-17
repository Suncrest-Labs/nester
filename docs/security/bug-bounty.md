# Nester Bug Bounty Programme (#1536)

> **Status: Pending funding.** The programme must be funded and live **before
> mainnet deposits open** (see [`LAUNCH_CHECKLIST.md`](../LAUNCH_CHECKLIST.md),
> item 7). Until then, report issues through [`SECURITY.md`](../../SECURITY.md).
> Valid reports submitted before go-live remain eligible under these tiers.

The website `/security` page renders this programme from
[`apps/website/src/app/security/bug-bounty.ts`](../../apps/website/src/app/security/bug-bounty.ts).
Keep that file and this document in sync.

## Why

`SECURITY.md` covers responsible disclosure, but without a credible, funded
reward a whitehat who finds a vault bug has little incentive to report it
instead of exploiting it. Rewards here scale with the funds at risk, so the
payout for a critical vault bug is competitive with what an exploit would yield.

## Platform

One of:

- **Immunefi** (preferred for discoverability and escrowed payouts). Reports
  go through the Immunefi listing; Immunefi mediates disputes.
- **Self-hosted**. Reports go through GitHub Private Vulnerability Reporting
  or `security@nester.dev`; the Security Council triages and pays from a
  dedicated bounty wallet whose balance is publicly verifiable on-chain.

The chosen platform and its URL are recorded in `bug-bounty.ts` (`platform`) at go-live.

## Scope

### Smart contracts — the launch contract set

`vault`, `vault_token`, `allocation_strategy`, `yield_registry`, `nester`,
`treasury`, `timelock`, as deployed on Stellar Mainnet at the addresses
published in the release notes. Must match the audit scope on the `/security` page.

### API money path

Endpoints and services that move or account for user funds:

| Surface | Path |
| --- | --- |
| Vault deposit | `POST /api/v1/vaults/{id}/deposit` |
| Vault withdraw | `POST /api/v1/vaults/{id}/withdraw` |
| Emergency withdraw | `POST /api/v1/vaults/{id}/emergency-withdraw` |
| Rebalance | `POST /api/v1/vaults/{id}/rebalance`, `POST /api/v1/admin/vaults/{id}/rebalance` |
| Savings-goal split deposit | `POST /api/v1/users/savings-goals/deposit` |
| Signing & submission | `apps/api/internal/signing`, `apps/api/internal/stellar` |

### Out of scope

- Issues already known, reported, or listed in a published audit report.
- Testnet-only deployments and third-party protocols Nester integrates with.
- Attacks requiring a compromised Admin/Upgrader multisig or leaked private keys.
- Front-end/UI bugs with no impact on funds, authentication, or data.
- Volumetric DoS, spam, social engineering, and physical attacks.
- Everything listed as out of scope in [`SECURITY.md`](../../SECURITY.md).

## Severity tiers and rewards

Severity follows impact, not the bug class. Rewards for Critical and High scale
with the funds at risk; Medium and Low are flat.

| Severity | Impact | Reward | Range (USD) |
| --- | --- | --- | --- |
| **Critical** | Direct theft or permanent freezing of user or treasury funds; unauthorised minting of vault shares; bypass of on-chain access control. | 10% of funds directly at risk | `[min]` – `[max]` |
| **High** | Temporary freezing of funds; theft of unclaimed yield; manipulation of accounting, fees, or APY/TVL attestations that misprices deposits or withdrawals. | 5% of funds at risk | `[min]` – `[max]` |
| **Medium** | Money-path API flaws that let a user act on another account without moving funds; griefing that blocks deposits/withdrawals without loss. | Flat | `[amount]` |
| **Low** | Behaviour that deviates from spec without putting funds at risk. | Flat | `[amount]` |

### TVL cap

Every payout is capped at **10% of the affected vault's TVL** at the time the
report is received, and never exceeds the tier maximum or the remaining funded
pool. "Funds at risk" is the amount an attacker could have extracted or frozen
with the reported bug at that time, as reproduced by the Security Council.

### Amounts — to be committed at go-live

The USD ranges above are deliberately left as placeholders. They, the total
funded pool, and the platform are a funding decision for the maintainers and
the Security Council. At go-live:

1. Fund the pool (Immunefi escrow or the self-hosted bounty wallet).
2. Fill in `fundedPoolUsd`, each tier's `minUsd`/`maxUsd`, and `platform` in
   `bug-bounty.ts`, and set `status: "live"`.
3. Replace the placeholders in the table above and the status banner.
4. Tick item 7 in `docs/LAUNCH_CHECKLIST.md`.

## Rules

- One report per vulnerability; the first complete, reproducible report wins.
- Include a proof of concept against a local or forked network — **never test
  against mainnet funds**.
- Do not disclose publicly until a fix is deployed and the disclosure date is
  agreed (see `SECURITY.md` response timeline).
- Payouts are in USDC on Stellar (or via the platform) after the fix ships.
  Reporters may need to pass sanctions/KYC checks required by law.
- Good-faith research under these rules is covered by the safe-harbor
  commitment in `SECURITY.md`.
