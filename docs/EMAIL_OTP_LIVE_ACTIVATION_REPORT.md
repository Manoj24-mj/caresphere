# CareSphere Workstream 3 — Email OTP Live Activation Report

**Date:** 2026-12-18T09:05:00Z
**Status:** Technically implemented — LIVE DELIVERY BLOCKED (no test recipient authorization)
**Brevo SMTP:** Configured in `backend/.env` (credentials present, not live-tested)

---

## 1. Brevo SMTP Configuration Status

| Setting | Value | Status |
|---------|-------|--------|
| `SMTP_HOST` | smtp-relay.brevo.com | Configured |
| `SMTP_PORT` | 587 | Configured (STARTTLS) |
| `SMTP_SECURE` | false | Configured (opportunistic TLS) |
| `SMTP_USER` | c8bebe001@smtp-brevo.com | Configured |
| `SMTP_PASSWORD` | Present (redacted) | Configured |
| `SMTP_FROM` | CareSphere<nagappasheela23@gmail.com> | Configured |

**Credentials present but NOT live-tested.** No SMTP connection test has been performed against Brevo.

---

## 2. Email OTP Service Implementation

**File:** `backend/src/services/emailOtpService.js`

| Security Control | Implementation |
|------------------|----------------|
| OTP format | 6-digit numeric (`crypto.randomInt(100000, 1000000)`) |
| OTP TTL | 5 minutes (300 seconds) |
| Max verification attempts | 5 (then challenge deleted, 429 returned) |
| Resend cooldown | 60 seconds |
| Max resends per window | 3 per 15-minute window |
| Atomic single-use | Redis Lua script `LUA_VERIFY_AND_CONSUME` — DEL after verify, zero race window |
| Superseded challenge invalidation | Previous challenge deleted when new one issued |
| OTP hashing | HMAC-SHA256 with `EMAIL_OTP_SECRET` (or JWT secret fallback) |
| Email masking | `maskEmailAddress()` — first char + `***` + last char before @ |
| OTP never logged | `otp` field returned only to EmailService in-process; controllers never receive it |
| Format validation | `^\d{6}$` required before hash comparison |
| Timing-safe comparison | `crypto.timingSafeEqual` for local hash pre-check |

---

## 3. Email Service (SMTP Delivery) Implementation

**File:** `backend/src/services/emailService.js`

| Control | Implementation |
|---------|----------------|
| Transport | `nodemailer` with Brevo SMTP (host, port, secure, auth) |
| Recipient validation | Must include `@`, otherwise 400 `INVALID_EMAIL` |
| OTP validation | Must match `^\d{6}$`, otherwise 500 `OTP_INTERNAL_ERROR` |
| Error handling | SMTP errors caught, re-thrown as `EmailDeliveryError` (no credential leakage) |
| Dev mode | `EMAIL_DEV_TRANSPORT=json` + non-production → JSON transport (no real email) |
| From address | `SMTP_FROM` env var, falls back to SMTP user |
| HTML + text | Both rendered with escaped OTP and recipient name |
| Security warning | Explicit warning in email body: "CareSphere staff will never ask you for this verification code" |

---

## 4. Live Delivery Test Status

| Test | Status | Blocker |
|------|--------|---------|
| SMTP connectivity to Brevo | NOT TESTED | No live SMTP test authorized |
| Email OTP delivery to test recipient | NOT TESTED | No designated test recipient provided |
| OTP verification end-to-end | NOT TESTED | Requires live delivery first |
| Expired OTP behavior | TESTED (unit) | 401 `EMAIL_OTP_EXPIRED` |
| Reused OTP behavior | TESTED (unit) | 401 `SUPERSEDED` / consumed |
| Invalid OTP behavior | TESTED (unit) | 401 `INVALID` with attempt counting |
| Rate-limited OTP behavior | TESTED (unit) | 429 `ATTEMPTS_EXCEEDED` after 5 failures |
| Resend cooldown | TESTED (unit) | 429 `EMAIL_OTP_COOLDOWN` |
| Resend limit | TESTED (unit) | 429 `EMAIL_OTP_RESEND_LIMIT` after 3 in 15 min |
| OTP values in logs | VERIFIED | Never logged; masked email only |

**BLOCKED:** Live email delivery test requires:
1. A designated test recipient email address (user authorization)
2. Authorization to perform live SMTP delivery against Brevo
3. Brevo sender domain verification status (cannot be checked without Brevo API access)

---

## 5. Next Steps for Live Activation

1. User provides a designated test recipient email address
2. User authorizes live SMTP test against Brevo
3. Perform `sendLoginOtpEmail` to test recipient
4. Verify OTP delivery via `verifyChallenge`
5. Confirm OTP value does not appear in application logs
6. If successful, mark Email OTP as LIVE READY
