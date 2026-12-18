# CareSphere Production Environment Configuration Template

**Date:** 2026-12-18T10:55:00Z
**Status:** TEMPLATE ONLY — NO SECRETS, NO .ENV MODIFICATIONS
**Purpose:** Safe production deployment configuration reference for DevOps/Operations

---

## 1. Required Environment Variables (Production)

| Variable | Required Value | Example Format | Purpose |
|----------|---------------|----------------|---------|
| `NODE_ENV` | `production` | `production` | Activates production security controls (HSTS, HTTPS enforcement, fail-closed rate limiting, strict JWT validation) |
| `ENFORCE_HTTPS` | `true` | `true` | Enforces HTTPS redirect / 403 for non-HTTPS API requests |
| `PORT` | Any valid port | `5000` | Server listen port |
| `TRUST_PROXY` | `1` | `1` | Enables Express trust proxy for correct client IP behind load balancer |
| `CLIENT_URL` | Production frontend origin | `https://care-sphere.gov.in` | CORS allowlist origin (no `*` allowed in production) |
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://user:pass@host:5432/caresphere_prod?schema=public` | Primary database connection |
| `REDIS_URL` | Redis connection string (TLS) | `rediss://user:pass@host:6379` | Shared Redis for rate limiting and OTP storage |
| `REDIS_FAIL_POLICY` | `fail_closed` | `fail_closed` | Rate limiting fails closed when Redis unavailable in production |
| `REDIS_ALLOW_DEGRADED_MEMORY` | `false` | `false` | Disables in-memory fallback in production |
| `JWT_SECRET` | >= 32 chars, high entropy | `<generated-64-char-secret>` | JWT signing secret (must not be a placeholder) |
| `JWT_EXPIRES_IN` | Any valid duration | `1h` | JWT token expiration |
| `DOCUMENT_ENCRYPTION_KEY` | 32-byte hex or base64 | `<64-hex-char-key>` | AES-256-GCM medical document encryption key |
| `DOCUMENT_ENCRYPTION_KEY_ID` | Key identifier | `env-kek-v1` | Encryption key identifier for rotation |
| `EMAIL_OTP_SECRET` | >= 32 chars, high entropy | `<generated-64-char-secret>` | HMAC secret for email OTP hashing |
| `SMTP_HOST` | Brevo SMTP relay | `smtp-relay.brevo.com` | Outbound SMTP host |
| `SMTP_PORT` | 587 | `587` | SMTP port (STARTTLS) |
| `SMTP_SECURE` | `false` | `false` | Opportunistic TLS (port 587) |
| `SMTP_USER` | Brevo SMTP username | `<brevo-smtp-user>` | SMTP authentication user |
| `SMTP_PASSWORD` | Brevo SMTP password | `<brevo-smtp-password>` | SMTP authentication password |
| `SMTP_FROM` | Verified sender address | `CareSphere<noreply@domain.com>` | From address for outbound email |
| `SMS_OTP_ENABLED` | `false` | `false` | SMS OTP explicitly disabled (excluded from scope) |
| `SMS_OTP_MOCK_MODE` | `true` | `true` | SMS OTP mock mode (no real SMS sent) |
| `PREPARATION_PHASE_LOCK` | `true` | `true` | Phase 3 synthetic import execution lock |

---

## 2. Production Security Controls (Implemented in Code)

