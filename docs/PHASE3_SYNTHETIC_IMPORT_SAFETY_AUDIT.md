# CareSphere Phase 3 — Synthetic Import Safety Audit Report

**Date:** 2026-12-18T08:43:00Z
**Status:** Safety audit complete — EXECUTION LOCKED (`PREPARATION_PHASE_LOCK = true`)
**Target Database:** `caresphere_dev_db` (localhost:5432, schema public)
**Source Archive:** `C:\Users\lenovo\Downloads\excel.zip` (28 workbooks)

---

## 1. System Architecture Summary

The synthetic import utility (`backend/scripts/synthetic-import/`) consists of 5 orchestration scripts + 4 library modules:

| Script | Purpose | DB Access |
|--------|---------|-----------|
| `inspect-dataset.js` | Read-only archive inspection (workbook counts, user split, sanitization findings) | None |
| `validate-dataset.js` | Live-DB strict FK validation, duplicate PK/userId checks, VarChar bounds, date validation, conflict reporting | Read-only |
| `transform-dataset.js` | Filters to synthetic-patient-* + @example.test, normalizes phones/blood groups, strips unsupported columns, marks MedicalDocument as METADATA_ONLY | Read-only |
| `import-synthetic-data.js` | Dry-run planning and (when unlocked) fail-fast per-batch `createMany` with strict count assertions | Dry-run: read-only; Execute: locked |
| `verify-import.js` | Read-only baseline/synthetic counter verification + scoped rollback SQL plan | Read-only |

**Library modules:** `lib/config.js`, `lib/dbSnapshot.js`, `lib/zipXlsxReader.js`, `lib/passwordHelper.js`

---

## 2. Safety Mechanisms Verified

### 2.1 Phase Lock (Hard Block)
- `PREPARATION_PHASE_LOCK = true` in `lib/config.js:11`
- Even if `--execute` is supplied, `validateExecutionGuards()` throws `ExecutionBlockedError` (exit code 2)
- `import-synthetic-data.js` performs a second lock check at line 172 before any write path
- **Status: ACTIVE — execution is impossible without changing this flag**

### 2.2 Dry-Run Default
- Default mode is `--dry-run` — zero database writes
- Dry-run stops after validation/transform, returns planned insert counts only
- **Status: VERIFIED — dry-run passed with 70,000 planned inserts, 0 errors**

### 2.3 Target Database Restrictions
- `REQUIRED_TARGET_DB = "caresphere_dev_db"`
- `--target-db` must be explicitly supplied in execute mode
- `parseDatabaseTarget()` validates PostgreSQL protocol + single database name
- Execution target must match `DATABASE_URL` parsed database name
- **Never:** `caresphere_test_db`, staging, or production

### 2.4 Confirmation Token
- `REQUIRED_CONFIRM_TOKEN = "IMPORT_CARESPHERE_SYNTHETIC_DEV"`
- Must match exactly via `--confirm-token` flag
- Missing/invalid token blocks execution

### 2.5 Run ID Requirement
- `--run-id` required (6-64 chars, `[a-zA-Z0-9_-]`)
- Uniquely scopes each import run for manifest tracking

### 2.6 Backup Verification
- `--backup-verified=<path>` required in execute mode
- File must exist and be non-empty (stat check)
- Runbook mandates `pg_dump` + `pg_restore --list` + separate-DB restore rehearsal before execution

### 2.7 Synthetic Test Password
- `SYNTHETIC_TEST_PASSWORD` env var required (>= 8 chars)
- No hardcoded fallback — fails closed
- Not stored in `.env`, CLI flags, manifests, or logs
- bcryptjs hash injected at runtime only

### 2.8 Synthetic Data Filtering
- Only `synthetic-patient-*` IDs + `*@example.test` emails + `role=PATIENT` are eligible
- Baseline/non-synthetic users are excluded (`EXCLUDED_NON_SYNTHETIC_BASELINE`)
- Invalid mobile formats skipped (`INVALID_MOBILE_FORMAT`)
- Duplicate synthetic IDs/emails/mobiles detected and skipped
- Conflicts with existing DB records detected and skipped

### 2.9 Cascade Skip
- Child rows (UserProfile, PatientMedicalProfile, MedicalRecord, etc.) are skipped if parent user is excluded/conflicted
- Prevents orphan FK references

