# CareSphere Production Readiness & External Integration Runbook

**Active Node:** Bengaluru (`activeNode: "bengaluru"`)  
**Stack:** Node.js + Express + Prisma (`PostgreSQL`) backend · Vanilla HTML/CSS/JS frontend

---

## 1. Environment Configuration & Secret Management

Required production environment variables (see backend startup checks in `backend/src/server.js`, `backend/src/config/jwt.js`, `backend/src/config/encryption.js`):

- `NODE_ENV=production`
- `DATABASE_URL` — PostgreSQL connection string with TLS (`?sslmode=require`)
- `CLIENT_URL` — Comma-separated strict origin allowlist for browser clients (never `*` in production)
- `JWT_SECRET` — Cryptographically random secret (`>= 32` chars; fails fast on boot if missing/weak)
- `DOCUMENT_ENCRYPTION_KEY` — 64-char hex key (`32` bytes) for AES-256-GCM at-rest encryption of medical vault documents (fails fast in production if missing; rotate via envelope re-encryption before retiring old key)
- `TRUST_PROXY=1` — Required behind nginx/ALB/Cloudflare so rate limiters and `req.secure` evaluate client IPs/protocols accurately
- `ENFORCE_HTTPS=true` — Enables HTTPS enforcement (`301` redirect for non-API requests, `403` JSON rejection for plain-HTTP `/api/*` calls) alongside HSTS (`max-age=31536000; includeSubDomains`)

### Key Rotation & Legacy Document Handling
1. Never persist plaintext private documents (`encryptionVersion === "none"` or `encryptionIv == null`) in new uploads.
2. Before production go-live, audit `MedicalDocument` rows for legacy unencrypted entries (`WHERE encryption_version = 'none' OR encryption_iv IS NULL`), re-encrypt or purge sandbox fixtures, and store `DOCUMENT_ENCRYPTION_KEY` in a cloud KMS / Secret Manager rather than `.env` files.
3. Rotate `JWT_SECRET` during maintenance windows (all active sessions invalidate cleanly and users re-authenticate; per-user password changes also increment `tokenVersion` server-side).

---

## 2. Database Backup, Restore & Migrations

- **Apply schema migrations only (zero destructive resets):**
  ```bash
  cd backend
  npx prisma migrate deploy
  npx prisma migrate status
  ```
- **Pre-deployment & scheduled daily PostgreSQL backups (`pg_dump` custom format):**
  ```bash
  pg_dump --format=custom --no-owner --no-acl "$DATABASE_URL" > caresphere_$(date +%F_%H%M).dump
  ```
- **Verified restore drill (staging DB only — never overwrite production blindly):**
  ```bash
  pg_restore --clean --if-exists --no-owner --no-acl --dbname="$STAGING_DATABASE_URL" caresphere_backup.dump
  ```
- Encrypt all database dump artifacts before off-host archival and pair with automated point-in-time recovery (WAL archiving).

---

## 3. Security & Dependency Audit Status

- Backend runtime Express/CORS/Helmet/Auth middlewares enforce:
  - `app.disable("x-powered-by")`
  - Strict origin rejection & explicit Content Security Policy
  - Authentication & password-reset rate limits
  - Server-side `tokenVersion` JWT revocation
  - Query-string redaction in HTTP access logs
  - Patient-only ownership + time-limited scoped clinician grants for Medical Vault & appointment requests
  - Staff RBAC for hospital bed, blood bank, and pharmacy inventory updates
  - Shared OTP & registration-token storage (`backend/src/services/otpService.js`): uses `RedisRespClient` (`SET EX`, `GET`, atomic `MULTI/GET/DEL/EXEC`) for OTP challenges (5 min TTL) and single-use `registrationToken` JTIs (15 min TTL) when `REDIS_URL` is configured, and fails closed (`503 OTP_STORAGE_UNAVAILABLE`) in `NODE_ENV=production` without silent fallback to process memory; non-production dev/test uses bounded in-memory storage when `REDIS_URL` is absent. Provisioning a shared TLS Redis instance (`rediss://`) remains an infrastructure requirement for production multi-instance deployments.
