# Testnet journey configuration

The scheduled deposit/withdraw journey reads its deployed contract and API
identifiers from the `STAGING_PROBE_*` secrets documented in `docs/ci/secrets.md`.
When a testnet reset replaces a contract, update that single secret source
before the next scheduled run; do not hard-code identifiers in the workflow or
probe script. A missing or stale identifier should fail with an actionable
notice and open/update the scheduled-run tracking issue.
