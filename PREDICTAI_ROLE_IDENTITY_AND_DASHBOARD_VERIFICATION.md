# CareSphere — Role Identity Fix & PredictAI Role Dashboard Verification Report

**Repository:** `C:\Users\lenovo\OneDrive\Documents\GitHub\CareSphere`  
**Audit Date:** 2026-12-14  
**Database Isolation:** Automated DB tests verified strictly against `caresphere_test_db`. `caresphere_dev_db` remains untouched (`122` non-synthetic users, `0` synthetic records, `2057` audit logs, `PREPARATION_PHASE_LOCK = true`).

---

## 1. Root Causes of the Incorrect Patient Identity

A full read-only trace from registration and PostgreSQL user records through JWT signing, auth middleware, `/api/auth/me`, frontend storage, session restoration, dashboard rendering, and profile loading proved the following root causes (rather than a single superficial UI bug):

1. **Silent `PATIENT` / `"patient"` Fallbacks Across Frontend Role Mapping & Session Guards (`index.html`, `assets/caresphere-api.js`):**
   - `mapBackendRoleToViewRole(backendRole)` in [`index.html`](index.html) previously normalized via `String(backendRole || "PATIENT").toUpperCase()` and ended with `return "patient"`, silently downgrading any missing, `null`, empty, or unrecognized role into `"patient"`.
   - `updateRoleDisplay()` fell back to `"Patient / Citizen"`; `updateAuthUI()` fell back to `"CareSphere Patient"` when display fields were sparse; and `clearAuthenticatedUiState()` / `onAuthChange` silently reset to Patient rather than entering an explicit role-resolution error state when a token had an invalid/missing role.
   - `CareSphereAPI.getAuthState()` did not validate `user.role` against canonical backend roles or verify parity between `sessionStorage` `caresphere_user_session` and the JWT payload `role` claim.
2. **Page Refresh Splash Trap, Undeclared `profile` Error, & Hardcoded `openPatientDashboard()` Overrides (`index.html`):**
   - On page refresh (`F5`) on `/index.html` (without `?dashboard=1`), `restoreSession()` resolved asynchronously via `onAuthChange` without hiding `#brandExperience` (the welcome splash overlay) and without pre-hydrating `currentRole` synchronously, leaving authenticated System Administrator, Doctor, or Hospital users trapped behind the splash screen or flashing `Patient / Citizen`.
   - When `?dashboard=1` was present, `if (profile && roleInfo[profile.role])` referenced an **undeclared** `profile` variable, throwing `ReferenceError` before unlocking `#careApp` or setting the role UI.
   - `showWelcome(true)` and `"Exit Demo"` (`demo-exit`) called `openPatientDashboard()`, which unconditionally overwrote `currentRole = "patient"` and `activeNav = "Home"` even for signed-in Doctor, Hospital Staff, or System Administrator sessions.
3. **Predictor Route Table Omissions & Non-Patient Health Vault Leakage (`index.html`, `assets/predictai.js`):**
   - `servicePages` and `navMap` in [`index.html`](index.html) omitted `"disease-predictor"`, `"predictai-me"`, `"doctor-predictor"`, `"hospital-predictor"`, and `"admin-predictor"`, causing clicking `"Open Predictor"` quick cards on Doctor / Hospital / Admin dashboards to reset `serviceState.page = null` and `activeNav = "Home"`.
   - `onStatusChange` triggered patient-only `fetchMedicalRecordsFromAPI()` (`/api/medical-records/me`) regardless of role, and `renderProfileAndSettings()` displayed `"Patient Profile & Account Settings"` and Patient Health Vault / Clinician Access Pass controls for all roles including System Administrator and Doctor.
   - Account switching without a full page reload did not clear cached `PredictAI` workspace data (`state.patient`, `state.doctor`, `state.hospital`, `state.admin`), and `renderHospitalWorkspace` / `renderAdminWorkspace` checked only `token && user` rather than verifying `user.role`.
4. **Backend JWT Claim vs. Database Role Parity (`backend/src/middleware/auth.js`, `backend/src/controllers/authController.js`):**
   - `authenticate()` and `optionalAuth()` validated `tokenVersion` against PostgreSQL, but did not reject JWTs whose `role` claim was missing or out of sync with `sessionUser.role` in PostgreSQL, nor guard against missing/invalid `User.role` values without falling back.