- **Known dependency scan finding (`npm audit` in `backend/`):**
  - `4 high` transitive advisories tied exclusively to the development/migration CLI dependency `prisma` (`>=6.13.0-dev.1`, devDependency `"^6.4.1"`):
    - `prisma` -> `@prisma/config` -> `deepmerge-ts` (`<8.0.0`, `GHSA-ggr8-5vv4-36mx`, stack exhaustion)
    - `prisma` -> `@prisma/config` -> `effect` (`<=3.22.0`, `GHSA-7589-6fvf-x4pw`, ReDoS)
  - Scope: `prisma` is a CLI/devDependency tool (`npx prisma ...`) and is not loaded at runtime by `src/server.js`. Direct Express runtime dependencies (`@prisma/client`, `express`, `helmet`, `jsonwebtoken`, `bcryptjs`, `cors`, `dotenv`, `morgan`) reported zero advisories.
  - Remediation path: Resolving via npm requires a breaking major Prisma upgrade (`7.x`/`8.x`) alongside lockfile/client validation, so the advisories remain unresolved under the `6.x` compatibility freeze and should be scheduled as a dedicated major upgrade milestone before production launch.

---

## 4. External Integrations & Regulatory Sign-Off Checklist

**Current Readiness Classification:** **Integration Implementation Complete — External Provider Activation Pending**

All integration adapters, distributed Redis rate-limiting infrastructure, HMAC webhook verification handlers, admin readiness endpoints (`/api/integrations/status`, `/api/integrations/hms/sync`, `/api/integrations/webhooks/*`), and truthful frontend indicators are implemented in code and tested. Because no external provider credentials, institutional sandboxes, or government onboarding certificates are provisioned in the current environment, every unconfigured external adapter reports `BLOCKED_EXTERNAL_ACCESS` (`BLOCKED — EXTERNAL ACCESS REQUIRED`) cleanly and never fabricates live external responses.

| Capability / Component | Adapter & Route / Store | Current State | External Access / Activation Prerequisites |
|---|---|---|---|
| **Hospital / HMS Sync** | `backend/src/integrations/hmsAdapter.js` (`REST_HMS` & `FHIR_R4`), `POST /api/integrations/hms/sync` | `BLOCKED_EXTERNAL_ACCESS` (`realTimeHospitalTelemetry: false`) | Formal hospital/municipal HMS API specs, institutional MoU, `HMS_BASE_URL`, `HMS_API_KEY`/`HMS_BEARER_TOKEN`, IP allowlist |
| **108 / 112 CAD Dispatch** | `backend/src/integrations/ambulanceCadAdapter.js`, `POST /api/integrations/webhooks/ambulance-cad` | `BLOCKED_EXTERNAL_ACCESS` (`liveEmergency108Dispatch: false`) | State GVK-EMRI / 108 CAD agreement, `AMBULANCE_CAD_URL`, `AMBULANCE_CAD_API_KEY`, `AMBULANCE_CAD_WEBHOOK_SECRET`, live AVL SLA |
| **ABDM HIP / HIU Gateway** | `backend/src/integrations/abdmAdapter.js`, `POST /api/integrations/webhooks/abdm` | `BLOCKED_EXTERNAL_ACCESS` (`realAadhaarAbdmVerification: false`) | NHA ABDM sandbox onboarding, WASA security audit, HIP/HIU registration, `ABDM_CLIENT_ID`, `ABDM_CLIENT_SECRET`, `ABDM_WEBHOOK_SECRET` |
| **Aadhaar Identity (KUA/AUA)** | `backend/src/integrations/aadhaarAdapter.js` (disabled by default; emergency care bypass enforced) | `BLOCKED_EXTERNAL_ACCESS` (`AADHAAR_VERIFICATION_ENABLED=false`) | UIDAI KUA/AUA licensing, ASA connectivity, DPO legal privacy approval, zero raw UID/OTP/biometric retention compliance |
| **Notifications (SMS/Email/Push)** | `backend/src/integrations/notificationAdapter.js` (DLT + PII/OTP scrubbing) | `BLOCKED_EXTERNAL_ACCESS` (`externalSmsPushGateway: false`) | TRAI DLT Entity ID (`DLT_ENTITY_ID`), Sender ID (`DLT_SENDER_ID`), approved DLT Template IDs, SMS/SMTP/Push gateway keys |
| **Shared Redis (Rate Limits & OTP/JTI Sessions)** | `backend/src/config/redisClient.js` (`RedisRespClient`), `RedisRateLimitStore`, `otpService.js` | `BLOCKED_EXTERNAL_ACCESS` locally (bounded in-memory fallback in dev/test; fails closed in production without `REDIS_URL`) | Provisioned Redis 7+ cluster with `rediss://` TLS, `REDIS_FAIL_POLICY=fail_closed`, HA Sentinel/Cluster replication, memory sizing |
| **Medical Vault Object Storage** | Encrypted `BYTEA` / private local storage (`AES-256-GCM`) | Local encrypted storage active | Cloud KMS-backed SSE S3/object storage + lifecycle retention policy before large multi-node clinical attachments |

