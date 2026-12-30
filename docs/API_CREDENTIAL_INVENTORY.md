# CareSphere — External API & Credential Inventory

**Date:** 2026-12-18  
**Status:** All integrations fail-closed; only Brevo SMTP + PostgreSQL + Redis + JWT configured in `.env`  
**Security:** No credentials committed to Git; `.env` contains local development values only

---

## 1. Configured Integrations (`.env`)

| Integration | Env Vars | Status | Live-Verified |
|-------------|----------|--------|---------------|
| **PostgreSQL** | `DATABASE_URL` | Configured (`caresphere_dev_db`) | Yes (tests pass) |
| **Redis** | `REDIS_URL`, `REDIS_FAIL_POLICY` | Configured (`redis://127.0.0.1:6379/0`) | Yes (tests pass) |
| **JWT** | `JWT_SECRET`, `JWT_EXPIRES_IN` | Configured | Yes (tests pass) |
| **Brevo SMTP** | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | Configured (Brevo relay) | **NOT verified** against live Brevo API |
| **Email OTP Secret** | `EMAIL_OTP_SECRET` | Configured (HMAC key) | Yes (tests pass) |
| **CORS / Client** | `CLIENT_URL` | Configured (`http://127.0.0.1:5500`) | Yes |

**Brevo SMTP details (from `.env`):**
- Host: `smtp-relay.brevo.com`, Port: `587`, Secure: `false`
- From: `CareSphere<nagappasheela23@gmail.com>`
- **NOT tested against live Brevo API** — no SMTP connection test performed
- `NODE_ENV=development` — fail-closed in production if SMTP unavailable

---

## 2. Not Configured — External Credentials Required

### 2.1 MSG91 SMS OTP (India)

| Env Var | Required | Status | Approval Needed |
|---------|----------|--------|-----------------|
| `SMS_OTP_ENABLED` | Yes | Not set (disabled) | — |
| `MSG91_AUTH_KEY` | Yes | Not set | MSG91 account activation |
| `MSG91_TEMPLATE_ID` | Yes | Not set | MSG91 route approval |
| `MSG91_SENDER_ID` | Yes | Not set | TRAI DLT Sender ID registration |
| `MSG91_BASE_URL` | Yes | Not set | — |
| `DLT_ENTITY_ID` | Yes | Not set | TRAI DLT Principal Entity |
| `DLT_SENDER_ID` | Yes | Not set | TRAI DLT Sender ID |
| `DLT_OTP_TEMPLATE_ID` | No (default `DLT_OTP`) | Not set | TRAI DLT Template |

**Blocker:** No MSG91 credentials configured. SMS OTP disabled by default. Live SMS delivery requires TRAI DLT Principal Entity + Template registration + MSG91 account approval.

### 2.2 ABDM (Ayushman Bharat Digital Mission)

| Env Var | Required | Status | Approval Needed |
|---------|----------|--------|-----------------|
| `ABDM_ENV` | Yes | Not set | NHA ABDM onboarding |
| `ABDM_GATEWAY_URL` | Yes | Not set | — |
| `ABDM_CLIENT_ID` | Yes | Not set | WASA Security Audit |
| `ABDM_CLIENT_SECRET` | Yes | Not set | HIP/HIU Registration |
| `ABDM_HIP_ID` | Yes | Not set | — |
| `ABDM_HIU_ID` | Yes | Not set | — |
| `ABDM_WEBHOOK_SECRET` | Yes | Not set | — |

**Blocker:** ABDM sandbox/production not configured. `ABDM_ENV=blocked` by default.

### 2.3 Aadhaar (UIDAI)

| Env Var | Required | Status | Approval Needed |
|---------|----------|--------|-----------------|
| `AADHAAR_VERIFICATION_ENABLED` | Yes | Not set (`false`) | UIDAI AUA/KUA licensing |
| `AADHAAR_PROVIDER_TYPE` | Yes | Not set | ASA Connectivity |
| `AADHAAR_KUA_GATEWAY_URL` | Yes | Not set | DPO Privacy Impact Assessment |
| `AADHAAR_AUA_LICENSE_KEY` | Yes | Not set | — |

