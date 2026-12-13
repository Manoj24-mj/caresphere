# CareSphere — Safe Synthetic Data Merge Implementation Plan (Phase 2 Preparation)

- **Status:** Preparation Complete — Execution Locked (`PREPARATION_PHASE_LOCK = true`)
- **Target Database:** PostgreSQL (`caresphere_dev_db`, schema `public`, host `localhost:5432`)
- **Source Archive:** `C:\Users\lenovo\Downloads\excel.zip` (`28` workbooks, `3,463,206` bytes)
- **Prisma Runtime:** `6.19.3` (`backend/prisma/schema.prisma`)

---

## 1. Current Database and Schema Status

- **Connectivity & Version:** Active PostgreSQL `18.7` on `localhost:5432` (`caresphere_dev_db`), schema `public`.
- **Prisma Migration Status:** `npx prisma migrate status` reports **Database schema is up to date!** (`3` migrations applied: `20261118174229_init`, `20261202165023_add_user_app_preferences`, `20261205083633_add_phase15_security_privacy`).
- **Pre-Existing Live Counts (`caresphere_dev_db` — strictly preserved):**
  - `City`: `6` | `Hospital`: `3` | `HospitalFacility`: `15` | `BedCategory`: `6` | `BedAvailability`: `18` | `Specialization`: `6` | `Doctor`: `3`
  - `BloodBank`: `3` | `BloodInventory`: `5` | `Medicine`: `4` | `MedicineInventory`: `4` | `AmbulanceProvider`: `3` | `Ambulance`: `3`
  - `User`: `122` (`PATIENT: 79, DOCTOR: 10, HOSPITAL_STAFF: 10, AMBULANCE_STAFF: 9, GOVERNMENT: 4, ADMINISTRATOR: 10`) | `UserProfile`: `122` | `PatientMedicalProfile`: `67`
  - `MedicalRecord`: `3` | `Prescription`: `2` | `MedicalDocument`: `16` | `AppointmentRequest`: `0` | `MedicalRecordAccess`: `187` | `EmergencyAccessGrant`: `4` | `AuditLog`: `1,991`

---

## 2. Workbook-to-Prisma Mapping

`excel.zip` contains `28` single-sheet workbooks mapping 1-to-1 to `28` of the `29` models in `backend/prisma/schema.prisma` (`EmergencyAccessGrant` has no workbook and its `4` existing DB rows remain untouched).

