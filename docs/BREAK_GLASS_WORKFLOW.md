# CareSphere Break-Glass Emergency Access Workflow & Governance

**Status:** Implemented & Automated-Test Verified (`main` + pending release updates)  
**Interactive Browser Execution:** `NOT TESTED` (see `docs/MANUAL_BROWSER_TEST_CHECKLIST.md`)

---

## 1. Workflow Overview

CareSphere separates routine citizen consent from exceptional emergency Break-Glass clinical access and post-event compliance oversight:

1. **Clinician / Ambulance Responder Request Workflow (`DOCTOR`, `AMBULANCE_STAFF`):**
   - Sidebar / mobile route: **`Emergency Access`** (`serviceState.page = "emergency-access"`).
   - Authorized responders enter the known patient identifier (`id`, registered `mobile`, or `email`), emergency `caseReference` (`>= 4` chars), and mandatory clinical `reason` (`>= 15` chars). Zero unrestricted patient search exists; zero PHI displays prior to authorization.
   - Submission calls `POST /api/medical-records/emergency-access`, issuing a **30-minute** `EMERGENCY_MINIMUM` grant (`PENDING_REVIEW`) and returning urgent clinical safety fields (`bloodGroup`, `allergies`, `chronicConditions`, `emergencyContactName`, `emergencyContactPhone`). Note: `DOCTOR` (not `AMBULANCE_STAFF`) may also download encrypted patient files during the active 30-minute grant window.
2. **Administrator Compliance Review Workflow (`ADMINISTRATOR`):**
   - Sidebar / mobile route: **`Access Review`** (`serviceState.page = "access-review"`).
   - Calls `GET /api/medical-records/emergency-access/review`, returning up to 50 metadata-only grant rows (no allergies, diagnoses, or file contents exposed).
   - Administrators filter **`Pending Requests`** (`PENDING_REVIEW`) vs **`Emergency Access History`** (all events including `ACKNOWLEDGED`, `FLAGGED`, and expired 30m TTL grants), and record review decisions (`ACKNOWLEDGED` or `FLAGGED`) via `PATCH /api/medical-records/emergency-access/:id/review`.
   - *Backend Contract Limitation:* The current backend API supports `ACKNOWLEDGED` and `FLAGGED` status updates only; it does not persist optional administrator review comments or support revoking active emergency grants early.
3. **Patient Transparency & History Workflow (`PATIENT`):**
   - Inside Health Vault → **`🛡️ Consent & Access Log`**, patients view **Active & Recent Clinician Access Grants**, **Break-Glass Emergency Access Events**, and **Medical Record Access History** for their own account only (`GET /api/medical-records/access-grants`, `GET /api/medical-records/access-history`).
   - Patients never see clinician Break-Glass request forms or administrator review controls.

---

## 2. Role Permissions & RBAC Enforcement Matrix

| Operation | Endpoint | `PATIENT` | `DOCTOR` | `AMBULANCE_STAFF` | `ADMINISTRATOR` | Other Roles |
|---|---|---|---|---|---|---|
| Request Break-Glass Summary | `POST /api/medical-records/emergency-access` | `403` | `201` | `201` | `403` | `403` |
| Download Encrypted Doc via Active Grant | `GET /api/medical-records/documents/:id/download` | Owner only | Active grant | `403` | `403` | `403` |
| View Own Emergency Grants | `GET /api/medical-records/access-grants` | Own only | `403` | `403` | `403` | `403` |
| View Compliance Review Queue | `GET /api/medical-records/emergency-access/review` | `403` | `403` | `403` | `200` | `403` |
| Record Audit Decision | `PATCH /api/medical-records/emergency-access/:id/review` | `403` | `403` | `403` | `200` (`ACKNOWLEDGED`/`FLAGGED`) | `403` |

---

## 3. Audit & Security Controls

- **Audit Trail:** Every Break-Glass grant creates `EMERGENCY_BREAK_GLASS_ACCESS` in `audit_logs`; every admin decision logs `REVIEW_EMERGENCY_BREAK_GLASS`.
- **Rate Limiting:** `emergencyAccessRateLimiter` limits `POST /api/medical-records/emergency-access` to `10` requests per `15` minutes per user (`40` per IP source).
- **Client Memory Isolation:** Break-Glass clinical summaries reside solely in JS memory (`apiResourceState.breakGlass.grantResult`) and clear automatically on Sign Out or HTTP `401` session expiry. All dynamic text is HTML-escaped with `escapeHtml()`.

---

## 4. Test Evidence

- **Frontend (`assets/caresphere-api.test.js`):** Verifies `CareSphereAPI` methods, role-restricted navigation entries, non-clinician / non-admin UI blocks, validation rules (`patientIdentifier`, `caseReference`, `reason`), duplicate-submission lock, `401` session clearing, XSS escaping, pending/history filters, and admin review status updates.
- **Backend (`backend/tests/api.test.js`):** Verifies `401`/`403` RBAC isolation, `400`/`404` validation, 30-minute TTL enforcement, patient-only grant isolation, zero PHI leakage on admin queue, and `ACKNOWLEDGED`/`FLAGGED` review updates.