---

## 5. Production Activation, Redis Operations & Verification Checklist

Before flipping any integration adapter from `BLOCKED_EXTERNAL_ACCESS` to active staging or production:

### 5.1 Per-Integration Go-Live Steps
1. **Credentials & Transport:** Provision provider URLs (`https://` mandatory in `production`), mutual TLS / OAuth / API credentials, and webhook HMAC secrets (`AMBULANCE_CAD_WEBHOOK_SECRET`, `ABDM_WEBHOOK_SECRET`) via Cloud KMS / Secret Manager (never commit `.env`).
2. **Webhook Protection:** Ensure reverse proxies preserve raw request bodies for `POST /api/integrations/webhooks/*`, verify `X-CareSphere-Signature` / `X-CAD-Signature` / `X-ABDM-Signature`, and validate replay-window protection in logs.
3. **Consent & Regulatory Safety:** Confirm ABDM consent artefact expiry/revocation handling, verify `AADHAAR_VERIFICATION_ENABLED` stays `false` unless legally approved, and verify emergency care & `108`/`112` access remain unblocked regardless of identity verification state.
4. **Notification Safety:** Verify `NODE_ENV=test` never sends real SMS/emails without explicit safe-sink opt-in, enforce DLT template IDs on Indian SMS routes, and confirm medical diagnosis/OTP/UID scrubbing.
5. **Admin Verification & Health Check:** Confirm `GET /api/health` updates public integration booleans truthfully, call `POST /api/integrations/verify` (or `GET /api/integrations/status?verify=true` as `ADMINISTRATOR`/`GOVERNMENT`) so verified providers transition to `CONNECTED`, and confirm frontend banners update from `Integration not configured` cleanly.

### 5.1.1 Official Authorities & Registration Portals
- **Hospital / HMS Systems:** Respective State Health Department / Municipal Hospital NIC/HMIS authority (no universal single public registration endpoint without institutional MoU).
- **Emergency 108 / 112 Dispatch (Karnataka / Bengaluru):** Karnataka Department of Health and Family Welfare (`https://health.karnataka.gov.in`) / Arogya Kavacha 108 Centralised Command and Control Centre; webhook endpoint: `POST /api/integrations/webhooks/ambulance-cad`.
- **ABDM HIP / HIU Gateway:** National Health Authority (NHA) ABDM Sandbox & Registration Portals (`https://sandbox.abdm.gov.in`, `https://abdm.gov.in`, Facility HFR `https://hspsbx.abdm.gov.in/home`); webhook endpoint: `POST /api/integrations/webhooks/abdm`.
- **Aadhaar KUA / AUA Verification:** Unique Identification Authority of India (UIDAI — `https://uidai.gov.in`) via licensed ASA/AUA/KUA onboarding + internal DPO sign-off.
- **DLT SMS / Email / Push Notifications:** TRAI DLT Portal (e.g., `https://trueconnect.jio.com`, `https://dltconnect.airtel.in`, `https://www.vilpower.in`, `https://www.ucc-bsnl.co.in`) for Principal Entity & Template approval + verified SMTP/Push provider.