| Workbook | Prisma Model | Source Rows | Schema Differences / Notes | Merge Action |
|---|---|---:|---|---|
| `cities.xlsx` | `City` | 6 | Exact match | Map IDs; **Skip (preserve DB)** |
| `bed_categories.xlsx` | `BedCategory` | 6 | Excel UUIDs differ from DB (`0/6` ID, `6/6` `code`) | Remap by unique `code`; **Skip (preserve DB)** |
| `specializations.xlsx` | `Specialization` | 6 | Excel UUIDs differ from DB (`0/6` ID, `6/6` `name`) | Remap by unique `name`; **Skip (preserve DB)** |
| `medicines.xlsx` | `Medicine` | 4 | Exact match | Map IDs; **Skip (preserve DB)** |
| `hospitals.xlsx` | `Hospital` | 3 | `latitude`/`longitude` null | Map IDs; **Skip (preserve DB)** |
| `hospital_facilities.xlsx` | `HospitalFacility` | 15 | Matches `15/15` on `[hospitalId, name]` | **Skip (preserve DB)** |
| `hospital_staff.xlsx` | `HospitalStaff` | 0 | Empty sheet | **Skip** |
| `bed_availabilities.xlsx` | `BedAvailability` | 18 | `2` orphan `updatedByUserId`; matches `[hospitalId, categoryId]` | **Skip (preserve DB)** |
| `bed_availability_histories.xlsx` | `BedAvailabilityHistory` | 20 | `20` orphan `changedByUserId` | **Skip (preserve DB)** |
| `blood_banks.xlsx` | `BloodBank` | 3 | Exact match | Map IDs; **Skip (preserve DB)** |
| `blood_inventories.xlsx` | `BloodInventory` | 5 | Matches DB `[bloodBankId, bloodGroup]` | **Skip (preserve DB)** |
| `blood_inventory_histories.xlsx` | `BloodInventoryHistory` | 9 | Baseline history | **Skip (preserve DB)** |
| `medicine_inventories.xlsx` | `MedicineInventory` | 4 | Baseline stock | **Skip (preserve DB)** |
| `medicine_inventory_histories.xlsx` | `MedicineInventoryHistory` | 9 | Baseline history | **Skip (preserve DB)** |
| `ambulance_providers.xlsx` | `AmbulanceProvider` | 3 | Exact match | Map IDs; **Skip (preserve DB)** |
| `ambulances.xlsx` | `Ambulance` | 3 | `currentLat`/`currentLng` null | Map IDs; **Skip (preserve DB)** |
| `ambulance_requests.xlsx` | `AmbulanceRequest` | 0 | Empty sheet (`trackingToken*` omitted) | **Skip** |
| `doctors.xlsx` | `Doctor` | 3 | `dr-priya`, `dr-kiran`, `dr-ananya` already exist | Map IDs; **Skip (preserve DB)** |
| `doctor_schedules.xlsx` | `DoctorSchedule` | 0 | Empty sheet | **Skip** |
| `users.xlsx` | `User` | 10,005 | `10,000` `synthetic-patient-*` (`@example.test`) + `5` baseline (`1` `@gmail.com`); `10,000` non-bcrypt hashes; `tokenVersion`, `privacyPolicy*` defaulted | **Filter to 10,000 synthetic; runtime bcrypt hash; insert new** |
| `user_profiles.xlsx` | `UserProfile` | 10,005 | `appPreferences` null; `10,000` synthetic + `5` baseline | **Insert `10,000` synthetic; exclude `5` baseline** |
| `patient_medical_profiles.xlsx` | `PatientMedicalProfile` | 10,002 | `4` unsupported columns (`currentMedications`, `previousSurgeries`, `assistanceRequirements`, `medicalNotes`); `1` Unicode `O−` in baseline row | **Strip 4 unsupported cols; normalize `O−` -> `O-` & phones; insert `10,000` synthetic** |
| `medical_records.xlsx` | `MedicalRecord` | 10,003 | `10,000` synthetic + `3` overlapping baseline IDs (`seed-diag-1`, `seed-diag-2`, `seed-lab-1`) | **Insert `10,000` synthetic; exclude `3` baseline** |
| `medical_documents.xlsx` | `MedicalDocument` | 10,001 | Omits 5 AES-GCM columns; `10,000` synthetic + `1` baseline (`seed-doc-1`) | **Mark `METADATA_ONLY`, `storagePath = metadata-only/synthetic/<id>.pdf`, null encryption cols; insert `10,000` synthetic** |
| `prescriptions.xlsx` | `Prescription` | 10,002 | `10,000` synthetic + `2` overlapping baseline IDs (`seed-rx-1`, `seed-rx-2`) | **Insert `10,000` synthetic; exclude `2` baseline** |
| `appointment_requests.xlsx` | `AppointmentRequest` | 10,000 | All `10,000` reference `dr-priya`/`dr-kiran`/`dr-ananya` and existing hospitals | **Insert `10,000` synthetic** |
| `medical_record_accesses.xlsx` | `MedicalRecordAccess` | 10 | All `10` reference baseline user & contain raw `accessPassCode` | **Skip all (`PRESERVED_EXISTING_BASELINE_NO_OVERWRITE`)** |
| `audit_logs.xlsx` | `AuditLog` | 135 | All non-null refs point to baseline users (`details` includes `passCode`) | **Skip all (`PRESERVED_EXISTING_BASELINE_NO_OVERWRITE`)** |

---

## 3. Conflict-Resolution Policy

1. **Strict Zero-Overwrite Guarantee:** Existing rows in `caresphere_dev_db` are **never updated, truncated, reset, or overwritten** (`UPDATE` operations are never executed).
2. **Baseline / Catalog Remapping:**
   - `BedCategory` (6 codes) and `Specialization` (6 names) are mapped by unique `code` / `name` from Excel UUIDs to live `caresphere_dev_db` UUIDs (`6/6` remaps verified).
   - Fixed-ID entities (`City`, `Hospital`, `Doctor`, `BloodBank`, `Medicine`, `AmbulanceProvider`, `Ambulance`) already match target DB PKs and are mapped directly without modification.
3. **Email & Mobile Conflict Detection:**
   - All existing `User.email` (case-insensitive) and `User.mobile` values (checked across raw string, canonical E.164, and `normalizeMobileNumber().candidates`) are loaded read-only before planning inserts.
   - If a conflicting DB user owns a candidate email or mobile, the incoming user is marked `CONFLICT_EMAIL_EXISTS_IN_DB` / `CONFLICT_MOBILE_EXISTS_IN_DB`, logged without exposing raw PII, and **cascade-skipped** across `UserProfile`, `PatientMedicalProfile`, `MedicalRecord`, `MedicalDocument`, `Prescription`, and `AppointmentRequest`.
