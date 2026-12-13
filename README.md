# CareSphere

**AI-Powered Integrated Government Healthcare Ecosystem**

CareSphere is a unified civic healthcare resource availability, appointment coordination, emergency response assistance, and private-by-default patient health record platform. Designed initially around **Bengaluru** (`bengaluru`) as its active healthcare node, CareSphere uses a normalized city-keyed architecture to support regional expansion across additional municipalities (`mysuru`, `mumbai`, `delhi`, `chennai`, `hyderabad`, and future cities).

> **Important Transparency Notice:** CareSphere persists application data locally in PostgreSQL and serves a local development REST API. External partner integrations (live hospital HMS bed telemetry, 108/112 CAD dispatch & live ambulance GPS, ABDM/Aadhaar identity verification, e-RaktKosh blood bank federation, and external SMS/email/push delivery) are **not active** in this release and are explicitly flagged inactive on `/api/health`.

---

## Table of Contents

1. [Project Title and Overview](#1-project-title-and-overview)
2. [Project Objectives](#2-project-objectives)
3. [Features](#3-features)
4. [Technology Stack](#4-technology-stack)
5. [System Architecture](#5-system-architecture)
6. [Project Structure](#6-project-structure)
7. [Prerequisites](#7-prerequisites)
8. [Installation and Local Setup](#8-installation-and-local-setup)
9. [Environment Variables](#9-environment-variables)
10. [Database and Prisma](#10-database-and-prisma)
11. [API Documentation](#11-api-documentation)
12. [Authentication and Roles](#12-authentication-and-roles)
13. [Privacy and Security](#13-privacy-and-security)
14. [Testing](#14-testing)
15. [Data Sources and Integration Status](#15-data-sources-and-integration-status)
16. [Current Limitations and Future Work](#16-current-limitations-and-future-work)
17. [Deployment and Production Readiness](#17-deployment-and-production-readiness)
18. [Accessibility and User Experience](#18-accessibility-and-user-experience)
19. [Contributing and Development Workflow](#19-contributing-and-development-workflow)
20. [License and Acknowledgements](#20-license-and-acknowledgements)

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
| **Final Integration & QA Hardening** | Authenticated patient-only `POST /api/appointments` & `GET /api/appointments/my` with duplicate/past-date guards, exact blood/medicine inventory row ID updates, zero-`sessionStorage` medical record caching (`memoryMedicalRecordsCache`), honest dispatch/telemetry notices, `X-Powered-By` disabled, query-redacted logs, mobile Nav Settings shortcut, dark onboarding polish, operational runbook & complete README |

---

## 2. Project Objectives

- **Centralized Resource Visibility:** Bring hospital directories, categorized bed availability, clinician schedules, blood stocks, essential medicines, and emergency ambulance units into one searchable interface.
- **Citizen, Patient & Staff Utility:** Allow citizens to discover nearby services rapidly while enabling authorized facility staff to update inventory counts and patients to manage their own appointments and encrypted health records.
- **Privacy, Least Privilege & Data Transparency:** Restrict sensitive health vault data strictly to owning patients (or explicit time-limited clinician grants), avoid storing private medical records in browser web storage, and surface honest indicators distinguishing live PostgreSQL API responses from sample baseline data and inactive external feeds.
- **Accessible Civic UX:** Support low-digital-literacy navigation via high-clarity controls, interactive onboarding/help guidance (`CareGuide`), multi-language localization, Light/Dark/System themes, font scaling, high-contrast mode, and reduced-motion preferences.

---

## 3. Features

### Implemented Application Features
- **Hospital Availability:** Searchable city directory of public/community hospitals, locations, contact links, and facilities.
- **Bed and ICU Availability:** Categorized occupancy and available counts (`GENERAL`, `ICU`, `EMERGENCY`, `PEDIATRIC`, `MATERNITY`, `ISOLATION`) backed by PostgreSQL API queries and staff-authenticated updates (note: telemetry reflects PostgreSQL registry data, not live external hospital HMS feeds).
- **Doctor Availability:** Clinician directory with specialty filtering (`Cardiology`, `General Medicine`, `Pediatrics`, etc.), hospital linkage, working hours, and consultation status.
- **Appointment Booking & History:** Authenticated `PATIENT` workflow (`POST /api/appointments`, `GET /api/appointments/my`) supporting future/today date validation, alternate hospital checks, active duplicate-slot prevention (`409`), and a "My Booked Appointments" summary view.
- **Blood Availability:** Blood bank stock listings across all 8 ABO/Rh groups (`A+` through `O-`) with donor compatibility hints and staff-authenticated unit updates (`0–500` units) keyed by exact inventory record ID.
- **Medicine Availability:** Pharmacy stock search by medicine name, availability status, distance, and provider type (government/hospital pharmacies and authorized suppliers), with staff-authenticated inventory updates.
- **Ambulance Services & Dispatch Workflow:** Response fleet directory (`ALS`/`BLS`/transport), dispatch request creation (`POST /api/ambulance-requests`), privacy-scoped tracking (`X-Tracking-Token`, owner, or `AMBULANCE_STAFF`), direct `tel:108` / `tel:112` call links, and an honest local Emergency SOS readiness preview.
- **Private Medical Records / Health Vault:** Patient-owned diagnoses, prescriptions, lab report metrics, encrypted `PDF`/`PNG`/`JPEG` document upload/download/deletion (`AES-256-GCM` on disk), 6-digit time-limited clinician access passes, consent grant revocation, access audit history, and logged break-glass emergency clinical summary access for `DOCTOR`/`AMBULANCE_STAFF`.
- **User Profile & Application Settings:** Profile editing, password updates (which revoke active JWTs via `tokenVersion`), privacy policy acknowledgement tracking, and persisted UI/accessibility & delivery preferences.
- **CareSphere AI Chatbot:** Persistent floating launcher (`Ask CareSphere`), desktop/mobile chat panel, healthcare quick actions (`hospitals`, `beds`, `doctors`, `medicines`, `blood`, `ambulances`), grounded backend summary endpoint (`POST /api/chat`), honest offline fallback messages, and coordinated Help Center (`CareGuide`) drawer state.
- **Authentication & RBAC:** Bcrypt password hashing, short-lived signed JWTs (`1h` default), server-side session revocation on logout/password change, endpoint rate limiting, and least-privilege role middleware.
- **Privacy & Security Controls:** Strict CORS allowlist verification, Helmet security headers & CSP, `X-Powered-By` disabled, query-redacted access logs, disabled police data access endpoint (`403 POLICE_ACCESS_DISABLED`), and strictly in-memory client caching for fetched medical vault records.
- **Accessibility, Themes & Localization:** Light / Dark / System Default theme (`prefers-color-scheme`), Small / Default / Large font sizes, High Contrast mode, Reduced Motion toggle, Comfortable / Compact layout density, responsive mobile navigation bar, and English / Kannada / Hindi UI translations (`en`, `kn`, `hi`).

### Externally Dependent / Not Live in This Release
- Real-time hospital HMS bed sensors, automated 108/112 CAD dispatch & live AVL ambulance GPS, real Aadhaar/ABDM KYC verification, live e-RaktKosh synchronization, external SMS/push/email delivery, statutory police access workflows, and cloud KMS object storage remain **inactive / not integrated** (detailed in [Section 15](#15-data-sources-and-integration-status) and [Section 16](#16-current-limitations-and-future-work)).

---

## 4. Technology Stack

| Layer | Technologies Verified in Repository |
|---|---|
| **Frontend** | HTML5, CSS3 (CSS custom properties/design tokens), Vanilla ES6+ JavaScript SPA ([`index.html`](./index.html), [`onboarding.html`](./onboarding.html), [`logo-animation.html`](./logo-animation.html), [`features/`](./features/index.html)) |
| **Backend Runtime & Framework** | Node.js (tested on `v24.21.0`), Express (`^4.21.2`) |
| **Database & ORM** | PostgreSQL, Prisma (`@prisma/client` `^6.4.1`, `prisma` CLI `^6.4.1`) |
| **Authentication & Security** | `jsonwebtoken` (`^9.0.2`), `bcryptjs` (`^3.0.2`), `helmet` (`^8.0.0`), `cors` (`^2.8.5`), `morgan` (`^1.10.0`), Node `node:crypto` (`aes-256-gcm` document envelope encryption), custom fixed-window rate limiter middleware |
| **Configuration & Tooling** | `dotenv` (`^16.4.7`), npm (`11.19.0`), Postman Collection ([`backend/CareSphere_API.postman_collection.json`](./backend/CareSphere_API.postman_collection.json)) |
| **Testing** | Node.js built-in test runner (`node --test`) for frontend and backend integration suites |

---

## 5. System Architecture

CareSphere follows a clean client-server architecture where the browser SPA communicates with a stateless Express REST API over JSON (and `multipart/form-data` for encrypted Health Vault documents), backed by PostgreSQL through Prisma ORM:

```mermaid
flowchart LR
    U["Citizen / Patient / Staff Browser"] --> FE["Frontend SPA (index.html + assets/)"]
    FE -->|"HTTPS / JSON + Bearer JWT"| API["Express REST API (backend/src/app.js)"]
    API --> MW["Middleware (Helmet, CORS, Rate Limiters, Auth, RBAC, Audit)"]
    MW --> CTRL["Domain Controllers & Repositories"]
    CTRL --> PRISMA["Prisma ORM"]
    PRISMA --> PG[("PostgreSQL Database")]
    CTRL --> ENC["AES-256-GCM Storage (backend/storage/)"]
```

### Healthcare Node Expansion Model
Every primary civic domain entity (`Hospital`, `Doctor`, `BloodBank`, `MedicineInventory`, `AmbulanceProvider`, `User`) references `City.id` (e.g., `"bengaluru"`). Cities marked `"active"` expose live registry queries and bookings, while cities marked `"upcoming"` render transparent onboarding notices in the UI until local node data is provisioned via database migrations/seeding.

---

## 6. Project Structure

```text
CareSphere/
├── index.html                                  # Main CareSphere SPA application
├── logo-animation.html                         # Animated circular healthcare network visualizer
├── onboarding.html                             # Standalone multi-step onboarding wizard
├── package.json                                # Root test & backend runner scripts
├── README.md                                   # Project documentation (this file)
├── assets/
│   ├── caresphere-3d.js                        # Inline SVG icon/illustration helper
│   ├── caresphere-api.js                       # Browser REST API client & sessionStorage token manager
│   ├── caresphere-api.test.js                  # Frontend API client unit tests
│   ├── caresphere-chatbot.css                  # Floating chatbot & launcher styles
│   ├── caresphere-chatbot.js                   # Floating AI assistant & Help Center coordination
│   ├── caresphere-chatbot.test.js              # Chatbot & UI privacy regression tests
│   ├── caresphere-guide.css                    # CareGuide onboarding & Help Center styles
│   ├── caresphere-guide.js                     # Interactive walkthrough & Help Center logic
│   ├── caresphere-preferences.js               # Theme, typography, accessibility & density engine
│   ├── caresphere-preferences.test.js          # Preferences engine unit tests
│   ├── caresphere-theme.css                    # Light, Dark & High-Contrast CSS variables/overrides
│   ├── localization.js                         # English, Kannada & Hindi translation tables
│   ├── predictai-core.js                       # Client CSV health observation parser helpers
│   ├── predictai-core.test.js                  # CSV parser validation tests
│   └── *.svg / logo-animation.* / predictai.*  # Brand icons, animations, and trend styles
├── docs/
│   └── PRODUCTION_READINESS_AND_INTEGRATIONS.md # Operations, key rotation, backup & integration checklist
├── features/                                   # Standalone civic service informational showcase pages
└── backend/
    ├── package.json                            # Backend dependencies & Prisma/test npm scripts
    ├── CareSphere_API.postman_collection.json  # Ready-to-import Postman API test collection
    ├── README.md                               # Backend-specific setup & API reference
    ├── prisma/
    │   ├── schema.prisma                       # Normalized PostgreSQL relational schema & enums
    │   ├── seed.js                             # Idempotent non-destructive Bengaluru seed script
    │   └── migrations/                         # Versioned Prisma SQL migrations
    ├── src/
    │   ├── app.js                              # Express setup, Helmet CSP, CORS, HTTPS, rawBody & log redaction
    │   ├── server.js                           # Fail-fast env/integration validation, DB connect & graceful shutdown
    │   ├── config/                             # database.js, jwt.js, encryption.js, redisClient.js
    │   ├── controllers/                        # Request validation & domain handlers (including integrations)
    │   ├── integrations/                       # HMS, CAD 108, ABDM, Aadhaar, Notifications & status registry
    │   ├── middleware/                         # auth.js, audit.js, errorHandler.js, multipartUpload.js, rateLimiter.js
    │   ├── repositories/                       # Prisma queries & domain store helpers
    │   ├── routes/                             # Express route definitions mounted under /api
    │   ├── services/                           # documentStorage.js (AES-256-GCM) & store.js fallback data
    │   └── utils/                              # Standard HTTP response & AppError helpers
    └── tests/
        ├── api.test.js                         # Automated Express + PostgreSQL HTTP integration tests
        └── integrations.test.js                # External adapters, Redis RESP2, webhook & RBAC test suite
```

---

## 7. Prerequisites

- **Node.js:** `v18.0.0` or higher (verified in this workspace on `v24.21.0`)
- **npm:** Included with Node.js (verified on `11.19.0`)
- **PostgreSQL:** `v14.0` or higher running locally or remotely
- **Modern Web Browser:** Chrome, Edge, Firefox, or Safari for the frontend UI

---

## 8. Installation and Local Setup

The root `package.json` contains scripts only (zero third-party root packages); application dependencies live in `backend/package.json`.

### 1. Clone the Repository
```bash
git clone https://github.com/Manoj24-mj/caresphere.git
cd caresphere
```

### 2. Install Backend Dependencies
```bash
cd backend
npm install
```

### 3. Configure Environment Variables
Create `backend/.env` (never commit `.env` to Git):
```env
DATABASE_URL="postgresql://<db_user>:<db_password>@localhost:5432/<db_name>?schema=public"
JWT_SECRET="<generate-a-random-32+-character-secret>"
DOCUMENT_ENCRYPTION_KEY="<generate-64-hex-characters-for-aes-256-gcm>"
PORT=5000
NODE_ENV=development
```
(See [Section 9](#9-environment-variables) for secure key generation commands.)

### 4. Set Up PostgreSQL & Run Prisma Migrations
Create an empty PostgreSQL database matching `DATABASE_URL`, then run:
```bash
# Inside backend/
npm run prisma:validate
npm run prisma:generate
npx prisma migrate deploy
npm run seed
```
*(In local development when authoring new migrations, use `npm run prisma:migrate` instead of `prisma migrate deploy`.)*

### 5. Start the Backend API Server
From the project root or `backend/`:
```bash
# From project root:
npm run start:backend

# Or from backend/:
npm start
```
Verify the backend health endpoint:
```bash
curl http://localhost:5000/api/health
```

### 6. Start / Open the Frontend
Serve the repository root with any local static HTTP server on an origin allowed by CORS (e.g. `http://127.0.0.1:5500` or `http://localhost:3000`):
```bash
# Example using Python (from repository root):
python -m http.server 5500
```
Then open `http://127.0.0.1:5500/index.html` (or open [`index.html`](./index.html) directly for offline/baseline inspection, noting browser `fetch()` requests to `http://localhost:5000/api` should be served over HTTP so `Origin` and CSP work cleanly).

---

## 9. Environment Variables

Variables verified in `backend/src/server.js`, `backend/src/app.js`, `backend/src/config/jwt.js`, `backend/src/config/encryption.js`, `backend/src/services/documentStorage.js`, `backend/src/middleware/rateLimiter.js`, and `backend/prisma/schema.prisma`:

| Variable | Purpose | Required | Example Placeholder |
|---|---|---|---|
| `DATABASE_URL` | PostgreSQL connection URL used by Prisma ORM | **Required** | `postgresql://postgres:<password>@localhost:5432/caresphere_dev_db?schema=public` |
| `JWT_SECRET` | Signing key for JWTs (`>= 32` chars; insecure placeholders rejected) | **Required** | `<64-char-random-hex-string>` |
| `JWT_EXPIRES_IN` | Token lifetime duration passed to `jsonwebtoken` | Optional (default `1h`) | `1h` |
| `DOCUMENT_ENCRYPTION_KEY` | 32-byte master key (`64` hex chars or `44`-char base64) for AES-256-GCM Vault files | **Required in `production`** | `<64-hex-characters>` |
| `DOCUMENT_ENCRYPTION_KEY_ID` | Key identifier recorded in metadata alongside encrypted documents | Optional (default `env-kek-v1`) | `env-kek-v1` |
| `DOCUMENT_STORAGE_DIR` | Filesystem directory for encrypted uploaded medical documents | Optional (default `backend/storage/private-documents`) | `/var/caresphere/private-documents` |
| `MAX_DOCUMENT_BYTES` | Maximum accepted medical file upload size in bytes | Optional (default `5242880`) | `5242880` |
| `PORT` | HTTP listening port for Express server | Optional (default `5000`) | `5000` |
| `NODE_ENV` | Runtime mode (`development`, `test`, `production`) | Optional | `development` |
| `CLIENT_URL` | Comma-separated allowed CORS origins (`http://localhost:5500`, `3000`, `5000` auto-added in non-production) | Required in `production` | `https://caresphere.example.gov.in` |
| `TRUST_PROXY` | Set `"1"` when behind nginx/ALB/reverse proxy (auto-enabled in `production`) | Optional | `1` |
| `ENFORCE_HTTPS` | Set `"true"` in `production` to reject plain-HTTP `/api/*` (`403`) & redirect HTTP | Optional | `true` |
| `SERVE_FRONTEND` | Set `"true"` if Express should also serve root SPA static files securely | Optional (default `false`) | `false` |
| `REDIS_URL` | Optional shared Redis connection URL (`rediss://` TLS enforced in production) | Optional (`fail_closed` in prod) | `rediss://:password@redis.internal:6379/0` |
| `REDIS_FAIL_POLICY` | Behavior on Redis outage (`fail_closed` -> `503` vs `degraded_memory`) | Optional (default `fail_closed`) | `fail_closed` |
| `HMS_PROVIDER_TYPE` / `HMS_API_BASE_URL` | External Hospital/HMS adapter config (`REST_HMS` / `FHIR_R4`) | Optional (`BLOCKED_EXTERNAL_ACCESS` until set) | `REST_HMS` |
| `AMBULANCE_CAD_ENABLED` / `AMBULANCE_CAD_API_URL` | External 108 CAD dispatch endpoint & HMAC webhook secret | Optional (default `false`) | `false` |
| `ABDM_ENV` / `ABDM_GATEWAY_URL` | Official ABDM HIP/HIU gateway sandbox/production config | Optional (`blocked` until onboarded) | `blocked` |
| `AADHAAR_VERIFICATION_ENABLED` | Strictly opt-in UIDAI KUA/AUA flag (disabled by default) | Optional (default `false`) | `false` |
| `SMS_GATEWAY_URL` / `DLT_ENTITY_ID` | DLT-compliant SMS, email, and push delivery configuration | Optional (`BLOCKED_EXTERNAL_ACCESS` until set) | `<configured-at-launch>` |

### Generating Cryptographically Random Secrets
```bash
# Generate a 64-character hex string suitable for JWT_SECRET or DOCUMENT_ENCRYPTION_KEY
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
Never commit `.env`, `.env.*`, key files, or `backend/storage/` to Git (all are excluded via [`.gitignore`](./.gitignore)).

---

## 10. Database and Prisma

CareSphere uses PostgreSQL with schema definitions in [`backend/prisma/schema.prisma`](./backend/prisma/schema.prisma) and 3 versioned migrations under `backend/prisma/migrations/`.

Key relational domains:
- **Cities & Users:** `City`, `User` (with `tokenVersion`, `privacyPolicyVersion`), `UserProfile` (with `appPreferences` JSON).
- **Hospitals & Staffing:** `Hospital`, `HospitalFacility`, `HospitalStaff`, `BedCategory`, `BedAvailability`, `BedAvailabilityHistory`.
- **Clinicians & Scheduling:** `Specialization`, `Doctor`, `DoctorSchedule`, `AppointmentRequest`.
- **Blood & Medicines:** `BloodBank`, `BloodInventory`, `BloodInventoryHistory`, `Medicine`, `MedicineInventory`, `MedicineInventoryHistory`.
- **Emergency Response:** `AmbulanceProvider`, `Ambulance`, `AmbulanceRequest`.
- **Health Vault & Compliance:** `PatientMedicalProfile`, `MedicalRecord`, `Prescription`, `MedicalDocument`, `MedicalRecordAccess`, `EmergencyAccessGrant`, `AuditLog`.

Verified non-destructive database commands (run inside `backend/`):
```bash
# Inspect migration status without altering data
npx prisma migrate status

# Apply pending migrations safely
npx prisma migrate deploy

# Validate schema syntax and regenerate Prisma Client
npm run prisma:validate
npm run prisma:generate
```
> **Database Safety:** Never run `prisma migrate reset`, `DROP TABLE`, `TRUNCATE`, or `--force-reset` against populated databases.

---

## 11. API Documentation

All API routes are mounted under `/api` (verified in [`backend/src/routes/index.js`](./backend/src/routes/index.js) and individual route files).

### Health & System
| Method | Endpoint | Auth / Role | Description |
|---|---|---|---|
| `GET` | `/` | Public | Service metadata and API welcome payload |
| `GET` | `/api/health` | Public | Server & PostgreSQL connectivity plus honest `integrations` flags |
| `GET` | `/api/ready` | Public | Strict readiness probe returning `200` when DB is up or `503` when DB is down |

### Authentication (`/api/auth`)
| Method | Endpoint | Auth / Role | Description |
|---|---|---|---|
| `POST` | `/api/auth/register` | Public (rate-limited) | Register user (`role` is always forced server-side to `PATIENT`) |
| `POST` | `/api/auth/login` | Public (rate-limited) | Authenticate via mobile/email + password and return JWT (`1h`) |
| `GET` | `/api/auth/me` | Authenticated | Return current authenticated user profile |
| `POST` | `/api/auth/logout` | Authenticated | Increment server-side `tokenVersion` to revoke active JWTs |

### User Profile & Account Settings (`/api/users`)
| Method | Endpoint | Auth / Role | Description |
|---|---|---|---|
| `GET` | `/api/users/me` | Authenticated | Fetch authenticated user account, profile, and `appPreferences` |
| `PATCH` | `/api/users/me` | Authenticated | Update personal profile details, language, and UI preferences |
| `PATCH` | `/api/users/me/password` | Authenticated (rate-limited) | Change password and revoke prior active sessions |
| `POST` | `/api/users/me/privacy-ack` | Authenticated | Record patient receipt acknowledgement of current privacy notice |
| `GET` / `PUT` | `/api/users/profile` | Authenticated | Compatibility aliases for profile retrieval/update |

### Cities, Hospitals, Beds & Doctors
| Method | Endpoint | Auth / Role | Description |
|---|---|---|---|
| `GET` | `/api/cities` | Public | List registered healthcare cities (`bengaluru` active, others upcoming) |
| `GET` | `/api/cities/:cityId` | Public | Fetch single city metadata |
| `GET` | `/api/hospitals` | Public | Filter hospitals by `city` and search query |
| `GET` | `/api/hospitals/:id` | Public | Fetch detailed hospital profile and beds |
| `GET` | `/api/beds` / `/api/beds/availability` | Public | Categorized bed counts & occupancy by city/hospital |
| `PATCH` | `/api/beds/update` | Authenticated Staff (`HOSPITAL_STAFF`, `ADMINISTRATOR`, etc.) | Update General, ICU, Emergency, Pediatric, Maternity, or Isolation bed counts |
| `GET` | `/api/doctors` | Public | Filter doctors by `city`, `specialty`, and query |
| `GET` | `/api/doctors/:id` | Public | Fetch doctor details |

### Appointments (`/api/appointments`)
| Method | Endpoint | Auth / Role | Description |
|---|---|---|---|
| `POST` | `/api/appointments` | `PATIENT` only | Submit appointment booking (rejects past dates `400`, missing hospital `404`, and duplicate active slots `409`) |
| `GET` | `/api/appointments/my` | `PATIENT` only | List authenticated patient's appointment requests (supports `?page=&limit=`, emits pagination headers) |

### Blood Banks & Medicines
| Method | Endpoint | Auth / Role | Description |
|---|---|---|---|
| `GET` | `/api/blood-inventory` (`/api/blood-banks`, `.../inventory`) | Public | List blood group stock counts and facility details by city/group |
| `PATCH` | `/api/blood-inventory/update` (`.../inventory/update`, `/api/blood-banks/...`) | Authenticated Staff (`BLOOD_BANK_STAFF`, `HOSPITAL_STAFF`, `ADMINISTRATOR`, etc.) | Update blood stock units (`0–500`) using exact inventory `id` (or unambiguous `bloodBankId`) |
| `GET` | `/api/medicines` (`/api/medicines/inventory`, `/api/medicine-inventory`) | Public | Filter medicine stock by city, search query, availability, and provider type |
| `PATCH` | `/api/medicines/update` (`.../inventory/update`, `/api/medicine-inventory/...`) | Authenticated Staff (`SUPPLIER`, `HOSPITAL_STAFF`, `ADMINISTRATOR`, etc.) | Update pharmacy stock availability and quantity |

### Ambulances (`/api/ambulances`, `/api/ambulance-requests`)
| Method | Endpoint | Auth / Role | Description |
|---|---|---|---|
| `GET` | `/api/ambulances` | Public | List city ambulance fleet by status and type |
| `POST` | `/api/ambulance-requests` (`/api/ambulances/requests`, `/api/ambulances`) | Optional Auth | Submit dispatch request and receive dispatch ID + scoped tracking token |
| `GET` | `/api/ambulance-requests/:id/tracking` (`.../tracking` aliases) | Optional Auth / Scoped Token | Return minimal status publicly; reveal full pickup/patient details only to matching `X-Tracking-Token`, owning patient, or `AMBULANCE_STAFF` |

### Private Medical Records / Health Vault & Prescriptions
| Method | Endpoint | Auth / Role | Description |
|---|---|---|---|
| `GET` | `/api/medical-records/me` | `PATIENT` only | Fetch owning patient's medical profile, diagnoses, prescriptions, lab reports & documents (supports `?page=&limit=`, explicit `pagination` metadata) |
| `GET` | `/api/medical-records/documents` | `PATIENT` only | List patient's uploaded document metadata (supports `?page=&limit=`, emits pagination headers) |
| `POST` | `/api/medical-records/documents` | `PATIENT` only | Upload `PDF`/`PNG`/`JPEG` (<= 5 MB default) stored encrypted at rest with `AES-256-GCM` |
| `GET` | `/api/medical-records/documents/:id/download` | `PATIENT` or authorized `DOCTOR` | Stream decrypted file strictly to owning patient or verified temporary/break-glass `DOCTOR` |
| `DELETE` | `/api/medical-records/documents/:id` | `PATIENT` only | Permanently delete patient's document |
| `GET` | `/api/medical-records/access-grants` | `PATIENT` only | View active/recent clinician passes & break-glass emergency grants |
| `POST` | `/api/medical-records/access-grants/:grantId/revoke` | `PATIENT` only | Revoke an individual clinician access grant immediately |
| `GET` | `/api/medical-records/access-history` | `PATIENT` only | Inspect Vault audit log entries for patient's records |
| `POST` | `/api/medical-records/access-pass/generate` | `PATIENT` only (rate-limited) | Generate 15-minute 6-digit clinician sharing pass |
| `POST` | `/api/medical-records/access-pass/verify` | `DOCTOR` only (rate-limited) | Selective unique pass verification for scoped temporary clinical view (`?page=&limit=`) |
| `POST` | `/api/medical-records/access-pass/revoke` | `PATIENT` only | Revoke active clinician access passes |
| `POST` | `/api/medical-records/emergency-access` | `DOCTOR` or `AMBULANCE_STAFF` (rate-limited) | Create 30-minute Break-Glass emergency grant returning limited clinical profile (synthetic accounts blocked by default and unconditionally in production) |
| `GET` | `/api/medical-records/emergency-access/review` | `ADMINISTRATOR` only | Review Break-Glass metadata queue (zero patient PHI exposed) |
| `PATCH` | `/api/medical-records/emergency-access/:id/review` | `ADMINISTRATOR` only | Acknowledge or flag a Break-Glass access event |
| `GET` | `/api/prescriptions` / `/api/prescriptions/my` | Authenticated | Fetch authenticated patient's prescriptions (supports `?page=&limit=`) |

### Privacy, Governance, Integrations & AI Assistant
| Method | Endpoint | Auth / Role | Description |
|---|---|---|---|
| `GET` | `/api/privacy/policy` | Public | Retrieve CareSphere privacy policy & data rights notice (`2026-12-05-v1`) |
| `ALL` | `/api/privacy/police-access` (`/api/privacy/police-access/*`) | Disabled (`403`) | Intentionally disabled law-enforcement endpoint (`POLICE_ACCESS_DISABLED`) |
| `POST` | `/api/chat` | Public (rate-limited) | Query CareSphere assistant grounded in PostgreSQL service tables |
| `GET` | `/api/integrations/status` | `ADMINISTRATOR`, `GOVERNMENT` | Retrieve sanitized integration readiness snapshot (`?verify=true` runs health checks) |
| `POST` | `/api/integrations/verify` | `ADMINISTRATOR`, `GOVERNMENT` | Run live verification probes on configured external adapters & Redis |
| `POST` | `/api/integrations/hms/sync` | `ADMINISTRATOR`, `GOVERNMENT` | Sync verified HMS/FHIR bed records into PostgreSQL (`503` while unconfigured) |
| `POST` | `/api/integrations/webhooks/ambulance-cad` | Signed Webhook (HMAC + timestamp) | Receive verified state 108 CAD dispatch lifecycle callbacks |
| `POST` | `/api/integrations/webhooks/abdm` | Signed Webhook (HMAC + timestamp) | Receive verified ABDM gateway consent/notification callbacks |

---

## 12. Authentication and Roles

- **Public Registration Restriction:** `POST /api/auth/register` validates required fields, hashes passwords with `bcryptjs` (cost factor `10`), ignores any privileged role field sent by clients, and always creates `role: "PATIENT"`.
- **Database Roles (`enum UserRole`):** `PATIENT`, `DOCTOR`, `NURSE`, `HOSPITAL_STAFF`, `BLOOD_BANK_STAFF`, `AMBULANCE_STAFF`, `SUPPLIER`, `GOVERNMENT`, `ADMINISTRATOR`. (Inventory route RBAC also includes standard admin role checks via `authorizeRoles`.)
- **Least-Privilege Health Vault Isolation:** `ADMINISTRATOR`, `HOSPITAL_STAFF`, and `GOVERNMENT` accounts cannot view or download patient Health Vault records or uploaded documents (`403`). Even verified `DOCTOR` and `AMBULANCE_STAFF` roles receive access strictly via an active patient-issued 6-digit pass or a logged 30-minute Break-Glass emergency grant limited to urgent clinical fields.
- **Session Lifecycle:** JWTs expire after `1h` by default and include a per-user `tokenVersion` (`tv`). Calling `POST /api/auth/logout` or `PATCH /api/users/me/password` increments `tokenVersion` in PostgreSQL, invalidating prior tokens immediately.

---

## 13. Privacy and Security

- **At-Rest Document Encryption:** Newly uploaded medical documents validate MIME type and file magic bytes (`%PDF-`, PNG, JPEG) and are encrypted on disk with `AES-256-GCM` outside public web roots. Production startup refuses to boot if `DOCUMENT_ENCRYPTION_KEY` or `JWT_SECRET` is missing, weak, or uses a placeholder.
- **Browser Storage Restraint:** JWT session tokens reside in `sessionStorage` and are cleared upon sign-out, expiry, or password change. Medical Vault records and clinician access passes are kept strictly in JavaScript memory (`memoryMedicalRecordsCache`) — never persisted to `localStorage` or `sessionStorage`. Only non-sensitive UI/accessibility preferences (`caresphere-app-preferences`) and language (`caresphere-language`) use `localStorage`.
- **HTTP & Network Hardening:** `app.disable("x-powered-by")`, Helmet Content Security Policy & `X-Frame-Options: DENY`, strict CORS origin enforcement (`403` before reflecting headers), HSTS & optional `ENFORCE_HTTPS=true` redirect/rejection in production, rate limiters on auth, password reset, access-pass attempts, break-glass requests, and chat queries, plus query-string redaction in Morgan HTTP logs (`:safe-url`).
- **Ambulance & Law-Enforcement Safeguards:** Public ambulance tracking hides caller address/patient identifiers (`accessScope: "PUBLIC_MINIMUM"`). Police/law-enforcement medical data access routes return `403 POLICE_ACCESS_DISABLED` until verified statutory governance and approval workflows are established.
- **No Unverified Compliance Claims:** CareSphere does not claim DISHA, HIPAA, ISO 27001, or UIDAI/ABDM production certification in its current development build.

---

## 14. Testing

All test suites use Node's built-in test runner (`node --test`):

```bash
# Run both frontend unit/DOM tests and backend PostgreSQL integration tests (from repo root)
npm run test:all

# Run only frontend unit tests (from repo root)
npm test

# Run only backend integration tests (requires running PostgreSQL configured in backend/.env)
npm run test:backend
# Or from backend/:
npm test
```

### Verified Test Results (Current Branch)
- **Frontend Test Suites (`node --test assets/*.test.js`):** `76` tests across `3` suites — **76 passed, 0 failed, 0 skipped**.
  - Covers `CareSphereAPI` endpoints, integration methods, offline/error normalization (`normalizeErrorMessage`, eliminating `[object Object]`), landing page separation of Sign In (Password + Forgot Password + Mobile OTP) vs Create Account (Name+Mobile -> OTP -> Choose Method [Aadhaar/Manual] -> 9-role selection -> Consent -> Review), Break-Glass Clinician/Responder request & Admin Review UI RBAC/validation/XSS-escaping, floating chatbot launcher/panel/offline honesty, `CareSphereGuide` interactive demo `Skip` step preservation, Health Vault zero-`sessionStorage` regression, Preferences engine (`light`/`dark`/`system`, typography, high contrast, motion), and CSV parser validation.
- **Backend Isolated Test Suites (`cd backend && npm test`):** `63` tests across [`api.test.js`](./backend/tests/api.test.js), [`integrations.test.js`](./backend/tests/integrations.test.js), [`otp-auth.test.js`](./backend/tests/otp-auth.test.js), [`performance.test.js`](./backend/tests/performance.test.js), [`emergency-access-safeguard.test.js`](./backend/tests/emergency-access-safeguard.test.js), and [`synthetic-import.test.js`](./backend/tests/synthetic-import.test.js) — **63 passed, 0 failed, 0 skipped** (DB-writing suites enforce isolated `TEST_DATABASE_URL` → `caresphere_test_db` and fail fast against `caresphere_dev_db`).
  - Covers `/api/health`, `/api/ready`, city/hospital/bed/doctor/blood/medicine/ambulance endpoints, public registration `PATIENT` role lock, JWT revocation & expiry, server-side Mobile OTP request/verify/complete-registration, shared Redis OTP & single-use `registrationToken` JTI storage (TTL, atomic consumption, multi-instance sync, fail-closed policy), Forgot Password OTP reset with `tokenVersion` revocation, Aadhaar KUA `400`/`503 BLOCKED_EXTERNAL_ACCESS` enforcement, patient-only appointments & prescriptions (`401`/`403`/`400`/`409`/`201`), exact blood-stock ID updates (`403`/`400`/`200`), AES-256-GCM encryption & tamper rejection, selective unique `verifyAndRedeemAccessPass`, bounded pagination & tie-breaking (`?page=&limit=`), synthetic Break-Glass safeguard (`404` anti-oracle default & prod block), `POLICE_ACCESS_DISABLED` (`403`), strict CSP (`SERVE_FRONTEND=true` & `SERVE_FRONTEND=false`), `/api/chat`, external adapter contracts, and synthetic dataset validation/recovery.
- **Total Combined Automated Suite (`npm run test:all`):** **139 passed, 0 failed, 0 skipped**.

### Testing Limitations & Pre-Import Status
- PostgreSQL integration tests require isolated `caresphere_test_db` (`backend/.env.test`, `TEST_DATABASE_URL`) so `caresphere_dev_db` is never mutated by tests.
- The `70,000`-record synthetic import into `caresphere_dev_db` remains strictly locked (`PREPARATION_PHASE_LOCK=true`) and has **not** been executed; awaiting explicit human authorization ([docs/PHASE3_DEVELOPMENT_DB_IMPORT_RUNBOOK.md](./docs/PHASE3_DEVELOPMENT_DB_IMPORT_RUNBOOK.md)).
- Landing Page Sign In, Forgot Password, Mobile OTP, Create Account, Manual Registration, Review Profile, and Auth Error handling have been manually verified locally by the developer.
- Live interactive Chrome DevTools automation was unavailable on this host (`DevToolsActivePort` missing); full core healthcare service pages (Hospitals, Beds, Doctors/Appointments, Blood Bank, Medicines, Ambulance preview, Health Vault upload/download/revoke, Integration dashboard, Chatbot, Light/Dark themes, and `390x844` mobile layout) still require live interactive browser verification alongside a restarted local backend server.

---

## 15. Data Sources and Integration Status

| Feature / Domain | Current Data Source | Live External Feed? | Behavior When Backend Is Offline |
|---|---|---|---|
| **Auth, Profile & Preferences** | Local PostgreSQL (`User`, `UserProfile`) | Local DB only | Auth actions disabled; UI preferences remain local in `localStorage` |
| **Hospitals & Bed Counts** | Local PostgreSQL (`Hospital`, `BedAvailability`) | **No** (`realTimeHospitalTelemetry: false`) | Falls back to read-only sample baseline clearly tagged `Local Baseline (Sample)` |
| **Doctors & Appointments** | Local PostgreSQL (`Doctor`, `AppointmentRequest`) | Local DB only | Doctor directory shows sample baseline; bookings refuse offline with honest error |
| **Blood Bank Inventory** | Local PostgreSQL (`BloodBank`, `BloodInventory`) | **No** (no e-RaktKosh link) | Shows sample baseline clearly tagged; staff edits require online auth |
| **Medicine Inventory** | Local PostgreSQL (`Medicine`, `MedicineInventory`) | Local DB only | Shows sample baseline clearly tagged; staff edits require online auth |
| **Ambulance Fleet & Dispatch** | Local PostgreSQL (`Ambulance`, `AmbulanceRequest`) | **No** (`liveEmergency108Dispatch: false`) | Dispatch refuses offline and instructs caller to dial `108` or `112` directly |
| **Emergency SOS Preview Modal** | Client-side local preview | **No** | Displays `tel:108`/`112` links and explicitly logs preview locally without triggering 108/112 |
| **Health Vault & Documents** | Local PostgreSQL + AES-256-GCM local files (`backend/storage/`) | Local storage only | Shows baseline preview only when signed out; requires authenticated API when signed in |
| **Notification Delivery** | Preferences persisted in PostgreSQL `appPreferences` | **No** (`externalSmsPushGateway: false`) | UI displays "Preferences Only — Delivery channel not connected" |
| **Aadhaar / ABDM Identity** | Explicitly excluded & disabled | **No** (`realAadhaarAbdmVerification: false`) | No real Aadhaar numbers or OTPs are collected or verified |

---

## 16. Current Limitations and Future Work

CareSphere is suitable for evaluation, academic demonstration, and local integration testing, but requires the following external systems and institutional approvals before live civic deployment:
- **Emergency SOS Preview Notice:** The top-level Emergency SOS alert modal is strictly a **local readiness preview** and **does not** dispatch a real `108` or `112` emergency ambulance. Real emergencies require dialing `108` or `112` directly.
- **Pending External Integrations:**
  1. Live hospital HMS/NIC telemetry feeds for automated bed & ICU capacity sync.
  2. State `108` CAD dispatch webhooks and real-time AVL vehicle GPS tracking.
  3. ABDM / UIDAI sandbox-to-production certification and Data Protection Officer (DPO) sign-off.
  4. e-RaktKosh API integration for state-wide blood bank synchronization.
  5. DLT-registered SMS, transactional email, and push notification gateways.
  6. Formal statutory & legal SOP approval before enabling any law-enforcement disclosure workflow.
  7. Managed KMS secret storage + encrypted S3/object storage for large production medical attachments and Redis-backed distributed rate limiting.

---

## 17. Deployment and Production Readiness

**Current Integration Verdict:** **Integration Implementation Complete — External Provider Activation Pending**

General deployment requirements, provider onboarding checklists, Redis HA/outage policy (`REDIS_FAIL_POLICY=fail_closed`), webhook security controls, and rollback runbooks are maintained in [`docs/PRODUCTION_READINESS_AND_INTEGRATIONS.md`](./docs/PRODUCTION_READINESS_AND_INTEGRATIONS.md), including:
- Enforcing `NODE_ENV=production`, TLS PostgreSQL connections (`DATABASE_URL`), TLS Redis connections (`rediss://`), strict `CLIENT_URL` allowlist, `TRUST_PROXY=1`, and `ENFORCE_HTTPS=true` behind a reverse proxy (nginx/ALB/Cloudflare).
- Production integration endpoints (`/api/integrations/status`, `/api/integrations/hms/sync`, `/api/integrations/webhooks/ambulance-cad`, `/api/integrations/webhooks/abdm`) backed by adapter status state machines reporting `BLOCKED_EXTERNAL_ACCESS` honestly until institutional credentials are provisioned.
- Managing high-entropy `JWT_SECRET` and `DOCUMENT_ENCRYPTION_KEY` via secret managers, plus auditing any pre-Phase-15 unencrypted documents before production launch.
- Running non-destructive `pg_dump --format=custom` backups and staging `pg_restore` verification drills alongside `npx prisma migrate deploy`.
- Monitoring runtime dependencies (note: `npm audit` in `backend/` reports `4 high` transitive advisories in the `prisma` CLI dependency path `prisma -> @prisma/config -> {deepmerge-ts (GHSA-ggr8-5vv4-36mx), effect (GHSA-7589-6fvf-x4pw)}`, while direct Express/auth/runtime packages reported zero advisories; these remain unresolved until a coordinated Prisma major upgrade can be validated without breaking migrations).
- Shared Redis-backed single-use OTP challenges and `registrationToken` JTIs are implemented in [`backend/src/services/otpService.js`](./backend/src/services/otpService.js) (failing closed in `NODE_ENV=production` when Redis is unavailable); provisioning a managed shared TLS Redis instance (`rediss://`) remains required before horizontal multi-replica production scaling.

---

## 18. Accessibility and User Experience

CareSphere incorporates accessibility and low-barrier usability controls powered by [`assets/caresphere-preferences.js`](./assets/caresphere-preferences.js), [`assets/caresphere-theme.css`](./assets/caresphere-theme.css), and [`assets/localization.js`](./assets/localization.js):
- **Themes:** Immediate switching between **Light Mode**, **Dark Mode**, and **System Default** (`prefers-color-scheme`) across dashboard cards, forms, modals, onboarding, Health Vault, chatbot, and mobile navigation.
- **Visual Accessibility:** Small / Default / Large typography scaling, High Contrast mode (light & dark variants with high-visibility focus rings), Reduce Animations toggle (respecting `prefers-reduced-motion`), and Comfortable / Compact spacing density.
- **Multilingual Support:** Dynamic UI translation in **English** (`en`), **Kannada** (`kn`), and **Hindi** (`hi`) configured from Profile & Settings.
- **Low-Digital-Literacy Design:** Clear visual cards, high-visibility `108`/`112` hotline dial buttons, step-by-step `CareGuide` interactive walkthroughs, and conversational natural-language lookup via the floating `Ask CareSphere` chatbot.

---

## 19. Contributing and Development Workflow

1. Create a focused feature branch from the active integration baseline (`git checkout -b feat/<topic>`).
2. Keep frontend/backend changes well-scoped and avoid editing unrelated generated or legacy report files.
3. Never hardcode API keys, JWT secrets, encryption keys, or commit `.env` / `backend/storage/`.
4. Verify database schema changes using additive Prisma migrations (`npm run prisma:migrate` in `backend/`) — never destructively reset shared development databases.
5. Before requesting review or merging:
   ```bash
   npm run test:all
   cd backend && npm run prisma:validate && npx prisma migrate status
   git diff --check
   ```

---

## 20. License and Acknowledgements

- **License:** Both [`package.json`](./package.json) and [`backend/package.json`](./backend/package.json) specify `"license": "ISC"`. No separate standalone `LICENSE` file has been added to the repository root yet.
- **Acknowledgements:** Built by the CareSphere Team as an integrated government healthcare accessibility and citizen health-vault prototype anchored on the Bengaluru Healthcare Node.