5. **Doctor Predictor Access-Pass Call Bug (`backend/src/predictai/personalisation/doctorPredictorService.js`):**
   - `generateDoctorPatientPredictor` passed `(passCodeString, doctorUserId)` instead of `({ passCode, doctorUserId })` and read `.patientId` instead of `redeemed.patient.id`, causing `500` on access-pass redemption in Doctor Predictor.

---

## 2. Exact Files Modified / Created

- **Backend:**
  - [`backend/src/config/roles.js`](backend/src/config/roles.js) *(new)* — Canonical Prisma `UserRole` enum set + strict `normalizeValidUserRole()` / `isValidUserRole()` helpers (never defaults to `PATIENT`).
  - [`backend/src/middleware/auth.js`](backend/src/middleware/auth.js) — Enforces `sessionUser.role` validity and strict `decoded.role === sessionUser.role` parity in `authenticate` and `optionalAuth` (`401`/`403` on missing or mismatched role).
  - [`backend/src/controllers/authController.js`](backend/src/controllers/authController.js) — Validates authoritative `user.role` in `buildAuthResponsePayload()`, `login()`, and `me()` (`403 INVALID_USER_ROLE` if invalid/missing).
  - [`backend/src/predictai/personalisation/doctorPredictorService.js`](backend/src/predictai/personalisation/doctorPredictorService.js) — Fixed `verifyAndRedeemAccessPass({ passCode, doctorUserId })` options object and `redeemed.patient.id` handling with `403` rejection for invalid/expired passes.
  - [`backend/tests/predictai-role-integration.test.js`](backend/tests/predictai-role-integration.test.js) — Updated access-pass field (`passCode`) and added role-parity, missing-role-claim, and seeded multi-role login/`/auth/me`/`/users/me` assertions.
- **Frontend:**
  - [`assets/caresphere-api.js`](assets/caresphere-api.js) — Added `CARE_ROLE_REGISTRY`, `resolveRoleInfo()`, JWT payload vs. cached user role parity checking in `getAuthState()`, fail-closed role verification in `setSession()`, `restoreSession()`, `login()`, `verifyMobileOtp()`, and non-overwriting role preservation in `getMyProfile()` / `updateMyProfile()`.
  - [`assets/predictai.js`](assets/predictai.js) — Added `resetSessionState()` + `caresphere:auth-change` listener to wipe cached PredictAI state on logout or user switch, added role validation in `renderAuthorized()`, `loadHospitalData()`, and `loadAdminData()`, and displayed explicit error notices on invalid roles.
  - [`assets/localization.js`](assets/localization.js) — Added EN / KN / HI translations for verified role badges, `"Guest Preview"`, `"Role Verification Required"`, `"System Administrator Workspace"`, and `"Account Profile & Settings"`.
  - [`index.html`](index.html) — Unified frontend role resolution via `resolveViewRoleMeta()`, eliminated `"patient"`/`"Patient / Citizen"` silent fallbacks, removed undeclared `profile` `ReferenceError`, prevented `openPatientDashboard()` from overriding authenticated users, synchronously hydrated active role sessions on reload (preventing Patient flash & splash trap), registered all Predictor routes (`disease-predictor`, `doctor-predictor`, `hospital-predictor`, `admin-predictor`), added route-level RBAC guards and `renderRoleResolutionError()`, made `renderRoleDashboard()` and `renderProfileAndSettings()` role-accurate, scoped `/api/medical-records/me` fetches to `PATIENT`, and triggered Sign-In re-authentication on `"expired"` sessions.
  - [`assets/caresphere-api.test.js`](assets/caresphere-api.test.js) — Added unit/VM regression tests for all 9 role mappings, missing/unknown role rejection (no Patient fallback), `restoreSession()`, `getMyProfile()`, tampered `sessionStorage` role rejection, account switching without reload, and Predictor route presence.

---

## 3. Authentication & Role-Resolution Implementation

