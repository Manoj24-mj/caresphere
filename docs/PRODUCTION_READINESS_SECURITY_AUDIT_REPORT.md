# CareSphere Stage 6 — Production Readiness & Security Audit Report

**Date:** 2026-12-18T08:54:00Z
**Status:** Draft — pending user authorization for production deployment
**Branch:** main

---

## 1. Executive Summary

| Domain | Status | Blocking |
|--------|--------|----------|
| Security hardening | Implemented | None |
| Fail-fast configuration | Implemented | None |
| Rate limiting (Redis fail-closed in prod) | Implemented | None |
| Audit logging (PostgreSQL + fallback) | Implemented | None |
| Graceful shutdown | Implemented | None |
| CSP + HSTS + CORS allowlist | Implemented | None |
| OTP live delivery | NOT LIVE | Email OTP (Brevo) mock-tested, not live-delivered. SMS OTP explicitly excluded. |
| Clinical governance | NOT SIGNED OFF | Qualified clinician sign-off pending |
| Synthetic import execution | BLOCKED | PREPARATION_PHASE_LOCK=true |

**Overall:** Code is production-ready from a security architecture perspective; live delivery channels and clinical features require external approval before production rollout.

---

## 2. Security Architecture Review

### 2.1 app.js — Express Security Stack (`backend/src/app.js`)

| Security Control | Implementation | Production Status |
|------------------|---------------|-------------------|
| `x-powered-by` removal | `app.disable("x-powered-by")` (line 18) | Active |
| Trust proxy | `TRUST_PROXY=1` or `NODE_ENV=production` (lines 20-22) | Conditional |
| HTTPS enforcement | `ENFORCE_HTTPS=true` redirects /api to 403 if non-secure (lines 26-39) | Conditional on env |
| CSP with inline script hashes | `helmet.contentSecurityPolicy` with computed sha256 hashes (lines 62-109) | Active |
| HSTS | `maxAge: 31536000, includeSubDomains: true` in production (line 111) | Active in prod |
| Frameguard | `action: "deny"` (line 110) | Active |
| Referrer policy | `strict-origin-when-cross-origin` (line 112) | Active |
| CORS allowlist | CLIENT_URL env + dev origins only in non-production (lines 42-58, 127-140) | Active |
| Origin rejection middleware | 403 for origins not in allowlist (lines 116-125) | Active |
| Morgan query redaction | `safe-url` strips query strings (lines 143-146) | Active |
| Body size limit | `10mb` for json/urlencoded (lines 149-157) | Active |
| Dotfiles denial | `dotfiles: "deny"` for static serving (line 176) | Active when SERVE_FRONTEND |
| `.test.js` static denial | 404 for `.test.js` under `/assets` (line 179) | Active |
| SPA route whitelist | Only index/onboarding/logo-animation.html served (lines 183-186) | Active |
| Fail-fast JWT config | `validateJwtConfig()` at import (line 14) | Active |
| Fail-fast encryption config | `validateEncryptionConfig()` at import (line 15) | Active |

### 2.2 server.js — Server Startup & Shutdown (`backend/src/server.js`)

| Control | Implementation | Production Status |
|---------|---------------|-------------------|
| Dotenv load | `require("dotenv").config()` (line 1) | Active |
| Fail-fast config validation | JWT + encryption + database config at startup (lines 12-14) | Active |
| Integration startup validation | `defaultRegistry.validateStartupConfig()` throws if invalid (lines 15-18) | Active |
| Database connection | `connectDatabase()` before listen (line 25) | Active |
| Slowloris protection | `requestTimeout=30s`, `headersTimeout=35s`, `keepAliveTimeout=65s` (lines 35-37) | Active |
| Graceful shutdown | SIGINT/SIGTERM handlers, 10s force timeout fallback (lines 41-63) | Active |
| Unhandled rejection logging | Logs and continues (lines 67-69) | Active |
| Fatal startup exit | `process.exit(1)` on startServer failure (lines 75-78) | Active |

### 2.3 rateLimiter.js — Distributed Rate Limiting (`backend/src/middleware/rateLimiter.js`)

| Control | Implementation | Production Status |
|---------|---------------|-------------------|
| Client source extraction | `req.ip` / `req.socket.remoteAddress`, no spoofable header trust (lines 7-9) | Active |
| Redis-backed store | `RedisRateLimitStore` via `REDIS_URL` (lines 72-129) | Configured |
| Fail-closed in production | `REDIS_FAIL_POLICY=fail_closed` default when `NODE_ENV=production` (line 82) | Active |
| Memory fallback | `MemoryRateLimitStore` for dev/test single-node (lines 22-67) | Dev/test only |
| `REDIS_ALLOW_DEGRADED_MEMORY` | Explicit opt-in required to bypass fail-closed (lines 145-147) | Default false |
| Per-IP source cap | Optional `sourceMax` secondary limiter (lines 184-191) | Configurable |
| Rate limit headers | `X-RateLimit-Limit/Remaining/Reset`, `Retry-After` (lines 175-182) | Active |
| Test namespace tracking | `trackedKeys` for bounded cleanup in test env (lines 85-87, 103-105) | Test only |
| Fail-closed error | 503 `RedisRateLimitUnavailableError` when Redis unavailable in prod (lines 194-197) | Active |

### 2.4 audit.js — Audit Logging (`backend/src/middleware/audit.js`)

