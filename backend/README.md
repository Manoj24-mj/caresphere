# CareSphere Backend — Phase 1: PostgreSQL & Express API Service

**Platform:** CareSphere – AI-Powered, City-Based Integrated Government Healthcare Resource Management and Assistance Platform  
**Initial City:** Bengaluru (Active Node), structured for multi-city expansion.  
**Tech Stack:** Node.js, Express.js, PostgreSQL, Prisma ORM, JWT, Bcrypt.

---

## 1. Directory Structure

```
backend/
├── prisma/
│   ├── schema.prisma       # Complete normalized relational Prisma schema
│   └── seed.js             # Initial database seeder for Bengaluru & cities
├── src/
│   ├── config/
│   │   └── database.js     # Prisma connection manager with strict fail-fast PostgreSQL errors
│   ├── controllers/        # Domain controllers (Auth, Hospitals, Beds, Vault, Integrations, etc.)
│   ├── middleware/         # Auth (JWT & RBAC), Rate limiters, Error handler, Audit logging
│   ├── integrations/       # External provider adapters (BLOCKED_EXTERNAL_ACCESS until configured)
│   ├── routes/             # Express route endpoints for all core & compliance services
│   ├── services/           # Document AES-256-GCM encryption storage & Redis OTP/JTI service
│   ├── utils/              # Standardized API response, error, and pagination helpers
│   ├── app.js              # Express app configuration (Helmet CSP, CORS, Morgan)
│   └── server.js           # Server entry point, config validation & graceful shutdown
├── scripts/
│   └── synthetic-import/   # Locked Phase 2–3 synthetic data validation & import tooling
├── tests/
│   ├── api.test.js         # Isolated PostgreSQL (caresphere_test_db) API, RBAC, CSP & security tests
│   ├── integrations.test.js # External adapters, Redis RESP2, webhook HMAC & RBAC suites
│   ├── otp-auth.test.js    # Server-side Mobile OTP, registrationToken JTI & Redis failover tests
│   ├── performance.test.js # Selective access-pass & paginated vault benchmark/regression suite
│   ├── emergency-access-safeguard.test.js # Phase 3.2 synthetic emergency-lookup unit/mock suite
│   └── synthetic-import.test.js # Offline synthetic pipeline validation & batch recovery suite
├── .env.example            # Environment variables template
├── .env                    # Local environment configuration
└── package.json            # Project manifest & npm scripts
```

---

## 2. Getting Started

### Prerequisites
- **Node.js**: v18.0.0 or higher (Tested with v24.21.0)
- **PostgreSQL**: v14.0 or higher (optional for mock dev mode; required for persistent storage)

### Installation
```bash
cd backend
npm install
```

### Configure Environment Variables
Copy `.env.example` to `.env` and configure your PostgreSQL database credentials:
```bash
cp .env.example .env
```
Default local development environment placeholders (never commit real secrets):
```ini
NODE_ENV=development
PORT=5000
DATABASE_URL="postgresql://postgres:<password>@localhost:5432/caresphere_dev_db?schema=public"
JWT_SECRET="replace-with-a-random-64-hex-character-jwt-secret"
DOCUMENT_ENCRYPTION_KEY="replace-with-a-random-64-hex-character-encryption-key"
```
Configure `TEST_DATABASE_URL` in git-ignored `backend/.env.test` pointing to isolated `caresphere_test_db` so automated tests never touch `caresphere_dev_db`.

> **Synthetic Import & External Status:** All external provider adapters report `BLOCKED_EXTERNAL_ACCESS` until real institutional credentials are provisioned. The 70,000-record synthetic dataset import remains strictly locked (`PREPARATION_PHASE_LOCK=true`) and has **not** been executed.

### Database Operations (with PostgreSQL running)
```bash
# Validate schema
npm run prisma:validate

# Generate Prisma Client
npm run prisma:generate

# Apply migrations
npm run prisma:migrate

# Seed database with baseline Bengaluru verified data
npm run seed
```

