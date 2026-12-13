# CareSphere Backend Test Database Isolation Plan

- **Status:** Phase 2.3 Isolated Test Database Rolled Out & Verified (`caresphere_test_db`)
- **Target Protected:** `caresphere_dev_db` (Development Database — Verified 0 Writes During Test Runs)
- **Isolated Test Database:** `caresphere_test_db` (`backend/.env.test`, Git-ignored)
- **Helper:** `backend/tests/helpers/testDbConfig.js`

---

## 1. Root Cause Identified in Phase 2.1

Currently, CareSphere's three database-backed backend test suites connect directly to `backend/.env` (`DATABASE_URL` pointing to `caresphere_dev_db`):
- [backend/tests/api.test.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/tests/api.test.js#L2)
- [backend/tests/otp-auth.test.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/tests/otp-auth.test.js#L4)
- [backend/tests/integrations.test.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/tests/integrations.test.js#L4)

Consequences observed during prior runs:
1. Unauthenticated / null-`userId` audit entries (`OTP_CHALLENGE_REQUESTED`, `OTP_NEW_USER_VERIFIED`, `EMERGENCY_AMBULANCE_REQUEST`, `ABDM_WEBHOOK_PROCESSED`, `CAD_WEBHOOK_PROCESSED`) and seeded-user audit entries remain in `audit_logs` (`+33` rows per `npm test` run).
2. Mutating seeded `usr-patient-1`, `district-general`, and `dgh-blood-bank` leaves persistent rows in `bed_availability_histories` (`+3/run`), `blood_inventory_histories` (`+2/run`), and `medical_record_accesses` (`+3/run`, plus `revokedAt` overwrites).

*(By contrast, [backend/tests/synthetic-import.test.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/tests/synthetic-import.test.js) is purely offline/mock-based and performs zero database connections or writes.)*

---

## 2. Isolation Controls Implemented

[backend/tests/helpers/testDbConfig.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/tests/helpers/testDbConfig.js) provides:
- `resolveTestDatabaseUrl(env)` — Prefers `TEST_DATABASE_URL` before falling back to `DATABASE_URL`, validates PostgreSQL scheme and decoded DB name.
- `assertIsolatedTestDatabase(env)` — **Fail-fast protection** rejecting `caresphere_dev_db` unconditionally (`TestDatabaseIsolationError`) and requiring `"test"` in the target database name (e.g., `caresphere_test_db`).
- `initializeTestDatabaseEnvironment()` — Loads local Git-ignored `backend/.env.test`, enforces `assertIsolatedTestDatabase`, sets `process.env.DATABASE_URL` to the isolated test DB **before** Prisma initializes, and is wired into:
  - [backend/tests/api.test.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/tests/api.test.js) (plus runtime `SELECT current_database()` assertion)
  - [backend/tests/otp-auth.test.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/tests/otp-auth.test.js) (plus runtime `SELECT current_database()` assertion)
  - [backend/tests/integrations.test.js](file:///c:/Users/lenovo/OneDrive/Documents/GitHub/CareSphere/backend/tests/integrations.test.js) (plus runtime `SELECT current_database()` assertion)

---

## 3. Proposed Isolated Setup Procedure (For Separate Approval)

Do **not** execute during Phase 2.2. When separately approved:

1. **Provision Isolated Test Database (PostgreSQL):**
   ```sql
   CREATE DATABASE caresphere_test_db;
   ```
2. **Configure Local `.env.test` (Ignored by Git — Never Commit Secrets):**
   ```env
   NODE_ENV=test
   TEST_DATABASE_URL="postgresql://postgres:<password>@localhost:5432/caresphere_test_db?schema=public"
   ```
3. **Apply Schema & Baseline Seed Strictly to `caresphere_test_db`:**
   ```powershell
   cd backend
   $env:DATABASE_URL = $env:TEST_DATABASE_URL
   npx prisma migrate deploy
   npm run seed
   ```
4. **Update Test Suite Bootstraps (`api.test.js`, `otp-auth.test.js`, `integrations.test.js`):**
   - Load `.env.test` (when present) before `.env` without overriding explicit `TEST_DATABASE_URL`.
   - Call `assertIsolatedTestDatabase(process.env)` and set `process.env.DATABASE_URL = resolved.url` **before** importing `../src/config/database`.
   - Refactor `api.test.js` to allocate ephemeral per-run hospital/blood/patient fixtures or truncate/reset test-only `audit_logs`, `bed_availability_histories`, `blood_inventory_histories`, and `medical_record_accesses` inside `caresphere_test_db`.
5. **Run Verification Cleanly:**
   ```powershell
   $env:TEST_DATABASE_URL = "postgresql://postgres:<password>@localhost:5432/caresphere_test_db?schema=public"
   npm run test:all
   ```