| Control | Implementation | Production Status |
|---------|---------------|-------------------|
| PostgreSQL audit table | `prisma.auditLog.create()` (lines 19-23) | Active when DB available |
| Console fallback | Safe console log if DB write fails (lines 30-31) | Active |
| No secrets in details | `details` documented as never containing secrets/tokens/pass codes/clinical content (line 5) | Policy |
| IP + user agent capture | `req.ip`, `req.socket.remoteAddress`, `user-agent` sliced to 255 chars (lines 13-14) | Active |
| Warning suppression in prod | DB write failure warnings only logged in non-production (lines 25-27) | Active |

---

## 3. Environment Configuration Security

**File:** `backend/.env` — NOT MODIFIED (per safety rules)

| Variable | Status | Note |
|----------|--------|------|
| `DATABASE_URL` | Configured | Not to be modified |
| `JWT_SECRET` | Configured | Fail-fast validated at startup |
| `ENCRYPTION_KEY` | Configured | Fail-fast validated at startup |
| `BREVO_SMTP_HOST` | Configured | Brevo SMTP credentials present |
| `BREVO_SMTP_PORT` | Configured | |
| `BREVO_SMTP_USER` | Configured | |
| `BREVO_SMTP_PASS` | Configured | Not live-tested |
| `MSG91_AUTH_KEY` | NOT configured | SMS delivery blocked |
| `MSG91_TEMPLATE_ID` | NOT configured | |
| `TRAI_DLT_ENTITY_ID` | NOT configured | |
| `TRAI_DLT_TEMPLATE_ID` | NOT configured | |
| `REDIS_URL` | Configured | Rate limiting backend |
| `NODE_ENV` | Not set to "production" | Fail-closed not active by default |

---

## 4. Security Gaps & Remediation

| # | Gap | Severity | Remediation | Owner |
|---|-----|----------|-------------|-------|
| 1 | `NODE_ENV` not set to "production" in deployment env | Medium | Set `NODE_ENV=production` to activate fail-closed rate limiting, HSTS, HTTPS enforcement | DevOps |
| 2 | Brevo SMTP credentials present but not live-tested | Medium | Authorize Brevo SMTP live test; verify email OTP delivery | QA + Ops |
| 3 | MSG91 + TRAI DLT not configured | EXCLUDED | SMS OTP explicitly excluded per user instruction — no MSG91 config, no TRAI DLT, no SMS sent | N/A |
| 4 | No penetration test report | Low | Commission third-party pen test before production | Security |
| 5 | Dependency vulnerability scan — `npm audit` COMPLETE, 4 high severity — FIXED via npm overrides | RESOLVED | `deepmerge-ts@8.0.2` and `effect@3.22.6` forced via `overrides` in `backend/package.json`. Prisma 6.19.3 unchanged. All 118 tests pass. `npm audit` shows 0 vulnerabilities. | Engineering |
| 6 | No WAF / DDoS protection at edge | Medium | Deploy CDN/WAF in front of production API | Infra |

---

## 5. Production Deployment Readiness Checklist

| # | Item | Status | Owner |
|---|------|--------|-------|
| 1 | Security headers (CSP, HSTS, CORS, frameguard) verified | PASS | Engineering |
| 2 | Fail-fast JWT + encryption + DB config validation | PASS | Engineering |
| 3 | Redis rate limiting with fail-closed in production | PASS (config) | Engineering |
| 4 | Audit logging with PostgreSQL + console fallback | PASS | Engineering |
| 5 | Graceful shutdown with 10s force timeout | PASS | Engineering |
| 6 | Slowloris protection timeouts | PASS | Engineering |
| 7 | `NODE_ENV=production` set | NOT SET | DevOps |
| 8 | `ENFORCE_HTTPS=true` set | NOT SET | DevOps |
| 9 | Brevo SMTP live email OTP test | PENDING | QA + Ops |
| 10 | MSG91 + TRAI DLT SMS configuration | PENDING | Ops + Legal |
| 11 | Clinical governance sign-off (Stage 5 items #1-8) | PENDING | Clinical Lead |
| 12 | Penetration test | PENDING | Security |
| 13 | Dependency vulnerability scan — FIXED via overrides (0 vulnerabilities, 0 high) | RESOLVED | Engineering |
| 14 | Load testing | PENDING | QA |

---

## 6. Conclusion

CareSphere's production security architecture is implemented and verified:
- **Security headers**: CSP with inline script hashes, HSTS, frameguard, referrer policy
- **Network controls**: CORS allowlist with explicit origin rejection, trust proxy, HTTPS enforcement
- **Resilience**: Fail-fast config validation, graceful shutdown, slowloris protection
- **Rate limiting**: Redis-backed with fail-closed in production, memory fallback for dev/test
- **Audit logging**: PostgreSQL audit table with safe console fallback, no secrets logged

**Production is BLOCKED on:** clinical governance sign-off, live email OTP channel verification (Brevo SMTP), and `NODE_ENV=production` + `ENFORCE_HTTPS=true` deployment configuration. SMS OTP is explicitly excluded.

Dependency scan COMPLETE — RESOLVED via npm overrides: `deepmerge-ts@8.0.2` and `effect@3.22.6` forced through `@prisma/config@6.19.3` → `prisma@6.19.3`. `npm audit` now reports 0 vulnerabilities. All 118 backend tests pass. Prisma and @prisma/client remain at 6.19.3 (no major version jump).

No commits or deployment should proceed without explicit user authorization for each blocked item.