### 5.2 Shared Redis Sizing, HA, Security & Failure Policy
- **Transport Security:** `REDIS_URL` MUST use `rediss://` TLS in `production` (`parseRedisConfig` fails fast otherwise unless `REDIS_ALLOW_INSECURE_TLS=true` is explicitly set for private VPC testing).
- **Rate-Limit Failure Policy:** Set `REDIS_FAIL_POLICY=fail_closed` (`503` when Redis is unreachable) in production so rate limits cannot be bypassed across replicas; `/api/ready` automatically reports `503 unavailable` when required production Redis fails health checks.
- **High Availability & Sizing:** Deploy Redis 7+ with primary-replica Sentinel or managed cluster failover, `maxmemory-policy volatile-ttl` (or `allkeys-lru` with rate-limit keys bounded by `PEXPIRE` TTLs), TLS client auth, and encrypted snapshots if storing persistent state.

### 5.3 Failure Recovery & Rollback Plan
- **Provider Outage:** Non-idempotent 108 dispatch timeouts return `UNKNOWN` without blind retries; operators reconcile dispatch status via `AMBULANCE_CAD` webhook replay or portal logs while direct `108`/`112` phone calling remains prominent.
- **HMS Stale Feed:** Records older than `HMS_STALE_AFTER_MS` (default `900000` / 15 min) are flagged `isStale: true` / `Data may be stale` in UI and admin snapshots and skipped during PostgreSQL sync persistence.
- **Instant Rollback:** Unset provider env vars or set `AMBULANCE_CAD_ENABLED=false`, `ABDM_ENV=blocked`, `AADHAAR_VERIFICATION_ENABLED=false` and reload the service to return adapters immediately to `BLOCKED_EXTERNAL_ACCESS` without schema changes or data loss.

---

## 6. Production Hosting, Object Storage, Legacy Document Migration & Monitoring

### 6.1 Hosting, Reverse Proxy, TLS & CORS
- Terminate HTTPS at a reverse proxy (nginx, AWS ALB, or Cloudflare) and enforce TLS 1.2+/1.3 with HSTS (`NODE_ENV=production`, `ENFORCE_HTTPS=true`, `TRUST_PROXY=1`).
- Forward `X-Forwarded-Proto` and `X-Forwarded-For` cleanly from the proxy so rate limiters inspect real caller IPs (`getClientSource`) and HTTP callers on `/api/*` are rejected (`403`).
- Preserve raw HTTP request bodies cleanly across `/api/integrations/webhooks/*` so `express.json({ verify })` captures byte-exact `req.rawBody` for HMAC verification.
- Restrict `CLIENT_URL` strictly to production HTTPS frontend origins (never `*` or localhost origins).

