# CareSphere Safe Synthetic Data Merge Utility (`backend/scripts/synthetic-import/`)

Strictly read-only during Phase 2 (`PREPARATION_PHASE_LOCK = true`). Prepares inspection, validation, sanitization, and fail-fast batched insertion to merge the `10,000` synthetic patient records from `excel.zip` into `caresphere_dev_db` without overwriting existing development records, baseline lookups, or sensitive accounts.

## Safety Status (Phase 2 Hardened — Execution Locked)

- `PREPARATION_PHASE_LOCK = true` in `lib/config.js`
- Default execution mode is `--dry-run` (zero database writes).
- Even if `--execute` is accidentally supplied, `import-synthetic-data.js` refuses to write (`exit code 2`) until human review and explicit authorization unlock the phase lock.
- Execution mode uses `createMany({ data: batch })` **without** `skipDuplicates: true` so any unexpected live constraint violation fails immediately rather than silently masking missing rows.
- Each batch (`default = 500`, `max = 1000`) runs inside its own `prisma.$transaction` (`PER_BATCH_ATOMIC_NOT_GLOBALLY_ATOMIC`). Multi-batch runs are **not globally atomic across all 7 models**; if a batch fails mid-run, committed batches are recorded accurately in `--manifest-out` (never marking uninserted/failed batch IDs as imported) and can be cleanly reversed with the scoped rollback SQL in `verify-import.js`.

## Scripts

| Script | Purpose | Database Access |
|---|---|---|
| `inspect-dataset.js` | Reads `excel.zip` in-memory and prints workbook counts, user split, schema mismatches, and sanitization findings without exposing secrets or PII. | None |
| `validate-dataset.js` | Live-DB strict FK validation against `dbSnapshot` (no fallback to Excel catalog sheets in live mode), duplicate PK & `userId` checks, DB child uniqueness checks, all-table `VarChar` & required-field checks, `detailsJson` JSON validation, date validation, and conflict reporting. Supports `--no-db` for offline fixture validation. | Read-only |
| `transform-dataset.js` | Filters strictly to `synthetic-patient-*` + `@example.test` accounts, normalizes canonical mobile numbers, fixes `O−` -> `O-`, strips 4 unsupported `PatientMedicalProfile` columns, marks `MedicalDocument` rows as `METADATA_ONLY`, and computes deterministic skip/ID-mapping reports. | Read-only |
| `import-synthetic-data.js` | Orchestrates `--dry-run` plan reporting and (when unlocked in a future approved phase) fail-fast per-batch `createMany` with strict count assertions and checkpoint manifests. Rejects `--resume-idempotent` cleanly. | Dry-run: Read-only; Execute: Locked |
| `verify-import.js` | Queries read-only counts comparing `synthetic-patient-%` records against preserved baseline records and generates the read-only scoped rollback SQL plan (including `ambulance_requests`). | Read-only |

## Local Configuration (`SYNTHETIC_TEST_PASSWORD`)

Do **not** modify `backend/.env` or hardcode passwords in source files. Configure the shared test password in your shell session only when validating or executing an approved run:

```powershell
# PowerShell (current session only — never commit to .env or Git)
$env:SYNTHETIC_TEST_PASSWORD = "ReplaceWithYourLocalSyntheticTestPassword"
```

Optional bcrypt work factor override (defaults to `10`, valid range `10`–`12`, matching CareSphere `authController.js`):

```powershell
$env:SYNTHETIC_BCRYPT_ROUNDS = "10"
```

## Dry-Run & Read-Only Commands

From `backend/`:

```powershell
# 1. Inspect archive only (no DB access)
node scripts/synthetic-import/inspect-dataset.js

# 2. Offline dry-run validation without DB writes
node scripts/synthetic-import/validate-dataset.js --no-db
node scripts/synthetic-import/import-synthetic-data.js --dry-run --no-db
```

## Future Execution Requirements (Locked Until Approved)

Execution (`--execute`) requires unlocking `PREPARATION_PHASE_LOCK` after human review **plus ALL of**:
1. Pre-import PostgreSQL backup created and verified:
   `pg_dump -U postgres -d caresphere_dev_db -Fc -f backup_pre_synthetic_merge.dump`
2. Explicit target database confirmation (`--target-db=caresphere_dev_db` matching `DATABASE_URL`) — omitting `--target-db` is rejected in execute mode
3. Explicit confirmation token (`--confirm-token=IMPORT_CARESPHERE_SYNTHETIC_DEV`)
4. Unique run ID (`--run-id=synthetic-merge-YYYYMMDD-01`)
5. Backup file path verification (`--backup-verified=backup_pre_synthetic_merge.dump`)
6. `SYNTHETIC_TEST_PASSWORD` configured in session environment
