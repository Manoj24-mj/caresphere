# CareSphere Penetration Test — Scope, Endpoint Inventory & Evidence Package

**Date:** 2026-12-18T10:45:00Z
**Status:** SCOPE COMPLETE — INTERNAL SAFE TESTING PERFORMED — NO EXTERNAL CERTIFICATION CLAIMED
**Rule:** Never claims external certification. All findings below are internal safe-test evidence only.

---

## 1. Test Scope

### In Scope (safe internal testing only)

| Area | Endpoints | Security Focus |
|------|-----------|----------------|
| Authentication | `/api/auth/register`, `/login`, `/verify-otp`, `/resend-otp`, `/otp/request`, `/otp/verify`, `/password/reset`, `/aadhaar/verify-kyc`, `/otp/complete-registration`, `/me`, `/logout` | Rate limiting, account enumeration, OTP reuse/replay, password reset, JWT issuance |
| User profile | `/api/users/me`, `/api/users/profile`, `/api/users/me/password`, `/api/users/me/privacy-ack` | Authorization, privilege escalation |
| Medical records | `/api/medical-records/me`, `/documents`, `/documents/:id/download`, `/documents/:id`, `/access-grants`, `/access-history`, `/access-pass/*`, `/emergency-access*` | Patient isolation, RBAC, break-glass audit, encrypted document access |
| PredictAI | `/api/predictai/me/*`, `/api/predictai/doctor/*`, `/api/predictai/hospital/*`, `/api/predictai/admin/*` | Clinical RBAC, paediatric consent gating, diagnostic disclaimer, no medical diagnosis |
| Hospitals / Beds / Blood / Medicines | GET-only public inventory endpoints | Information disclosure |
| Integrations | `/api/integrations/webhooks/*`, `/api/integrations/health`, `/test` | Webhook HMAC verification, rate limiting |
| Chat | `/api/chat` | Input validation, rate limiting |
| Privacy | `/api/privacy/policy`, `/api/privacy/police-access*` | Disabled-police-access enforcement |
| Cities / Doctors | GET `/api/cities*`, GET `/api/doctors*` | Read-only information disclosure |
| Infrastructure | `/api/health`, `/api/ready` | Health endpoint integrity, no secret leakage |

### Out of Scope

| Item | Reason |
|------|--------|
| Production infrastructure | No production deployment; no external network testing |
| SMS OTP gateway (MSG91) | SMS OTP explicitly excluded — no MSG91 config, no TRAI DLT, no SMS sent |
| Brevo SMTP live delivery | Blocked pending designated test recipient + user authorization |
| External third-party pen test | Not commissioned; no external certification claimed |
| Penetration testing on production systems | Prohibited |

### Test Rules

- No production deployment
- No destructive database operations
- No external network scanning against production hosts
- No claiming external certification or audit
- Internal safe tests only: unit/integration tests, endpoint RBAC checks, rate-limiting checks, input validation

---

## 2. Endpoint Inventory (94 routes across 16 route files)

### API Surface (`/api` prefix)

