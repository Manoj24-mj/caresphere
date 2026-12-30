# CareSphere Stage 4 — OTP Live Activation Report & Provider Configuration Guide

**Date:** 2026-12-18T08:43:00Z
**Status:** OTP infrastructure implemented — NOT live-activated (no real SMS/email delivery)
**Branch:** main

---

## 1. Current OTP Architecture

### 1.1 Email OTP (Login Flow)

| Component | File | Status |
|-----------|------|--------|
| SMTP Client | `backend/src/services/emailService.js` | Implemented (nodemailer) |
| OTP Service (Redis) | `backend/src/services/emailOtpService.js` | Implemented (Lua scripts, atomic) |
| Auth Controller | `backend/src/controllers/authController.js` | `login`, `verifyLoginEmailOtp`, `resendLoginEmailOtp` |
| Notification Templates | `backend/src/integrations/notificationAdapter.js` | `OTP_LOGIN` template with DLT required flag |

**SMTP Configuration (`.env`):**
- `SMTP_HOST=smtp-relay.brevo.com` (Brevo)
- `SMTP_PORT=587`
- `SMTP_SECURE=false`
- `SMTP_USER=c8bebe001@smtp-brevo.com`
- `SMTP_PASSWORD=xsmtpsib-...` (configured)
- `SMTP_FROM=CareSphere<nagappasheela23@gmail.com>`

**Email OTP Security Properties:**
- TTL: 5 minutes (`EMAIL_OTP_TTL_SECONDS`)
- Max attempts: 5 (`EMAIL_OTP_MAX_ATTEMPTS`)
- Resend cooldown: 60 seconds
- Max resends: 3 per 15-minute window
- HMAC-SHA256 OTP hashing with `EMAIL_OTP_SECRET`
- Atomic single-use consumption via Redis Lua scripts
- Superseded challenge invalidation on new issue
- Masked email in responses (never raw email in API responses)
- OTP never returned by controllers or logged

### 1.2 SMS OTP (Registration/Login Flow)

| Component | File | Status |
|-----------|------|--------|
| SMS Provider Adapter | `backend/src/integrations/smsProviderAdapter.js` | Implemented (MSG91) |
| Auth Controller | `backend/src/controllers/authController.js` | `requestMobileOtp`, `verifyMobileOtp`, `resetPasswordWithOtp` |
| Notification Templates | `backend/src/integrations/notificationAdapter.js` | `OTP_LOGIN` template |

**SMS Provider Configuration (MSG91):**
- `SMS_OTP_ENABLED` — NOT SET (disabled by default)
- `SMS_OTP_MOCK_MODE` — NOT SET (mock mode off)
- `MSG91_AUTH_KEY` — NOT CONFIGURED
- `MSG91_TEMPLATE_ID` — NOT CONFIGURED
- `MSG91_SENDER_ID` — NOT CONFIGURED
- `MSG91_BASE_URL` — NOT CONFIGURED
- `DLT_OTP_TEMPLATE_ID` — NOT CONFIGURED

**SMS OTP Security Properties:**
- Disabled by default (`SMS_OTP_ENABLED` must be `"true"`)
- Mock mode available (`SMS_OTP_MOCK_MODE=true`) — no real API call
- E.164 phone validation (`+[1-9]\d{9,14}`)
- 6-digit OTP format validation
- Idempotency-safe (deduplication by `idempotencyKey`)
- Masked phone in metadata/delivery records (`***3210`, never full number)
- OTP redacted in `getDeliveredSms()` (`[REDACTED]`)
- Duplicate send response leaks NO sensitive fields (no OTP, mobile, message, templateId, senderId, maskedMobile)
- Production fail-closed: if SMS enabled but not configured, returns 503 `BLOCKED_EXTERNAL_ACCESS`
- Anti-enumeration: identical response shape for existing/non-existing mobiles
- Lockout after 5 failed OTP attempts (429)

---

## 2. Live Activation Prerequisites

### 2.1 Email (Brevo SMTP) — Partially Configured

**Already in `.env`:** SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASSWORD, SMTP_FROM

**Required before live activation:**
1. [ ] Brevo SMTP account verified and activated
2. [ ] Sender domain/Domain authentication (DKIM/SPF) configured in Brevo
3. [ ] `nagappasheela23@gmail.com` verified as sender identity (if using as FROM)
4. [ ] Live SMTP connectivity test (send test email via nodemailer)
5. [ ] `NODE_ENV=production` set (or maintain development with working SMTP)
6. [ ] Redis connectivity confirmed (OTP storage backend)

**NOT to be done:** Do not modify `.env` without explicit authorization. SMTP credentials are already present.

### 2.2 SMS (MSG91) — Not Configured

**Required before live activation:**
1. [ ] MSG91 account activation and route approval
2. [ ] TRAI DLT Principal Entity registration (India SMS regulatory requirement)
3. [ ] TRAI DLT Template registration for OTP template
4. [ ] `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID`, `MSG91_SENDER_ID`, `MSG91_BASE_URL` configured
5. [ ] `SMS_OTP_ENABLED=true` set
6. [ ] `DLT_OTP_TEMPLATE_ID` set (must match registered TRAI template)
7. [ ] Production fail-closed testing (SMS enabled but misconfigured → 503)

**TRAI DLT Requirement (India):** All SMS OTP delivery to Indian numbers (+91) requires:
- Principal Entity (PE) registration with TRAI
- Template registration with DLT
- Sender ID approval
- Without DLT registration, SMS delivery will be blocked by MSG91

---

## 3. Environment Variable Reference