| Control | Implementation Location | Status |
|---------|------------------------|--------|
| JWT config fail-fast validation | `backend/src/config/jwt.js` | IMPLEMENTED — rejects missing/weak/placeholder secrets |
| Encryption config fail-fast validation | `backend/src/config/encryption.js` | IMPLEMENTED — AES-256-GCM, rejects weak keys |
| CORS allowlist (no wildcard in prod) | `backend/src/app.js:41-58` | IMPLEMENTED — CLIENT_URL only in production |
| Helmet CSP | `backend/src/app.js:93-108` | IMPLEMENTED — script-src self + inline hashes |
| HSTS (production only) | `backend/src/app.js:111` | IMPLEMENTED — maxAge 31536000, includeSubDomains |
| Frameguard DENY | `backend/src/app.js:110` | IMPLEMENTED — clickjacking protection |
| HTTPS enforcement | `backend/src/app.js:26-39` | IMPLEMENTED — active when NODE_ENV=production + ENFORCE_HTTPS=true |
| `x-powered-by` disabled | `backend/src/app.js:18` | IMPLEMENTED |
| Error sanitization (production) | `backend/src/middleware/errorHandler.js:43-45` | IMPLEMENTED — generic 500 message, no stack traces |
| Request logging (query redaction) | `backend/src/app.js:143-146` | IMPLEMENTED — strips query strings from logs |
| Body size limits | `backend/src/app.js:149-157` | IMPLEMENTED — 10MB limit |
| Redis fail-closed rate limiting | `backend/src/middleware/rateLimiter.js` | IMPLEMENTED — 503 when Redis unavailable in production |
| Audit logging (no secrets) | `backend/src/middleware/audit.js` | IMPLEMENTED — no secrets/tokens in audit entries |
| OTP masking | `backend/src/services/emailOtpService.js:41-51` | IMPLEMENTED — masked email only in logs |
| Graceful shutdown | `backend/src/server.js:39-63` | IMPLEMENTED — 10s force timeout, SIGINT/SIGTERM handling |
| Request timeouts | `backend/src/server.js:34-37` | IMPLEMENTED — requestTimeout, headersTimeout, keepAliveTimeout |

---

## 3. Deployment Checklist (No Secrets)

Before deploying to production:

- [ ] Set `NODE_ENV=production` in production deployment environment
- [ ] Set `ENFORCE_HTTPS=true` in production deployment environment
- [ ] Configure `CLIENT_URL` with production frontend origin (no wildcard)
- [ ] Generate and configure `JWT_SECRET` (>= 32 chars, high entropy, not a placeholder)
- [ ] Generate and configure `DOCUMENT_ENCRYPTION_KEY` (32-byte hex/base64)
- [ ] Generate and configure `EMAIL_OTP_SECRET` (>= 32 chars, high entropy)
- [ ] Configure `SMTP_USER`, `SMTP_PASSWORD` from Brevo (verified sender domain)
- [ ] Configure `SMTP_FROM` with verified Brevo sender domain
- [ ] Configure `DATABASE_URL` pointing to production PostgreSQL instance
- [ ] Configure `REDIS_URL` with TLS (`rediss://`) for production Redis
- [ ] Set `REDIS_FAIL_POLICY=fail_closed` and `REDIS_ALLOW_DEGRADED_MEMORY=false`
- [ ] Set `TRUST_PROXY=1` if behind load balancer/reverse proxy
- [ ] Set `PORT` to production listen port
- [ ] Verify `SMS_OTP_ENABLED=false` (SMS OTP excluded)
- [ ] Set `PREPARATION_PHASE_LOCK=true` (Phase 3 import locked)
- [ ] Run `npm audit` — must report 0 vulnerabilities
- [ ] Run full test suite — all tests must pass
- [ ] Complete clinical governance sign-off (8 items)
- [ ] Commission third-party penetration test
- [ ] Complete Brevo SMTP live delivery test with designated recipient
- [ ] Complete production-scale load testing
- [ ] Verify pg_dump backup + restore procedure
- [ ] Verify health endpoint `/api/health` returns healthy
- [ ] Verify readiness endpoint `/api/ready` returns ready

---

## 4. .env NOT Modified

This template contains **no secrets**. The local `backend/.env` file remains unchanged with `NODE_ENV=development`. Production values must be injected by the deployment platform (Kubernetes secrets, environment variables, or secret manager) — never committed to git.

---

## 5. Health & Readiness Endpoints

| Endpoint | Method | Auth | Production Behavior |
|----------|--------|------|---------------------|
| `/api/health` | GET | None | Returns service health, database status, integration summary |
| `/api/ready` | GET | None | Returns 503 if PostgreSQL or required production Redis unreachable |

---

**End of Template**