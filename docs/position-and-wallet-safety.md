# Position and wallet safety notes

Saving-goal progress and position earnings must be derived from indexed
on-chain shares and deposits, not mutable display-only database fields. The API
should expose the source ledger/version used for the calculation so clients can
show when a value is stale.

API sign-in must request the challenge signature through the connected wallet
adapter. A Freighter-only import is not a valid fallback for xBull, Albedo,
Lobstr, or Hana; wallets that cannot sign arbitrary messages should use the
documented SEP-10 challenge-transaction path.
