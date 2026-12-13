# CareSphere Production Infrastructure & Secret Management Readiness

**Repository:** `Manoj24-mj/caresphere` (`main` baseline `a262b0d`)  
**Status:** **NOT PROVISIONED LOCALLY** — Code-level fail-fast guards, encryption primitives, and readiness probes are implemented; managed cloud PostgreSQL, TLS Redis, KMS, private object storage, and HTTPS reverse-proxy infrastructure must be provisioned by an authorized cloud/infrastructure administrator before deployment.

---

## 1. Audited Code Implementation Summary

| Subsystem | Inspected Implementation | Production Enforcement Behavior | Audit Findings & Gaps |
|---|---|---|---|
| **PostgreSQL Config** | `backend/src/config/database.js` | `validateDatabaseConfig()` fails fast if `NODE_ENV=production` lacks `DATABASE_URL` or sets `sslmode=disable`. Prisma logs errors only outside `development`. | No host TLS cert pinned in code—production `DATABASE_URL` must append `?sslmode=require` or `?sslmode=verify-full` and configure pool parameters (`connection_limit`, `pool_timeout`). |
| **Redis Client & Rate Limits** | `backend/src/config/redisClient.js`, `backend/src/middleware/rateLimiter.js` | Custom zero-dependency RESP2 TCP/TLS client (`RedisRespClient`). `parseRedisConfig()` enforces `rediss://` when `NODE_ENV=production` (`REDIS_TLS_REQUIRED !== "false"`) and validates server certs (`rejectUnauthorized: true`). Defaults `REDIS_FAIL_POLICY=fail_closed` (`503` on outage). | Requires managed TLS Redis provisioning. Multi-node rate limit bypass prevented only when `REDIS_FAIL_POLICY=fail_closed` and `REDIS_URL` is configured. |
| **OTP & Registration Token Store** | `backend/src/services/otpService.js` | Uses HMAC-SHA256 challenge hashes (`JWT_SECRET`), 5-minute OTP TTL, 5-attempt cap, and atomic Redis `MULTI/GET/DEL/EXEC` (`consumeKey`) for single-use 15-minute `registrationToken` JTIs. Fails closed (`503 OTP_STORAGE_UNAVAILABLE`) in production without silent memory fallback. | Depends on provisioned shared Redis in production multi-instance clusters. |
| **JWT Signing & Revocation** | `backend/src/config/jwt.js`, `backend/src/middleware/auth.js` | Fails fast if `JWT_SECRET` is missing, `<32` chars, a placeholder, or `<8` unique chars in production. Issues `1h` HS256 tokens checked against DB `User.tokenVersion`. | Must inject `JWT_SECRET` via Cloud Secret Manager / KMS rather than host `.env` files. |
| **Document Encryption** | `backend/src/config/encryption.js`, `backend/src/services/documentStorage.js` | `validateEncryptionConfig()` fails fast if `DOCUMENT_ENCRYPTION_KEY` is missing, != 32 bytes, repeated hex, or low entropy (`<12` unique bytes) in production. Uses AES-256-GCM envelope encryption (fresh per-file 256-bit DEK wrapped by KEK with AAD `CareSphere-MedicalDocument-v1`). | Local disk root (`backend/storage/private-documents`) is single-node; must migrate to private SSE-KMS object storage before horizontal scaling. Any pre-Phase-15 plaintext rows require audit/re-encryption. |
| **HTTP / Proxy / Readiness** | `backend/src/app.js`, `backend/src/server.js`, `backend/src/routes/index.js` | `app.disable("x-powered-by")`, `trust proxy` (`1` in prod), `ENFORCE_HTTPS=true` (`403` JSON for plain-HTTP `/api/*`, `301` HTTPS redirect), HSTS (`1y; includeSubDomains`), strict `CLIENT_URL` CORS allowlist, `/api/ready` (`503` if DB or required Redis down), request/headers timeouts + `SIGINT`/`SIGTERM` graceful shutdown. | Single-origin `SERVE_FRONTEND=true` relaxes `style-src` with `'unsafe-inline'`; separate frontend hosting (`SERVE_FRONTEND=false`) keeps CSP strict. |

---

## 2. Required Production Environment Variables

See `backend/.env.example` for template definitions (never commit real `.env` files or secrets):

