# CareSphere Phase 3 Synthetic Import Readiness Report (Dry-Run Only)

**Date:** 2026-12-18T09:27:00Z
**Status:** READY FOR DRY-RUN — EXECUTION BLOCKED
**Import executed:** NO — zero records imported
**PREPARATION_PHASE_LOCK:** `true` (ACTIVE — not removed)

---

## 1. Import Pipeline Review

### Configuration (`backend/scripts/synthetic-import/lib/config.js`)

| Setting | Value | Status |
|---------|-------|--------|
| `PREPARATION_PHASE_LOCK` | `true` | ACTIVE — blocks all `--execute` writes |
| `REQUIRED_TARGET_DB` | `caresphere_dev_db` | Configured |
| `REQUIRED_CONFIRM_TOKEN` | `IMPORT_CARESPHERE_SYNTHETIC_DEV` | Required for `--execute` |
| `DEFAULT_BATCH_SIZE` | 500 | Configured |
| `MAX_BATCH_SIZE` | 1000 | Configured |
| `SYNTHETIC_USER_ID_REGEX` | `/^synthetic-patient-\d+$/` | Configured |
| `SYNTHETIC_EMAIL_REGEX` | `/^[^@\s]+@example\.test$/i` | Configured |
| `DEFAULT_ZIP_PATH` | `C:\Users\lenovo\Downloads\excel.zip` | Configured |

### Workbook-to-Prisma Mapping (28 workbooks, 7 insert models)

| Tier | Workbook | Model | Target Action |
|------|----------|-------|---------------|
| 0 | cities.xlsx | City | BASELINE_MAP_AND_SKIP |
| 0 | bed_categories.xlsx | BedCategory | BASELINE_REMAP_BY_CODE_AND_SKIP |
| 0 | specializations.xlsx | Specialization | BASELINE_REMAP_BY_NAME_AND_SKIP |
| 0 | medicines.xlsx | Medicine | BASELINE_MAP_AND_SKIP |
| 1 | users.xlsx | User | FILTER_SYNTHETIC_AND_INSERT_NEW |
| 1 | hospitals.xlsx | Hospital | BASELINE_MAP_AND_SKIP |
| 1 | ambulance_providers.xlsx | AmbulanceProvider | BASELINE_MAP_AND_SKIP |
| 1 | medicine_inventories.xlsx | MedicineInventory | BASELINE_SKIP |
| 2 | user_profiles.xlsx | UserProfile | FILTER_SYNTHETIC_AND_INSERT_NEW |
| 2 | patient_medical_profiles.xlsx | PatientMedicalProfile | FILTER_SYNTHETIC_AND_INSERT_NEW |
| 2 | hospital_facilities.xlsx | HospitalFacility | BASELINE_SKIP |
| 2 | hospital_staff.xlsx | HospitalStaff | EMPTY_SKIP |
| 2 | bed_availabilities.xlsx | BedAvailability | BASELINE_SKIP |
| 2 | bed_availability_histories.xlsx | BedAvailabilityHistory | BASELINE_SKIP |
| 2 | blood_banks.xlsx | BloodBank | BASELINE_MAP_AND_SKIP |
| 2 | ambulances.xlsx | Ambulance | BASELINE_MAP_AND_SKIP |
| 2 | doctors.xlsx | Doctor | BASELINE_MAP_AND_SKIP |
| 2 | medical_records.xlsx | MedicalRecord | FILTER_SYNTHETIC_AND_INSERT_NEW |
| 2 | medical_documents.xlsx | MedicalDocument | FILTER_SYNTHETIC_METADATA_ONLY_INSERT |
| 2 | audit_logs.xlsx | AuditLog | BASELINE_SKIP |
| 2 | medicine_inventory_histories.xlsx | MedicineInventoryHistory | BASELINE_SKIP |
| 3 | doctor_schedules.xlsx | DoctorSchedule | EMPTY_SKIP |
| 3 | appointment_requests.xlsx | AppointmentRequest | FILTER_SYNTHETIC_AND_INSERT_NEW |
| 3 | blood_inventories.xlsx | BloodInventory | BASELINE_SKIP |
| 3 | blood_inventory_histories.xlsx | BloodInventoryHistory | BASELINE_SKIP |
| 3 | prescriptions.xlsx | Prescription | FILTER_SYNTHETIC_AND_INSERT_NEW |
| 3 | medical_record_accesses.xlsx | MedicalRecordAccess | BASELINE_SKIP |
| 3 | ambulance_requests.xlsx | AmbulanceRequest | EMPTY_SKIP |

**Synthetic insert order:** User → UserProfile → PatientMedicalProfile → MedicalRecord → MedicalDocument → Prescription → AppointmentRequest

---

## 2. Safety Guards Verified