### 2.10 VarChar Bounds Validation
- `MODEL_VARCHAR_LIMITS` defined for User, UserProfile, PatientMedicalProfile, MedicalRecord, Prescription, MedicalDocument, AppointmentRequest
- Violations reported as errors (first 10 shown, total counted)

### 2.11 Per-Batch Atomic Transactions
- Default batch size: 500 (max 1000)
- Each batch runs in its own `prisma.$transaction` (`PER_BATCH_ATOMIC_NOT_GLOBALLY_ATOMIC`)
- Strict `actualCount === batch.length` assertion (`BatchInsertMismatchError`)
- `createMany` without `skipDuplicates: true` — fails cleanly at constraint layer

### 2.12 Manifest & Recovery
- `--manifest-out` writes checkpoint manifest after each batch and on failure
- `FAILED_MID_RUN` status written on batch failure
- Manifest records `completedBatches`, `insertedCounts`, `manifestIds` — never marks failed/uninserted IDs as imported
- Scoped rollback SQL in `verify-import.js` targets ONLY `synthetic-patient-%` + `*@example.test` + `PATIENT` + `METADATA_ONLY`

### 2.13 Synthetic Patient Emergency Access Safeguard
- `medicalRecordRepository.js` enforces `isSyntheticPatientIdentifier()` and `isSyntheticPatientRecord()` checks
- Production: always rejects synthetic emergency lookups
- Dev/test: fails closed unless `ALLOW_SYNTHETIC_EMERGENCY_LOOKUP=true`
- Identical 404 response for existing/non-existing synthetic accounts (anti-enumeration)
- Zero grants, zero audit logs for rejected synthetic requests

---

## 3. Import Plan (7 Models, 140 Batches)

| Order | Model | Expected Rows | Batches (500) | FK Dependencies |
|-------|-------|--------------|---------------|----------------|
| 1 | User | 10,000 | 20 | `cityId` -> existing DB City |
| 2 | UserProfile | 10,000 | 20 | `userId` -> inserted User (@unique) |
| 3 | PatientMedicalProfile | 10,000 | 20 | `userId` -> inserted User (@unique) |
| 4 | MedicalRecord | 10,000 | 20 | `patientId` -> inserted User |
| 5 | MedicalDocument | 10,000 | 20 | `patientId` -> inserted User |
| 6 | Prescription | 10,000 | 20 | `patientId` -> User, `recordId` -> MedicalRecord, `doctorId` -> existing Doctor |
| 7 | AppointmentRequest | 10,000 | 20 | `patientId` -> User, `doctorId` -> Doctor, `hospitalId` -> Hospital |
| **Total** | **7 Models** | **70,000** | **140** | **All baseline catalogs skipped (0 overwrites)** |

**Baseline tables preserved (0 writes):** City, Hospital, HospitalFacility, BedCategory, BedAvailability, Specialization, Doctor, BloodBank, BloodInventory, Medicine, MedicineInventory, AmbulanceProvider, Ambulance, MedicalRecordAccess, EmergencyAccessGrant, AuditLog

---

## 4. Dry-Run Validation Result (Already Passed)

- `status: "DRY_RUN_COMPLETE"`
- `preparationPhaseLock: true`
- `transactionSemantics: "DRY_RUN_NO_DATABASE_WRITES"`
- `databaseTarget.database: "caresphere_dev_db"`
- `plannedInserts.total: 70000`
- `passwordReadiness: NOT CONFIGURED` (requires `SYNTHETIC_TEST_PASSWORD` at execution time)
- Validation: `valid: true`, `errors: 0`, `warnings: 2`
  - Warning 1: 4 non-synthetic baseline users overlapping existing DB — safely excluded
  - Warning 2: 2 BedAvailability + 20 BedAvailabilityHistory orphan references — baseline bed tables preserved

---

## 5. Scoped Rollback Plan (Read-Only SQL)

Targets ONLY synthetic records, reverse FK order:

```sql
BEGIN;
DELETE FROM ambulance_requests WHERE "patientId" LIKE 'synthetic-patient-%';
DELETE FROM appointment_requests WHERE "patientId" LIKE 'synthetic-patient-%';
DELETE FROM prescriptions WHERE "patientId" LIKE 'synthetic-patient-%';
DELETE FROM medical_documents WHERE "patientId" LIKE 'synthetic-patient-%' AND ("accessLevel" = 'METADATA_ONLY' OR "storagePath" LIKE 'metadata-only/synthetic/%');
DELETE FROM medical_records WHERE "patientId" LIKE 'synthetic-patient-%';
DELETE FROM patient_medical_profiles WHERE "userId" LIKE 'synthetic-patient-%';
DELETE FROM user_profiles WHERE "userId" LIKE 'synthetic-patient-%';
DELETE FROM users WHERE "id" LIKE 'synthetic-patient-%' AND "email" LIKE '%@example.test' AND "role" = 'PATIENT';
COMMIT;
```