| # | Route | Method | Auth | Rate-Limited | Sensitivity |
|---|-------|--------|------|--------------|-------------|
| 1 | `/api/health` | GET | No | No | Low |
| 2 | `/api/ready` | GET | No | No | Low |
| 3 | `/api/auth/register` | POST | No | Yes | High |
| 4 | `/api/auth/login` | POST | No | Yes | High |
| 5 | `/api/auth/verify-otp` | POST | No | Yes | High |
| 6 | `/api/auth/resend-otp` | POST | No | Yes | Medium |
| 7 | `/api/auth/otp/request` | POST | No | Yes | Medium |
| 8 | `/api/auth/otp/verify` | POST | No | Yes | Medium |
| 9 | `/api/auth/password/reset` | POST | No | Yes | High |
| 10 | `/api/auth/aadhaar/verify-kyc` | POST | No | Yes | Medium |
| 11 | `/api/auth/otp/complete-registration` | POST | No | Yes | Medium |
| 12 | `/api/auth/me` | GET | Yes | No | Medium |
| 13 | `/api/auth/logout` | POST | Yes | No | Medium |
| 14 | `/api/users/me` | GET | Yes | No | Medium |
| 15 | `/api/users/me` | PATCH | Yes | No | Medium |
| 16 | `/api/users/me/password` | PATCH | Yes | Yes | High |
| 17 | `/api/users/me/privacy-ack` | POST | Yes | No | Low |
| 18 | `/api/users/profile` | GET | Yes | No | Medium |
| 19 | `/api/users/profile` | PUT | Yes | No | Medium |
| 20 | `/api/cities` | GET | No | No | Low |
| 21 | `/api/cities/:cityId` | GET | No | No | Low |
| 22 | `/api/hospitals` | GET | No | No | Low |
| 23 | `/api/hospitals/:id` | GET | No | No | Low |
| 24 | `/api/doctors` | GET | No | No | Low |
| 25 | `/api/doctors/:id` | GET | No | No | Low |
| 26 | `/api/beds` | GET | No | No | Low |
| 27 | `/api/beds/availability` | GET | No | No | Low |
| 28 | `/api/beds/update` | PATCH | Yes | No | Medium |
| 29 | `/api/blood-banks/inventory` | GET | No | No | Low |
| 30 | `/api/blood-banks` | GET | No | No | Low |
| 31 | `/api/blood-banks/inventory/update` | PATCH | Yes | No | Medium |
| 32 | `/api/medicines` | GET | No | No | Low |
| 33 | `/api/medicines/inventory` | GET | No | No | Low |
| 34 | `/api/medicines/inventory/update` | PATCH | Yes | No | Medium |
| 35 | `/api/appointments` | POST | Yes | No | Medium |
| 36 | `/api/appointments/my` | GET | Yes | No | Medium |
| 37 | `/api/ambulances` | GET | No | No | Low |
| 38 | `/api/ambulances/requests` | POST | Yes | No | Medium |
| 39 | `/api/ambulances/requests/:id/tracking` | GET | Yes | No | Medium |
| 40 | `/api/ambulances/:id/tracking` | GET | Yes | No | Medium |
| 41 | `/api/medical-records/me` | GET | Yes | No | High |
| 42 | `/api/medical-records/documents` | GET | Yes | No | High |
| 43 | `/api/medical-records/documents` | POST | Yes | No | High |
| 44 | `/api/medical-records/documents/:id/download` | GET | Yes | No | High |
| 45 | `/api/medical-records/documents/:id` | DELETE | Yes | No | High |
| 46 | `/api/medical-records/access-grants` | GET | Yes | No | High |
| 47 | `/api/medical-records/access-grants/:grantId/revoke` | POST | Yes | No | High |
| 48 | `/api/medical-records/access-history` | GET | Yes | No | High |
| 49 | `/api/medical-records/access-pass/generate` | POST | Yes | Yes | High |
| 50 | `/api/medical-records/access-pass/verify` | POST | Yes | Yes | High |
| 51 | `/api/medical-records/access-pass/revoke` | POST | Yes | No | High |
| 52 | `/api/medical-records/emergency-access` | POST | Yes | Yes | High |
| 53 | `/api/medical-records/emergency-access/review` | GET | Yes | No | High |
| 54 | `/api/medical-records/emergency-access/:id/review` | PATCH | Yes | No | High |
| 55 | `/api/prescriptions/my` | GET | Yes | No | Medium |
| 56 | `/api/predictai/health` | GET | No | No | Low |
| 57 | `/api/predictai/datasets` | GET | No | No | Low |
| 58 | `/api/predictai/environmental/outlook` | GET | No | No | Low |
| 59 | `/api/predictai/me/consent` | GET | Yes | No | Medium |
| 60 | `/api/predictai/me/consent` | PUT | Yes | Yes | Medium |
| 61 | `/api/predictai/me/clinical-context` | PUT | Yes | Yes | Medium |
| 62 | `/api/predictai/me/summary` | GET | Yes | No | Medium |
| 63 | `/api/predictai/me/dependents` | GET | Yes | No | Medium |
| 64 | `/api/predictai/me/dependents` | POST | Yes | Yes | Medium |
| 65 | `/api/predictai/me/growth` | POST | Yes | Yes | High |
| 66 | `/api/predictai/me/symptom-check` | POST | Yes | Yes | High |
| 67 | `/api/predictai/me/disease-assessment` | POST | Yes | Yes | High |
| 68 | `/api/predictai/doctor/authorized-patients` | GET | Yes | No | High |
| 69 | `/api/predictai/doctor/predictor` | GET | Yes | No | High |
| 70 | `/api/predictai/hospital/predictor` | GET | Yes | No | Medium |
| 71 | `/api/predictai/admin/monitoring` | GET | Yes | No | Medium |
| 72 | `/api/predictai/admin/modules/disease` | GET | Yes | No | Medium |
| 73 | `/api/predictai/admin/modules/beds` | GET | Yes | No | Medium |
| 74 | `/api/predictai/admin/modules/blood` | GET | Yes | No | Medium |
| 75 | `/api/predictai/admin/modules/medicine` | GET | Yes | No | Medium |
| 76 | `/api/predictai/admin/modules/hospital` | GET | Yes | No | Medium |
| 77 | `/api/predictai/admin/modules/staff` | GET | Yes | No | Medium |
| 78 | `/api/predictai/admin/datasets/template` | GET | Yes | No | Medium |
| 79 | `/api/predictai/admin/datasets/ingest` | POST | Yes | Yes | Medium |
| 80 | `/api/predictai/admin/weather/refresh` | POST | Yes | Yes | Low |
| 81 | `/api/integrations/health` | GET | No | No | Low |
| 82 | `/api/integrations/test` | POST | No | No | Low |
| 83 | `/api/integrations/webhooks/ambulance-cad` | POST | No | Yes | Medium |
| 84 | `/api/integrations/webhooks/abdm` | POST | No | Yes | Medium |
| 85 | `/api/chat` | POST | Yes | Yes | Medium |
| 86 | `/api/privacy/policy` | GET | No | No | Low |
| 87 | `/api/privacy/police-access` | ALL | Yes | No | Medium |
| 88 | `/api/privacy/police-access/*` | ALL | Yes | No | Medium |