| Variable | Required Value / Format in Production | Enforcement / Purpose |
|---|---|---|
| `NODE_ENV` | `production` | Activates fail-fast secret checks, strict CORS (no localhost fallback), HSTS, TLS Redis requirement, fail-closed policies. |
| `PORT` | `5000` (or platform port) | Express listening port behind reverse proxy. |
| `DATABASE_URL` | `postgresql://<least_priv_user>:<secret>@<host>:5432/<db>?sslmode=require` (or `verify-full`) | PostgreSQL TLS connection string; add `&connection_limit=20&pool_timeout=10` matching instance RAM/max_connections. |
| `CLIENT_URL` | `https://caresphere.example.gov.in` (comma-separated) | Strict CORS origin allowlist; `*` is forbidden. |
| `JWT_SECRET` | Random `>= 64` hex / `>= 32` high-entropy chars | HS256 JWT signing & OTP challenge HMAC key. |
| `JWT_EXPIRES_IN` | `1h` | Short-lived access token lifetime. |
| `DOCUMENT_ENCRYPTION_KEY` | Random 32-byte key (`64` hex chars or `44`-char Base64) | AES-256-GCM Key-Encryption Key (KEK) wrapping per-file DEKs. |
| `DOCUMENT_ENCRYPTION_KEY_ID` | e.g., `kms-kek-2026-v1` | Identifier persisted on `MedicalDocument.encryptionKeyId` for non-breaking key rotation. |
| `REDIS_URL` | `rediss://:<password>@<redis-host>:6380/0` | TLS-encrypted shared Redis for OTP/JTI & distributed rate limits. |
| `REDIS_TLS_REQUIRED` | `true` | Rejects plaintext `redis://` URLs when `NODE_ENV=production`. |
| `REDIS_FAIL_POLICY` | `fail_closed` | Returns HTTP `503` if Redis is unreachable instead of falling back to local memory. |
| `REDIS_ALLOW_DEGRADED_MEMORY` | `false` | Disables in-memory OTP/JTI fallback in production. |
| `TRUST_PROXY` | `1` (set accurately to proxy hop count) | Ensures `req.ip` and `req.secure` honor `X-Forwarded-*` only behind trusted LB/nginx. |
| `ENFORCE_HTTPS` | `true` | Rejects unencrypted `/api/*` calls (`403`) and redirects non-API routes (`301`). |
| `SERVE_FRONTEND` | `false` (recommended behind CDN/nginx) | Keeps backend CSP free of `'unsafe-inline'` in `style-src` and avoids serving static HTML from API replicas. |

---

## 3. PostgreSQL Production Readiness

### 3.1 Connection, TLS & Least Privilege
- Provision a dedicated non-superuser PostgreSQL application role (e.g., `caresphere_app`) granted only `SELECT`, `INSERT`, `UPDATE`, `DELETE` on CareSphere tables; use a separate migration role (`caresphere_migrator`) solely during CI/CD release jobs.
- Enforce SSL (`sslmode=require` or `verify-full` with CA bundle mounted on hosts) on PostgreSQL server (`pg_hba.conf` `hostssl`) and `DATABASE_URL`.
- Size Prisma connection pooling conservatively (`connection_limit` per Node worker × replica count `< max_connections` / PgBouncer transaction pool capacity).

### 3.2 Migration, Backup & Recovery Procedure (Non-Destructive)
- **Migrations:** Never run `prisma migrate dev`, `prisma migrate reset`, or `prisma db push --force-reset` against production. Execute only:
  ```bash
  cd backend
  npx prisma migrate deploy
  npx prisma migrate status
  ```
- **Automated Backups & PITR:** Configure continuous WAL archiving (Point-In-Time Recovery, >= 7–30 day retention) plus encrypted daily `pg_dump --format=custom`:
  ```bash
  pg_dump --format=custom --no-owner --no-acl "$DATABASE_URL" > caresphere_pre_deploy_$(date +%F_%H%M).dump
  ```
- **Restore Drill & Rollback:** Rehearse restores into an isolated staging database (`pg_restore --clean --if-exists --no-owner --no-acl --dbname="$STAGING_DATABASE_URL" ...`). Backward-incompatible schema changes must deploy as two-phase expand/contract migrations so previous app containers can roll back cleanly without data loss.

---

## 4. Redis Production Readiness

- **Implementation:** `backend/src/config/redisClient.js` connects over `tls.connect({ rejectUnauthorized: true })`, sends optional `AUTH [username] <password>` and `SELECT <db>`, enforces connect + command timeouts (`2500ms + 2000ms` default, configurable via `REDIS_CONNECT_TIMEOUT_MS` / `REDIS_COMMAND_TIMEOUT_MS`), and destroys timed-out sockets cleanly.
- **Required Managed Redis Configuration:** Redis 7+ HA (Primary + Replica / Sentinel / Cluster), TLS enabled on port `6380`/`6379`, ACL user with strong password, `maxmemory-policy volatile-ttl` (all OTP/JTI and rate-limit keys carry explicit `EX`/`PEXPIRE` TTLs), encrypted-at-rest failover snapshots disabled or KMS-encrypted.
- **Multi-Instance & Outage Behavior:** With `REDIS_FAIL_POLICY=fail_closed`, OTP verification/issuance and rate-limited endpoints fail closed with `503` when Redis disconnects, and `GET /api/ready` immediately transitions to `503 unavailable` so the load balancer takes degraded replicas out of rotation.

---

## 5. KMS, Secret Management & Key Rotation