### 6.2 Cloud KMS, Secret Management, Object Storage & Legacy Documents
- **Secrets Manager / KMS:** Store `JWT_SECRET`, `DATABASE_URL`, `DOCUMENT_ENCRYPTION_KEY`, `REDIS_URL`, and webhook HMAC secrets in a managed Secret Manager / KMS rather than plaintext `.env` files on host disks.
- **Encrypted Object Storage:** Migrate large Health Vault attachments from single-node local filesystem (`backend/storage/private-documents`) to private S3-compatible object storage with KMS Server-Side Encryption (SSE-KMS), private bucket ACLs, versioning, and audit logging before scaling horizontally.
- **Legacy Unencrypted Document Migration Procedure (Requires Approved Backup First):**
  1. Take and verify a full encrypted `pg_dump` backup + private filesystem snapshot before modifying rows.
  2. Audit plaintext rows via SQL: `SELECT id, "patientId", "storageKey", "encryptionVersion" FROM medical_documents WHERE encryption_version = 'none' OR encryption_iv IS NULL;`
  3. Run a staging rehearsal encrypting legacy files with `encryptBuffer()` (AES-256-GCM), updating `encryptionVersion = 'aes-256-gcm'`, `encryptionIv`, `encryptionAuthTag`, `encryptionKeyId`, and verifying byte-for-byte SHA-256 decrypt integrity before running on production.

### 6.3 Monitoring, Alerts & Incident Response
- **Health & Readiness Probes:** Poll `GET /api/ready` (`503` when PostgreSQL or required production Redis is unreachable) from load-balancer target groups and `GET /api/health` for non-sensitive public subsystem status.
- **Alerts:** Trigger PagerDuty/Slack ops alerts on repeated `503` readiness failures, `RedisRateLimitUnavailableError` (`503`) spikes, `INVALID_WEBHOOK_SIGNATURE` (`401`) or `WEBHOOK_REPLAY_DETECTED` (`409`) floods, and emergency break-glass review queue backlog (`GET /api/medical-records/emergency-access/review`).
- **Incident Response:** Revoke compromised JWT sessions platform-wide via `JWT_SECRET` rotation or per-account via `tokenVersion` increment; disable malfunctioning external adapters via env rollback (`BLOCKED_EXTERNAL_ACCESS`) while keeping local citizen portal & direct `108`/`112` calling intact.

---

## 7. Complete External Provider Onboarding Checklist (Tasks 5)

All 7 external ecosystems remain **`BLOCKED_EXTERNAL_ACCESS` / Disabled** until valid institutional credentials and approvals are provisioned:

