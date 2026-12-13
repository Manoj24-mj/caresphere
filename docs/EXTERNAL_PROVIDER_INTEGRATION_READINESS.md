# CareSphere External Government & Healthcare Provider Integration Readiness

**Repository:** `Manoj24-mj/caresphere` (`main` baseline `a77a428` + pending hardening)
**Status:** **IMPLEMENTATION COMPLETE — EXTERNAL ACCESS BLOCKED (`BLOCKED_EXTERNAL_ACCESS`)**

All integration adapters, webhook HMAC/replay guards, truthful health summaries (`/api/health`), and RBAC-protected admin diagnostics (`/api/integrations/*`) are implemented and covered by automated unit/HTTP tests. None of the 7 external institutional providers have live credentials, regulatory certificates, or network connectivity in this workspace; every adapter reports `BLOCKED_EXTERNAL_ACCESS` honestly and never fabricates live external responses.

---

## 1. Provider Integration Matrix

| # | Provider / Ecosystem | Adapter & Routes | Verified Security & Resilience Controls | Current Status |
|---|---|---|---|---|
| **1** | **Hospital HMS / FHIR R4** | `backend/src/integrations/hmsAdapter.js`, `POST /api/integrations/hms/sync` | Validates `HTTPS` URL (no embedded creds), supports `REST_HMS` & `FHIR_R4` Bundle parsing, flags stale feeds (`HMS_STALE_AFTER_MS`, default `15m`) without overwriting PostgreSQL with stale numbers, blocks unconfigured sync with HTTP `503 BLOCKED_EXTERNAL_ACCESS` + audit log. | `BLOCKED_EXTERNAL_ACCESS` |
| **2** | **State 108 / EMRI CAD & AVL** | `backend/src/integrations/ambulanceCadAdapter.js`, `POST /api/integrations/webhooks/ambulance-cad` | Non-idempotent dispatch requests use `Idempotency-Key`, handle upstream timeouts as `UNKNOWN` (no blind automatic retries), require provider acknowledgment IDs, forbid `sandbox` mode in `NODE_ENV=production`, and enforce HMAC-SHA256 + `300s` timestamp + replay cache on callbacks. | `BLOCKED_EXTERNAL_ACCESS` (`AMBULANCE_CAD_ENABLED=false`) |
| **3** | **NHA ABDM (HIP / HIU / ABHA)** | `backend/src/integrations/abdmAdapter.js`, `POST /api/integrations/webhooks/abdm` | Validates `<handle>@abdm`/`@sbx`, enforces `REQUESTED`/`GRANTED`/`DENIED`/`EXPIRED`/`REVOKED` consent lifecycle, restricts FHIR resources to 8 clinical resource types, forbids `sandbox` mode in `production`, uses `X-CM-ID` + correlation IDs + signed HMAC webhook verification. | `BLOCKED_EXTERNAL_ACCESS` (`ABDM_ENV=blocked`) |
| **4** | **UIDAI Aadhaar KUA / AUA eKYC** | `backend/src/integrations/aadhaarAdapter.js`, `POST /api/auth/aadhaar/verify-kyc` | Disabled by default (`AADHAAR_VERIFICATION_ENABLED=false`). Rejects raw UID/OTP/biometric fields (`SENSITIVE_AADHAAR_KEYS`), requires explicit opt-in consent (`CONSENT_REQUIRED`), accepts only opaque licensed KUA session tokens, and guarantees emergency care bypass (`EMERGENCY_UNVERIFIED_FAST_TRACK`) so urgent care is never gated on Aadhaar. | `BLOCKED_EXTERNAL_ACCESS` (Opt-in Disabled) |
| **5** | **TRAI DLT SMS, Email & Push** | `backend/src/integrations/notificationAdapter.js` | Requires TRAI `DLT_ENTITY_ID` + `DLT_SENDER_ID` + template IDs for Indian SMS, validates E.164 phones & email syntax, scrubs Aadhaar numbers / OTPs / clinical diagnoses (`scrubMedicalPii`), enforces user opt-outs & idempotency keys, and suppresses live sends when `NODE_ENV=test` unless test sink injected. | `BLOCKED_EXTERNAL_ACCESS` |
| **6** | **C-DAC e-RaktKosh Blood Bank Federation** | Local `BloodBank` / `BloodInventory` + `PATCH /api/blood-inventory/update` | Exact row-ID and `0–500` bounds enforcement with `BLOOD_BANK_STAFF`/`ADMINISTRATOR` RBAC and immutable `BloodInventoryHistory`. No automated external e-RaktKosh adapter is configured yet; manual staff updates remain active. | **Not Connected** (Institutional API onboarding pending) |
| **7** | **Statutory Law-Enforcement / Police Access** | `backend/src/controllers/privacyController.js`, `ALL /api/privacy/police-access*` | Intentionally locked to HTTP `403 POLICE_ACCESS_DISABLED` and logged via `BLOCKED_POLICE_ACCESS_REQUEST` audit events until formal statutory SOP, warrant verification, and independent legal/DPO oversight are approved. | **Intentionally Disabled** (`403`) |