- **Secret Injection:** Load `JWT_SECRET`, `DOCUMENT_ENCRYPTION_KEY`, `DATABASE_URL`, `REDIS_URL`, and webhook secrets into runtime environment variables from Cloud KMS / Secret Manager (AWS Secrets Manager, GCP Secret Manager, Azure Key Vault, or HashiCorp Vault) via IAM workload identity—never plaintext files committed to Git or baked into container images.
- **JWT Rotation:** Rotate `JWT_SECRET` during planned maintenance (prior active sessions invalidate immediately and users re-sign in; per-user logout, password change, and OTP password reset also increment `User.tokenVersion`).
- **Document KEK / DEK Envelope Rotation (Preserving Existing Files):**
  - Each `MedicalDocument` stores `encryptionKeyId`, `encryptionIv`, `encryptionAuthTag`, and `wrappedDek`.
  - To rotate `DOCUMENT_ENCRYPTION_KEY` without rendering existing documents unreadable:
    1. Keep previous decryption keys mapped by `encryptionKeyId` in an authenticated read-only keyring during transition (or run a batch re-wrapping job that unwraps `wrappedDek` with the old KEK and re-wraps it with the new `DOCUMENT_ENCRYPTION_KEY_ID` inside a transaction).
    2. Set `DOCUMENT_ENCRYPTION_KEY` + updated `DOCUMENT_ENCRYPTION_KEY_ID` so new uploads wrap under the new key ID.
  - **Disaster Recovery:** Losing `DOCUMENT_ENCRYPTION_KEY` renders all wrapped medical documents permanently unrecoverable; enable KMS deletion protection (`30`-day pending deletion window) and cross-region automated KMS key/secret backups.

---

## 6. Private Document Object Storage Migration Plan

- **Current Local Behavior (`backend/src/services/documentStorage.js`):** Writes encrypted binary blobs outside web roots (`DOCUMENT_STORAGE_DIR` or `backend/storage/private-documents`) using UUID + safe extension (`pdf`/`png`/`jpg`) validated against MIME + magic bytes (`5 MB` limit). Zero public static routes serve `storage/`.
- **Production Object Storage Requirements (Approval Required Before Migration):**
  1. Provision a private cloud object bucket (S3/GCS/MinIO) with **Public Access Block = ALL**, **SSE-KMS encryption**, **Bucket Versioning**, and **Object Access Audit Logging**.
  2. Never serve public object URLs; keep downloads streaming strictly through authenticated `/api/medical-records/documents/:id/download` RBAC + grant checks + `AuditLog` writes (or short-lived `<=60s` KMS-signed private URLs only after RBAC & audit pass if needed for CDN offloading).
  3. Define legal medical-record retention and user-initiated soft/hard deletion policies (`DELETE /api/medical-records/documents/:id` removes metadata and object key with version-purge rules).
  4. **Legacy Pre-Phase-15 Check:** Before enabling production writes, audit `medical_documents` for any legacy plaintext records (`WHERE encryption_version = 'none' OR encryption_iv IS NULL`) and encrypt/purge dev fixtures. Do not upload real patient documents into dev/test storage.

---

## 7. HTTPS, Reverse Proxy & Edge Security

- **Proxy Setup:** Terminate TLS 1.2/1.3 at nginx / Cloud ALB / Cloudflare. Configure proxy to overwrite/set `X-Forwarded-Proto: https` and `X-Forwarded-For` from trusted edge IPs only, matching `TRUST_PROXY=1`.
- **Webhook Raw Body Preservation:** Reverse proxy must pass unbuffered JSON bytes for `POST /api/integrations/webhooks/*` so `express.json({ verify })` preserves exact `req.rawBody` for HMAC verification.
- **Transport & Headers:** With `NODE_ENV=production` and `ENFORCE_HTTPS=true`, Helmet enforces `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `X-Frame-Options: DENY`, referrer policy `strict-origin-when-cross-origin`, and strict CSP; plain-HTTP `/api/*` requests receive `403`.
- **Single-Origin vs Split Hosting CSP:** Deploy frontend assets on the CDN/reverse proxy with `SERVE_FRONTEND=false` on API containers so API responses emit strict `script-src 'self'` and `style-src 'self' https://fonts.googleapis.com` with zero `'unsafe-inline'`.

---

## 8. Administrator / DevOps Action Checklist (Unresolved Blockers)

1. Provision managed **PostgreSQL 14+** with TLS (`sslmode=require`/`verify-full`), least-privilege app role, WAL PITR backups, and encrypted off-host dumps.
2. Provision managed **Redis 7+** cluster with TLS (`rediss://`), strong auth, and `maxmemory-policy volatile-ttl`.
3. Provision **Cloud KMS / Secrets Manager** and inject high-entropy `JWT_SECRET`, `DOCUMENT_ENCRYPTION_KEY`, `DATABASE_URL`, and `REDIS_URL`.
4. Provision private **SSE-KMS Object Storage** and approve `documentStorage.js` storage adapter cutover + backup lifecycle policy.
5. Configure **HTTPS Load Balancer / Reverse Proxy** with TLS certs, `CLIENT_URL` HTTPS origin, `TRUST_PROXY=1`, `ENFORCE_HTTPS=true`, and `/api/ready` target-group health polling.
