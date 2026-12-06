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
| **Shared Redis Rate Limiter** | `backend/src/config/redisClient.js` (`RedisRespClient`), `RedisRateLimitStore` | `BLOCKED_EXTERNAL_ACCESS` locally (bounded `MemoryRateLimitStore` fallback active in dev/test; no `REDIS_URL`) | Provisioned Redis 7+ cluster with `rediss://` TLS, `REDIS_FAIL_POLICY=fail_closed`, HA Sentinel/Cluster replication, memory sizing |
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
- **HMS Stale Feed:** Records older than `HMS_STALE_AFTER_MINUTES` (default `15`) are flagged `isStale: true` / `Data may be stale` in UI and admin snapshots.
- **Instant Rollback:** Unset provider env vars or set `HMS_MODE=blocked`, `AMBULANCE_CAD_MODE=blocked`, `ABDM_ENV=blocked`, `AADHAAR_VERIFICATION_ENABLED=false` and reload the service to return adapters immediately to `BLOCKED_EXTERNAL_ACCESS` without schema changes or data loss.