4. **Already-Imported Synthetic Accounts (Idempotency):**
   - If a synthetic `User.id` already exists in `caresphere_dev_db` with matching email and mobile, the `User` insert is skipped (`SKIP_ALREADY_EXISTS_IDEMPOTENT`) while child tables are individually checked by PK/`userId` so interrupted runs can resume cleanly without duplicates or overwrites.

---

## 4. User-Account Filtering Rules

Only rows matching **all three** positive criteria are eligible for `User` import:
1. `id` matches `/^synthetic-patient-\d+$/`
2. `email` matches `/^[^@\s]+@example\.test$/i`
3. `role === "PATIENT"`

**Observed Dry-Run Split (`excel.zip`):**
- **Eligible Synthetic Patients:** `10,000` (`synthetic-patient-00001` .. `synthetic-patient-10000`, all `cityId = "bengaluru"`, `isVerified = false`, `role = "PATIENT"`).
- **Excluded Non-Synthetic Accounts:** `5` (`2 PATIENT` including `1 @gmail.com`, `1 DOCTOR`, `1 HOSPITAL_STAFF`, `1 ADMINISTRATOR` — `4` of which overlap existing DB emails/mobiles). All child records tied to these `5` accounts (`5 UserProfile`, `2 PatientMedicalProfile`, `3 MedicalRecord`, `1 MedicalDocument`, `2 Prescription`, `10 MedicalRecordAccess`, `109+26 AuditLog`) are excluded.

---

## 5. Shared Test-Password Security Design

The `10,000` synthetic users in `users.xlsx` contain `26`-character placeholder `passwordHash` values (`nonBcrypt=10000`) that fail `bcryptjs.compare`.

- **Mechanism (`backend/scripts/synthetic-import/lib/passwordHelper.js`):**
  - Uses CareSphere's existing `bcryptjs` (`^3.0.2`) dependency with default work factor `10` (matching `backend/src/controllers/authController.js` and `backend/prisma/seed.js`, configurable via `SYNTHETIC_BCRYPT_ROUNDS` within `10..12`).
  - Reads `process.env.SYNTHETIC_TEST_PASSWORD` at execution time and validates minimum length (`>= 8`).
  - Fails safely (`SyntheticPasswordError`) if unset or invalid.
  - **No secret persistence:** `transform-dataset.js` leaves `passwordHash: null`; the password is never hardcoded, written to `.env`, stored in reports, or printed to stdout/stderr.
  - Computes one runtime bcrypt hash (`await bcrypt.hash(secret, rounds)`) in memory per execution batch for synthetic test users so `10,000` inserts complete cleanly without blocking CPU for 10+ minutes, while existing users' hashes are never modified.
- **Local Configuration:**
  ```powershell
  $env:SYNTHETIC_TEST_PASSWORD = "ChooseAStrongLocalTestPassword"
  ```

---

## 6. Document Metadata-Only Handling

- **No Fake Files / No Fabricated Encryption:** Do not generate dummy PDF bytes in `backend/storage/private-documents/` and do not populate `encryptionAlgorithm`, `encryptionKeyId`, `encryptionIv`, `encryptionAuthTag`, or `wrappedDek`.
- **Current-Schema Representation (No Migration Required):**
  - `accessLevel` (`VarChar(50)`) is set to `"METADATA_ONLY"`.
  - `storagePath` (`VarChar(500)`) is set to `"metadata-only/synthetic/<id>.pdf"`.
  - All 5 encryption fields remain `null`.
- **Application Safeguards Implemented:**
  - [backend/src/repositories/medicalRecordRepository.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/repositories/medicalRecordRepository.js) (`formatDocumentRow`) detects `METADATA_ONLY` / `metadata-only/` and returns `access: "Metadata Only"`, `fileAvailable: false`, `availabilityReason: "METADATA_ONLY_NO_FILE"`.
  - [backend/src/controllers/medicalRecordController.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/src/controllers/medicalRecordController.js) (`downloadDocument`) enforces ownership/authorization first (`403` for unauthorized callers) and then returns HTTP `409 Conflict` cleanly for metadata-only records instead of reading missing disk paths.
  - [index.html](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/index.html) Health Vault UI renders a muted `Metadata Only` badge and `File unavailable (metadata only)` label instead of an active **Download** button whenever `doc.fileAvailable === false`.