### SMS Provider (`smsProviderAdapter.js`)

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `SMS_OTP_ENABLED` | Yes (for live) | unset | Must be `"true"` to enable |
| `SMS_OTP_MOCK_MODE` | No | unset | `"true"` = mock mode (no real delivery) |
| `MSG91_AUTH_KEY` | Yes (live) | unset | MSG91 API authentication key |
| `MSG91_TEMPLATE_ID` | Yes (live) | unset | MSG91 flow/template ID |
| `MSG91_SENDER_ID` | Yes (live) | unset | MSG91 sender ID (e.g., "CARESP") |
| `MSG91_BASE_URL` | Yes (live) | unset | MSG91 API base URL (e.g., `https://api.msg91.com`) |
| `DLT_OTP_TEMPLATE_ID` | Yes (India) | unset | TRAI DLT registered template ID |
| `DLT_SENDER_ID` | No | `CARESP` | Fallback sender ID |

### Notification Adapter (`notificationAdapter.js`)

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `SMS_GATEWAY_URL` | Yes (live SMS) | unset | SMS gateway URL |
| `SMS_GATEWAY_API_KEY` | Yes (live SMS) | unset | SMS gateway API key |
| `DLT_ENTITY_ID` | Yes (live SMS) | unset | TRAI DLT Principal Entity ID |
| `DLT_SENDER_ID` | Yes (live SMS) | unset | TRAI DLT approved sender ID |
| `EMAIL_GATEWAY_URL` | Yes (live email) | unset | Email gateway URL |
| `EMAIL_GATEWAY_API_KEY` | Yes (live email) | unset | Email gateway API key |
| `PUSH_GATEWAY_URL` | No | unset | Push gateway URL |
| `PUSH_GATEWAY_API_KEY` | No | unset | Push gateway API key |

### Email Service (`emailService.js`)

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `SMTP_HOST` | Yes (live) | unset | SMTP host (Brevo: `smtp-relay.brevo.com`) |
| `SMTP_PORT` | No | 587 | SMTP port |
| `SMTP_SECURE` | No | false | TLS (true for port 465) |
| `SMTP_USER` | Yes (live) | unset | SMTP username |
| `SMTP_PASSWORD` | Yes (live) | unset | SMTP password |
| `SMTP_FROM` | No | user | From address |
| `EMAIL_DEV_TRANSPORT` | No | unset | `"json"` = dev JSON transport (no real email) |
| `NODE_ENV` | No | development | `"production"` = production mode |
| `EMAIL_OTP_SECRET` | Yes | unset | HMAC secret for OTP hashing (>= 32 chars) |

---

## 4. Activation Procedure (Awaiting Authorization)

### 4.1 Email Live Activation

```powershell
# 1. Confirm Brevo SMTP credentials in backend/.env (already present, do not modify)
# 2. Test SMTP connectivity:
node -e "
const { createEmailService } = require('./src/services/emailService');
const svc = createEmailService();
console.log(JSON.stringify(svc.getHealthSnapshot(), null, 2));
"
# 3. Send test OTP email (development only, to verified address)
# 4. Set NODE_ENV=production for live deployment
# 5. Verify Redis is running and accessible
```

### 4.2 SMS Live Activation

```powershell
# 1. Obtain MSG91 credentials + TRAI DLT registration
# 2. Set environment variables (NOT in .env without authorization):
#    SMS_OTP_ENABLED=true
#    SMS_OTP_MOCK_MODE=false  (for live)
#    MSG91_AUTH_KEY=<key>
#    MSG91_TEMPLATE_ID=<template>
#    MSG91_SENDER_ID=<sender>
#    MSG91_BASE_URL=https://api.msg91.com
#    DLT_OTP_TEMPLATE_ID=<dlt-template>
# 3. Test in mock mode first:
#    SMS_OTP_MOCK_MODE=true  (captures SMS without real delivery)
# 4. Switch to live mode after successful mock testing
# 5. Verify production fail-closed: misconfigured → 503 BLOCKED_EXTERNAL_ACCESS
```

---

## 5. Current State Summary

| Channel | Configured | Live-Ready | Last Tested |
|---------|------------|------------|-------------|
| Email (Brevo SMTP) | Partially (.env has credentials) | No — live SMTP test not performed | Unit tests pass (fail-closed on unconfigured SMTP) |
| SMS (MSG91) | No — credentials not set | No — requires MSG91 + TRAI DLT | Unit tests pass (mock mode, disabled default) |

**Critical: No real SMS or email has been sent. All OTP testing has been in mock/dev mode with zero external delivery.**

---

## 6. Safety Rules for Live Activation

- [ ] Do not modify `backend/.env` without explicit authorization
- [ ] Do not send real SMS/email without explicit authorization
- [ ] Test in mock mode first (`SMS_OTP_MOCK_MODE=true`)
- [ ] Verify production fail-closed behavior (503 when misconfigured)
- [ ] TRAI DLT registration required before any SMS to Indian numbers
- [ ] Brevo sender domain authentication required before live email
- [ ] Redis must be operational for OTP storage (fail-closed if unavailable)

---

## 7. Outstanding Dependencies

| Dependency | Owner | Required For |
|------------|-------|--------------|
| MSG91 account + API key | User/Operator | Live SMS OTP |
| TRAI DLT Principal Entity registration | User/Operator | Live SMS OTP (India) |
| TRAI DLT Template registration | User/Operator | Live SMS OTP (India) |
| Brevo SMTP verification | User/Operator | Live email OTP |
| Brevo DKIM/SPF domain auth | User/Operator | Live email OTP (deliverability) |
| Redis production deployment | DevOps | OTP storage (both channels) |
| Live SMTP test authorization | User | Email OTP activation |
| Live SMS test authorization | User | SMS OTP activation |