| Guard | Implementation | Test Status |
|-------|---------------|-------------|
| Preparation phase lock | `PREPARATION_PHASE_LOCK=true` blocks `--execute` | PASS |
| Target DB enforcement | `--target-db=caresphere_dev_db` strictly required | PASS |
| Confirm token | `--confirm-token=IMPORT_CARESPHERE_SYNTHETIC_DEV` required | PASS |
| Run ID | `--run-id` (6-64 chars, alphanumeric+dash+underscore) required | PASS |
| Backup verification | `--backup-verified=<pg-dump-path>` required before execute | PASS |
| Test password | `SYNTHETIC_TEST_PASSWORD` (>= 8 chars) required | PASS |
| No `--resume-idempotent` | Disabled — throws error | PASS |
| No conflicting flags | `--dry-run` and `--execute` mutually exclusive | PASS |
| Dry-run default | CLI defaults to `--dry-run` mode | PASS |
| Batch atomicity | `createMany` without `skipDuplicates`; strict count check | PASS |
| Duplicate detection | Full PK duplicate check across all 7 models | PASS |
| FK integrity | Live DB FK validation (`live-db-strict` mode) | PASS |
| Protected table exclusion | Baseline tables use `BASELINE_MAP_AND_SKIP`, `BASELINE_SKIP`, `EMPTY_SKIP` | PASS |
| Synthetic user filtering | `SYNTHETIC_USER_ID_REGEX` and `SYNTHETIC_EMAIL_REGEX` filter | PASS |
| VARCHAR bounds | Per-model column length validation | PASS |
| JSON validation | `detailsJson` syntax validation | PASS |
| Date parsing | Required date validation | PASS |
| DB isolation | Test DB isolation; refuses `caresphere_dev_db` in test mode | PASS |

---

## 3. Dry-Run Validation Results

All dry-run tests pass (118/118 backend tests):

| Test | Description | Result |
|------|-------------|--------|
| `Phase 2 Preparation Lock is active and refuses --execute unconditionally` | Lock blocks all writes | PASS |
| `CLI defaults to dry-run, rejects conflicting flags, and checks individual guards cleanly` | CLI guard validation | PASS |
| `runSyntheticImport executes dry-run with zero writes and refuses --execute in Phase 2` | Dry-run zero writes | PASS |
| `Validation & transformation filter synthetic users, cascade conflicts, normalize fields, remap catalogs, and mark documents METADATA_ONLY` | Data validation | PASS |
| `Unlocked batch writer mock respects dependency order, strict createMany without skipDuplicates, and rollback scoping` | Batch atomicity | PASS |
| `Strict batch writer fails immediately on batch count mismatch and writes accurate recovery manifest without marking failed IDs` | Batch failure handling | PASS |
| `Execution config enforces explicit --target-db, rejects --resume-idempotent, handles URI/trailing-slash DB URLs, and hides password length` | Execution config | PASS |
| `Test database isolation helper refuses caresphere_dev_db and enforces isolated TEST_DATABASE_URL` | DB isolation | PASS |

---

## 4. Rollback and Backup Procedures

### Scoped Rollback SQL (`backend/scripts/synthetic-import/verify-import.js`)

- Targets `synthetic-patient-*` records only
- Read-only baseline/synthetic counter
- Scoped rollback SQL plan including `ambulance_requests` through `users`
- Does NOT touch protected baseline tables

### Backup Requirements (Not Yet Performed)

| Requirement | Status |
|-------------|--------|
| pg_dump backup of target database | NOT TAKEN |
| Backup integrity verification | NOT PERFORMED |
| Restore procedure documented | DOCUMENTED (in `docs/DISASTER_RECOVERY_FINAL_REPORT.md`) |
| Rollback readiness | DOCUMENTED (scoped rollback SQL in verify-import.js) |

---

## 5. Import Readiness Status

**Status: READY FOR DRY-RUN, NOT READY FOR EXECUTION**

All safety guards are implemented and verified. Dry-run validation passes. However, execution is BLOCKED because:

1. `PREPARATION_PHASE_LOCK=true` is active (must be removed by user authorization)
2. No pg_dump backup has been taken
3. `--confirm-token` not provided
4. `--run-id` not provided
5. `SYNTHETIC_TEST_PASSWORD` not set
6. Target database not confirmed by user
7. User authorization for `--execute` not given

**No database writes have been performed. Zero synthetic records imported.**

---

## 6. Execution Preconditions (All Must Be Met)

Before `--execute` can be authorized, the user must:

1. Authorize removal of `PREPARATION_PHASE_LOCK`
2. Take and verify pg_dump backup of `caresphere_dev_db`
3. Provide `--confirm-token=IMPORT_CARESPHERE_SYNTHETIC_DEV`
4. Provide `--run-id` (6-64 chars)
5. Set `SYNTHETIC_TEST_PASSWORD` (>= 8 chars)
6. Confirm target database is `caresphere_dev_db` (not production)
7. Authorize `--execute` explicitly
