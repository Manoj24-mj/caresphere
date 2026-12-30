# CareSphere Workstream 4 — SMS OTP Live Activation Report

**Date:** 2026-12-18T09:05:00Z
**Status:** Technically implemented — LIVE DELIVERY BLOCKED (MSG91 credentials + TRAI DLT not configured)
**MSG91:** Not configured — `SMS_OTP_ENABLED` not set in `backend/.env`

---

## 1. MSG91 Configuration Status

| Setting | Env Var | Value | Status |
|---------|---------|-------|--------|
| SMS OTP enabled | `SMS_OTP_ENABLED` | Not set | **DISABLED** (default) |
| Mock mode | `SMS_OTP_MOCK_MODE` | Not set | Disabled |
| Auth key | `MSG91_AUTH_KEY` | Not set | **NOT CONFIGURED** |
| Template ID | `MSG91_TEMPLATE_ID` | Not set | **NOT CONFIGURED** |
| Sender ID | `MSG91_SENDER_ID` | Not set | **NOT CONFIGURED** |
| Base URL | `MSG91_BASE_URL` | Not set | **NOT CONFIGURED** |
| DLT template ID | `DLT_OTP_TEMPLATE_ID` | Not set | **NOT CONFIGURED** |
| DLT sender ID | `DLT_SENDER_ID` | Not set | **NOT CONFIGURED** |

**SMS OTP is disabled by default.** `resolveMsg91Config()` returns `enabled: false` when `SMS_OTP_ENABLED` is not `"true"`.

---

## 2. MSG91 SMS Provider Adapter Implementation

**File:** `backend/src/integrations/smsProviderAdapter.js`

| Security Control | Implementation |
|------------------|----------------|
| Default state | Disabled (`SMS_OTP_ENABLED` not `"true"`) |
| Mock mode | `SMS_OTP_MOCK_MODE=true` — captures SMS without real API call |
| Live mode | Requires all 4 credentials: `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID`, `MSG91_SENDER_ID`, `MSG91_BASE_URL` |
| URL safety | `assertSafeProviderUrl()` validates base URL before use |
| Phone validation | E.164 format via `validateE164Phone()` from notificationAdapter |
| OTP validation | Must match `^\d{6}$` |
| Idempotency | `idempotencyKey` deduplication — returns existing delivery if key matches |
| Retry logic | `fetchWithRetry` with max 2 retries, 6s timeout |
| OTP masking | `getDeliveredSms()` returns `"[REDACTED]"` for OTP field |
| Masked phone | `maskMobile()` — `***` + last 4 digits |
| PII scrubbing | `scrubMedicalPii()` on message content before storage |
| Delivery status | Returns `IntegrationStatus.CONNECTED` on success |
| Fail-closed | Throws `IntegrationError` with 503 when provider disabled/unavailable |

---

## 3. Authentication Controller Integration

**File:** `backend/src/controllers/authController.js`

| Control | Implementation |
|---------|----------------|
| SMS provider | `defaultSmsProvider = createSmsProviderAdapter()` injected via `req.app.locals.smsProvider` |
| Production fail-closed | If `NODE_ENV=production` and SMS OTP enabled but not configured → 503 `BLOCKED_EXTERNAL_ACCESS` |
| Delivery channel tracking | `deliveryChannel` audit field: `LOCAL_DEV_PREVIEW` / `MSG91_SMS_MOCK` / `SMS` |
| OTP preview in dev | `devOtpPreview` only when `!isProduction` and `LOCAL_DEV_PREVIEW` or mock mode |
| Audit logging | Records `smsOtpEnabled`, `smsMockMode`, `maskedMobile`, `deliveryChannel` |

---

## 4. Notification Template (OTP_LOGIN)

**File:** `backend/src/integrations/notificationAdapter.js`

| Field | Value |
|-------|-------|
| `dltRequired` | true |
| `requiredFields` | `["otpCode", "expiryMinutes"]` |
| `renderSms` | `CareSphere: Your verification code is {otpCode}. It expires in {expiryMinutes} minutes. Do not share this code with anyone.` |
| `renderEmailSubject` | `CareSphere Verification Code ({otpCode})` |

---

## 5. Required External Prerequisites (ALL MISSING)

| # | Prerequisite | Status | Required For |
|---|-------------|--------|--------------|
| 1 | MSG91 account access | NOT PROVIDED | API credential provisioning |
| 2 | MSG91 API credentials (auth key) | NOT CONFIGURED | SMS API authentication |
| 3 | TRAI Principal Entity registration | NOT REGISTERED | India DLT compliance |
| 4 | Approved sender ID | NOT APPROVED | SMS sender identification |
| 5 | Approved OTP template | NOT APPROVED | SMS content template |
| 6 | Correct template ID and variable mapping | NOT CONFIGURED | MSG91 flow_id and variables |
| 7 | Approved delivery route | NOT CONFIGURED | SMS delivery routing |

---

## 6. Live Delivery Test Status

| Test | Status | Blocker |
|------|--------|---------|
| MSG91 provider enabled | NOT TESTED | `SMS_OTP_ENABLED` not set |
| SMS OTP delivery to test recipient | NOT TESTED | No credentials, no test recipient |
| OTP verification end-to-end (SMS) | NOT TESTED | Requires live delivery first |
| Expired OTP behavior | TESTED (mock unit) | 401 `EMAIL_OTP_EXPIRED` pattern |
| Invalid OTP behavior | TESTED (mock unit) | 401 `INVALID_OTP` |
| Rate-limited OTP behavior | TESTED (mock unit) | 429 `OTP_ATTEMPTS_EXCEEDED` |
| Idempotency (duplicate send) | TESTED (mock unit) | Returns `deduplicated: true` |
| Invalid phone rejection | TESTED (mock unit) | 400 `INVALID_PHONE` |
| Invalid OTP format rejection | TESTED (mock unit) | 400 `OTP_INTERNAL_ERROR` |
| OTP values in logs | VERIFIED | `[REDACTED]` in `getDeliveredSms()` |

**BLOCKED:** Live SMS delivery requires all 7 external prerequisites above plus:
1. User authorization to configure MSG91 credentials in `.env`
2. A designated test recipient mobile number
3. TRAI DLT Principal Entity and Template approval evidence

---

## 7. Next Steps for Live Activation

1. User provides MSG91 credentials (auth key, template ID, sender ID, base URL)
2. User provides TRAI DLT Principal Entity ID and Template ID
3. User authorizes adding credentials to `backend/.env`
4. User provides a designated test recipient mobile number
5. Set `SMS_OTP_ENABLED=true` and `SMS_OTP_MOCK_MODE=false`
6. Perform live SMS delivery test
7. Verify OTP verification end-to-end
8. Confirm OTP value does not appear in application logs