- **Optional Future Additive Schema Enhancement (Documented Only — Not Applied):**
  - If explicit DB indexing on binary availability is desired later, add a backwards-compatible migration with `fileAvailable Boolean @default(true)` and `availabilityReason String? @db.VarChar(80)` on `MedicalDocument`.

---

## 7. Import Dependency Order

All synthetic inserts execute strictly in parent-before-child topological order (`SYNTHETIC_INSERT_ORDER`):
1. **`User`** (`10,000` rows — anchors FK `cityId` -> existing `City`)
2. **`UserProfile`** (`10,000` rows — anchors `userId` -> `User`)
3. **`PatientMedicalProfile`** (`10,000` rows — anchors `userId` -> `User`)
4. **`MedicalRecord`** (`10,000` rows — anchors `patientId` -> `User`)
5. **`MedicalDocument`** (`10,000` rows — anchors `patientId` -> `User`)
6. **`Prescription`** (`10,000` rows — anchors `recordId` -> `MedicalRecord`, `patientId` -> `User`, `doctorId` -> existing `Doctor`)
7. **`AppointmentRequest`** (`10,000` rows — anchors `patientId` -> `User`, `doctorId` -> existing `Doctor`, `hospitalId` -> existing `Hospital`)

---

## 8. Transaction and Batch Design

- **Batch Size:** Configurable via `--batch-size=N` (default `500`, capped at `1,000`). With `10,000` rows/model, each model executes `20` bounded batches (`140` batches total).
- **Transaction Scoping (`PER_BATCH_ATOMIC_NOT_GLOBALLY_ATOMIC`):** Each batch executes inside its own `prisma.$transaction(..., { timeout: 60000 })` calling `createMany({ data: batch })` **without** `skipDuplicates: true`. Multiple batch transactions are **not globally atomic across all 7 models**; every batch asserts `result.count === batch.length` immediately after commit and aborts cleanly if a mismatch or error occurs, recording only already-committed batches in `--manifest-out`.
- **Mandatory Execution Guards (8 Checks):**
  1. `PREPARATION_PHASE_LOCK === false` *(currently `true` — refuses all `--execute` calls in Phase 2)*
  2. Explicit `--execute` CLI flag *(default is `--dry-run`)*
  3. `--no-db` not passed with `--execute`
  4. Explicit `--target-db=caresphere_dev_db` supplied on CLI (no default DB target fallback in execute mode), matching decoded DB name parsed from `DATABASE_URL`
  5. Explicit `--confirm-token=IMPORT_CARESPHERE_SYNTHETIC_DEV`
  6. Valid `--run-id=<alphanumeric_6_to_64_chars>`
  7. Existing non-empty backup file verified via `--backup-verified=<path>`
  8. Valid `SYNTHETIC_TEST_PASSWORD` environment variable (`>= 8` chars)

---

## 9. Idempotency & Recovery Design

- Pre-flight validation (`validate-dataset.js` + `transform-dataset.js`) cross-checks live DB primary keys, normalized emails/mobiles, and child unique keys before planning batches, while `--resume-idempotent` is intentionally disabled.
- During gated execution, `createMany` runs without `skipDuplicates: true` and asserts `actualCount === batch.length` on every committed batch so unexpected live DB conflicts fail immediately rather than being silently masked.
- If a batch fails mid-run, committed batches and IDs up to the last succeeded transaction are flushed to the `FAILED_MID_RUN` checkpoint manifest; uninserted/failed IDs are never recorded as imported, enabling deterministic scoped rollback and clean retry.

---

## 10. Backup and Rollback Strategy

### Mandatory Pre-Execution Backup (Required Before Future `--execute`)
```powershell
pg_dump -h localhost -p 5432 -U postgres -d caresphere_dev_db -Fc -f backup_pre_synthetic_merge.dump
```
*(Verify the `.dump` file exists and `pg_restore --list backup_pre_synthetic_merge.dump` succeeds before unlocking execution.)*

### Scoped Rollback Plan (`verify-import.js`, Read-Only Generation Only)
If rollback is needed without disturbing pre-existing `122` users or baseline tables, delete strictly in reverse FK order scoped to the synthetic ID/path pattern (or specific manifest IDs):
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

## 11. Expected Inserted, Skipped, and Remapped Record Counts

### Observed Live Dry-Run Counts (from `node scripts/synthetic-import/import-synthetic-data.js --dry-run`)

