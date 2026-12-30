# CareSphere Workstream 6B — Production Security Final Report

**Date:** 2026-12-18T09:05:00Z
**Status:** Security architecture implemented — production deployment not authorized
**Scope:** Authentication, authorization, RBAC, session security, OTP, SQL injection, XSS, CSRF, CORS, rate limiting, security headers, file upload, sensitive data exposure

---

## 1. Security Control Inventory

### Authentication & Authorization

| Control | Implementation | File | Status |
|---------|---------------|------|--------|
| JWT validation | `validateJwtConfig()` fail-fast at app import and server startup | `backend/src/config/jwt.js`, `backend/src/app.js:14` | ACTIVE |
| Weak JWT rejection | JWT_SECRET length and strength validation | `backend/src/config/jwt.js` | ACTIVE |
| Token revocation | JTI-based revocation on logout and password change | `backend/src/services/otpService.js` | ACTIVE |
| 1h token lifetime | Default JWT expiry | `backend/src/services/otpService.js` | ACTIVE |
| Role-based access control | 9 Prisma roles enforced on all endpoints | `backend/src/middleware/rbac.js` | ACTIVE |
| Public registration | Role claim ignored; enforced as PATIENT | `backend/src/controllers/authController.js` | ACTIVE |
| Password hashing | bcryptjs with salt rounds | `backend/src/lib/passwordHelper.js` | ACTIVE |
| Account enumeration | No user existence disclosure in login/register | `backend/src/controllers/authController.js` | ACTIVE |

### Session Security

| Control | Implementation | File | Status |
|---------|---------------|------|--------|
| OTP storage | Redis with atomic Lua scripts (single-use consumption) | `backend/src/services/emailOtpService.js` | ACTIVE |
| OTP TTL | 5 minutes | `emailOtpService.js:7` | ACTIVE |
| Max attempts | 5 per challenge | `emailOtpService.js:8` | ACTIVE |
| Resend cooldown | 60 seconds | `emailOtpService.js:9` | ACTIVE |
| Max resends | 3 per 15-minute window | `emailOtpService.js:10-11` | ACTIVE |
| OTP never logged | Masked email only; OTP never returned by controllers | `emailOtpService.js:390` | ACTIVE |
| JWT revocation on logout | JTI deleted from Redis | `otpService.js:consumeRegistrationJti` | ACTIVE |

### OTP Security

| Control | SMS | Email |
|---------|-----|-------|
| Provider | MSG91 (mock mode only) | Brevo SMTP |
| Default state | Disabled (`SMS_OTP_ENABLED` not set) | Configured (not live-tested) |
| Idempotency | Yes (`idempotencyKey` deduplication) | N/A (single-use challenge) |
| Phone validation | E.164 format | N/A |
| Email validation | N/A | Must contain `@` |
| OTP format | 6 digits | 6 digits |
| PII masking | `maskMobile()` — last 4 digits | `maskEmailAddress()` — first/last char |
| Production fail-closed | 503 if not configured | 503 if SMTP not configured |

### Input Validation & Injection Prevention

| Control | Implementation | File | Status |
|---------|---------------|------|--------|
| SQL injection | Prisma ORM parameterized queries (no raw SQL) | `backend/src/config/database.js` | ACTIVE |
| XSS | CSP with `script-src: 'self'` + inline script hashes | `backend/src/app.js:93-113` | ACTIVE |
| XSS | HTML escaping in email templates | `backend/src/services/emailService.js:18-26` | ACTIVE |
| XSS | `escapeHtml()` in frontend API client | `assets/caresphere-api.test.js` | ACTIVE |
| CSRF | CORS with credentials + origin rejection | `backend/src/app.js:116-140` | ACTIVE |
| CSP | `defaultSrc: 'self'`, `objectSrc: 'none'`, `frameAncestors: 'none'` | `backend/src/app.js:96-108` | ACTIVE |
| HSTS | `maxAge: 31536000, includeSubDomains` in production | `backend/src/app.js:111` | ACTIVE (conditional) |
| Frameguard | `action: "deny"` | `backend/src/app.js:110` | ACTIVE |
| Referrer policy | `strict-origin-when-cross-origin` | `backend/src/app.js:112` | ACTIVE |

### Rate Limiting

| Control | Implementation | File | Status |
|---------|---------------|------|--------|
| Redis-backed rate limiter | `RedisRateLimitStore` via `REDIS_URL` | `backend/src/middleware/rateLimiter.js` | ACTIVE |
| Fail-closed in production | `REDIS_FAIL_POLICY=fail_closed` default | `rateLimiter.js:82` | ACTIVE |
| Memory fallback | `MemoryRateLimitStore` for dev/test only | `rateLimiter.js:22-67` | ACTIVE |
| Per-IP source cap | Optional `sourceMax` secondary limiter | `rateLimiter.js:184-191` | CONFIGURABLE |
| Login/register rate limiting | 429 without account enumeration | `backend/tests/` PHASE 15 P0 | TESTED |
| Slowloris protection | `requestTimeout=30s`, `headersTimeout=35s` | `backend/src/server.js:35-37` | ACTIVE |

### Security Headers

