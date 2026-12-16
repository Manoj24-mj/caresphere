# CareSphere — Email OTP Authentication Architecture & Setup Guide

## 1. Overview
CareSphere enforces a mandatory two-step password + single-use Email OTP login workflow for all 9 authoritative roles (`PATIENT`, `DOCTOR`, `NURSE`, `ADMINISTRATOR`, `HOSPITAL_STAFF`, `AMBULANCE_STAFF`, `BLOOD_BANK_STAFF`, `SUPPLIER`, `GOVERNMENT`), without modifying the existing Patient Dashboard layout or role-based routing.

## 2. Authentication Flow
1. **Step 1 — Password & Role Verification (`POST /api/auth/login`)**:
   - Validates credentials against PostgreSQL via Prisma (`bcrypt.compare`), rejecting invalid credentials (`401`) **before** any Redis write or email dispatch (preventing account enumeration).
   - Verifies authoritative DB role via `normalizeValidUserRole`.
   - Generates a cryptographically random 6-digit OTP (`crypto.randomInt(100000, 1000000)`), hashes it with keyed HMAC-SHA256 (`EMAIL_OTP_SECRET || OTP_HMAC_SECRET || JWT_SECRET`), and stores the challenge atomically in Redis (`caresphere:auth:otp:<challengeId>`) with a **300-second (5-minute)** TTL while invalidating any older pending challenge for the same `userId`.
   - Delivers the OTP email via Nodemailer (`backend/src/services/emailService.js`) and revokes the pending Redis challenge cleanly if delivery fails.
   - Fails closed (`503`) if Redis or SMTP delivery is unavailable — **zero JWTs are ever minted in Step 1**.
   - Returns `{ requiresOtp: true, emailOtpRequired: true, challengeId, maskedEmail, expiresInSeconds: 300, resendCooldownSeconds: 60 }`.
2. **Step 2 — Atomic OTP Verification (`POST /api/auth/verify-otp`)**:
   - Evaluates candidate hash with `crypto.timingSafeEqual` and executes an atomic Redis Lua script (`LUA_VERIFY_AND_CONSUME`) so concurrent replay attacks cannot consume the same OTP twice.
   - Enforces a **maximum of 5 failed attempts** before permanently deleting the challenge (`429 EMAIL_OTP_ATTEMPTS_EXCEEDED`).
   - Verifies the resolved user still matches the challenge email in PostgreSQL, issues the signed CareSphere JWT (including `role`, `tv` / `tokenVersion`), records a `USER_LOGIN` audit entry, and routes the frontend to the user's authoritative role dashboard.
3. **Challenge Rotation (`POST /api/auth/resend-otp`)**:
   - Atomically enforces a **60-second resend cooldown** and a **maximum of 3 resends per 15-minute window** (`429 EMAIL_OTP_COOLDOWN` / `EMAIL_OTP_RESEND_LIMIT`) via `LUA_CHECK_RESEND_AND_ROTATE`, rotating `challengeId` and invalidating the prior code immediately.

## 3. Dependencies & Components
- **Redis Official Client (`redis ^6.4.0`)**: Managed singleton lifecycle in `backend/src/config/redisClient.js` (`getManagedRedisState`, `ensureSharedRedisConnected`, `checkOfficialRedisHealth`, `closeSharedRedisClient`) with capped reconnect backoff, TLS (`rediss://`) support, zero credential logging, and graceful shutdown in `backend/src/server.js`.
- **Nodemailer (`nodemailer ^10.6.7`)**: SMTP transport wrapper in `backend/src/services/emailService.js` with branded CareSphere HTML/plain-text email templates and phishing/social-engineering warning.
- **Endpoints & Frontend**:
  - Backend: `POST /api/auth/login`, `POST /api/auth/verify-otp`, `POST /api/auth/resend-otp` (`backend/src/routes/authRoutes.js`, `backend/src/controllers/authController.js`).
  - Readiness: `GET /api/ready` (`backend/src/routes/index.js`) includes non-secret `emailOtp` Redis and SMTP readiness diagnostics.
  - Frontend: `assets/caresphere-api.js` (`login`, `verifyEmailLoginOtp`, `resendEmailLoginOtp`) and `index.html` (`mode: "email-otp"` inside the existing CareSphere auth modal with 60s countdown, numeric paste sanitization, error/lockout feedback, and leak-free timer cleanup).

## 4. Environment Configuration (Never Commit Real Secrets)
Set the following environment variables in `backend/.env` (for local runs) or your secure deployment secret manager:
```ini
REDIS_URL="redis://127.0.0.1:6379/0"         # Use rediss://... with TLS in production
EMAIL_OTP_SECRET="<random-32+-char-secret>"
SMTP_HOST="smtp.example.org"
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER="<smtp-username>"
SMTP_PASSWORD="<smtp-password>"
SMTP_FROM="CareSphere Security <noreply@caresphere.gov.in>"
```
> **Fail-Closed Policy:** When `REDIS_URL` or `SMTP_HOST` is omitted or unreachable, login fails closed with HTTP `503` (`REDIS_UNAVAILABLE` or `EMAIL_DELIVERY_FAILED`) and never falls back to unauthenticated login or plaintext password bypass.

## 5. Local Setup & Verification
1. Start a local Redis instance (e.g., WSL/Docker/Redis on `127.0.0.1:6379`) and configure `REDIS_URL` + SMTP credentials (e.g., Mailpit/Ethereal/institution SMTP) in `backend/.env`.
2. Run full isolated automated tests (no real SMTP/Redis daemon required thanks to `backend/tests/helpers/emailOtpTestHarness.js` using `caresphere_test_db` and Nodemailer `jsonTransport`):
   ```bash
   npm run test:all
   ```
3. Run Email OTP security suite directly:
   ```bash
   cd backend
   node --test tests/email-otp.test.js
   ```
