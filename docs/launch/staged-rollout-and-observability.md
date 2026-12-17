# Staged rollout and observability gates

Raise the deposit cap only after each stage has met objective gates:

| Stage | Cap | Minimum dwell | Required evidence |
|---|---:|---:|---|
| 1 | 10,000 USDC | 7 days | no reconciliation-drift alert; no open High finding |
| 2 | 50,000 USDC | 14 days | withdrawal success rate at least 99%; incident review complete |
| 3 | 250,000 USDC | 14 days | zero unresolved money-path alerts; bounty coverage confirmed |
| 4 | 1,000,000 USDC | 30 days | signed go/no-go approval and current recovery drill |

The evidence record must include the cap, start/end timestamps, owner, alert
window, withdrawal sample count, and links to the reconciliation and security
reports. A failed gate pauses the rollout at the current cap.

## Dry-run and logging requirements

The mainnet deployment rehearsal records artifact hashes, initialization state,
multisig ownership, and the expected-state diff without sending production
transactions. Store the output as a dated, redacted artifact; never include
JWTs, Stellar secret seeds, wallet emails, account numbers, or bank details.
The telemetry redaction test must scan representative JSON logs for those
patterns and run in CI before a release is approved.

## RPC retention and failover

Production indexing uses the configured primary and independent secondary RPC
providers. The secondary must provide retention long enough for backfills, be
validated against the same network passphrase, and be exercised in a scheduled
failover drill. Record provider, first/last ledger, lag, and recovery outcome
in the drill artifact so operators can prove that historical events remain
available after an outage.
