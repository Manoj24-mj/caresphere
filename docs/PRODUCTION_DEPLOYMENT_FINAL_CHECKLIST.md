# CareSphere Workstream 6A — Production Deployment Final Checklist

**Date:** 2026-12-18T09:05:00Z
**Status:** NOT READY FOR PRODUCTION — critical prerequisites unmet
**Branch:** main (commit 1c0dc71)

---

## A. Environment Configuration

### Required Settings

| Setting | Required Value | Current Status | Evidence |
|---------|---------------|----------------|----------|
| `NODE_ENV` | `production` | NOT SET | Defaults to development; fail-closed rate limiting, HSTS, HTTPS enforcement not active |
| `ENFORCE_HTTPS` | `true` | NOT SET | HTTPS redirect not enforced |

### Production Environment Template (placeholders only — do not copy `.env`)

```
NODE_ENV=production
ENFORCE_HTTPS=true
PORT=5000
TRUST_PROXY=1
CLIENT_URL=https://<your-domain>.com
DATABASE_URL=postgresql://<user>:<password>@<host>:5432/caresphere_prod?schema=public
REDIS_URL=rediss://<user>:<password>@<host>:6379
JWT_SECRET=<generate-64-char-random-secret>
ENCRYPTION_KEY=<generate-32-byte-hex-key>
EMAIL_OTP_SECRET=<generate-64-char-random-secret>
SMTP_HOST=smtp-relay.brevo.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=<brevo-smtp-user>
SMTP_PASSWORD=<brevo-smtp-password>
SMTP_FROM=CareSphere<noreply@<your-domain>.com>
SMS_OTP_ENABLED=false
SMS_OTP_MOCK_MODE=true
MSG91_AUTH_KEY=<msg91-auth-key>
MSG91_TEMPLATE_ID=<msg91-template-id>
MSG91_SENDER_ID=<approved-sender-id>
MSG91_BASE_URL=https://api.msg91.com
DLT_OTP_TEMPLATE_ID=<trai-dlt-template-id>
DLT_SENDER_ID=<trai-approved-sender-id>
REDIS_FAIL_POLICY=fail_closed
REDIS_ALLOW_DEGRADED_MEMORY=false
PREPARATION_PHASE_LOCK=true
```

**Do not modify local `.env` files or expose secrets.** This template contains placeholders only.

---

## B. Configuration Checks

| Check | Status | Evidence |
|-------|--------|----------|
| Secure cookie settings | IMPLEMENTED | Session cookies via JWT; secure flag depends on HTTPS enforcement |
| HTTPS enforcement | NOT ACTIVE | `ENFORCE_HTTPS=true` not set; `NODE_ENV` not `production` |
| CORS allowlist | IMPLEMENTED | `backend/src/app.js` — CLIENT_URL + dev origins only in non-production |
| JWT configuration | IMPLEMENTED + FAIL-FAST | `validateJwtConfig()` at app import and server startup |
| SMTP configuration | CONFIGURED (Brevo) | Brevo SMTP credentials present in `.env`, not live-tested |
| SMS configuration | NOT CONFIGURED | MSG91 credentials absent; `SMS_OTP_ENABLED` not set |
| Database connection security | IMPLEMENTED | Prisma with PostgreSQL; SSL/TLS via connection string params |
| Redis security | IMPLEMENTED | TLS enforced in production; fail-closed policy |
| Production error handling | IMPLEMENTED | Error handler sanitizes messages; no stack traces leaked |
| Debug endpoint restrictions | IMPLEMENTED | No debug endpoints exposed; `/api/health` and `/api/ready` only |

---

## C. Production Deployment Blockers

| # | Blocker | Severity | Required Action | Owner |
|---|---------|----------|-----------------|-------|
| 1 | `NODE_ENV=production` not set | Critical | Set in production deployment environment | DevOps |
| 2 | `ENFORCE_HTTPS=true` not set | Critical | Set in production deployment environment | DevOps |
| 3 | Clinical governance sign-off (8 items) | Critical | Qualified clinician review of all clinical rules | Clinical Lead |
| 4 | Penetration test | High | Third-party pen test before production | Security |
| 5 | Dependency vulnerability scan — FIXED via npm overrides (0 vulnerabilities, 0 high) | RESOLVED | Engineering |
| 6 | Live email delivery test | Medium | Brevo SMTP live test with designated recipient | QA + Ops |
| 7 | Live SMS delivery test | EXCLUDED | SMS OTP explicitly excluded per user instruction — no MSG91 config, no TRAI DLT, no SMS sent | N/A |
| 8 | Load/performance testing | Medium | Production-scale load test | QA |
| 9 | Backup and restore verification | Medium | pg_dump backup + restore test on staging | DBA | TESTED (disposable DB) — 43 tables, 8,667 rows, 0 mismatches; restore test not yet run against staging DB |

---

## D. Production Readiness Decision

**Status: NOT READY FOR PRODUCTION**

Production deployment is blocked on critical items #1, #2, #3. No production deployment should proceed until all critical blockers are resolved and verified.

**Recommended status after blockers resolved:** STAGING READY (with clinical governance sign-off) → PRODUCTION CANDIDATE (after pen test + dependency scan) → PRODUCTION READY (after live OTP + load testing)