| Ecosystem | Responsible Authority & Official Portal | Required Approvals / Legal Sign-Off | Required Env Vars (Names Only) | Callback / Sandbox Status |
|---|---|---|---|---|
| **1. Hospital / HMS** | Respective State Health Dept / Municipal Hospital NIC/HMIS authority | Hospital MoU, Data Sharing Agreement, API spec (`REST_HMS` or `FHIR_R4`) | `HMS_PROVIDER_TYPE`, `HMS_API_BASE_URL`, `HMS_AUTH_TOKEN`, `HMS_HOSPITAL_MAP_JSON`, `HMS_STALE_AFTER_MS` | Poll-based sync (`POST /api/integrations/hms/sync`); sandbox URL provisioned per hospital |
| **2. Ambulance CAD & AVL GPS** | Karnataka Dept. of Health & Family Welfare (`https://health.karnataka.gov.in`) / State 108 EMRI Command Centre | State 108 CAD SLA, non-emergency test endorsement, live AVL GPS feed agreement | `AMBULANCE_CAD_ENABLED`, `AMBULANCE_CAD_API_URL`, `AMBULANCE_CAD_API_KEY`, `AMBULANCE_CAD_WEBHOOK_SECRET`, `AMBULANCE_CAD_PROVIDER_NAME` | Sandbox/test isolated; callback `POST /api/integrations/webhooks/ambulance-cad` |
| **3. ABDM (HIP / HIU / ABHA)** | National Health Authority ABDM (`https://sandbox.abdm.gov.in`, `https://abdm.gov.in`, HFR `https://hspsbx.abdm.gov.in/home`) | Sandbox approval, HFR Facility ID, CERT-In WASA security audit | `ABDM_ENV`, `ABDM_GATEWAY_URL`, `ABDM_CLIENT_ID`, `ABDM_CLIENT_SECRET`, `ABDM_HIP_ID`, `ABDM_HIU_ID`, `ABDM_WEBHOOK_SECRET` | Official ABDM Sandbox available; callback `POST /api/integrations/webhooks/abdm` |
| **4. Aadhaar KUA / AUA (Optional)** | UIDAI (`https://uidai.gov.in`) via licensed ASA | UIDAI Sub-KUA/AUA license, ASA link, DPO privacy sign-off (keep `false` until approved; emergency never blocked) | `AADHAAR_VERIFICATION_ENABLED`, `AADHAAR_PROVIDER_TYPE`, `AADHAAR_KUA_GATEWAY_URL`, `AADHAAR_AUA_LICENSE_KEY` | UIDAI ASA sandbox upon authorization; **disabled by default** |
| **5. DLT Messaging (SMS/Email/Push)** | TRAI DLT Portals (`https://trueconnect.jio.com`, `https://dltconnect.airtel.in`, `https://www.vilpower.in`, `https://www.ucc-bsnl.co.in`) | Principal Entity (PE) ID, Telemarketer binding, 6-char Header, Template IDs, DKIM/SPF SMTP | `SMS_GATEWAY_URL`, `SMS_GATEWAY_API_KEY`, `DLT_ENTITY_ID`, `DLT_SENDER_ID`, `EMAIL_GATEWAY_URL`, `EMAIL_GATEWAY_API_KEY`, `PUSH_*` | Disabled in `NODE_ENV=test`; PE/Template sandbox testing via operator |
| **6. e-RaktKosh Blood Bank Federation** | MoHFW National Blood Cell & C-DAC Noida (`https://eraktkosh.mohfw.gov.in/`, contact `eraktkosh@cdac.in`) | State NHM Nodal Officer endorsement, Blood Bank license verification, C-DAC API token | Dedicated future `ERAKTKOSH_*` adapter config (not yet active; staff manual `PATCH` active locally) | Staging API access issued by C-DAC Noida upon institutional request |
| **7. Statutory Police Access** | State Home Department & State Health Department | Written statutory SOP, legal warrant / lawful order authentication workflow, independent oversight | No API key bypass exists; `/api/privacy/police-access*` intentionally hardcoded to `403 POLICE_ACCESS_DISABLED` | **Intentionally Disabled** |

---

## 8. Prisma Security Advisories & Separate Upgrade Plan (Task 6)

- **Current Locked Versions:** `prisma@6.19.3` (`devDependencies`) and `@prisma/client@6.19.3` (`dependencies`), declared as `"^6.4.1"` in `backend/package.json`.
- **Verified `npm audit` Findings:**
  - `deepmerge-ts <8.0.0` (`GHSA-ggr8-5vv4-36mx`, high severity — stack exhaustion via `@prisma/config`)
  - `effect <=3.22.0` (`GHSA-7589-6fvf-x4pw`, high severity — ReDoS via `@prisma/config`)
  - Vulnerable `prisma` range reported by npm audit: `6.13.0-dev.1 - 7.10.0 || 7.11.0-dev.1 - 8.1.0-dev.4`.
- **Compatible Target & Breaking Changes:**
  - Upgrading cleanly out of the vulnerable CLI path requires a major Prisma upgrade (`>=7.10.1+` or `8.x` validated target).
  - Potential breaking changes across Prisma 7+: ESM/TypeScript `prisma.config.ts` configuration shift, generated client entry changes, and stricter driver/adapter defaults.
- **Step-by-Step Upgrade & Rollback Plan (Separate Approved Branch Only):**
  1. Create an isolated branch `chore/prisma-major-upgrade` from updated integration branch.
  2. Provision an isolated test/staging PostgreSQL database (restore sanitized snapshot — never touch production or active dev data blindly).
  3. Update `prisma` and `@prisma/client` together (`package.json` + `package-lock.json`), adapt `prisma.config.*` / generator paths as required, and regenerate Prisma Client (`npx prisma generate`).
  4. Verify `npx prisma validate`, `npx prisma migrate status`, seed idempotency, and full `npm run test:all` (`115` tests: `75` frontend + `40` backend) + `npm audit` clean output.
  5. **Rollback:** If any regression occurs, revert `package.json`, `package-lock.json`, and config changes cleanly, run `npm ci` + `npx prisma generate`, and verify schema state (avoiding destructive SQL migrations during tooling upgrades).