1. **Authoritative Backend Source (`backend/src/config/roles.js`, `auth.js`, `authController.js`):**
   - Supports all 9 Prisma `enum UserRole` values (`PATIENT`, `DOCTOR`, `NURSE`, `HOSPITAL_STAFF`, `BLOOD_BANK_STAFF`, `AMBULANCE_STAFF`, `SUPPLIER`, `GOVERNMENT`, `ADMINISTRATOR`) with zero schema/enum changes.
   - Public registration (`POST /api/auth/register`, `POST /api/auth/otp/complete-registration`) continues to enforce `"PATIENT"` regardless of client input.
   - Login, OTP verification, `/api/auth/me`, and `/api/users/me` reject missing/invalid roles and `authenticate` rejects JWTs whose `role` claim is absent or mismatches PostgreSQL `User.role` (`401`).
2. **Single Frontend Role Resolver (`CareSphereAPI.resolveRoleInfo` + `index.html` `resolveViewRoleMeta`):**
   - Maps all 9 database roles (and explicit legacy aliases `SYSTEM_ADMIN` → `admin`, `HOSPITAL_ADMIN` → `hospital`, `BLOOD_BANK_ADMIN` → `blood`, `PHARMACY_ADMIN` → `supplier`) to `{ backendRole, viewRole, displayName, verifiedBadge }`.
   - Missing, empty, or unknown roles return `null` and trigger `renderRoleResolutionError()` with `"Sign Out Safely"` / `"Sign In Again"` actions — **never** falling back to Patient.

---

## 4. Role Verification Matrix (Observed Automated Evidence)

| Scenario | Expected Result | Verification Mechanism & Result |
| :--- | :--- | :--- |
| **Patient login & `/auth/me` & `/users/me`** | `PATIENT` identity (`viewRole: "patient"`) | Verified in [`backend/tests/predictai-role-integration.test.js`](backend/tests/predictai-role-integration.test.js) & [`assets/caresphere-api.test.js`](assets/caresphere-api.test.js) — **PASS** |
| **Doctor login & `/auth/me` & `/users/me`** | `DOCTOR` identity (`viewRole: "doctor"`) | Verified in [`backend/tests/predictai-role-integration.test.js`](backend/tests/predictai-role-integration.test.js) & [`assets/caresphere-api.test.js`](assets/caresphere-api.test.js) — **PASS** |
| **Hospital Member login & `/auth/me` & `/users/me`** | `HOSPITAL_STAFF` identity (`viewRole: "hospital"`) | Verified in [`backend/tests/predictai-role-integration.test.js`](backend/tests/predictai-role-integration.test.js) & [`assets/caresphere-api.test.js`](assets/caresphere-api.test.js) — **PASS** |
| **System Administrator login & `/auth/me` & `/users/me`** | `ADMINISTRATOR` identity (`viewRole: "admin"`) | Verified in [`backend/tests/predictai-role-integration.test.js`](backend/tests/predictai-role-integration.test.js) & [`assets/caresphere-api.test.js`](assets/caresphere-api.test.js) — **PASS** |
| **Refresh after login (`restoreSession`)** | Preserves `ADMINISTRATOR` (same correct role, no Patient fallback) & `getMyProfile` preserves role | Verified in [`assets/caresphere-api.test.js`](assets/caresphere-api.test.js); synchronous startup hydration added in [`index.html`](index.html) — **PASS** (UI browser refresh blocked; see Section 6) |
| **Logout & Switch Account without restart** | Clears old role, clears PredictAI caches, adopts new `DOCTOR` / `ADMINISTRATOR` role | Verified in [`assets/caresphere-api.test.js`](assets/caresphere-api.test.js) & `resetSessionState()` subscription in [`assets/predictai.js`](assets/predictai.js) — **PASS** |
| **Expired session** | Clears authenticated state (`authenticated: false`, `expired: true`) & opens Sign-In prompt | Verified in [`assets/caresphere-api.test.js`](assets/caresphere-api.test.js) — **PASS** |
| **Missing / Unknown role** | Returns `null` / explicit `INVALID_USER_ROLE` error; never falls back to `PATIENT` | Verified in `resolveRoleInfo`, `mapBackendRoleToViewRole`, and `setSession` tests — **PASS** |
| **Tampered frontend `sessionStorage` role** | `getAuthState()` detects mismatch against JWT payload and rejects (`authenticated: false`, `roleError` set) | Verified in [`assets/caresphere-api.test.js`](assets/caresphere-api.test.js) — **PASS** |
| **JWT vs. DB role mismatch & missing JWT `role`** | Rejected by `authenticate` with `401` | Verified in [`backend/tests/predictai-role-integration.test.js`](backend/tests/predictai-role-integration.test.js) — **PASS** |
| **Patient accessing Admin / Doctor / Hospital APIs** | Denied (`403`) | Verified in [`backend/tests/predictai-role-integration.test.js`](backend/tests/predictai-role-integration.test.js) — **PASS** |
| **Doctor accessing unauthorized patient record** | Denied (`403`); pass-authorized patient returns separated `RECORDED_CLINICAL_FACT` / `PUBLIC_DATA` / `DECISION_SUPPORT_ONLY` | Verified in [`backend/tests/predictai-role-integration.test.js`](backend/tests/predictai-role-integration.test.js) — **PASS** |
| **Hospital accessing Admin monitoring or Patient vault** | Denied (`403`); Hospital Predictor + `beds` allowed (`200`) | Verified in [`backend/tests/predictai-role-integration.test.js`](backend/tests/predictai-role-integration.test.js) — **PASS** |
| **Administrator accessing 6 PredictAI modules & monitoring** | Allowed (`200`); strictly blocked (`403`) from private Patient Health Vault & Doctor Predictor | Verified in [`backend/tests/predictai-role-integration.test.js`](backend/tests/predictai-role-integration.test.js) — **PASS** |

