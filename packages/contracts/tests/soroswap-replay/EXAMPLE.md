# A 10 USDC deposit through the Soroswap adapter

[The native test](../../contracts/adapter_soroswap/src/test.rs) expects
the adapter to swap half the deposit and receive LP units. The
[mock router](../../libs/test_utils/src/mocks/soroswap_router.rs)
updates the reserves after the adapter has transferred tokens to the pair.

[This replay](tests/deposit.rs) uses the current adapter Wasm with the
Soroswap router, factory and XLM/USDC pair from
[Mainnet ledger 66,044,151](https://horizon.stellar.org/ledgers/66044151).
A local account stands in for the vault. Its balances, USDC trustline and
authorization are set up locally. No transaction is submitted.

## Observed behavior

1. The adapter sends 5 USDC to the pair before invoking the router. The
   router also requests a USDC transfer from the adapter. The nested
   transfer fails authorization in this replay. The outer call aborts,
   leaving the vault with its 10 USDC and both reserves unchanged.
2. With the original reserves, the local account calls the same router
   directly. It exchanges 5 USDC for 41.5613774 XLM. Adding liquidity uses
   the remaining 5 USDC and 41.5042101 XLM. The pair credits 121,610,470
   raw LP units to the account.

The test pins the rollback and the successful control. It currently
reproduces the mismatch. A settlement fix should replace the rejection
assertion with a check of the adapter's minted LP balance.
The direct control uses account authorization and does not establish
contract-to-contract authorization for the adapter.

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
([Apache-2.0](fixtures/LICENSE-APACHE)). The SDK 21 contracts workspace
and its lockfile are unchanged.
