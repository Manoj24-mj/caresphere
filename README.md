# CareSphere

**AI-Powered Integrated Government Healthcare Ecosystem**

CareSphere is a unified civic healthcare resource availability, appointment coordination, emergency response assistance, and private-by-default patient health record platform. Designed initially around **Bengaluru** (`bengaluru`) as its active healthcare node, CareSphere uses a normalized city-keyed architecture to support regional expansion across additional municipalities (`mysuru`, `mumbai`, `delhi`, `chennai`, `hyderabad`, and future cities).

> **Important Transparency Notice:** CareSphere persists application data locally in PostgreSQL, stores temporary authentication OTP challenges in Redis/Memurai (`fail_closed`), and delivers Email OTP login codes via configured Brevo SMTP. External healthcare partner integrations (live hospital HMS bed telemetry, 108/112 CAD dispatch & live ambulance GPS, ABDM/Aadhaar eKYC verification, e-RaktKosh blood bank federation, live IHIP/IDSP surveillance portal, and external SMS gateways) remain **inactive / not integrated** in this release and are explicitly flagged on `/api/health`, `/api/ready`, and `/api/integrations/status`.

---

## Table of Contents

1. [Project Title and Overview](#1-project-title-and-overview)
2. [Project Objectives](#2-project-objectives)
3. [Features & Implementation Status](#3-features--implementation-status)
4. [Technology Stack](#4-technology-stack)
5. [System Architecture](#5-system-architecture)
6. [Project Structure](#6-project-structure)
7. [Prerequisites](#7-prerequisites)
8. [Installation and Local Setup (PostgreSQL, Prisma, Redis/Memurai, Brevo SMTP)](#8-installation-and-local-setup-postgresql-prisma-redismemurai-brevo-smtp)
9. [Environment Variables](#9-environment-variables)
10. [Database and Prisma](#10-database-and-prisma)
11. [API Documentation](#11-api-documentation)
12. [Email OTP Authentication, Security & Roles](#12-email-otp-authentication-security--roles)
13. [CareSphere PredictAI & Disease Predictor](#13-caresphere-predictai--disease-predictor)
14. [Privacy and Security](#14-privacy-and-security)
15. [Testing](#15-testing)
16. [Data Sources and Integration Status](#16-data-sources-and-integration-status)
17. [Current Limitations and Future Work](#17-current-limitations-and-future-work)
18. [Deployment and Production Readiness](#18-deployment-and-production-readiness)
19. [Accessibility, Contributing & License](#19-accessibility-contributing--license)

---

## 1. Project Title and Overview

**CareSphere — AI-Powered Integrated Government Healthcare Ecosystem** addresses the fragmentation of public healthcare information for patients, caregivers, emergency responders, and clinical staff. Rather than navigating separate hospital portals, blood depots, pharmacy counters, and personal folders, users can look up regional resource availability, book outpatient consultation requests, organize encrypted personal health records, and query an embedded healthcare assistant from a single web application.

- **Intended Users:** Citizens/patients, clinicians (`DOCTOR`, `NURSE`), facility/depot staff (`HOSPITAL_STAFF`, `BLOOD_BANK_STAFF`, `SUPPLIER`), emergency responders (`AMBULANCE_STAFF`), and governance/compliance personnel (`GOVERNMENT`, `ADMINISTRATOR`).
- **Active Healthcare Node:** `bengaluru` (Bengaluru Urban, Karnataka) is configured as `status: "active"` with seeded hospital, bed, doctor, blood bank, medicine, and ambulance records in PostgreSQL. Additional Indian cities exist in the database as `status: "upcoming"` placeholders for multi-city onboarding.

### Implementation Milestones Included in This Branch
| Phase / Milestone | Scope Delivered |
|---|---|
| **Phases 1–9 (Core Services & UI)** | Bengaluru healthcare node, Hospital/Bed/Doctor/Blood/Medicine/Ambulance discovery UI, PostgreSQL + Prisma relational backend, CareGuide interactive walkthrough, PredictAI CSV helpers |
| **Phases 10–12 (Persistence, Vault & Auth)** | Real PostgreSQL CRUD/service APIs, authenticated citizen Health Vault document upload/download, patient registration & JWT auth |
| **Phase 13 (Profile & App Settings)** | Dedicated Patient Profile & Settings workspace, Light/Dark/System theme engine, typography/contrast/reduced-motion/density accessibility tokens, `en`/`kn`/`hi` localization |
| **Phase 15 (Security, Privacy & Least Privilege)** | AES-256-GCM at-rest document encryption, fail-fast production secret checks, `tokenVersion` JWT revocation, endpoint rate limiters, scoped ambulance tracking, patient-only Vault RBAC, 6-digit clinician pass & break-glass audit trail, privacy policy acknowledgement, `403 POLICE_ACCESS_DISABLED` |
| **Phase 16 (AI Chatbot & Topbar Cleanup)** | Persistent floating `Ask CareSphere` launcher & panel, `POST /api/chat` grounded PostgreSQL summaries, offline fallback, Help Center drawer coordination, removal of topbar API status pill & redundant header language `<select>` |
| **Final Integration & Email OTP Auth** | 12-step citizen registration (Email Address + Password/Confirm Password), Email OTP 2-step login via Redis/Memurai Lua challenges & Brevo SMTP (`POST /api/auth/login` -> `verify-otp` / `resend-otp`), role-authoritative routing across all 9 roles, isolated `caresphere_test_db` & Phase 2–3.2 synthetic import safety pipeline |
| **PredictAI Foundation & Disease Predictor** | Multi-role PredictAI workspaces, chronological holdout time-series engine, WHO child growth Z-scores, MoHFW UIP immunization, WHO IMCI danger-sign triage, and 9-factor Individual Disease Predictor risk assessment |

---

## 2. Project Objectives

- **Centralized Resource Visibility:** Bring hospital directories, categorized bed availability, clinician schedules, blood stocks, essential medicines, and emergency ambulance units into one searchable interface.
- **Citizen, Patient & Staff Utility:** Allow citizens to discover nearby services rapidly while enabling authorized facility staff to update inventory counts and patients to manage appointments, encrypted health records, and role-isolated tools.
- **Strong Two-Step Authentication & Least Privilege:** Enforce password verification followed by Redis-backed, Brevo-delivered single-use Email OTP verification before issuing JWTs, isolate patient Health Vault data by default, and preserve honest indicators for connected vs inactive external feeds.
- **Honest Preventive & Clinical Decision Support:** Deliver explainable seasonal, geographical, and individual health risk intelligence through CareSphere PredictAI without fabricating unverified disease probabilities or clinical diagnoses.
- **Accessible Civic UX:** Support low-digital-literacy navigation via `CareGuide`, multi-language localization (`en`, `kn`, `hi`), Light/Dark/System themes, font scaling, high-contrast mode, and reduced-motion preferences.

---

## 3. Features & Implementation Status

### Completed Features
- **Hospital, Bed, Doctor, Blood Bank & Medicine Discovery:** Real PostgreSQL queries across city nodes (`bengaluru` active), staff-authenticated inventory updates, and `PATIENT`-only outpatient appointment booking (`POST /api/appointments`, `GET /api/appointments/my`) with duplicate-slot (`409`) and past-date (`400`) validation.
- **Ambulance Fleet & Scoped Dispatch Tracking:** Fleet listings, dispatch request creation, token/owner/`AMBULANCE_STAFF`-scoped PII protection (`X-Tracking-Token`), direct `tel:108` / `tel:112` links, and local Emergency SOS preview modal.
- **Private Health Vault & Prescriptions:** Patient-owned diagnoses, prescriptions, lab metrics, `AES-256-GCM` encrypted document upload/download/deletion, 15-minute 6-digit clinician Access Passes, consent revocation, audit logs, and logged 30-minute Break-Glass emergency grants with synthetic-patient protections and Admin metadata review.
- **Authentication, Registration & 9-Role Routing:** 12-step registration wizard requiring Email Address + Password & Confirm Password (minimum 8 chars with letter + number/symbol, show/hide toggle, non-persistence in browser storage, redacted final review) across all 9 role workflows, Mobile OTP verification, public `/api/auth/register` server-enforced `PATIENT` registration lock, `ADMINISTRATOR`-restricted `POST /api/auth/admin/register-role-account` provisioning with zero pre-OTP session issuance, mandatory post-creation Email OTP Sign-In (`requires-signin`), Forgot Password OTP recovery, Mobile OTP login tab, and two-step **Password + Email OTP** login across all 9 Prisma roles.
- **CareSphere AI Chatbot, Themes & Accessibility:** Floating `Ask CareSphere` assistant (`POST /api/chat`), offline fallback, `CareGuide` walkthrough with Skip support, Light/Dark/System theme engine, accessibility scaling, and English/Kannada/Hindi localization.

### Features Currently Under Development
- **CareSphere PredictAI — Individual Disease Predictor:** Modern multi-factor assessment dashboard (`AI Disease Intelligence Overview` KPI cards, 7-step Guided Assessment preserving all 9 assessment dimensions and asymptomatic preventive checks, Interactive Disease & Climate Analytics across Trend/Forecast, Disease Comparison, honest Annual Surveillance Matrix, District Comparison, and NASA POWER + Open-Meteo Climate Charts, expandable `<details>` Preventive Health Cards, and `prefers-reduced-motion` accessibility) — strictly rule-and-epidemiology-based while individual patient clinical training datasets are not yet available.
- **PredictAI Population Time-Series Forecasting Baseline:** Chronological holdout evaluation vs Seasonal-Naive / Persistence-Naive baselines using ingested district Dengue/Chikungunya surveillance, NASA POWER daily weather, and Open-Meteo 14-day forecasts.

### Planned / Externally Blocked Features
- Supervised individual-level disease probability calibration (requires de-identified, IRB/ethics-approved clinical outcome datasets).
- Further hardening & live operational calibration across the remaining 5 Prediction Centre resource modules (Bed Availability, Blood Demand, Medicine Demand, Hospital Demand, Staff Requirement) once multi-year facility time-series are ingested.
- Live HMS/FHIR hospital bed telemetry, 108/112 CAD dispatch & GPS webhooks, UIDAI Aadhaar / ABDM production KYC, e-RaktKosh blood sync, live IHIP/IDSP automated feeds, DLT SMS gateway, and managed KMS / cloud object storage.

---

## 4. Technology Stack

| Layer | Technologies Verified in Repository |
|---|---|
| **Frontend** | HTML5, CSS3 (design tokens + Light/Dark/High-Contrast themes), Vanilla ES6+ JavaScript ([`index.html`](./index.html), [`onboarding.html`](./onboarding.html), [`assets/`](./assets/)) |
| **Backend Runtime & Framework** | Node.js (tested on `v24.21.0`), Express (`^4.21.2`) |
| **Database & ORM** | PostgreSQL, Prisma (`@prisma/client` `^6.4.1`, `prisma` CLI `^6.4.1`) |
| **OTP Store & Email Delivery** | Redis (`redis` `^6.4.0` / Memurai Developer 4.1.2 on Windows) with atomic Lua scripts, `nodemailer` (`^10.6.7`) via Brevo SMTP relay |
| **Authentication & Security** | `jsonwebtoken` (`^9.0.2`), `bcryptjs` (`^3.0.2`), `helmet` (`^8.0.0`, dynamic inline `<script>` SHA-256 CSP), `cors` (`^2.8.5`), `morgan` (`^1.10.0`), `node:crypto` (`AES-256-GCM` + `HMAC-SHA256` OTPs) |
| **Testing** | Node.js built-in test runner (`node --test`) against mocked frontend DOM/fetch & isolated PostgreSQL (`caresphere_test_db`) |

---

## 5. System Architecture

```mermaid
flowchart LR
    U["Citizen / Patient / Staff Browser"] --> FE["Frontend SPA (index.html + assets/)"]
    FE -->|"HTTPS / JSON + Bearer JWT"| API["Express REST API (backend/src/app.js)"]
    API --> MW["Middleware (Helmet CSP, CORS, Rate Limiters, Auth, RBAC, Audit)"]
    MW --> CTRL["Controllers & Services"]
    CTRL --> PRISMA["Prisma ORM"]
    PRISMA --> PG[("PostgreSQL (caresphere_dev_db / caresphere_test_db)")]
    CTRL --> REDIS[("Redis / Memurai (Atomic Lua OTP & JTI Store)")]
    CTRL --> SMTP["Nodemailer -> Brevo SMTP Relay"]
    CTRL --> PAI["PredictAI (Risk Engine, Forecasting, WHO/IMCI Clinical Rules)"]
    CTRL --> ENC["AES-256-GCM Vault Storage (backend/storage/)"]
```

### Healthcare Node & Privacy Design
Every civic resource entity references `City.id` (`bengaluru` active). Sensitive patient Health Vault records remain uncached in browser storage (`memoryMedicalRecordsCache` in JS memory only) and gated behind patient ownership or explicit temporary Access Pass / Break-Glass grants.

---

## 6. Project Structure

```text
CareSphere/
├── index.html                                  # Main CareSphere SPA, modals & dashboards
├── logo-animation.html                         # Animated brand emblem page
├── onboarding.html                             # Multi-step registration wizard page
├── package.json                                # Root test & backend runner scripts
├── README.md                                   # Project documentation (this file)
├── assets/
│   ├── caresphere-api.js                       # Browser REST API client & sessionStorage auth
│   ├── caresphere-api.test.js                  # Frontend API, auth, OTP & UI regression tests
│   ├── caresphere-chatbot.* / caresphere-chatbot.test.js
│   ├── caresphere-guide.* / caresphere-guide.test.js
│   ├── caresphere-preferences.* / caresphere-preferences.test.js
│   ├── predictai.js / predictai.css            # Role-specific PredictAI & Disease Predictor UI
│   ├── predictai-core.js / predictai-core.test.js # CSV validation, SVG charts & UI assertions
│   └── *.svg / localization.js / caresphere-theme.css
├── docs/                                       # Operational readiness, synthetic import & test isolation runbooks
├── features/                                   # Standalone civic feature showcase pages
└── backend/
    ├── package.json                            # Backend scripts & dependencies
    ├── CareSphere_API.postman_collection.json
    ├── prisma/
    │   ├── schema.prisma                       # Core + Security + PredictAI relational models
    │   ├── seed.js                             # Non-destructive Bengaluru baseline seed
    │   └── migrations/                         # 4 versioned Prisma SQL migrations
    ├── scripts/synthetic-import/               # Locked Phase 2–3 synthetic import scripts (PREPARATION_PHASE_LOCK=true)
    ├── src/
    │   ├── app.js / server.js                  # Express app, CSP hashes, fail-fast startup
    │   ├── config/                             # database.js, encryption.js, jwt.js, redisClient.js, roles.js
    │   ├── controllers/                        # Auth, Hospitals, Vault, Break-Glass, PredictAI, Integrations
    │   ├── integrations/                       # HMS, CAD 108, ABDM, Aadhaar, Notification adapters
    │   ├── middleware/                         # auth.js, audit.js, errorHandler.js, multipartUpload.js, rateLimiter.js
    │   ├── predictai/
    │   │   ├── clinical/                       # imciAndTriageRules.js, uipSchedule.js, whoGrowthStandards.js
    │   │   ├── forecasting/                    # timeSeriesEngine.js, mlWorkerClient.js
    │   │   ├── ingestion/                      # csvParser.js, datasetIngestionService.js, weatherIngestion.js
    │   │   ├── modules/                        # individualDiseaseRiskEngine.js, diseasePredictor.js & 5 resource modules
    │   │   └── personalisation/                # personalisationService.js, doctorPredictorService.js
    │   ├── repositories/                       # Prisma data access layer
    │   ├── routes/                             # Express routers mounted under /api
    │   └── services/                           # emailOtpService.js, emailService.js, otpService.js, documentStorage.js
    └── tests/
        ├── api.test.js                         # Core API, CSP, RBAC, Vault & Break-Glass integration suite
        ├── email-otp.test.js                   # Email OTP Lua security, mobile login, cooldown & 9-role tests
        ├── otp-auth.test.js                    # Mobile OTP registration & password reset suite
        ├── role-dashboard-routing.test.js      # All 9 role backend & frontend routing parity tests
        ├── predictai-disease-assessment.test.js # Disease Predictor unit & consented API tests
        ├── predictai-forecasting.test.js / predictai-personalisation-paediatric.test.js / predictai-role-integration.test.js
        ├── emergency-access-safeguard.test.js / integrations.test.js / performance.test.js / synthetic-import.test.js
        └── helpers/                            # Isolated testDbConfig.js & emailOtpTestHarness.js
```

---

## 7. Prerequisites

- **Node.js:** `v18.0.0` or higher (verified on `v24.21.0`)
- **npm:** Included with Node.js (verified on `11.19.0`)
- **PostgreSQL:** `v14.0` or higher running locally or remotely
- **Redis / Memurai:** Redis `6+` (Linux/macOS/Docker) or **Memurai Developer `4.1+`** on Windows (`redis://127.0.0.1:6379/0`) for OTP challenge storage (`fail_closed` policy)
- **SMTP Relay (for Live Email OTP):** Brevo SMTP relay account (`smtp-relay.brevo.com:587`) or non-production JSON dev transport

---

## 8. Installation and Local Setup (PostgreSQL, Prisma, Redis/Memurai, Brevo SMTP)

1. **Install Backend Dependencies:**
   ```bash
   git clone https://github.com/Manoj24-mj/caresphere.git
   cd caresphere/backend
   npm install
   ```

2. **PostgreSQL Setup:**
   Ensure PostgreSQL is running and create separate development and test databases (`caresphere_dev_db` and isolated `caresphere_test_db`) without exposing credentials in source control.

3. **Prisma Setup (inside `backend/`):**
   ```bash
   npm run prisma:validate
   npm run prisma:generate
   npx prisma migrate deploy
   npm run seed
   ```

4. **Redis / Memurai Setup:**
   - **Windows (Memurai Developer):** Install and start the `Memurai` Windows service listening on `127.0.0.1:6379`. Verify connectivity:
     ```powershell
     memurai-cli ping   # Expected: PONG
     ```
   - **Linux / macOS / Docker:** Start Redis (`redis-server`) and verify `redis-cli ping` returns `PONG`.

5. **Brevo SMTP Configuration (for Live Email OTP):**
   - Sign in to Brevo → **SMTP & API → SMTP** and generate an SMTP key/password.
   - Verify your sender address/domain in Brevo and whitelist your development machine's public IP under **Authorized IPs** if IP restriction is enabled.
   - Populate the `SMTP_*` placeholders in `backend/.env` (never commit `backend/.env`).
   - *(For local automation without sending external emails, omit `SMTP_HOST` and set `EMAIL_DEV_TRANSPORT="json"` in non-production.)*

6. **Start Backend & Frontend:**
   ```bash
   # Start Express API on port 5000 (from backend/)
   npm start

   # Verify readiness (PostgreSQL + Redis CONNECTED + SMTP configured)
   curl http://127.0.0.1:5000/api/ready
   ```
   Serve the repository root via a local HTTP server (e.g., `python -m http.server 5500` or VS Code Live Server on `127.0.0.1:5500`) and open `http://127.0.0.1:5500/index.html` (or set `SERVE_FRONTEND=true` in `backend/.env` for single-origin serving on `http://localhost:5000/index.html`).

---

## 9. Environment Variables

Configure these placeholders inside `backend/.env` (and `TEST_DATABASE_URL` in ignored `backend/.env.test` for integration tests):

| Variable | Purpose | Required | Placeholder Example |
|---|---|---|---|
| `DATABASE_URL` | PostgreSQL connection string for runtime API | **Required** | `postgresql://<db_user>:<db_password>@localhost:5432/caresphere_dev_db?schema=public` |
| `JWT_SECRET` | High-entropy JWT signing key (`>= 32` chars) | **Required** | `<generate-64-char-hex-secret>` |
| `JWT_EXPIRES_IN` | JWT expiration window | Optional (`1h`) | `1h` |
| `DOCUMENT_ENCRYPTION_KEY` | 32-byte master key (`64` hex / `44` base64) for Health Vault files | **Required in prod** | `<generate-64-hex-characters>` |
| `REDIS_URL` | Shared Redis / Memurai endpoint (`rediss://` TLS required in prod) | **Required for Email OTP** | `redis://127.0.0.1:6379/0` |
| `REDIS_FAIL_POLICY` | Behavior on Redis outage (`fail_closed` recommended) | Optional (`fail_closed`) | `fail_closed` |
| `EMAIL_OTP_SECRET` | Dedicated `>= 32` char HMAC-SHA256 secret for Email OTP hashes | Recommended | `<generate-64-char-hex-secret>` |
| `SMTP_HOST` | Brevo SMTP relay hostname | Required for live email | `smtp-relay.brevo.com` |
| `SMTP_PORT` | SMTP port (`587` STARTTLS or `465` SSL) | Optional (`587`) | `587` |
| `SMTP_SECURE` | `true` for port `465`, `false` for STARTTLS `587` | Optional (`false`) | `false` |
| `SMTP_USER` | Brevo SMTP login identifier | Required for live email | `<brevo-smtp-login>` |
| `SMTP_PASSWORD` | Brevo SMTP key/password | Required for live email | `<brevo-smtp-key>` |
| `SMTP_FROM` | Verified sender identity shown in OTP emails | Required for live email | `CareSphere Security <no-reply@example.com>` |
| `EMAIL_DEV_TRANSPORT` | Non-production `json` transport fallback when SMTP is intentionally unconfigured | Optional | `` |
| `PORT` / `NODE_ENV` | Listening port (`5000`) & runtime mode | Optional | `5000` / `development` |
| `SERVE_FRONTEND` | Serve root SPA from Express with computed inline script CSP hashes | Optional (`false`) | `false` |
| `CLIENT_URL` | Comma-separated CORS origins allowlist | Required in prod | `http://localhost:5500,http://127.0.0.1:5500` |
| `TRUST_PROXY` / `ENFORCE_HTTPS` | Reverse proxy trust and production HTTPS enforcement | Optional | `1` / `true` |

```bash
# Generate cryptographically random 64-hex-char secrets (never commit outputs)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## 10. Database and Prisma

CareSphere uses PostgreSQL with [`backend/prisma/schema.prisma`](./backend/prisma/schema.prisma) and **4** versioned migrations under `backend/prisma/migrations/` (`init`, `add_user_app_preferences`, `add_phase15_security_privacy`, `add_predictai_ecosystem`).
- **Safety Policy:** Never run `prisma migrate reset`, `DROP TABLE`, or `TRUNCATE` against populated databases. Integration tests enforce `TEST_DATABASE_URL` pointing to `caresphere_test_db` and refuse to run against `caresphere_dev_db`. The `70,000`-record synthetic dataset import pipeline in `backend/scripts/synthetic-import/` remains locked (`PREPARATION_PHASE_LOCK=true`) unless separately authorized.

---

## 11. API Documentation

All API routes are mounted under `/api`:

### Health, Auth & Account (`/api/auth`, `/api/users`)
| Method | Endpoint | Access | Description |
|---|---|---|---|
| `GET` | `/api/health`, `/api/ready` | Public | Server/DB status plus live Redis & Email OTP SMTP readiness probe (`503` if unhealthy) |
| `POST` | `/api/auth/login` | Public (rate-limited) | Step 1: Validates mobile/email + password -> issues single-use Redis Email OTP challenge + sends 6-digit OTP email (issues **no JWT**) |
| `POST` | `/api/auth/verify-otp` | Public (rate-limited) | Step 2: Atomically consumes Redis Email OTP (`LUA_VERIFY_AND_CONSUME`), validates account email parity, and returns JWT + authoritative role |
| `POST` | `/api/auth/resend-otp` | Public (rate-limited) | Rotates Email OTP challenge respecting 60s cooldown & max 3 resends / 15m (`LUA_CHECK_RESEND_AND_ROTATE`) |
| `POST` | `/api/auth/otp/request`, `/api/auth/otp/verify` | Public (rate-limited) | Existing Mobile OTP sign-in (`EXISTING_LOGIN`) and new-user registration token issuance (`NEW_REGISTRATION`) |
| `POST` | `/api/auth/otp/complete-registration`, `/api/auth/register` | Public (rate-limited) | Creates citizen account (`role` always enforced server-side to `PATIENT`) with required email, `password`, & `confirmPassword` match |
| `POST` | `/api/auth/admin/register-role-account` | `ADMINISTRATOR` only | Provisions any of the 9 roles with individual password/confirmation, email validation & zero pre-OTP JWT |
| `POST` | `/api/auth/password/reset` | Public (rate-limited) | Resets password via mobile OTP and increments `tokenVersion` |
| `GET` | `/api/auth/me`, `POST /api/auth/logout` | Authenticated | Authoritative role/profile verification and immediate JWT revocation via `tokenVersion` |
| `GET/PATCH` | `/api/users/me`, `PATCH /api/users/me/password`, `POST /api/users/me/privacy-ack` | Authenticated | Profile settings, preferences, password update, privacy acknowledgement |

### Healthcare Services, Vault & PredictAI
| Domain | Endpoints | Description |
|---|---|---|
| **Hospitals, Beds, Doctors** | `GET /api/cities`, `GET /api/hospitals`, `GET /api/beds`, `PATCH /api/beds/update`, `GET /api/doctors`, `POST /api/appointments`, `GET /api/appointments/my` | City healthcare directories, staff bed updates, `PATIENT` bookings |
| **Blood, Medicines, Ambulances** | `GET/PATCH /api/blood-inventory*`, `GET/PATCH /api/medicines*`, `GET /api/ambulances`, `POST /api/ambulance-requests`, `GET /api/ambulance-requests/:id/tracking` | Stock updates & token-scoped ambulance dispatch tracking |
| **Health Vault & Break-Glass** | `GET /api/medical-records/me`, `/documents*`, `/access-pass/*`, `/access-grants*`, `/access-history`, `/emergency-access*`, `/api/prescriptions*` | AES-256-GCM encrypted records, 6-digit passes, 30m break-glass grants |
| **Chatbot, Privacy & Integrations** | `POST /api/chat`, `GET /api/privacy/policy`, `ALL /api/privacy/police-access` (`403`), `/api/integrations/*` | Grounded assistant & external adapter readiness probes |
| **PredictAI & Disease Predictor** | `GET /api/predictai/health`, `/datasets`, `/environmental/outlook`, `GET /api/predictai/me/summary`, `PUT /api/predictai/me/consent`, `PUT /api/predictai/me/clinical-context`, `GET/POST /api/predictai/me/dependents`, `POST /api/predictai/me/growth`, `POST /api/predictai/me/symptom-check`, `POST /api/predictai/me/disease-assessment`, `GET /api/predictai/doctor/*`, `GET /api/predictai/hospital/predictor`, `GET /api/predictai/admin/modules/*` | Consent-gated Disease Predictor assessment, paediatric/clinical guidance, doctor decision support, hospital & 6 admin prediction centre endpoints |

---

## 12. Email OTP Authentication, Security & Roles

### Password + Email OTP Workflow
1. User enters registered **Mobile Number or Email** and **Password** in the **Password Sign In** tab.
2. Backend validates password (`bcryptjs`), resolves the user's registered email address internally (ignoring any client-supplied email destination), stores an `HMAC-SHA256`-hashed 6-digit OTP in Redis (`5`-minute TTL), and delivers the code via Brevo SMTP. **No JWT is returned.**
3. Frontend transitions to **Verify your email address**, displaying the masked email, live `05:00` expiry timer, `Resend OTP` cooldown timer, incorrect-attempt feedback, and `Back to Sign In / Change Account`.
4. Submitting the 6-digit OTP calls `POST /api/auth/verify-otp`. Redis executes `LUA_VERIFY_AND_CONSUME` atomically (`GET` → verify hash → `DEL`), preventing concurrent race conditions and replay attacks.
5. Only after atomic OTP consumption does the backend sign and return the `1h` JWT carrying authoritative database `role` and `tokenVersion`.

### OTP Security Features & Nine Roles
- **OTP Hardening:** `crypto.randomInt(100000, 1000000)` generation; `HMAC-SHA256` storage (plaintext OTP never persisted in Redis or returned/logged in production); `5`-minute expiry; max `5` verification attempts before challenge deletion (`429 EMAIL_OTP_ATTEMPTS_EXCEEDED`); `60s` resend cooldown (`429 EMAIL_OTP_COOLDOWN`); max `3` resends per `15`-minute window (`429 EMAIL_OTP_RESEND_LIMIT`) with old challenge invalidation; fail-closed `503 REDIS_UNAVAILABLE` / `EMAIL_DELIVERY_FAILED` without falling back to unverified logins.
- **9 Database Roles & Password Policy (`enum UserRole`):** `PATIENT`, `DOCTOR`, `NURSE`, `HOSPITAL_STAFF`, `BLOOD_BANK_STAFF`, `AMBULANCE_STAFF`, `SUPPLIER`, `GOVERNMENT`, `ADMINISTRATOR`. Missing/invalid/tampered role claims fail closed with an explicit authorization error rather than defaulting to `PATIENT`. All 9 onboarding role flows require `Password` (`8–128` characters with at least one letter and one number/symbol) and `Confirm Password`, server-side `bcryptjs` hashing, rejected client `passwordHash` fields, and Email OTP Sign-In verification (`requires-signin`) after account creation (`49` legacy mobile-only seed/dev records without email remain documented until migrated).

---

## 13. CareSphere PredictAI & Disease Predictor

- **Disease Predictor (Patient Role — Active Enhancement):** Combines patient age/population cohort (`Infants & Babies 0–24m`, `Children 2–17y`, `Adults 18–59y`, `Elderly 60+y`), optional clinical gender context, 12 selectable symptoms, duration & severity (`mild`/`moderate`/`severe`), medical history (with Health Vault consent respected), environmental exposure risk factors, Indian seasonal rules, and ingested city surveillance/weather data (`POST /api/predictai/me/disease-assessment`). Presented via 4 dynamic KPI overview cards, a **7-step Guided Disease Assessment**, expandable preventive health accordions, and interactive multi-view analytics charts (`Disease Trend & Forecast` anchored strictly into future dates with 80% CI bands, `Disease Comparison`, `Seasonal / Annual Heatmap` preserving annual-cadence transparency without fabricating monthly points, `Regional Comparison`, and `Weather & Climate Analysis` plotting NASA POWER monthly rainfall & mean temperature curves alongside Open-Meteo 14-day outlook).
- **Clinical Safety & Oncology Distinction:** WHO IMCI escalation runs before risk ranking (e.g., infant `< 3 months` with temperature `>= 38.0 °C` or `< 35.5 °C` triggers `EMERGENCY_IMMEDIATE`), and documented past cancer history is never conflated with active chemotherapy/immunosuppression unless explicitly documented.
- **Statistical Honesty:** CareSphere omits personal disease percentage probabilities (`estimatedProbability: null`, `probabilitySupported: false`) because no validated individual patient-outcome training dataset exists in the repository; only population-level time-series models compute holdout error metrics (`MAE`, `RMSE`, `WAPE`, `sMAPE`, zero-guarded `MAPE`) against `Seasonal-Naive` baselines when sufficient chronological history exists.
- **Role-Wise PredictAI Views:** Patients see **Disease Predictor**; Doctors see consent/Access-Pass/Break-Glass-isolated clinical **Predictor**; Hospital Members see facility capacity & disease-linked **Predictor**; System Administrators see the 6-module **Predictor** workspace (`Disease`, `Bed`, `Blood`, `Medicine`, `Hospital`, `Staff`, plus `Data Quality & Model Monitoring` and `Dataset Ingestion`).

---

## 14. Privacy and Security

- `AES-256-GCM` encrypted document storage on disk outside web directories; PDF/PNG/JPEG magic-byte validation (`<= 5 MB`).
- Fail-fast server boot validation for `JWT_SECRET` and production `DOCUMENT_ENCRYPTION_KEY`.
- Strict `sessionStorage`-only JWT persistence (Vault records cached strictly in JS memory, never in `localStorage`/`sessionStorage`).
- Helmet security headers with dynamically computed SHA-256 inline `<script>` CSP hashes when `SERVE_FRONTEND=true`, strict CORS origin enforcement (`403` prior to header reflection), rate limiters across auth/OTP/Pass/Break-Glass/PredictAI/chat, query-redacted HTTP logs, and `403 POLICE_ACCESS_DISABLED`.

---

## 15. Testing

```bash
# Run full frontend + backend automated suite (from repository root)
npm run test:all

# Frontend unit/DOM suites only
npm test

# Backend integration suites only (requires PostgreSQL + TEST_DATABASE_URL -> caresphere_test_db)
npm run test:backend
```

- Database-writing backend tests enforce `TEST_DATABASE_URL` → `caresphere_test_db` via [`backend/tests/helpers/testDbConfig.js`](./backend/tests/helpers/testDbConfig.js) and refuse connections to `caresphere_dev_db`.
- Automated Email OTP tests run against Redis/in-memory stores and Nodemailer mock harnesses without sending real emails or mutating live Redis keys.

---

## 16. Data Sources and Integration Status

| Feature / Domain | Current Source | Live External Feed? | Offline / Unavailable Behavior |
|---|---|---|---|
| **Email OTP Auth** | Redis / Memurai + Brevo SMTP | **Redis Local + Brevo Relay** | Fails closed with `503` (never skips 2FA or issues JWT) |
| **Services (Hospitals, Beds, Doctors, Blood, Medicines, Ambulances)** | Local PostgreSQL registries | **No** (no external HMS/e-RaktKosh/108 CAD link) | Transparent baseline preview / offline notice; 108/112 dialing advised |
| **Health Vault** | PostgreSQL + `AES-256-GCM` disk files | Local storage only | Requires online authentication (`401`/`403` otherwise) |
| **PredictAI Disease Surveillance & Weather** | IDSP/NCVBDC Karnataka Dengue/Chikungunya annual CSV + NASA POWER + Open-Meteo snapshot | Optional Admin Open-Meteo refresh; **IHIP live portal blocked** | Clearly labeled by source date, cadence, and limitations |

---

## 17. Current Limitations and Future Work

- **Disease Predictor Probability Calibration:** Personal disease % probabilities are intentionally omitted until ethics-approved, de-identified individual clinical datasets become available for model training and external validation.
- **Surveillance Cadence:** Default Karnataka surveillance seed provides annual district Dengue/Chikungunya counts (`2021–2025`), so sub-annual monsoon peak forecasting requires weekly/monthly IDSP extracts.
- **External Provider Approvals Pending:** Live HMS bed sync, 108 CAD GPS/webhooks, UIDAI Aadhaar / ABDM production KYC, e-RaktKosh blood federation, DLT SMS gateway, managed KMS secret/object storage, and statutory police SOPs remain inactive.
- **Synthetic Import & Dependencies:** The 70k-record synthetic import stays locked (`PREPARATION_PHASE_LOCK=true`), and `backend/` `npm audit` retains `4 high` transitive advisories inside the `prisma` CLI toolchain until a coordinated major Prisma upgrade is scheduled.

---

## 18. Deployment and Production Readiness

Operational checklists and rollback runbooks live in [`docs/PRODUCTION_READINESS_AND_INTEGRATIONS.md`](./docs/PRODUCTION_READINESS_AND_INTEGRATIONS.md). Production deployments require `NODE_ENV=production`, TLS PostgreSQL, TLS Redis (`rediss://`) with `REDIS_FAIL_POLICY=fail_closed`, verified Brevo/SMTP DKIM+SPF credentials, strict `CLIENT_URL` origins, `TRUST_PROXY=1`, `ENFORCE_HTTPS=true`, secret-manager-backed `JWT_SECRET`/`EMAIL_OTP_SECRET`/`DOCUMENT_ENCRYPTION_KEY`, and verified `pg_dump` backups.

---

## 19. Accessibility, Contributing & License

- **Accessibility & Multilingual UI:** Supports **Light**, **Dark**, and **System Default** themes, font scaling, High Contrast mode, Reduced Motion, layout density, `en`/`kn`/`hi` localization, and responsive desktop/mobile navigation.
- **Verification Checklist Before Merging:**
  ```bash
  npm run test:all
  cd backend && npm run prisma:validate && npx prisma migrate status
  git diff --check
  ```
- **License:** ISC ([`package.json`](./package.json), [`backend/package.json`](./backend/package.json)). Built by the CareSphere Team.