**Blocker:** Disabled by default. Non-Aadhaar verification paths remain active.

### 2.4 Ambulance CAD (108/112 Emergency Dispatch)

| Env Var | Required | Status | Approval Needed |
|---------|----------|--------|-----------------|
| `AMBULANCE_CAD_ENABLED` | Yes | Not set | State 108/EMRI CAD contract |
| `AMBULANCE_CAD_API_URL` | Yes | Not set | — |
| `AMBULANCE_CAD_API_KEY` | Yes | Not set | SLA signed |
| `AMBULANCE_CAD_WEBHOOK_SECRET` | Yes | Not set | — |
| `AMBULANCE_CAD_PROVIDER_NAME` | Yes | Not set | — |

**Blocker:** Not configured. Synthetic patient emergency lookup restriction active.

### 2.5 HMS (Hospital Management System)

| Env Var | Required | Status | Approval Needed |
|---------|----------|--------|-----------------|
| `HMS_API_BASE_URL` | Yes | Not set | Hospital HMS credentials |
| `HMS_AUTH_TOKEN` | Yes | Not set | IP allowlists |
| `HMS_PROVIDER_TYPE` | Yes | Not set | — |
| `HMS_HOSPITAL_MAP_JSON` | Yes | Not set | — |

**Blocker:** Not configured. Hospital bed telemetry shows `insufficientDataNotice` honestly.

---

## 3. Integration Status Summary

| # | Integration | Category | Env Configured | Credentials | Approval | Status |
|---|-------------|----------|----------------|-------------|----------|--------|
| 1 | PostgreSQL | Database | Yes | Yes | N/A | Connected |
| 2 | Redis | Cache/OTP Store | Yes | Yes | N/A | Connected |
| 3 | JWT | Auth | Yes | Yes | N/A | Active |
| 4 | Brevo SMTP | Email | Yes | Yes | Brevo account | **Not live-verified** |
| 5 | MSG91 SMS | Notifications | No | No | TRAI DLT + MSG91 | Disabled |
| 6 | ABDM | Health Exchange | No | No | NHA WASA + HIP/HIU | Blocked |
| 7 | Aadhaar UIDAI | Identity | No | No | UIDAI AUA/KUA + DPO | Disabled |
| 8 | Ambulance CAD | Emergency | No | No | State 108 contract | Blocked |
| 9 | HMS | Hospital Telemetry | No | No | Hospital credentials | Blocked |

---

## 4. Credential Handling Rules

1. **Never commit `.env`** — `.env` is local-only, not tracked by Git
2. **Never log secrets** — All adapters scrub PII/OTP/credentials via `scrubMedicalPii()` and `redactSensitive()`
3. **Fail-closed** — All integrations return `BLOCKED_EXTERNAL_ACCESS` (503) when unconfigured
4. **No test sends** — `NODE_ENV=test` blocks outbound unless `allowInTest=true`
5. **DLT required** — Indian SMS requires `DLT_ENTITY_ID` + `DLT_SENDER_ID` + `DLT_TEMPLATE_ID`

---

## 5. Onboarding Checklist (Future)

- [ ] Brevo SMTP live delivery test (send test email, verify receipt)
- [ ] MSG91 account activation + route approval
- [ ] TRAI DLT Principal Entity registration
- [ ] TRAI DLT Sender ID approval (6 chars)
- [ ] TRAI DLT OTP template approval
- [ ] ABDM sandbox onboarding + WASA security audit
- [ ] Aadhaar AUA/KUA licensing + ASA connectivity
- [ ] State 108/EMRI CAD API contract + SLA
- [ ] Hospital HMS credentials + IP allowlists
- [ ] Production cloud KMS + TLS PostgreSQL + Redis HA