---

## 2. Detailed Onboarding Requirements & Blockers Per Provider

### 2.1 Hospital HMS / FHIR R4 Telemetry
- **Required Env Vars:** `HMS_PROVIDER_TYPE` (`REST_HMS` or `FHIR_R4`), `HMS_API_BASE_URL` (`https://`), `HMS_AUTH_TOKEN`, `HMS_HOSPITAL_MAP_JSON`, `HMS_STALE_AFTER_MS`.
- **Approvals & Sandbox:** Signed MoU & Data Sharing Agreement with State Health Dept / Municipal Hospital NIC/HMIS; per-hospital FHIR/REST endpoint documentation & staging credentials; IP allowlisting.
- **Compliance & Error Handling:** `status.js` wraps upstream calls with `assertSafeProviderUrl`, timeout (`4s`/`5s`), bounded retries on read/health probes, and `redactSensitive()` scrubbing tokens/clinical fields from diagnostics.

### 2.2 State 108 / EMRI CAD & AVL Dispatch
- **Required Env Vars:** `AMBULANCE_CAD_ENABLED=true`, `AMBULANCE_CAD_PROVIDER_NAME`, `AMBULANCE_CAD_API_URL`, `AMBULANCE_CAD_API_KEY`, `AMBULANCE_CAD_WEBHOOK_SECRET` (`>=16` chars).
- **Approvals & Sandbox:** Agreement with Karnataka Dept. of Health / Arogya Kavacha `108` Command & Control Centre; non-emergency sandbox test endorsement; live AVL telemetry SLA.
- **Safety Guarantees:** Automated tests never call `108`/`112`; frontend dispatch forms display `Local preview — no real dispatch` alongside direct `tel:108` / `tel:112` links while CAD is unconfigured. Webhooks preserve raw bodies and reject expired (`>300s`), unsigned, invalid HMAC, or replayed callbacks (`401`/`409`).

### 2.3 NHA ABDM (HIP / HIU / ABHA)
- **Required Env Vars:** `ABDM_ENV` (`sandbox` in staging, `production` only when `NODE_ENV=production`), `ABDM_GATEWAY_URL`, `ABDM_CLIENT_ID`, `ABDM_CLIENT_SECRET`, `ABDM_HIP_ID`, `ABDM_HIU_ID`, `ABDM_WEBHOOK_SECRET`.
- **Approvals & Sandbox:** Onboarding via NHA ABDM Sandbox (`https://sandbox.abdm.gov.in`) & Facility Registry (`HFR`), followed by CERT-In / WASA security audit before production (`https://abdm.gov.in`).
- **Privacy:** Consent artefacts must explicitly record `GRANTED` scope and expiration; revoked/expired consent denies data exchange.

### 2.4 UIDAI Aadhaar KUA / AUA eKYC (Strictly Optional)
- **Required Env Vars:** `AADHAAR_VERIFICATION_ENABLED=true`, `AADHAAR_PROVIDER_TYPE`, `AADHAAR_KUA_GATEWAY_URL`, `AADHAAR_AUA_LICENSE_KEY`.
- **Approvals & Sandbox:** Licensed UIDAI AUA/KUA partner + ASA connectivity agreement + Data Protection Officer (DPO) Privacy Impact Assessment.
- **Regulatory Safeguards:** Must never collect, log, or store raw Aadhaar numbers, VIDs, OTPs, XML ZIPs, share codes, or biometrics (`stripAadhaarSensitiveFields`). Emergency care and manual citizen registration operate independently with zero Aadhaar dependency.

### 2.5 TRAI DLT SMS, Transactional Email & Push Notifications
- **Required Env Vars:** `SMS_GATEWAY_URL`, `SMS_GATEWAY_API_KEY`, `DLT_ENTITY_ID`, `DLT_SENDER_ID`; optional `EMAIL_GATEWAY_URL`, `EMAIL_GATEWAY_API_KEY`, `PUSH_GATEWAY_URL`, `PUSH_GATEWAY_API_KEY`.
- **Approvals & Sandbox:** TRAI DLT Principal Entity & template approvals (e.g., Jio TrueConnect / Airtel DLT / Vilpower / BSNL DLT), Telemarketer binding, and verified government SMTP DKIM/SPF records.

### 2.6 C-DAC e-RaktKosh Blood Bank Federation
- **Approvals & Sandbox:** State NHM Nodal Officer endorsement and licensed Blood Bank API credentials requested from C-DAC Noida (`https://eraktkosh.mohfw.gov.in/`). Dedicated adapter implementation awaits official e-RaktKosh schema & staging tokens.