### Run the Server
```bash
# Start server
npm start
```
The server will start on `http://localhost:5000`.

---

## 3. Running Automated Tests

Run the comprehensive test suite verifying server startup, health checks, city filtering, core service queries, authentication, RBAC, performance pagination, and safeguards against isolated `caresphere_test_db` (`tests/helpers/testDbConfig.js` refuses `caresphere_dev_db`):

```bash
npm test
```

Latest verified run (`npm test`): **63 passed, 0 failed, 0 skipped** across `tests/api.test.js`, `tests/integrations.test.js`, `tests/otp-auth.test.js`, `tests/performance.test.js`, `tests/emergency-access-safeguard.test.js`, and `tests/synthetic-import.test.js`.

---

## 4. API Endpoints Reference

### Health & System
| Method | Endpoint | Description | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Service health status, active node & truthful integration flags | None |
| `GET` | `/api/ready` | Strict readiness probe (`200` ready / `503` if DB or required Redis down) | None |

### City Management
| Method | Endpoint | Description | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/cities` | List active and upcoming healthcare cities | None |
| `GET` | `/api/cities/:cityId` | City profile & summary resource counts | None |

### 1. Hospital Availability
| Method | Endpoint | Description | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/hospitals` | List hospitals (`?city=bengaluru&facility=ICU&query=...`) | None |
| `GET` | `/api/hospitals/:id` | Detailed hospital profile & attached doctors | None |

### 2. Bed Availability
| Method | Endpoint | Description | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/beds` | Live bed availability by city (`?city=bengaluru&type=ICU`) | None |
| `PATCH` | `/api/beds/update` | Update bed counts | `HOSPITAL_STAFF`, `ADMINISTRATOR` |

### 3. Doctor Availability
| Method | Endpoint | Description | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/doctors` | List doctors by city and specialty | None |
| `GET` | `/api/doctors/:id` | Doctor profile and hospital affiliation | None |
| `POST` | `/api/appointments` | Request consultation appointment | `PATIENT` |
| `GET` | `/api/appointments/my` | View patient's booked appointments (paginated `?page=&limit=`) | `PATIENT` |

### 4. Blood Availability
| Method | Endpoint | Description | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/blood-inventory` | Blood bank stock by group (`?city=bengaluru&group=O+`) | None |
| `PATCH` | `/api/blood-inventory/update` | Update blood stock units (`0–500` by inventory ID) | `BLOOD_BANK_STAFF`, `HOSPITAL_STAFF`, `ADMINISTRATOR` |

### 5. Medicine Availability
| Method | Endpoint | Description | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/medicines` | Search essential medicine inventory | None |
| `PATCH` | `/api/medicines/inventory/update` | Update pharmacy stock status | `SUPPLIER`, `HOSPITAL_STAFF`, `ADMINISTRATOR` |

