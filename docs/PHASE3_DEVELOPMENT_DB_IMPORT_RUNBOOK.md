# CareSphere Phase 3 — Development Database Import Execution Runbook & Approval Checklist

- **Status:** Planning Complete — **Execution Strictly Locked (`PREPARATION_PHASE_LOCK = true`)**
- **Selected Target Database:** `caresphere_dev_db` (`localhost:5432`, schema `public`)
- **Source Archive:** `C:\Users\lenovo\Downloads\excel.zip` (`28` workbooks, `70,000` validated synthetic rows across `7` models)
- **Predecessor Verification:** Phase 2.4 Rehearsal Verdict **READY** (pending human sign-off below)

> [!CAUTION]
> **DO NOT RUN `--execute` WITHOUT EXPLICIT HUMAN AUTHORIZATION.**
> `PREPARATION_PHASE_LOCK` in [backend/scripts/synthetic-import/lib/config.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/scripts/synthetic-import/lib/config.js#L11) MUST stay `true` until every item in Section 7 ("Pre-Execution Approval Checklist") is verified and signed off. Never print or commit database URLs, credentials, passwords, or hashes.

---

## 1. Implementation Verification Summary

Verified against current repository source files before execution planning:
- [backend/scripts/synthetic-import/lib/config.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/scripts/synthetic-import/lib/config.js): `PREPARATION_PHASE_LOCK = true`, `REQUIRED_TARGET_DB = "caresphere_dev_db"`, `REQUIRED_CONFIRM_TOKEN = "IMPORT_CARESPHERE_SYNTHETIC_DEV"`, `DEFAULT_BATCH_SIZE = 500`, `MAX_BATCH_SIZE = 1000`, `SYNTHETIC_INSERT_ORDER = ["User", "UserProfile", "PatientMedicalProfile", "MedicalRecord", "MedicalDocument", "Prescription", "AppointmentRequest"]`.
- [backend/scripts/synthetic-import/validate-dataset.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/scripts/synthetic-import/validate-dataset.js): `live-db-strict` validation enforces live DB FKs only, duplicate PKs across all `7` models, `@unique` `userId` checks (`UserProfile`, `PatientMedicalProfile`), full `VarChar` bounds, `detailsJson` JSON syntax, and required date parsing.
- [backend/scripts/synthetic-import/import-synthetic-data.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/scripts/synthetic-import/import-synthetic-data.js): `--dry-run` default; per-batch `createMany({ data: batch })` without `skipDuplicates: true`; strict `actualCount === batch.length` check (`BatchInsertMismatchError`); progressive `FAILED_MID_RUN` / `EXECUTE_COMPLETE` manifest output.
- [backend/scripts/synthetic-import/verify-import.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/scripts/synthetic-import/verify-import.js): Read-only baseline/synthetic counter and scoped rollback SQL plan including `ambulance_requests` through `users`.
- [backend/src/repositories/medicalRecordRepository.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/repositories/medicalRecordRepository.js): Implemented Phase 3.2 central safeguard (`isSyntheticPatientIdentifier`, `isSyntheticPatientRecord`, `isSyntheticEmergencyLookupAllowed`) inside `createEmergencyBreakGlassAccess` blocking synthetic patients by default and unconditionally in production.
- [backend/tests/synthetic-import.test.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/tests/synthetic-import.test.js): `13` passing unit, dry-run, mismatch-recovery, guard, and isolation tests.
- [backend/tests/emergency-access-safeguard.test.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/tests/emergency-access-safeguard.test.js): `8` passing isolated HTTP + mock-Prisma regression tests verifying Phase 3.2 safeguard rules.

---

## 2. Exact PowerShell Execution Procedure & Fresh Pre-Execution Validation

Perform every step in Windows PowerShell from an **uncommitted artifact directory outside Git-tracked project paths** (`$env:USERPROFILE\caresphere-import-artifacts`).

> [!IMPORTANT]
> **A previous successful dry run (including Phase 2.4 or earlier rehearsals) is NOT sufficient authorization for a later import.** Every operator MUST run the full **11-point Fresh Pre-Execution Validation** immediately prior to execution.

### Step 2.1 — Disable PowerShell Secret History Leakage & Confirm Repo / Lock State
Before entering any database credential or `SYNTHETIC_TEST_PASSWORD`:
```powershell
# Prevent accidental secret persistence via transcript or PSReadLine command history in this session
Stop-Transcript -ErrorAction SilentlyContinue | Out-Null
if (Get-Module -Name PSReadLine) { Set-PSReadLineOption -HistorySaveStyle SaveNothing }

Set-Location "C:\Users\lenovo\OneDrive\Documents\GitHub\CareSphere"
git branch --show-current
git status --short
```
Confirm `PREPARATION_PHASE_LOCK = true` in [backend/scripts/synthetic-import/lib/config.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/scripts/synthetic-import/lib/config.js#L11) **before** human authorization is requested.

### Step 2.2 — Confirm Prisma Migrations & Fresh Read-Only Target Baseline (`caresphere_dev_db`)
```powershell
Set-Location "C:\Users\lenovo\OneDrive\Documents\GitHub\CareSphere\backend"
npx prisma migrate status
node scripts/synthetic-import/verify-import.js
```
Confirm:
- `Database schema is up to date!` (zero pending or drifted migrations)
- `databaseTarget.database` is strictly `"caresphere_dev_db"`
- Every `syntheticCounts.*` metric is `0` (`syntheticCounts.users: 0`)
- Read-only `preservedBaselineCounts` match the approved Phase 2.4 baseline (`totalUsers: 122`, `nonSyntheticUsers: 122`, `hospitals: 3`, `doctors: 3`, `bedCategories: 6`, `specializations: 6`, `emergencyAccessGrants: 4`, `auditLogs: 2057`). Full 23-table counts (including `MedicalDocument: 16`, `AppointmentRequest: 0`) are additionally verified under `existingDbCounts` in Step 2.6 `--dry-run`.

### Step 2.3 — Create Out-of-Repo Artifact Folder & Take Fresh `pg_dump` Backup
Database connection credentials parsed from `backend/.env` MUST stay strictly in scoped process variables, MUST NEVER be printed or saved to disk/logs, and MUST NEVER be passed as CLI flags (e.g., never `--dbname=postgresql://...` with inline password).

```powershell
$ArtifactDir = Join-Path $env:USERPROFILE "caresphere-import-artifacts"
New-Item -ItemType Directory -Force -Path $ArtifactDir | Out-Null

$RunStamp = Get-Date -Format "yyyyMMdd-HHmmss"
$RunId = "syn-merge-$RunStamp"
$BackupFile = Join-Path $ArtifactDir "$RunId-pre-import-caresphere_dev_db.dump"
$ManifestFile = Join-Path $ArtifactDir "$RunId-manifest.json"
$RehearsalDb = "caresphere_preimport_verify_$($RunStamp -replace '-', '_')"

function Invoke-WithScopedPgCredentials {
  param([Parameter(Mandatory = $true)][scriptblock]$Action)
  $prevHost = $env:PGHOST; $prevPort = $env:PGPORT; $prevUser = $env:PGUSER; $prevPw = $env:PGPASSWORD
  try {
    $dbLine = (Get-Content ".\.env" | Where-Object { $_ -match '^\s*DATABASE_URL\s*=' } | Select-Object -First 1)
    if (-not $dbLine -or $dbLine -notmatch '^\s*DATABASE_URL\s*=\s*"?([^"\r\n]+)"?') {
      throw "DATABASE_URL missing from backend/.env"
    }
    $u = [System.Uri]$Matches[1]
    if ($u.AbsolutePath.Trim('/').ToLowerInvariant() -ne 'caresphere_dev_db') {
      throw "Aborting: backend/.env does not point to caresphere_dev_db."
    }
    $ui = $u.UserInfo.Split(':', 2)
    $env:PGHOST = $u.Host
    $env:PGPORT = if ($u.Port -gt 0) { "$($u.Port)" } else { "5432" }
    $env:PGUSER = [System.Uri]::UnescapeDataString($ui[0])
    if ($ui.Length -gt 1) { $env:PGPASSWORD = [System.Uri]::UnescapeDataString($ui[1]) }
    & $Action
  } finally {
    $env:PGHOST = $prevHost; $env:PGPORT = $prevPort; $env:PGUSER = $prevUser
    if ($null -eq $prevPw) { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue } else { $env:PGPASSWORD = $prevPw }
  }
}

Invoke-WithScopedPgCredentials {
  pg_dump -d caresphere_dev_db -Fc -f $BackupFile
  if ($LASTEXITCODE -ne 0) { throw "pg_dump failed; aborting." }
}
```

### Step 2.4 — Verify Backup File Size, TOC List, and Full Separate-DB Restore Rehearsal

> [!WARNING]
> **`pg_restore --list` alone does not prove that a backup is restorable.** File existence, nonzero byte size, `pg_restore --list`, AND a complete restore rehearsal into a separate disposable verification database (`$RehearsalDb`) are ALL mandatory before unlocking execution.

1. Confirm nonzero backup size and valid archive TOC (`pg_restore --list`):
```powershell
if (-not (Test-Path $BackupFile) -or (Get-Item $BackupFile).Length -le 0) {
  throw "Backup file missing or zero bytes; aborting."
}
$toc = pg_restore --list $BackupFile
if ($LASTEXITCODE -ne 0) { throw "pg_restore --list failed; backup invalid." }
($toc | Select-String -Pattern "TABLE DATA").Count
```
2. Perform a **complete restore rehearsal** into `$RehearsalDb` (strictly named `caresphere_preimport_verify_<timestamp>` so it can NEVER be confused with `caresphere_dev_db` or `caresphere_test_db`):
```powershell
if ($RehearsalDb -in @("caresphere_dev_db", "caresphere_test_db") -or $RehearsalDb -notmatch '^caresphere_preimport_verify_\d{8}_\d{6}$') {
  throw "Invalid rehearsal DB name '$RehearsalDb'; aborting."
}

Invoke-WithScopedPgCredentials {
  psql -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE $RehearsalDb;"
  if ($LASTEXITCODE -ne 0) { throw "Could not create disposable rehearsal DB." }

  pg_restore --no-owner --no-privileges --exit-on-error -d $RehearsalDb $BackupFile
  if ($LASTEXITCODE -ne 0) { throw "pg_restore into $RehearsalDb failed; backup is NOT verified restorable." }

  # Verify restored schema, Prisma migration table, model tables, and row counts vs caresphere_dev_db
  psql -d $RehearsalDb -v ON_ERROR_STOP=1 -c "SELECT migration_name, finished_at IS NOT NULL AS applied FROM _prisma_migrations ORDER BY finished_at;"
  psql -d $RehearsalDb -v ON_ERROR_STOP=1 -c "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name;"
  psql -d $RehearsalDb -v ON_ERROR_STOP=1 -c "SELECT 'users' AS tbl, COUNT(*) FROM users UNION ALL SELECT 'user_profiles', COUNT(*) FROM user_profiles UNION ALL SELECT 'patient_medical_profiles', COUNT(*) FROM patient_medical_profiles UNION ALL SELECT 'medical_records', COUNT(*) FROM medical_records UNION ALL SELECT 'medical_documents', COUNT(*) FROM medical_documents UNION ALL SELECT 'prescriptions', COUNT(*) FROM prescriptions UNION ALL SELECT 'appointment_requests', COUNT(*) FROM appointment_requests UNION ALL SELECT 'emergency_access_grants', COUNT(*) FROM emergency_access_grants UNION ALL SELECT 'audit_logs', COUNT(*) FROM audit_logs ORDER BY tbl;"

  # Verify Prisma model availability & migration parity cleanly in memory without modifying backend/.env
  # Use ErrorActionPreference Continue around npx because Prisma prints env notice on stderr
  $prevDbUrl = $env:DATABASE_URL
  $prevEap = $ErrorActionPreference
  try {
    $encPw = if ($env:PGPASSWORD) { ":" + [System.Uri]::EscapeDataString($env:PGPASSWORD) } else { "" }
    $env:DATABASE_URL = "postgresql://$([System.Uri]::EscapeDataString($env:PGUSER))$encPw@$($env:PGHOST):$($env:PGPORT)/$RehearsalDb`?schema=public"
    $ErrorActionPreference = "Continue"
    npx prisma migrate status
    $prismaExit = $LASTEXITCODE
    $ErrorActionPreference = $prevEap
    if ($prismaExit -ne 0) { throw "Prisma migrate status check failed on $RehearsalDb." }
  } finally {
    $ErrorActionPreference = $prevEap
    $encPw = $null
    if ($null -eq $prevDbUrl) { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue } else { $env:DATABASE_URL = $prevDbUrl }
  }
}
```
3. Confirm restored `_prisma_migrations` (`3` applied migrations), expected Prisma model base tables in `public`, and exact row-count parity with Step 2.2 / baseline (`users = 122`, `medical_documents = 16`, `appointment_requests = 0`, `emergency_access_grants = 4`, `audit_logs = 2057`, and zero synthetic rows).
4. **Drop ONLY the verified disposable rehearsal database** after confirming its name explicitly (NEVER drop `caresphere_dev_db` or `caresphere_test_db`):
```powershell
if ($RehearsalDb -notmatch '^caresphere_preimport_verify_\d{8}_\d{6}$') { throw "Safety guard refused drop." }
Invoke-WithScopedPgCredentials {
  psql -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE $RehearsalDb;"
}
```
Do not write any dump/restore logs or SQL artifacts inside `CareSphere/`.

### Step 2.5 — Scoped Synthetic Password Helper (`SecureString` / `try-finally` Pattern)
Reviewed implementation: [backend/scripts/synthetic-import/lib/passwordHelper.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/scripts/synthetic-import/lib/passwordHelper.js) uses `bcryptjs` (`DEFAULT_BCRYPT_ROUNDS = 10`, `MIN_PASSWORD_LENGTH = 8`), enforces no hardcoded fallback, strips secret length from config objects, and attaches a non-enumerable `_secret` property hashed once at execution time.

- **Current Limitation Documented (No Code Modified in Phase 3.1):** `passwordHelper.js` currently reads `process.env.SYNTHETIC_TEST_PASSWORD` rather than streaming from non-echoed `stdin`. Therefore, the password exists in the child Node process environment block for the duration of that process. Always wrap secret setting inside a scoped `try/finally` block that clears both parent PowerShell variables and child environment bindings immediately, and run only in an isolated single-operator session (recommendation for future hardening: add optional `--stdin-password` stream support if shared hosts are ever used).

Run dry-run / execute **exclusively inside this scoped wrapper** so secrets never linger in PowerShell session env, CLI history, files, manifests, or logs:
```powershell
function Invoke-WithScopedSyntheticPassword {
  param([Parameter(Mandatory = $true)][scriptblock]$CommandBlock)
  $secPw = Read-Host "Enter SYNTHETIC_TEST_PASSWORD (>= 8 chars)" -AsSecureString
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPw)
  $plainRef = $null
  try {
    $plainRef = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
    if ([string]::IsNullOrEmpty($plainRef) -or $plainRef.Length -lt 8) {
      throw "SYNTHETIC_TEST_PASSWORD must be at least 8 characters."
    }
    $env:SYNTHETIC_TEST_PASSWORD = $plainRef
    $env:SYNTHETIC_BCRYPT_ROUNDS = "10"
    & $CommandBlock
  } finally {
    if ($bstr -ne [IntPtr]::Zero) { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    $plainRef = $null
    if ($secPw) { $secPw.Dispose() }
    Remove-Item Env:SYNTHETIC_TEST_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:SYNTHETIC_BCRYPT_ROUNDS -ErrorAction SilentlyContinue
    [System.GC]::Collect()
  }
}
```
Never store `SYNTHETIC_TEST_PASSWORD` in `.env`, `.env.test`, scripts on disk, CLI flags (`--password`), or `--manifest-out`.

### Step 2.6 — Fresh 11-Step Pre-Execution Strict Validation & Live Dry-Run Gate
Run both read-only live checks immediately before requesting execution sign-off:
```powershell
Invoke-WithScopedSyntheticPassword {
  node scripts/synthetic-import/validate-dataset.js
  if ($LASTEXITCODE -ne 0) { throw "Strict live-DB dataset validation failed; aborting." }

  node scripts/synthetic-import/import-synthetic-data.js --dry-run
  if ($LASTEXITCODE -ne 0) { throw "Live dry-run failed; aborting." }
}
```
All **11 pre-execution conditions** MUST simultaneously pass:
1. Repository root and branch confirmed (`main`).
2. `PREPARATION_PHASE_LOCK = true` verified before authorization.
3. `npx prisma migrate status` confirms schema is up to date.
4. Fresh read-only snapshot captured (`verify-import.js`).
5. Baseline counts match Phase 2.4 snapshot (`122` non-synthetic users, `3` hospitals, `3` doctors, `6` bed categories, `6` specializations, `4` emergency access grants, `2057` audit logs, `16` documents).
6. Zero synthetic records currently exist (`syntheticCounts` all `0`).
7. `validate-dataset.js` reports `validationMode: "live-db-strict"`, `valid: true`, `errors: []`.
8. `import-synthetic-data.js --dry-run` returns `status: "DRY_RUN_COMPLETE"`, `passwordReadiness.configured: true`.
9. `plannedInserts.total === 70000` (`10000` each across `User`, `UserProfile`, `PatientMedicalProfile`, `MedicalRecord`, `MedicalDocument`, `Prescription`, `AppointmentRequest`).
10. Zero unexpected warnings or errors (`baselineEmailOrMobileConflicts: 4`, `syntheticEmailConflicts: 0`, `syntheticMobileConflicts: 0`).
11. Parsed execution target equals `caresphere_dev_db`.

### Step 2.7 — Future Approved Execution Command (LOCKED IN PHASE 3.1)
*(Only after all Section 7 checklist boxes are signed and human authorization temporarily sets `PREPARATION_PHASE_LOCK = false` in `backend/scripts/synthetic-import/lib/config.js`):*
```powershell
# DO NOT EXECUTE UNTIL HUMAN APPROVAL IS RECORDED AND PHASE LOCK IS LIFTED
Invoke-WithScopedSyntheticPassword {
  node scripts/synthetic-import/import-synthetic-data.js `
    --execute `
    --target-db=caresphere_dev_db `
    --confirm-token=IMPORT_CARESPHERE_SYNTHETIC_DEV `
    --run-id=$RunId `
    --backup-verified=$BackupFile `
    --batch-size=500 `
    --manifest-out=$ManifestFile
}
```
Note: `Invoke-WithScopedSyntheticPassword`'s `finally` block clears `Env:SYNTHETIC_TEST_PASSWORD` and frees the `BSTR` automatically even if the Node process throws or aborts.

### Step 2.8 — Confirm Immediate Secret Cleanup & Re-Lock Post-Run
Immediately after Step 2.7 completes or aborts:
1. Restore `PREPARATION_PHASE_LOCK = true` in [backend/scripts/synthetic-import/lib/config.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/scripts/synthetic-import/lib/config.js#L11) and verify via git diff that no other lock/guard changed.
2. Verify neither `Env:SYNTHETIC_TEST_PASSWORD` nor `Env:PGPASSWORD` remains in session memory:
```powershell
Remove-Item Env:SYNTHETIC_TEST_PASSWORD -ErrorAction SilentlyContinue
Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
Test-Path Env:SYNTHETIC_TEST_PASSWORD  # Must return False
Test-Path Env:PGPASSWORD               # Must return False
```

---

## 3. Backup, Cancellation, Recovery & Restoration Procedure

### Backup Storage & Integrity Policy
- Store `.dump`, verification output, and `-manifest.json` files strictly outside the repository (`$env:USERPROFILE\caresphere-import-artifacts`), never inside `CareSphere/`.
- Verify custom-format `.dump` files by checking nonzero file size, running `pg_restore --list <dump_file>`, AND completing the separate disposable-DB restore rehearsal (`caresphere_preimport_verify_<timestamp>`).
- **Mandatory Rule:** `pg_restore --list` alone does not prove that a backup is restorable.

### Mandatory Explicit Cancellation Rule
If ANY baseline count, database state, dataset validation result, migration status, restore rehearsal check, or execution target differs unexpectedly:
1. **STOP immediately.** Do not unlock `PREPARATION_PHASE_LOCK` or run `--execute`.
2. **Do NOT attempt automatic reconciliation** and do NOT silently change expected baseline numbers to force validation to pass.
3. Cancel immediately if ANY of these occur:
   - `pg_dump`, `pg_restore --list`, or the separate disposable-DB `pg_restore` rehearsal exits non-zero or shows table/row discrepancies.
   - `npx prisma migrate status` reports pending or drifted migrations.
   - Fresh `validate-dataset.js` (`live-db-strict`) or `--dry-run` shows `valid !== true`, unexpected warnings/errors, `plannedInserts.total !== 70000`, `syntheticCounts.users > 0`, or `passwordReadiness.configured !== true`.
   - Pre-import baseline counts in `caresphere_dev_db` differ unexpectedly from the Phase 2.4 baseline (`nonSyntheticUsers: 122`, `emergencyAccessGrants: 4`, `hospitals: 3`, `doctors: 3`, `auditLogs: 2057`).
   - Parsed target database is anything other than `caresphere_dev_db` (never `caresphere_test_db`, staging, or production).

### Recovery Procedure After a Failed Mid-Run Batch
1. **Do NOT blindly re-run stale data or enable `--resume-idempotent`.**
2. Inspect the `FAILED_MID_RUN` checkpoint manifest at `$ManifestFile`:
   - Read `failedBatch` (`model`, `batchIndex`, `totalBatches`, `errorMessage`).
   - Read `completedBatchesCount`, `insertedCounts`, and `manifestRecordCounts`.
3. **Cross-check Manifest Against Live PostgreSQL Counts (Read-Only):**
   ```powershell
   node scripts/synthetic-import/verify-import.js
   ```
   Confirm live `syntheticCounts` match `insertedCounts` / `manifestRecordCounts` in `$ManifestFile`.
4. **Choose Recovery Option A or B (Human Decision):**
   - **Option A — Scoped Synthetic Cleanup & Retry (Preferred if early failure):** Run the inspected scoped rollback SQL from `verify-import.js` (ONLY `synthetic-patient-%` predicates) in `psql` under explicit supervision, confirm `syntheticCounts` returns to `0`, investigate root cause, then re-run dry-run + execute.
   - **Option B — Fresh-Snapshot Continuation (Proven in Phase 2.4 Rehearsal):** Once root cause (e.g., transient DB socket timeout) is resolved, run `node scripts/synthetic-import/import-synthetic-data.js --dry-run` to confirm `loadDatabaseSnapshot()` detects already-committed rows as `SKIP_ALREADY_EXISTS_IDEMPOTENT` and plans **only** the remaining rows cleanly, then execute with a new `--run-id`.

### Disaster Restoration Procedure After Verification
Step 2.4 performs the mandatory pre-import restore rehearsal in a separate disposable verification database (`caresphere_preimport_verify_<timestamp>`). Never restore over `caresphere_dev_db` (or `caresphere_test_db`) until a separate-DB restore has been verified row-for-row, all backend processes are stopped, and a human operator supervises an offline `--clean --if-exists` restore or database swap using `$BackupFile`.

---

## 4. Import Execution Monitoring Plan (All 7 Target Models)

Important architecture property: **Each `500`-row batch runs in its own `prisma.$transaction` (`PER_BATCH_ATOMIC_NOT_GLOBALLY_ATOMIC`). Multi-batch execution across the `7` models is NOT globally atomic.**

| Order | Target Model | Expected Rows | Batch Size | Expected Batches | Cumulative Progress | FK Dependencies Enforced |
|---:|---|---:|---:|---:|---:|---|
| 1 | `User` | 10,000 | 500 | 20 | 20 / 140 | `cityId` -> existing DB `City` (`bengaluru`) |
| 2 | `UserProfile` | 10,000 | 500 | 20 | 40 / 140 | `userId` -> inserted `User` (`@unique`) |
| 3 | `PatientMedicalProfile` | 10,000 | 500 | 20 | 60 / 140 | `userId` -> inserted `User` (`@unique`) |
| 4 | `MedicalRecord` | 10,000 | 500 | 20 | 80 / 140 | `patientId` -> inserted `User` |
| 5 | `MedicalDocument` | 10,000 | 500 | 20 | 100 / 140 | `patientId` -> inserted `User` |
| 6 | `Prescription` | 10,000 | 500 | 20 | 120 / 140 | `patientId` -> `User`, `recordId` -> `MedicalRecord`, `doctorId` -> existing DB `Doctor` |
| 7 | `AppointmentRequest` | 10,000 | 500 | 20 | 140 / 140 | `patientId` -> `User`, `doctorId` -> existing DB `Doctor`, `hospitalId` -> existing DB `Hospital` |
| **Total** | **7 Models** | **70,000** | **500** | **140** | **140 / 140** | All baseline catalogs skipped (`0` overwrites) |

- **How Committed Batches Are Tracked:** IDs for a batch are appended to `manifestIds[modelName]` and `completedBatches` **only after** `prisma.$transaction` commits AND `actualCount === batch.length`.
- **How Failures Are Detected:** Any PostgreSQL error (`P2002`, `P2003`, connection error) or count mismatch (`BatchInsertMismatchError`) immediately throws, writes `FAILED_MID_RUN` to `--manifest-out`, aborts all subsequent models/batches, and exits non-zero.
- **How Duplicate Inserts Are Prevented:** `createMany` executes **without** `skipDuplicates: true`, so accidental re-execution of already-inserted batches fails cleanly at the database constraint layer instead of duplicating or silently skipping records.

---

## 5. Post-Import Read-Only Verification Plan

After any future approved execution completes, run **read-only** checks (`verify-import.js` plus `SELECT` verification queries — never mutating production/baseline data):

1. **Synthetic Utility Check:**
   ```powershell
   node scripts/synthetic-import/verify-import.js
   ```
   Confirm `syntheticCounts` shows `10000` each for `users`, `userProfiles`, `patientMedicalProfiles`, `medicalRecords`, `prescriptions`, `medicalDocuments`, `metadataOnlyDocuments`, `appointmentRequests` (and `ambulanceRequests: 0`), while `preservedBaselineCounts` shows `nonSyntheticUsers: 122`, `hospitals: 3`, `doctors: 3`, `bedCategories: 6`, `specializations: 6`, `emergencyAccessGrants: 4`, `auditLogs: 2057`.
2. **Read-Only SQL Integrity & Metadata Audit (`SELECT`-only queries):**
   - Synthetic users strictly match pattern (`SELECT COUNT(*) FROM users WHERE "id" LIKE 'synthetic-patient-%' AND "email" LIKE '%@example.test' AND "role" = 'PATIENT' AND "isVerified" = false;` → expected `10000`).
   - Excluded baseline users absent (`@gmail.com` / `usr-*` baseline duplicates from Excel NOT added).
   - Child FK orphans = `0` across `UserProfile`, `PatientMedicalProfile`, `MedicalRecord`, `MedicalDocument`, `Prescription`, `AppointmentRequest`.
   - Metadata-only documents verified (`SELECT COUNT(*) FROM medical_documents WHERE "patientId" LIKE 'synthetic-patient-%' AND "accessLevel" = 'METADATA_ONLY' AND "storagePath" LIKE 'metadata-only/synthetic/%' AND "encryptionAlgorithm" IS NULL;` → expected `10000`).
   - Disk storage verified: `backend/storage/private-documents/` still contains only existing `16` real encrypted test files (zero synthetic PDFs created).
3. **Runtime Application Behavior Verification:**
   - Sign in with one synthetic test patient (`synthetic.patient.00001@example.test` + `SYNTHETIC_TEST_PASSWORD`): verify profile loads, Health Vault displays `"Metadata Only"` badge and `"File unavailable (metadata only)"` (no **Download** button), and `GET /api/medical-records/documents/:id/download` returns HTTP `409` for owner and `403` for unauthorized callers.
   - Verify isolated backend tests still pass cleanly against `caresphere_test_db` (`npm test` -> `caresphere_test_db`) without touching `caresphere_dev_db`.

---

## 6. Synthetic Patient & Emergency Access Safeguards (Verified Code Behavior & Recommendations)

Inspected directly in [authRoutes.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/routes/authRoutes.js), [authController.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/controllers/authController.js), [auth.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/middleware/auth.js), [audit.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/middleware/audit.js), [userRepository.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/repositories/userRepository.js), [medicalRecordRoutes.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/routes/medicalRecordRoutes.js), [medicalRecordController.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/controllers/medicalRecordController.js), [medicalRecordRepository.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/repositories/medicalRecordRepository.js), [doctorRepository.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/repositories/doctorRepository.js), and [chatController.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/controllers/chatController.js):

1. **Clear Synthetic Identification Markers:**
   - `User.id`: `synthetic-patient-00001` .. `synthetic-patient-10000`
   - `User.email`: reserved RFC 2606 domain `*@example.test`
   - `User.isVerified`: `false` (`role = 'PATIENT'`)
   - `MedicalRecord.detailsJson`: `{"synthetic": true, ...}`
   - `MedicalDocument.accessLevel` & `storagePath`: `"METADATA_ONLY"` and `"metadata-only/synthetic/<id>.pdf"` (`encryptionAlgorithm = null`)

2. **Verified Authentication, Clinical & Break-Glass Routes and Repository Queries:**
   - **Password Login (`POST /api/auth/login` -> `authController.login` -> `userRepository.findByMobileOrEmail`):** Matches `{ mobile: { in: mobileCandidates } }` or case-insensitive `email`, checks `bcrypt.compare(password, userRecord.passwordHash)`, and **accepts `isVerified: false`**. `authenticate` and `authorizeRoles` in [auth.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/middleware/auth.js) likewise check JWT signature, expiration, `tokenVersion`, and `role` without blocking `isVerified === false`.
   - **Mobile OTP Login (`POST /api/auth/otp/verify` -> `authController.verifyMobileOtp` -> `userRepository.findByMobileCandidates`):** Existing `PATIENT` rows (including synthetic users if matching canonical mobile) can also authenticate without an `isVerified` barrier once OTP verification passes.
   - **Break-Glass Emergency Access (`POST /api/medical-records/emergency-access` -> `medicalRecordController.requestEmergencyAccess` -> `medicalRecordRepository.createEmergencyBreakGlassAccess`):**
     - Route middleware requires `authenticate`, `authorizeRoles("DOCTOR", "AMBULANCE_STAFF")`, and `emergencyAccessRateLimiter` (`10` req / `15m`).
     - Controller validates `patientIdentifier` (`patientIdentifier || patientId`), `reason.trim().length >= 15`, and `caseReference.trim().length >= 4`.
     - **Implemented Phase 3.2 Safeguard ([medicalRecordRepository.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/repositories/medicalRecordRepository.js)):**
       - `createEmergencyBreakGlassAccess` centrally enforces `isSyntheticEmergencyLookupAllowed(env)` and checks both the input identifier (`isSyntheticPatientIdentifier(key)` before querying Prisma) and the fetched database row (`isSyntheticPatientRecord(targetPatient)` covering synthetic `id` and `email` even when looked up by mobile number) before any grant can be created.
       - Matched synthetic conventions: `id` beginning with `synthetic-patient-` or `email` ending with `@example.test` (trimmed, case-insensitive).
       - **Production policy (`NODE_ENV=production`):** Always rejects synthetic patient emergency lookups with `null` -> HTTP `404` `"Target patient account not found."`. `ALLOW_SYNTHETIC_EMERGENCY_LOOKUP=true` **cannot** override production behavior.
       - **Development and test policy (`NODE_ENV` != `production`):** Fails closed (rejects synthetic lookups) by default when `ALLOW_SYNTHETIC_EMERGENCY_LOOKUP` is absent, empty, or invalid (`"false"`, `"0"`, `"1"`, `"yes"`, etc.). Permits synthetic lookup **only** when `ALLOW_SYNTHETIC_EMERGENCY_LOOKUP=true` is explicitly configured.
       - **Anti-oracle & audit guarantee:** Rejected synthetic requests (whether the account exists in DB or not) return identical HTTP `404` `"Target patient account not found."`, create **zero** `EmergencyAccessGrant` rows, and emit **zero** `EMERGENCY_BREAK_GLASS_ACCESS` `AuditLog` entries.
       - **No collateral impact:** Normal login/OTP (`userRepository.findByMobileOrEmail`), registration, Health Vault access, RBAC enforcement (`401`/`403`), and legitimate non-synthetic break-glass emergency lookups remain unchanged.

3. **Clinical vs. Government Registry Telemetry Separation:**
   - Public registry routes (`/api/cities`, `/api/hospitals`, `/api/beds`, `/api/doctors`, `/api/blood-inventory`, `/api/medicines`, `/api/ambulances`, and grounded AI assistant `POST /api/chat`) read catalog and inventory models untouched by this import (`0` synthetic rows inserted into `Hospital`, `Doctor`, `BloodBank`, `Medicine`, or `AmbulanceProvider`).
   - Account-scoped clinical endpoints (`/api/users/me`, `/api/appointments/my` via `doctorRepository.listAppointmentsByPatient`, `/api/medical-records/me`, `/api/medical-records/emergency-access`) keep synthetic patient records segregated per account, and legitimate responder workflows cannot accidentally select synthetic accounts through emergency lookup while `ALLOW_SYNTHETIC_EMERGENCY_LOOKUP` remains unset.

4. **Override Variable Limitations, Test Coverage & Remaining Risks (Import Remains Unapproved & Locked):**
   - **Override Variable (`ALLOW_SYNTHETIC_EMERGENCY_LOOKUP`) Limitations:** Only affects non-production (`NODE_ENV !== "production"`); setting it to `"true"` permits emergency break-glass lookup for **all** accounts matching `synthetic-patient-*` or `*@example.test` rather than individual synthetic test IDs. Keep it unset in `.env` and `.env.test`, and apply only temporarily per process if an intentional local emergency-demo test is ever needed.
   - **Verified Regression Test Coverage:** Covered by `8` isolated HTTP + mocked-Prisma tests in [backend/tests/emergency-access-safeguard.test.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/tests/emergency-access-safeguard.test.js) verifying: synthetic ID rejection (with zero DB query), `@example.test` email and synthetic-mobile rejection, production rejection even when `ALLOW_SYNTHETIC_EMERGENCY_LOOKUP=true`, dev/test opt-in when explicitly `"true"`, normal non-synthetic patient success across dev/test/prod, RBAC/validation enforcement, zero grant & zero audit creation, fail-closed missing/empty/invalid override handling, and untouched non-emergency `@example.test` auth lookup.
   - **Remaining Risks & Mandatory Non-Production Prohibition:**
     - The safeguard depends on synthetic accounts carrying `synthetic-patient-*` IDs or `*@example.test` emails; non-standard synthetic rows outside those conventions would not be matched.
     - `authController.login` and Mobile OTP login still intentionally allow `isVerified: false` demonstration logins, and an authenticated synthetic patient can still manually generate a 6-digit Access Pass if tested interactively.
     - Phase 3.2 only hardens emergency lookup; `PREPARATION_PHASE_LOCK = true` remains active and the synthetic import is **not** approved or executed. These synthetic records (`synthetic-patient-*`, `*@example.test`, `METADATA_ONLY`, shared `SYNTHETIC_TEST_PASSWORD`) MUST **never** be imported into staging or production databases hosting real citizens.

---

## 7. Final Pre-Execution Human Approval Checklist

**Important Separation:** Completing technical verification checks does **not** authorize database mutation. Explicit human sign-off below is required before anyone changes `PREPARATION_PHASE_LOCK`.

### Part A — Technical Pre-Execution Verification Gates
- [ ] **1. Repository & Branch Verified:** `C:\Users\lenovo\OneDrive\Documents\GitHub\CareSphere` on branch `main`; `git status --short` reviewed; `PREPARATION_PHASE_LOCK = true` confirmed pre-authorization.
- [ ] **2. Clean Migration Status:** `npx prisma migrate status` exits `0` with `Database schema is up to date!`.
- [ ] **3. Fresh Out-of-Repo Backup Created:** Custom-format `$BackupFile` in `$env:USERPROFILE\caresphere-import-artifacts` exits `0`, nonzero size, `pg_restore --list` succeeds.
- [ ] **4. Full Separate-DB Restore Rehearsal Passed:** Restored `$BackupFile` cleanly into uniquely named disposable DB `caresphere_preimport_verify_<timestamp>` (never `caresphere_dev_db` or `caresphere_test_db`), verified `_prisma_migrations` + Prisma model tables + exact row-count parity, then dropped `$RehearsalDb` safely.
- [ ] **5. Target DB Baseline Verified:** Fresh read-only snapshot of `caresphere_dev_db` matches Phase 2.4 baseline (`nonSyntheticUsers: 122`, `MedicalDocument: 16`, `AppointmentRequest: 0`, `EmergencyAccessGrant: 4`, `AuditLog: 2057`, `hospitals: 3`, `doctors: 3`).
- [ ] **6. Zero Existing Synthetic Records:** `verify-import.js` confirms `0` existing rows across all `syntheticCounts.*` metrics.
- [ ] **7. Strict Live Validation & Dry-Run Passed Immediately Prior:** Both `validate-dataset.js` (`live-db-strict`) and `import-synthetic-data.js --dry-run` pass cleanly right before this run (`errors: []`, `plannedInserts.total: 70000`, `baselineEmailOrMobileConflicts: 4`, `syntheticEmailConflicts: 0`, `syntheticMobileConflicts: 0`, `passwordReadiness.configured: true`).
- [ ] **8. Exact Target Database Confirmed:** Parsed target DB is strictly `caresphere_dev_db` (never `caresphere_test_db`, staging, or production).
- [ ] **9. Secure Scoped Password Readiness:** Operator is ready to provide `SYNTHETIC_TEST_PASSWORD` (`>= 8` chars) via `SecureString` inside `Invoke-WithScopedSyntheticPassword` (history/transcript disabled, never in `.env`, CLI args, manifests, or logs).
- [ ] **10. Unique Run ID & Out-of-Repo Manifest Path Confirmed:** `$RunId` (`[a-zA-Z0-9_-]{6,64}`) and `$ManifestFile` reside outside `CareSphere/`.
- [ ] **11. Exact `--execute` Command Arguments Confirmed:** `--execute --target-db=caresphere_dev_db --confirm-token=IMPORT_CARESPHERE_SYNTHETIC_DEV --run-id=$RunId --backup-verified=$BackupFile --batch-size=500 --manifest-out=$ManifestFile`.
- [ ] **12. Rollback SQL & Mid-Run Recovery Owner Assigned:** Operator reviewed [verify-import.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/scripts/synthetic-import/verify-import.js) scoped rollback (`synthetic-patient-%` / `@example.test` / `METADATA_ONLY`) and Section 3 (`FAILED_MID_RUN` cross-check, `--resume-idempotent` stays disabled).
- [ ] **13. Post-Import Verification Plan Confirmed:** Read-only Section 5 SQL/utility/UI `409` metadata-only checks and `caresphere_test_db` suite verification ready.
- [ ] **14. Production & Clinical Boundary Confirmed:** Confirmed synthetic records will NEVER be loaded into staging/production or represented as live government/clinical telemetry.

### Part B — Explicit Human Execution Authorization (Sign-Off)
- [ ] **15. Explicit Human Approval Recorded:** Reviewer explicitly authorizes unlocking `PREPARATION_PHASE_LOCK = false` in [backend/scripts/synthetic-import/lib/config.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/scripts/synthetic-import/lib/config.js#L11), executing the single approved import run into `caresphere_dev_db`, restoring `PREPARATION_PHASE_LOCK = true` immediately afterward (even on failure), and clearing all in-memory credential variables.

---

## 8. Phase 3.3 Operational Verification & Backup Rehearsal Record (`2026-12-13`)

Recorded strictly in pre-import read-only/disposable verification mode (**`PREPARATION_PHASE_LOCK = true`**, no `--execute`, no synthetic writes, no rollback executed, import **not** approved or executed):

- **Phase 3.2 Emergency-Access Safeguard Verification:**
  - `node --test backend/tests/emergency-access-safeguard.test.js` passed (`8` passed, `0` failed).
  - Excel synthetic marker verification across all `10,000` eligible synthetic `User` rows confirmed `10,000` matched by `synthetic-patient-` ID prefix, `10,000` matched by `@example.test` email suffix, `0` evading synthetic rows, and `0` excluded baseline accounts matching synthetic markers.
- **Fresh Backup Metadata (Outside Repository):**
  - Artifact directory: `C:\Users\lenovo\caresphere-import-artifacts\phase3-3-20261213-182207`
  - Backup archive: `caresphere_dev_db-20261213-182207.dump` (`208,903` bytes, timestamp `2026-12-13T18:22:09.4224965+05:30`, custom format `pg_dump -Fc`; preserved on disk).
  - `pg_restore --list` verification: `189` non-comment TOC entries, `30` `TABLE DATA` entries (`pg_restore-list-20261213-182207.txt`).
- **Full Restore Rehearsal (Disposable Verification Database Only):**
  - Disposable DB name: `caresphere_preimport_verify_20261213_182207` (verified non-existent prior to creation; distinct from `caresphere_dev_db` and `caresphere_test_db`).
  - Restoration result: `pg_restore --no-owner --no-privileges --exit-on-error` exited `0`; all `3` `_prisma_migrations` verified applied (`20261118174229_init`, `20261202165023_add_user_app_preferences`, `20261205083633_add_phase15_security_privacy`); `30/30` restored `public` base tables matched `caresphere_dev_db` with `0` row-count mismatches; `npx prisma migrate status` against restored DB confirmed `Database schema is up to date!`.
  - Cleanup confirmation: Closed connections on `caresphere_preimport_verify_20261213_182207`, dropped ONLY the disposable database, verified `COUNT(*) = 0` in `pg_database`, and preserved the backup archive + `restore-rehearsal-log.json` outside the repository.
- **Fresh Development Baseline (`caresphere_dev_db` Read-Only):**
  - `totalUsers: 122`, `nonSyntheticUsers: 122`, `hospitals: 3`, `doctors: 3`, `bedCategories: 6`, `specializations: 6`, `emergencyAccessGrants: 4`, `auditLogs: 2057`, `medicalDocuments: 16`, `appointmentRequests: 0`, and `syntheticCounts` = `0` across all metrics.
- **Strict Dataset Validation & Warnings Disposition:**
  - `validate-dataset.js` (`live-db-strict`): `28` workbooks, `Valid: true`, `Errors: 0`, `Warnings: 2`:
    1. `4` non-synthetic baseline user(s) overlapping existing DB accounts — safely excluded under the non-synthetic baseline exclusion rule (`5` baseline users excluded total; `0` synthetic conflicts).
    2. `2` `BedAvailability` + `20` `BedAvailabilityHistory` orphan user references — baseline bed tables are preserved without overwrite (`PRESERVED_EXISTING_BASELINE_NO_OVERWRITE`), so no bad FKs can enter `caresphere_dev_db`.
  - Metadata-only documents: `10,000` documents flagged `METADATA_ONLY`; `backend/storage/` retains only `16` existing test files; zero physical synthetic PDFs or encryption metadata created.
- **Synthetic Password Readiness Status:**
  - **`NOT CONFIGURED`** (`SYNTHETIC_TEST_PASSWORD` is intentionally unset in the verification shell; `passwordHelper.js` fails closed without fallback). Operator must enter `>= 8` character `SYNTHETIC_TEST_PASSWORD` via `Invoke-WithScopedSyntheticPassword` (`SecureString`) at the approved execution step.
- **Final Dry Run Result:**
  - `import-synthetic-data.js --dry-run`: `status: "DRY_RUN_COMPLETE"`, `preparationPhaseLock: true`, `transactionSemantics: "DRY_RUN_NO_DATABASE_WRITES"`, `databaseTarget.database: "caresphere_dev_db"`, `plannedInserts.total: 70000` (`10,000` across each of `7` models; `140` batches × `500`, per-batch atomic only).
- **Remaining Operational Blockers & Required Human Authorization:**
  1. `SYNTHETIC_TEST_PASSWORD` must be entered securely in PowerShell `SecureString` session memory (`Invoke-WithScopedSyntheticPassword`) right before execution, accompanied by a fresh dry run verifying `passwordReadiness.configured: true`.
  2. Explicit human authorization (Section 7 Part B Item `#15`) is required to temporarily set `PREPARATION_PHASE_LOCK = false`, execute the single approved `--execute` run, and immediately restore `PREPARATION_PHASE_LOCK = true`.