### 2.7 Statutory Law-Enforcement Access
- **Requirement:** Written legal mandate, statutory SOP, judicial warrant/lawful order verification workflow, independent Privacy Officer approval flow, minimum-necessary scoping, and immutable disclosure audit review before any code change can enable this route.

---

## 3. Shared Registry Truthfulness Verification

- `GET /api/health` surfaces non-sensitive boolean flags (`realTimeHospitalTelemetry`, `liveEmergency108Dispatch`, `realAadhaarAbdmVerification`, `externalSmsPushGateway`, `sharedRedisRateLimiting`), all `false` until real configuration passes validation and live health checks.
- `GET /api/integrations/status` & `POST /api/integrations/verify` require `ADMINISTRATOR` or `GOVERNMENT` authentication (`401`/`403` otherwise) and run `redactSensitive()` across diagnostic metadata so secrets never appear in JSON payloads or audit logs.

---

## 4. Complete 15-Point Integration Readiness & Activation Matrix

Every dimension inspected directly across `backend/src/integrations/*.js`, `integrationController.js`, and `privacyController.js`:

| Dimension | 1. Hospital HMS / FHIR R4 | 2. State 108 CAD / AVL | 3. NHA ABDM (HIP/HIU/ABHA) | 4. UIDAI Aadhaar KUA | 5. TRAI DLT SMS/Email/Push | 6. C-DAC e-RaktKosh |
|---|---|---|---|---|---|---|
| **1. Adapter Implementation** | Implemented (`hmsAdapter.js`) | Implemented (`ambulanceCadAdapter.js`) | Implemented (`abdmAdapter.js`) | Implemented (`aadhaarAdapter.js`) | Implemented (`notificationAdapter.js`) | Schema + RBAC manual sync only (no external adapter yet) |
| **2. Authentication** | `Bearer <HMS_AUTH_TOKEN>` | `X-Api-Key` + HMAC webhook | OAuth session (`/sessions` -> `clientId`/`clientSecret`) + `X-CM-ID` + HMAC webhook | `X-AUA-License` + opaque partner `providerToken` | Channel API key + TRAI DLT Entity/Sender IDs | Institutional API auth (TBD per C-DAC spec) |
| **3. Credentials Needed** | `HMS_API_BASE_URL`, `HMS_AUTH_TOKEN`, `HMS_PROVIDER_TYPE`, `HMS_HOSPITAL_MAP_JSON` | `AMBULANCE_CAD_ENABLED=true`, `AMBULANCE_CAD_API_URL`, `AMBULANCE_CAD_API_KEY`, `AMBULANCE_CAD_WEBHOOK_SECRET`, `AMBULANCE_CAD_PROVIDER_NAME` | `ABDM_ENV`, `ABDM_GATEWAY_URL`, `ABDM_CLIENT_ID`, `ABDM_CLIENT_SECRET`, `ABDM_HIP_ID`, `ABDM_HIU_ID`, `ABDM_WEBHOOK_SECRET` | `AADHAAR_VERIFICATION_ENABLED=true`, `AADHAAR_PROVIDER_TYPE`, `AADHAAR_KUA_GATEWAY_URL`, `AADHAAR_AUA_LICENSE_KEY` | `SMS_GATEWAY_URL`, `SMS_GATEWAY_API_KEY`, `DLT_ENTITY_ID`, `DLT_SENDER_ID`, email/push keys | Government blood-bank portal credentials / token |
| **4. Sandbox Status** | Not connected (`BLOCKED`) | Explicitly blocked in `production` & `test` by default (`ALLOW_SANDBOX_CAD_TEST`) | `ABDM_ENV=sandbox` blocked in `production`; currently `blocked` | Disabled (`AADHAAR_VERIFICATION_ENABLED=false`) | Disabled in `test` unless injected sink; unconfigured | No external sandbox URL provisioned |
| **5. Agreement / MoU** | Municipal / State Health HMIS MoU | State `108` / EMRI CAD Contract & SLA | NHA ABDM Sandbox/Prod Onboarding & WASA Audit | Licensed UIDAI AUA/KUA Agreement & DPO PIA | TRAI DLT Entity/Template Registration & Govt SMTP DKIM/SPF | NHM / State Blood Transfusion Council & C-DAC onboarding |
| **6. Webhooks** | Polling sync (`POST /api/integrations/hms/sync`) | `POST /api/integrations/webhooks/ambulance-cad` (`sha256` HMAC + `300s` replay cache) | `POST /api/integrations/webhooks/abdm` (`sha256` HMAC + `300s` replay cache) | Not used (synchronous opaque token check) | Optional provider DLR callbacks (not connected) | None implemented |
| **7. Network / Allowlist** | HTTPS enforced (`assertSafeProviderUrl`), no URL credentials | HTTPS enforced (`assertSafeProviderUrl`), ingress allowlist for webhook | HTTPS enforced (`assertSafeProviderUrl`), ABDM gateway IP allowlist | HTTPS enforced, ASA/KUA private channel | HTTPS gateway, SPF/DKIM/DMARC DNS records | HTTPS government VPN/allowlist |
| **8. Data Mapping** | `REST_HMS` & `FHIR_R4` Bundles mapped via `HMS_HOSPITAL_MAP_JSON` + staleness gate | `PROVIDER_STATUS_MAP` -> internal `DispatchLifecycleStatus` | `SUPPORTED_FHIR_RESOURCES` (`8` clinical types) + `ConsentStatus` | Returns opaque `verificationReferenceId` + stripped `prefill` only | `TEMPLATE_SCHEMAS` (`APPOINTMENT_UPDATE`, `EMERGENCY_DISPATCH_ACK`, `PRESCRIPTION_OR_RECORD_READY`) | Local `BloodInventory` (`0–500` units, `AVAILABLE`/`LIMITED`/`UNAVAILABLE`) |
| **9. Failure Handling** | Upstream error -> `DEGRADED`/`UNAVAILABLE`; unconfigured -> `503 BLOCKED_EXTERNAL_ACCESS`; stale feeds ignored | Timeouts -> `UNKNOWN` (never double-dispatches); unconfigured -> `503` | Upstream error -> `IntegrationError` (`502`/`503`) | Returns `{ verified: false }` + non-Aadhaar `fallback` methods | `IntegrationError`; PII/OTP scrubbed before any return/log | Standard DB `withDb` `503` error handler |
| **10. Retry Behavior** | Bounded `maxRetries: 1` on `GET` health/sync | **`maxRetries: 0`** on emergency `POST /dispatches` (uses `Idempotency-Key`); `maxRetries: 1` on `GET /health` | `fetchWithRetry` bounded on safe/idempotent requests | `maxRetries: 1` with per-request `X-Request-Id` idempotency | Idempotency dedup map (`_dedupKeys`), bounded retries | Manual transactional update (`prisma.$transaction`) |
| **11. Timeout Handling** | `4000ms` health probe timeout (`AbortController`) | `4000ms` health probe; `5000ms` dispatch timeout | `fetchWithRetry` bounded HTTP timeout | `6000ms` KUA HTTP timeout | `fetchWithRetry` bounded HTTP timeout | Prisma query error boundary |
| **12. Audit Logging** | Logged via `recordAudit` (`HMS_SYNC_*`), credentials redacted via `redactSensitive()` | `CAD_WEBHOOK_PROCESSED`, `EMERGENCY_AMBULANCE_REQUEST` | `ABDM_WEBHOOK_PROCESSED` | `AADHAAR_EKYC_VERIFIED` (`rawAadhaarStored: false`) | PII scrubbed (`scrubMedicalPii`), opt-out enforced | Immutable `BloodInventoryHistory` + `AuditLog` |
| **13. Privacy & Consent** | Inventory aggregates only (zero patient PHI sent) | Explicit `consentConfirmed === true` required; min dispatch fields | Explicit `<handle>@abdm|@sbx` + `GRANTED` unexpired consent required | `CONSENT_REQUIRED` (`explicitConsent === true`), strips `SENSITIVE_AADHAAR_KEYS`, emergency bypass always preserved | Respects user notification opt-out & `scrubMedicalPii` removes clinical/OTP/UID strings | Non-patient depot aggregate counts only |
| **14. Test Status** | Mocked HTTP & `503` block tested in `integrations.test.js` | Mocked timeout/`UNKNOWN`, HMAC webhook, `NODE_ENV=test` block verified | Mocked ABDM token/consent/webhook verified | Mocked `400`/`503`/scrubbing verified | Mocked E.164/email, opt-out, PII scrub verified | Exact inventory update & RBAC tested in `api.test.js` |
| **15. Activation Blocker** | Missing hospital HMIS credentials & MoU | Missing 108 CAD credentials, webhook secret & State contract | Missing NHA ABDM sandbox/prod onboarding & certs | Missing licensed KUA partner, ASA connectivity & DPO PIA | Missing TRAI DLT IDs, templates & SMS/Email gateway keys | Adapter not yet built pending official C-DAC API spec & MoU |

*Law-Enforcement Disclosure Endpoint (`/api/privacy/police-access*`):* Permanently locked at `HTTP 403 POLICE_ACCESS_DISABLED` (`recordAudit` `"BLOCKED_POLICE_ACCESS_REQUEST"`) until formal statutory mandate, judicial SOP, and DPO governance approval.