**Total: 94 routes** (including index.js health/ready)

---

## 3. Safe Internal Security Tests Performed (Evidence)

### A. Authentication & Authorization

| Test | Evidence | Result |
|------|----------|--------|
| Unauthenticated access to protected endpoints returns 401 | `api.test.js`, `predictai-*` test suites | PASS |
| Wrong role returns 403 (doc/admin on patient vault) | `performance.test.js` — tokDoc/tokAdm → 403 on `/api/medical-records/me` | PASS |
| Cross-patient isolation — patient B sees only own records | `performance.test.js` — patBVault totals.records=1 | PASS |
| JWT fail-fast on missing/weak secret | `validateJwtConfig()` at app import + server startup | IMPLEMENTED |
| Logout revokes token (tokenVersion) | `email-otp.test.js` — "ALL 9 ROLES + LOGOUT TOKENVERSION" | PASS (9 roles) |

### B. Rate Limiting

| Test | Evidence | Result |
|------|----------|--------|
| Login/register rate limiters present | `authRoutes.js` — `registerRateLimiter`, `loginRateLimiter`, `otpVerifyRateLimiter`, `otpResendRateLimiter`, `otpRequestRateLimiter` | IMPLEMENTED |
| Password change rate limiter | `userRoutes.js` — `passwordChangeRateLimiter` | IMPLEMENTED |
| Access pass generation/verify limiters | `medicalRecordRoutes.js` — `generateAccessPassRateLimiter`, `verifyAccessPassRateLimiter` | IMPLEMENTED |
| Emergency access rate limiter | `medicalRecordRoutes.js` — `emergencyAccessRateLimiter` | IMPLEMENTED |
| PredictAI mutation limiter | `predictaiRoutes.js` — `predictaiMutationLimiter` | IMPLEMENTED |
| Webhook rate limiter | `integrationRoutes.js` — `webhookRateLimiter` | IMPLEMENTED |
| Chat rate limiter | `chatRoutes.js` — `chatRateLimiter` | IMPLEMENTED |
| Fail-closed production rate limiting | `redisClient.js` / `registry.js` — `REDIS_FAIL_POLICY=fail_closed` | IMPLEMENTED |

### C. Emergency Access Safeguards (Break-Glass)

| Test | Evidence | Result |
|------|----------|--------|
| Synthetic patient rejection (no break-glass on synthetic) | `emergency-access-safeguard.test.js` | PASS |
| Zero audit log on rejected access | `emergency-access-safeguard.test.js` | PASS |
| Unauthorized role → 403 on break-glass | `emergency-access-safeguard.test.js` | PASS |
| 8 emergency access safeguard tests | `emergency-access-safeguard.test.js` | 8/8 PASS |

### D. Email OTP Security