---

## 6. Required Pre-Execution Checklist (All Must Pass Before Unlocking Lock)

| # | Gate | Status |
|---|------|--------|
| 1 | Repository on `main`, `git status` reviewed, `PREPARATION_PHASE_LOCK = true` | Pending human authorization |
| 2 | `npx prisma migrate status` — schema up to date | Not yet run |
| 3 | Fresh `pg_dump` backup of `caresphere_dev_db` (custom format, nonzero size, `pg_restore --list` OK) | Not yet run |
| 4 | Full separate-DB restore rehearsal into `caresphere_preimport_verify_<timestamp>`, then drop | Not yet run |
| 5 | Fresh read-only snapshot matches Phase 2.4 baseline (122 non-synthetic users, 3 hospitals, 3 doctors, 6 bed categories, 6 specializations, 4 emergency grants, 2057 audit logs, 16 documents) | Not yet run |
| 6 | Zero existing synthetic records (`verify-import.js` confirms all `syntheticCounts = 0`) | Not yet run |
| 7 | `validate-dataset.js` (`live-db-strict`): `valid: true`, `errors: []` | Passed (dry-run) |
| 8 | `import-synthetic-data.js --dry-run`: `DRY_RUN_COMPLETE`, `passwordReadiness: true` | Password not yet configured |
| 9 | `plannedInserts.total === 70000` | Confirmed |
| 10 | Zero unexpected errors/warnings | Confirmed |
| 11 | Target DB strictly `caresphere_dev_db` | Confirmed |
| 12 | `SYNTHETIC_TEST_PASSWORD` (>= 8 chars) ready via SecureString | Not yet configured |
| 13 | Unique `--run-id` and out-of-repo `--manifest-out` path | Not yet set |
| 14 | Rollback SQL owner assigned (`verify-import.js` scoped rollback reviewed) | Not assigned |
| 15 | Explicit human authorization to unlock `PREPARATION_PHASE_LOCK` | **REQUIRED** |

---

## 7. Execution Command (LOCKED — DO NOT RUN)

```powershell
# ONLY after all checklist items verified AND human authorization recorded
# Step 1: Temporarily set PREPARATION_PHASE_LOCK = false in lib/config.js
# Step 2: Run:
node import-synthetic-data.js --execute --target-db=caresphere_dev_db --confirm-token=IMPORT_CARESPHERE_SYNTHETIC_DEV --run-id=<run-id> --backup-verified=<pg-dump-file> --batch-size=500 --manifest-out=<manifest.json>
# Step 3: Immediately restore PREPARATION_PHASE_LOCK = true
```

---

## 8. Risk Assessment

| Risk | Severity | Mitigation |
|------|----------|------------|
| Accidental `--execute` during Phase 2 | Critical | `PREPARATION_PHASE_LOCK = true` hard blocks; dual check in code |
| Wrong target database | Critical | `REQUIRED_TARGET_DB` enforcement + `DATABASE_URL` parse validation |
| Missing backup | Critical | `--backup-verified` file existence + size check required |
| Partial import failure | Medium | Per-batch atomic transactions + `FAILED_MID_RUN` manifest + scoped rollback SQL |
| Silent duplicate insertion | Medium | `createMany` without `skipDuplicates` fails at constraint layer |
| Credential leakage | Low | `SYNTHETIC_TEST_PASSWORD` never in `.env`, logs, manifests, or CLI history |
| Synthetic records in production | Critical | Synthetic records MUST never be imported into staging/production; emergency access safeguard blocks synthetic lookups in production |

---

## 9. Conclusion

**Phase 3 synthetic import is safe to EXECUTE ONLY after:**
1. All 15 pre-execution checklist items verified
2. Explicit human authorization to temporarily set `PREPARATION_PHASE_LOCK = false`
3. `SYNTHETIC_TEST_PASSWORD` configured in isolated session
4. Fresh `pg_dump` backup + separate-DB restore rehearsal completed

**Current state: LOCKED. Do not execute without explicit user authorization.**