---

## 9. Multi-City Expansion Readiness (Task 7)

CareSphere models every domain resource (`Hospital`, `Doctor`, `BloodBank`, `MedicineInventory`, `AmbulanceProvider`, `User`) with a foreign key to `City.id`:
- **Active Node:** `bengaluru` (`status: "active"`).
- **Pre-Registered Upcoming Nodes:** `mysuru` (Karnataka), `mumbai` (Maharashtra), `delhi` (Delhi), `chennai` (Tamil Nadu), `hyderabad` (Telangana) — all `status: "upcoming"`.
- **Safe Activation Gate (Zero Fake Data):** Before flipping any upcoming city to `"active"`:
  1. Obtain verified municipal/state facility directories, blood bank rosters, pharmacy inventories, and emergency fleet contacts from authorized regional nodal officers.
  2. Provision and verify regional staff (`HOSPITAL_STAFF`, `BLOOD_BANK_STAFF`, `AMBULANCE_STAFF`, `GOVERNMENT`, `ADMINISTRATOR`) scoped to that municipality.
  3. Seed/import verified records idempotently in a transactional script (never fabricating bed/doctor/blood/ambulance figures), update `City.status = "active"`, and smoke-test `/api/hospitals?city=<slug>`, `/api/beds?city=<slug>`, and frontend city switcher flows.

---

## 10. Manual Interactive Browser Verification Checklist

Sign In, Forgot Password, Mobile OTP, Create Account, Manual Registration, Review Profile, and normalized authentication error handling have already been manually tested locally. Because host Chrome remote debugging (`DevToolsActivePort`) was unavailable during automated runs, execute the remaining module checks (including the 9-role **Choose Your Role** step and removal of **Save for later**) in Chrome/Edge against a freshly restarted server with `SERVE_FRONTEND=true` (`http://localhost:5000/index.html`) before release:

1. **Create Account Role Selection & No Save-Later Check:** Walk through both **Aadhaar** and **Manual** paths to verify **Choose Your Role** renders all 9 CareSphere roles, keeps **Continue** disabled until a role is selected, preserves selection across Back/Next, routes clinical/organizational/admin selections strictly to verification previews without creating privileged accounts, and confirms **Save for later** is absent from Basic Information.
2. **Auth Session Persistence:** Log in as a patient, reload tab to verify `sessionStorage` continuity and reactive Health Vault / Profile unlocking, log out, and confirm token/UI session clears cleanly.
3. **Role & Integration Dashboard:** Switch to `System Administrator` / `Government Official` preview and (when logged in with admin credentials) verify `External Integration Readiness (Non-PII)` displays truthful unconfigured notices (`Integration not configured`, `Local preview — no real dispatch`, `Verification unavailable`) without exposing secrets or allowing patient Health Vault downloads.
4. **Core Services & Transparency:** Inspect Hospitals, Beds, Doctors, Blood Stock, Medicines, and Appointment booking (past-date/duplicate guards, loading/empty/stale/unavailable notices).
5. **Ambulance Local Preview:** Open Ambulance Dispatch form and confirm the warning explicitly shows `Local preview — no real dispatch` alongside `108`/`112` call links.
6. **Private Health Vault:** Upload/view/download/revoke/delete a test document as patient, sign out, and confirm cached records disappear from memory immediately.
7. **Chatbot, Profile, Themes & Mobile:** Query `Ask CareSphere` chatbot online & offline, switch Light/Dark/High-Contrast themes in Profile & Settings, and resize to `390x844` mobile viewport to verify bottom nav and layout without horizontal clipping.