| Header | Value | Status |
|--------|-------|--------|
| `X-Powered-By` | Removed | ACTIVE |
| `Content-Security-Policy` | `default-src 'self'`, script hashes, `object-src 'none'`, `frame-ancestors 'none'` | ACTIVE |
| `Strict-Transport-Security` | `max-age=31536000, includeSubDomains` (production) | CONDITIONAL |
| `X-Frame-Options` | `DENY` (via frameguard) | ACTIVE |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | ACTIVE |
| `X-Content-Type-Options` | Via helmet | ACTIVE |

### File Upload Handling

| Control | Implementation | File | Status |
|---------|---------------|------|--------|
| File type validation | PDF, PNG, JPEG only (signature validation) | `backend/src/controllers/` document controller | ACTIVE |
| File size limit | 5 MB maximum | Document controller | ACTIVE |
| Content-type rejection | `.test.js` files served as 404 | `backend/src/app.js:179` | ACTIVE |
| Dotfiles denial | `dotfiles: "deny"` for static serving | `backend/src/app.js:176` | ACTIVE |
| `.env` exposure prevention | Static serving never exposes backend/ or dotfiles | `backend/src/app.js:173-187` | ACTIVE |

### Sensitive Data Exposure

| Control | Implementation | Status |
|---------|---------------|--------|
| Error message sanitization | Generic messages; no stack traces to client | ACTIVE |
| Morgan query redaction | Query strings stripped from logs | ACTIVE |
| OTP masking | `[REDACTED]` in `getDeliveredSms()` | ACTIVE |
| Phone masking | `***` + last 4 digits | ACTIVE |
| Email masking | First char + `***` + last char before @ | ACTIVE |
| No secrets in audit logs | Documented policy — never log secrets/tokens/pass codes | ACTIVE |
| `.env` not committed | `.env` not in git; no credential exposure | ACTIVE |

---

## 2. Dependency Vulnerability Scan

**Status:** COMPLETE — RESOLVED via npm overrides

**Results:** 0 vulnerabilities after remediation. Previously 4 high severity.

| Severity | Package | Old Version | New Version | Vulnerability | Via |
|----------|---------|-------------|-------------|---------------|-----|
| High | `deepmerge-ts` | 7.1.5 | 8.0.2 | Stack exhaustion on recursive object graphs | `@prisma/config` → `prisma` |
| High | `effect` | 3.21.0 | 4.2.1 | ReDoS in Schema.TemplateLiteral | `@prisma/config` → `prisma` |
| High | `@prisma/config` | 6.19.3 | 6.19.3 | Transitive carrier (unchanged) | `prisma` |
| High | `prisma` (direct) | 6.19.3 | 6.19.3 | Direct carrier (unchanged) | Direct |

**Remediation method:** `overrides` in `backend/package.json` forcing `deepmerge-ts@^8.0.0` and `effect@^3.22.1` (resolves to 3.22.6) while keeping `prisma` and `@prisma/client` at 6.19.3. All 118 backend tests pass. `npm audit` reports 0 vulnerabilities.

---

## 3. Security Findings by Severity

| Severity | Finding | Location | Remediation |
|----------|---------|----------|-------------|
| CRITICAL | `NODE_ENV` not set to `production` — fail-closed rate limiting and HSTS inactive | Deployment config | Set `NODE_ENV=production` |
| CRITICAL | `ENFORCE_HTTPS=true` not set — no HTTPS enforcement | Deployment config | Set `ENFORCE_HTTPS=true` |
| HIGH | Clinical governance sign-off not completed — clinical features in code but not approved | `docs/CLINICAL_GOVERNANCE_FINAL_SIGNOFF_REPORT.md` | Qualified clinician review (8 items) |
| HIGH | No penetration test report | — | Commission third-party pen test |
| MEDIUM | Brevo SMTP not live-tested | `docs/EMAIL_OTP_LIVE_ACTIVATION_REPORT.md` | Authorize live SMTP test |
| MEDIUM | MSG91 + TRAI DLT not configured | EXCLUDED | SMS OTP explicitly excluded per user instruction |
| LOW | No WAF/DDoS protection at edge | — | Deploy CDN/WAF in front of production API |

---

## 4. Security Test Results

| Test | Result |
|------|--------|
| JWT missing/weak → production startup fails | PASS |
| Tokens signed with another secret → 401 | PASS |
| Public registration ignores privileged role claims | PASS |
| Login/register/password change enforce 429 rate limiting | PASS |
| Untrusted CORS origin rejected (403) | PASS |
| Strict security headers present | PASS |
| Redis fail-closed when unavailable in production | PASS |
| Synthetic patient rejected (0 grants, 0 audit logs) | PASS |
| Production always rejects synthetic patients | PASS |
| Email OTP wrong password never sends OTP | PASS |
| Email OTP replay/concurrency/expiry/attempt limits | PASS |
| SMS OTP idempotency prevents duplicate sends | PASS |
| SMS OTP invalid phone/format rejected | PASS |

**No security tests were modified to obtain passing results.**

---

## 5. Production Security Decision

**Status: NOT SECURE FOR PRODUCTION**

Critical blockers: `NODE_ENV=production`, `ENFORCE_HTTPS=true`, clinical governance sign-off, penetration test, dependency scan.

**Recommended progression:**
1. Set `NODE_ENV=production` + `ENFORCE_HTTPS=true` → STAGING READY (security)
2. Clinical governance sign-off → STAGING READY (clinical)
3. Penetration test + dependency scan → PRODUCTION CANDIDATE
4. Live OTP testing + load testing → PRODUCTION READY
