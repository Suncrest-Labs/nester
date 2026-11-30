# Account Cipher Key Rotation Tool

This command re-encrypts account cipher ciphertext from one key version to
another, supporting the rotation procedure documented in
`docs/security/key-rotation.md`.

## Usage

```bash
# Dry run: see what would be rotated without making changes
go run ./apps/api/cmd/rotate-cipher --from=v1 --to=v2 --dry-run

# Perform the rotation
go run ./apps/api/cmd/rotate-cipher --from=v1 --to=v2 --batch-size=10
```

## Flags

- `--from=VERSION` (required): Source key version to decrypt with (e.g., `v1`)
- `--to=VERSION` (required): Target key version to encrypt with (e.g., `v2`)
- `--dry-run`: Report what would be re-encrypted without making changes
- `--batch-size=N`: Number of rows to process per transaction (default: 10)

## Prerequisites

1. Both `--from` and `--to` keys must be present in `ACCOUNT_CIPHER_KEYS`
2. The `--to` version must be the active key (`ACCOUNT_CIPHER_ACTIVE_KEY`)
3. Database must be accessible via `DATABASE_DSN`

## Safety

- **Transactional:** Each batch is processed in a single transaction
- **Idempotent:** Safe to run multiple times; skips already-rotated rows
- **No downtime:** Safe to run while traffic is live
- **Verified:** Each row is decrypted with the old key and re-encrypted with
  the new key; version is verified before commit
- **Concurrent-safe:** Uses WHERE conditions to detect concurrent modifications

## Performance

Not yet measured: no rehearsal has been run with this tool. Record the
per-row rate from the first staging dry run and rotation in a copy of
`docs/security/key-rotation-rehearsal-template.md`, and update this section.

## Output

The command logs JSON: a dry-run row count and time estimate, one line per
committed batch (processed, total, percent, rate, ETA), and a completion line
with rows rotated and duration.

## Error Handling

The command will fail with a descriptive error if:
- Either key version is not found in `ACCOUNT_CIPHER_KEYS`
- A row cannot be decrypted (wrong key version, corrupted ciphertext)
- A row cannot be re-encrypted
- Database transaction fails
- A row was modified concurrently (detected via WHERE clause)

All errors abort the current batch transaction, leaving the database unchanged.

## Monitoring

Watch these metrics during rotation:
- `nester_cipher_decrypt_errors_total`: Should stay at 0
- `nester_cipher_encrypt_errors_total`: Should stay at 0

If either spikes, investigate immediately (likely key version mismatch or
premature key removal).

## Rollback

If rotation fails mid-way:
1. Fix the issue (e.g., add missing key back to ACCOUNT_CIPHER_KEYS)
2. Re-run the command; it will skip already-rotated rows
3. Or, manually revert partially-rotated rows (not recommended)

## Post-Rotation Verification

```sql
-- All rows should be on the new version
SELECT secret_key_version, COUNT(*) FROM webhooks GROUP BY secret_key_version;
-- Expected: v2 | <total_count>
--           (no v1 rows)

-- If any v1 rows remain, re-run the rotation command
```

## See Also

- `docs/security/key-rotation.md` - Full rotation runbook
- `docs/security/key-rotation-rehearsal-template.md` - Template for recording a rehearsal
- `scripts/rotate-keys.sh` - Interactive rotation script for operators
