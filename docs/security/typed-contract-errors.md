# Typed contract errors

Production Soroban paths must not use `unwrap()` for configuration or external
state. Convert missing storage, adapter responses, and arithmetic failures to
the contract's typed error taxonomy; reserve `unwrap()` for test fixtures and
invariants proven by the surrounding branch. This keeps mainnet failures
machine-readable for the API and indexer.