### 6. Ambulance Services
| Method | Endpoint | Description | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/ambulances` | Available ambulance units in city | None |
| `POST` | `/api/ambulances/requests` | Emergency ambulance dispatch request | Optional |
| `GET` | `/api/ambulances/requests/:id/tracking` | Track active dispatch & ETA | None |

### 7. Medical Records Management Vault
| Method | Endpoint | Description | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/medical-records/me` | Patient private health vault (paginated `?page=&limit=`, explicit `pagination` metadata) | `PATIENT` (Private) |
| `GET` | `/api/medical-records/documents` | List patient documents (paginated `?page=&limit=`) | `PATIENT` |
| `POST` | `/api/medical-records/documents` | Upload encrypted `PDF`/`PNG`/`JPEG` document (`AES-256-GCM`) | `PATIENT` |
| `GET` | `/api/medical-records/documents/:id/download` | Authorized decrypted file download (`409` on `METADATA_ONLY`) | `PATIENT` or scoped `DOCTOR` |
| `DELETE` | `/api/medical-records/documents/:id` | Permanently delete patient's document | `PATIENT` |
| `GET` | `/api/medical-records/access-grants` | List active/recent passes & emergency Break-Glass grants | `PATIENT` |
| `POST` | `/api/medical-records/access-grants/:grantId/revoke` | Revoke specific clinician pass | `PATIENT` |
| `GET` | `/api/medical-records/access-history` | View Vault access audit history | `PATIENT` |
| `POST` | `/api/medical-records/access-pass/generate` | Generate 6-digit temporary clinician pass | `PATIENT` |
| `POST` | `/api/medical-records/access-pass/verify` | Selective unique pass verification to unlock Vault | `DOCTOR` |
| `POST` | `/api/medical-records/access-pass/revoke` | Revoke active clinician pass | `PATIENT` |
| `POST` | `/api/medical-records/emergency-access` | 30-min Break-Glass access (blocks synthetic patients by default & always in prod) | `DOCTOR`, `AMBULANCE_STAFF` |
| `GET` | `/api/medical-records/emergency-access/review` | Break-Glass metadata-only compliance review queue | `ADMINISTRATOR` |
| `PATCH` | `/api/medical-records/emergency-access/:id/review` | Acknowledge or flag Break-Glass event | `ADMINISTRATOR` |
| `GET` | `/api/prescriptions/my` | View patient active prescriptions (paginated `?page=&limit=`) | `PATIENT` |

### Privacy, Assistant & Integrations
| Method | Endpoint | Description | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/privacy/policy` | Current privacy policy notice | None |
| `ALL` | `/api/privacy/police-access*` | Law-enforcement disclosure route (locked `403 POLICE_ACCESS_DISABLED`) | Disabled |
| `POST` | `/api/chat` | Grounded PostgreSQL care assistant (`Ask CareSphere`) | None |
| `GET` / `POST` | `/api/integrations/status` / `.../verify` | Honest adapter readiness & probes (`BLOCKED_EXTERNAL_ACCESS` if unconfigured) | `ADMINISTRATOR`, `GOVERNMENT` |
| `POST` | `/api/integrations/hms/sync` | HMS inventory sync trigger (`503` while unconfigured) | `ADMINISTRATOR`, `GOVERNMENT` |
| `POST` | `/api/integrations/webhooks/*` | Signed HMAC-SHA256 webhooks (`ambulance-cad`, `abdm`) | HMAC Signature |

### Authentication & Users
| Method | Endpoint | Description | Auth |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/register` | Register new user account (`PATIENT` role locked) | None |
| `POST` | `/api/auth/login` | Step 1: verify password & role -> issue single-use Redis Email OTP & send via Nodemailer (`503` fail-closed if Redis/SMTP unavailable) | None |
| `POST` | `/api/auth/verify-otp` | Step 2: atomically verify 6-digit Email OTP (`5` max attempts, `300s` TTL) and issue authoritative role JWT | None |
| `POST` | `/api/auth/resend-otp` | Rotate active Email OTP challenge & resend email (`60s` cooldown, max `3` resends / `15m`) | None |
| `POST` | `/api/auth/otp/request` | Request server-side 6-digit Mobile OTP (anti-enumeration) | None |
| `POST` | `/api/auth/otp/verify` | Verify OTP (`SIGNIN` existing login / `REGISTRATION` token) | None |
| `POST` | `/api/auth/otp/complete-registration` | Complete `PATIENT` registration with consent & token | None |
| `POST` | `/api/auth/aadhaar/verify-kyc` | Authorized UIDAI KUA eKYC step (`503` if unconfigured) | `registrationToken` |
| `POST` | `/api/auth/password/reset` | Reset password via verified OTP & revoke prior sessions | None |
| `GET` | `/api/auth/me` | Current authenticated user profile | Authenticated |
| `POST` | `/api/auth/logout` | Invalidate session (`tokenVersion` rotation) | Authenticated |
| `GET` | `/api/users/profile` | View profile details | Authenticated |
| `PUT` | `/api/users/profile` | Update profile information | Authenticated |