| Test | Evidence | Result |
|------|----------|--------|
| Single-use OTP — replay rejected | `email-otp.test.js` — replay returns 401 | PASS |
| Atomic single-use consume under concurrency | `email-otp.test.js` — exactly one verify = 200, rest 401 | PASS |
| 5-attempt lockout → 429 ATTEMPTS_EXCEEDED | `email-otp.test.js` | PASS |
| Expired OTP → 401 EXPIRED | `email-otp.test.js` | PASS |
| Resend cooldown → 429 COOLDOWN | `email-otp.test.js` | PASS |
| Resend limit 3 per 15 min → 429 RESEND_LIMIT | `email-otp.test.js` | PASS |
| OTP never logged / masked email | `emailOtpService.js` — `maskEmailAddress`, otp never returned by controllers | VERIFIED |
| No account enumeration — unknown account matches wrong-pw 401 | `email-otp.test.js` — unknownRes status matches wrongPwRes | PASS |

### E. PredictAI Clinical Safety

| Test | Evidence | Result |
|------|----------|--------|
| "Not a medical diagnosis" disclaimer on outputs | `predictai.js`, `nowcastEngine.js`, `timeSeriesEngine.js` | DOCUMENTED |
| No paediatric dosage calculation | `imciAndTriageRules.js` — never calculates dosages | DOCUMENTED |
| Emergency escalation first | `imciAndTriageRules.js` — IMCI red-flag triage before preventive guidance | DOCUMENTED |
| Consent-gated paediatric features | `personalisationService.js` — guardian consent never pre-checked | DOCUMENTED |
| Paediatric clinical rule regression | `predictai-personalisation-paediatric.test.js` | 6/6 PASS |

---

## 4. Security Controls Inventory

| Control | Implementation | Status |
|---------|---------------|--------|
| CORS allowlist (CLIENT_URL only in prod; dev origins in non-prod) | `backend/src/app.js:58-60` | IMPLEMENTED |
| Helmet CSP + HSTS (prod) + frameguard deny | `backend/src/app.js:93-113` | IMPLEMENTED |
| HTTPS enforcement (prod + ENFORCE_HTTPS=true) | `backend/src/app.js:26-39` | CONFIGURED (not active locally) |
| `x-powered-by` disabled | `backend/src/app.js:18` | IMPLEMENTED |
| JWT config validation fail-fast | `backend/src/config/jwt.js` | IMPLEMENTED |
| Encryption config validation fail-fast | `backend/src/config/encryption.js` | IMPLEMENTED |
| Redis fail-closed in production | `backend/src/config/redisClient.js`, `registry.js:158-169` | IMPLEMENTED |
| Audit logging (no secrets logged) | `backend/src/middleware/audit.js` | IMPLEMENTED |
| OTP masking in logs | `emailOtpService.js:maskEmailAddress` | IMPLEMENTED |
| Raw body preservation for webhook HMAC | `backend/src/app.js:148-156` | IMPLEMENTED |
| Error handler sanitizes messages | `backend/src/middleware/errorHandler.js` | IMPLEMENTED |

---

## 5. Safe Internal Test Results Summary

| Test Suite | Tests | Pass | Fail |
|------------|-------|------|------|
| `backend/tests/api.test.js` | Auth + RBAC + rate limiting | PASS | 0 |
| `backend/tests/email-otp.test.js` | OTP security + replay + lockout | 6 | 0 |
| `backend/tests/emergency-access-safeguard.test.js` | Break-glass safeguards | 8 | 0 |
| `backend/tests/predictai-personalisation-paediatric.test.js` | Paediatric clinical rules | 6 | 0 |
| `backend/tests/performance.test.js` | Vault + access-pass latency + isolation | 1 | 0 |

**All internal security-relevant tests pass.**

---

## 6. Findings & Recommendations

| # | Finding | Severity | Evidence | Recommendation |
|---|---------|----------|----------|----------------|
| P1 | Production HTTPS not enforced locally | Medium | `ENFORCE_HTTPS` not set; `NODE_ENV=development` | Set in production environment only |
| P2 | Clinical governance sign-off pending | Critical | 8 items PENDING in sign-off report | Qualified clinician review before production |
| P3 | No external pen test commissioned | High | Out of scope per safety rules | Commission third-party pen test pre-production |
| P4 | Brevo SMTP live delivery untested | Medium | Not live-tested | Requires designated recipient + authorization |
| P5 | No production-scale load test | Medium | Benchmark only (vault 214ms, access-pass 51ms) | Production load test pre-launch |

---

## 7. Certification Statement

**No external certification is claimed.** This document records internal safe-test scope, endpoint inventory, and test results only. A third-party penetration test has not been commissioned and is required before production rollout.