| Category | Observed Count | Notes |
|---|---:|---|
| **Planned Inserts — Total** | **70,000** | `10,000` each across `User`, `UserProfile`, `PatientMedicalProfile`, `MedicalRecord`, `MedicalDocument`, `Prescription`, `AppointmentRequest` |
| **Synthetic Users Conflict-Skipped** | **0** | Zero ID, email, or canonical-mobile collisions with `caresphere_dev_db` |
| **Excluded Non-Synthetic Accounts (`User`)** | **5** | `4` email/mobile conflicts with existing DB; all `5` baseline accounts excluded |
| **Excluded Non-Synthetic Child Rows** | **13** | `5 UserProfile`, `2 PatientMedicalProfile`, `3 MedicalRecord`, `1 MedicalDocument`, `2 Prescription` |
| **Preserved Baseline / Operational Rows Skipped** | **256** | `6 City`, `6 BedCategory`, `6 Specialization`, `4 Medicine`, `3 Hospital`, `15 HospitalFacility`, `18 BedAvailability`, `20 BedAvailabilityHistory`, `3 BloodBank`, `5 BloodInventory`, `9 BloodInventoryHistory`, `4 MedicineInventory`, `9 MedicineInventoryHistory`, `3 AmbulanceProvider`, `3 Ambulance`, `3 Doctor`, `10 MedicalRecordAccess`, `135 AuditLog` |
| **Catalog ID Remaps Prepared** | **12** | `6/6 BedCategory` (`code`), `6/6 Specialization` (`name`) mapped to live DB UUIDs |
| **Metadata-Only Documents** | **10,000** | `accessLevel = "METADATA_ONLY"`, `storagePath = "metadata-only/synthetic/<id>.pdf"` |
| **Mobile Normalization & Unsupported Field Cleanup** | **10,000 / 0** | `10,000` synthetic `+91-xxxxx-xxxxx` mobiles canonicalized to `+91xxxxxxxxxx`; `0` synthetic non-empty unsupported columns (`1` baseline row had populated unsupported fields & `O−`, safely excluded) |

*Note on estimates vs verified counts:* The `70,000` insert plan above was **directly computed from `excel.zip` against the current read-only `caresphere_dev_db` snapshot**. Actual post-execution row insertions remain **0 (NOT EXECUTED)** until human approval lifts `PREPARATION_PHASE_LOCK`.

---

## 12. Remaining Risks and Decisions Requiring User Approval

1. **Approval to Unlock `PREPARATION_PHASE_LOCK`:** Execution requires changing `PREPARATION_PHASE_LOCK = false` in `backend/scripts/synthetic-import/lib/config.js` (or an approved Phase 3 execution task) AFTER reviewing dry-run results.
2. **Pre-Execution `pg_dump` Creation:** Operator must create and verify `backup_pre_synthetic_merge.dump` before running `--execute`.
3. **Session `SYNTHETIC_TEST_PASSWORD` Supply:** Operator must set `$env:SYNTHETIC_TEST_PASSWORD` locally at execution time (must NOT be committed or saved in `.env`).
4. **Scale Impact on Local `caresphere_dev_db`:** Merging `70,000` rows will increase local dev DB `User` count from `122` to `10,122` (`~82x` increase) and `AppointmentRequest` from `0` to `10,000`. Existing integration tests clean up dynamically generated test emails, and seeded baseline accounts remain unaffected, though dev UI pagination or manual admin views on `caresphere_dev_db` should be considered before executing vs targeting a separate DB.

---

## Sample Dry-Run Report Output Format

```json
{
  "status": "DRY_RUN_COMPLETE",
  "mode": "dry-run",
  "preparationPhaseLock": true,
  "databaseTarget": {
    "valid": true,
    "protocol": "postgresql",
    "host": "localhost",
    "port": "5432",
    "database": "caresphere_dev_db",
    "schema": "public",
    "sslmode": "default"
  },
  "validation": {
    "valid": true,
    "errors": [],
    "warnings": [
      "4 non-synthetic baseline user(s) conflict with existing DB accounts and are safely excluded.",
      "Orphan baseline user references detected in bed tables (BedAvailability: 2, History: 20); baseline bed tables are skipped to preserve DB state."
    ],
    "summary": {
      "totalSourceUsers": 10005,
      "eligibleSyntheticUsers": 10000,
      "skippedConflictSyntheticUsers": 0,
      "excludedBaselineUsers": 5
    }
  },
  "plannedInserts": {
    "User": 10000,
    "UserProfile": 10000,
    "PatientMedicalProfile": 10000,
    "MedicalRecord": 10000,
    "MedicalDocument": 10000,
    "Prescription": 10000,
    "AppointmentRequest": 10000,
    "total": 70000
  }
}
```
