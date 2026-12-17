# Administrative safety controls

This note records the minimum safety boundaries for privileged operations. The
runtime implementation should keep these checks close to the boundary where a
request is accepted, and should fail closed without returning financial or
credential data.

## Contract administration (#1420)

The configured administrator must be a usable, non-zero address. Admin update
flows must reject attempts to set the administrator to the contract itself, a
burn address, or an empty value. A failed update must leave the previous admin
unchanged; renouncing administration should be an explicit, separately gated
operation rather than an accidental side effect of a normal update.

## Balance discrepancy support (#1416)

Support adjustments require a bounded, authenticated endpoint with a strict
amount/reason schema. Every request should be rate-limited per operator and
vault, require a second approval before applying a non-zero correction, and
write an append-only audit event containing actor, target, reason, before/after
values, and approval identifiers. Responses must expose a request id, not
salary, employee, or wallet secrets.

## Mainnet webhook destinations (#1414)

Mainnet webhook registration and delivery must use an HTTPS destination that
passes DNS/IP SSRF validation at both registration time and send time. The
production allowlist should be explicit and configuration-backed; redirects
must not escape the allowlist. Private, loopback, link-local, multicast,
unspecified, and metadata addresses are always rejected. A destination change
must be revalidated before it is persisted.

## Audit coverage (#1323)

All admin mutations (pause/unpause, allocation changes, rebalance controls,
template changes, and support adjustments) must emit an audit record only after
the mutation commits. The record should include the actor, target, action,
request id, and redacted before/after summaries. Audit writes must not include
tokens, private keys, raw salary data, or complete webhook secrets.

