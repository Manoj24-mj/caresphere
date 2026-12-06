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

## 4. External Integrations & Regulatory Sign-Off Checklist (Currently Simulated / Disabled)

As surfaced honestly on `GET /api/health` (`integrations`), the following external ecosystems are **not live** and require institutional credentials, API agreements, and legal sign-off before production enablement:

| Capability | Current State in Codebase | Production Prerequisite |
|---|---|---|
| Hospital Bed & ICU Telemetry | Staff portal / local seed (`realTimeHospitalTelemetry: false`) | Signed MoU + HMHS / NIC hospital API feeds |
| Emergency 108/112 & Ambulance GPS | Local/DB dispatch log + `tel:108`/`112` links (`liveEmergency108Dispatch: false`) | State GVK EMRI / 108 CAD webhook + live AVL GPS feed |
| Aadhaar / ABDM Verification | Explicitly disabled (`realAadhaarAbdmVerification: false`); no real Aadhaar/OTPs stored | UIDAI/ABDM sandbox -> production KUA/AUA certification + DPO audit |
| Blood Bank Inventory Grid | Facility staff authenticated updates | e-RaktKosh API integration |
| SMS / Push / Email Delivery | Notification preferences saved only (`externalSmsPushGateway: false`) | DLT-registered SMS gateway (NIC/MSG91) + transactional email relay |
| Police Verification Portal | Emergency read-only / audit-protected scope only | State Home & Health Department SOP + legal warrant workflow |
| Medical File Storage | Encrypted `BYTEA` / disk storage with AES-256-GCM | Object storage (S3-compatible KMS SSE) for large clinical media |
