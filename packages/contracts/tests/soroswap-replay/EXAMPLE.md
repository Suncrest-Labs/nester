# Deposit and withdraw 10 USDC through the Soroswap adapter

[The replay](tests/deposit.rs) runs a locally built Nester adapter against
the Soroswap router, factory and XLM/USDC pair from [Mainnet ledger
66,046,117](https://horizon.stellar.org/ledgers/66046117). Each test starts
from a fresh copy of the same reserves. No transaction is submitted.

## What the router pulls

The adapter previously transferred 5 USDC to the pair before calling the
router. The router then tried to transfer those tokens from the adapter
and the host rejected the nested call. The old mock only moved reserves
and paid out the other token, so the native test missed that second debit.

The [adapter](../../contracts/adapter_soroswap/src/lib.rs) now authorizes
the exact transfers to the pair. The amount of XLM the router uses depends
on the reserves **after** the swap.

| Step | Result in this snapshot |
| --- | --- |
| Swap 5 USDC | 41.6950770 XLM received |
| Add liquidity | 5 USDC and 41.6374378 XLM used, leaving 0.0576392 XLM |
| LP credited to the adapter | 121,802,663 raw units, matching the direct router call |
| Position value after deposit | 9.9999999 USDC in LP plus 0.0069215 USDC in unused XLM at the pool ratio |
| Redeem the full position | 9.9701752 USDC credited to the vault, zero LP and XLM left on the adapter |

The 10.0069214 USDC estimate uses the reserve ratio before redemption.
The payout reflects the actual swap back to USDC, including fees and price
impact. The reported position value falls to zero after withdrawal.

The test first asks for one extra LP unit. The adapter returns
`SlippageExceeded`, the vault retains all 10 USDC and both reserves stay
unchanged. The next deposit succeeds at the exact minimum.

A funded local account stands in for the vault. The host records only
that account as an external authorizer on deposit and withdrawal. The
test mocks account authorization and does not exercise a live vault or
verify signatures.

## Run locally

From `packages/contracts`, build with the repository's Rust 1.82 toolchain.
Optimize the Wasm as in the repository's deployment scripts. Use a recent
Rust toolchain for the standalone Protocol 30 test (tested with 1.98.0).

```sh
cargo build --locked -p adapter-soroswap-contract --release --target wasm32-unknown-unknown
stellar contract optimize \
  --wasm target/wasm32-unknown-unknown/release/adapter_soroswap.wasm \
  --wasm-out target/wasm32-unknown-unknown/release/adapter_soroswap.optimized.wasm
cd tests/soroswap-replay
cargo +1.98.0 fetch --locked
cargo +1.98.0 test --locked --offline
```

[Kanatoko](https://crates.io/crates/kanatoko) loads the stored ledger state
and runs the locally built adapter in memory. The fixture includes the
deployed [Soroswap contracts](https://github.com/soroswap/core)
([Apache-2.0](fixtures/LICENSE-APACHE)). The replay is separate from the SDK 21
workspace and uses its own lockfile.