*(Note on PredictAI capabilities: Disease discovery, chronological holdout evaluation, healthy-individual preventive tracks, explicit DPDP consent/vault personalisation, non-assumption of oncology immunosuppression, 6-cohort paediatric schedules/WHO LMS Z-scores/preterm correction/infant `<3m >=38°C` escalation, and all 6 Admin modules remain verified by `backend/tests/predictai-forecasting.test.js`, `backend/tests/predictai-personalisation-paediatric.test.js`, `backend/tests/predictai-role-integration.test.js`, and `assets/predictai-core.test.js`.)*

---

## 5. Automated Verification Results (`caresphere_test_db`)

All automated checks below ran **after the final code edit**:

| Check | Scope / Target | Result |
| :--- | :--- | :--- |
| **Frontend Suite (`node --test assets/*.test.js`)** | 3 suites (`caresphere-api.test.js`, chatbot/preferences/guide, `predictai-core.test.js`) | **79 passed, 0 failed, 0 skipped** |
| **Backend Suite (`cd backend && npm test`)** | Isolated on `caresphere_test_db` | **70 passed, 0 failed, 0 skipped** |
| **Combined `npm run test:all`** | Complete frontend + backend suites | **149 passed, 0 failed, 0 skipped** (exit `0`) |
| **JS Syntax & HTML Inline Script (`node --check` & `vm.Script`)** | Modified frontend & backend JS files + `<script>` block of `index.html` | **PASS (`INDEX_HTML_SCRIPT_OK`, exit `0`)** |
| **Prisma Schema Validation (`npx prisma validate`)** | `backend/prisma/schema.prisma` | **Valid (exit `0`)** |
| **Patch Hygiene (`git diff --check`)** | Working tree diff | **PASS (`DIFF_EXIT=0`)** |
| **Dev DB Isolation (`verify-import.js`)** | `caresphere_dev_db` read-only check | **Untouched (`totalUsers: 122`, `syntheticCounts: 0`, `auditLogs: 2057`), `PREPARATION_PHASE_LOCK = true`** |

---

## 6. Browser Walkthrough Status & Remaining Blockers

- **Interactive Chrome Browser Walkthrough (`http://localhost:5000/index.html`):** **BLOCKED** in this environment because Chrome DevTools MCP (`list_pages`) could not attach (`C:\Users\lenovo\AppData\Local\Google\Chrome\User Data\DevToolsActivePort` `ENOENT` — Chrome remote debugging not enabled on the host). Therefore, visual desktop/mobile (`390×844`) rendering across live Chrome login/refresh/account-switching remains to be checked manually in a local browser after starting `npm start` inside `backend/`.
- **External Integrations & Pre-Deployment Blockers:** Live SMS DLT, UIDAI Aadhaar eKYC, ABDM, real-time Hospital HMS / CAD / IHIP / e-RaktKosh feeds, and managed TLS Redis/PostgreSQL remain external infrastructure tasks outside local scope.
