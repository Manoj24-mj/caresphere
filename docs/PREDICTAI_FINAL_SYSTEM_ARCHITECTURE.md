# CareSphere PredictAI — Final System Architecture

**System:** CareSphere — AI-Powered, City-Based Integrated Government Healthcare Resource Management & Citizen Health Vault Platform  
**Subsystem:** CareSphere PredictAI — Preventive & Resource Intelligence Operator  
**Branch / Baseline:** `main` (`3244052`, local hardening changes preserved)  

---

## 1. End-to-End Architecture & Data Flow

External public-health datasets, meteorological feeds, and authorized CareSphere operational tables flow through strict validation, normalization, PostgreSQL persistence, statistical forecasting with chronological baseline verification, role-guarded REST APIs, and four role-specific frontend workspaces.

```mermaid
flowchart LR
  Ext["External Public & Clinical Data Sources (Karnataka IDSP CSV, NASA POWER, Open-Meteo, WHO GHO)"] --> Ing["Ingestion & Validation Pipeline (csvParser, datasetIngestionService, weatherIngestion, catalogMapper)"]
  Ops["CareSphere Operational Data (Hospitals, Beds, Blood, Medicines, Health Vault, Child Profiles)"] --> DB["PostgreSQL via Prisma ORM (caresphere_dev_db / caresphere_test_db)"]
  Ing --> DB
  DB --> Engine["Forecasting Engine (timeSeriesEngine: predictai-stat-v1.1 + Optional Python Sidecar)"]
  Engine --> Eval["Chronological Holdout & Baseline Evaluator (MAE, RMSE, WAPE, sMAPE, MAPE, EXPERIMENTAL Gate)"]
  DB --> Personal["Personalisation & Paediatric Engines (personalisationService, doctorPredictorService, uipSchedule, whoGrowthStandards, imciAndTriageRules)"]
  Eval --> API["PredictAI REST API & RBAC Layer (predictaiRoutes, predictaiController, auth, rateLimiter, audit)"]
  Personal --> API
  API --> Pat["Patient: Disease Predictor"]
  API --> Doc["Doctor: Predictor (Clinical Decision Support)"]
  API --> Hosp["Hospital Member: Predictor"]
  API --> Adm["System Administrator: Predictor (6-Module Prediction Centre)"]
```

---

## 2. High-Level Component Architecture

```mermaid
flowchart TD
  Client["CareSphere Browser App (index.html, assets/caresphere-api.js, assets/predictai-core.js, assets/predictai.js, assets/predictai.css, assets/localization.js)"] --> Security["Express Security & CSP Layer (backend/src/app.js: Helmet, Dynamic SHA-256 CSP, CORS, HTTPS Enforcement)"]
  Security --> Auth["Authentication & Role Authority (backend/src/config/roles.js, middleware/auth.js, controllers/authController.js)"]
  Auth --> Router["PredictAI Router (backend/src/routes/predictaiRoutes.js: RBAC + predictaiMutationLimiter)"]
  Router --> Ctrl["PredictAI Controller (backend/src/controllers/predictaiController.js: Input Bounds + AuditLog)"]

  Ctrl --> ModDis["diseasePredictor.js"]
  Ctrl --> ModRes["bed/blood/medicine/hospital/staffPredictor.js + sharedModuleHelper.js"]
  Ctrl --> PersSvc["personalisationService.js"]
  Ctrl --> DocSvc["doctorPredictorService.js"]
  Ctrl --> Ingest["datasetIngestionService.js & weatherIngestion.js"]

  ModDis --> EngineCore["timeSeriesEngine.js + mlWorkerClient.js"]
  ModRes --> EngineCore
  PersSvc --> Clinical["uipSchedule.js + whoGrowthStandards.js + imciAndTriageRules.js"]
  DocSvc --> Clinical
```

---

## 3. Data Ingestion & Validation Pipeline

- **CSV Parsing & Provenance (`backend/src/predictai/ingestion/csvParser.js`, `datasetIngestionService.js`):**
  - Strictly enforces RFC-style quoted CSV handling, 5 MB payload ceiling (`ingestAdminDataset`), ISO date validation (`YYYY-MM-DD`), non-negative numeric checks, malformed trailing cell rejection, duplicate key detection, SHA-256 source checksums, and mandatory provenance metadata (`title`, `publisher`, `licenseName`, `dataTag`).
- **Dynamic Disease & Geography Resolution (`backend/src/predictai/ingestion/catalogMapper.js`):**
  - Eliminates fixed 3–5 disease caps; `resolveDiseaseSpec()` normalizes disease names dynamically into categories (`VECTOR_BORNE`, `WATERBORNE`, `FOODBORNE`, `RESPIRATORY`, `ENDEMIC`, etc.) and maps districts/states into CareSphere cities via `normalizeGeography()`.
- **Weather Ingestion (`backend/src/predictai/ingestion/weatherIngestion.js`):**
  - Parses NASA POWER daily agroclimatology archives (`T2M`, `T2M_MAX`, `T2M_MIN`, `PRECTOTCORR`, `RH2M`; cleans `-900` sentinel missing codes) and Open-Meteo 14-day forecasts with an 8-second `AbortController` timeout and explicit non-commercial attribution.
- **Public Dataset Seeding (`backend/src/predictai/ingestion/seedBaselinePredictData.js` & `backend/scripts/ingest-predictai-public-datasets.js`):**
  - Audits `backend/data/predictai/raw/` with honest provenance tracking: ingests MIT-licensed Karnataka Dengue/Chikungunya (`320` rows), NASA POWER weather (`3,652` rows), Open-Meteo (`28` rows), and WHO GHO Beds (`22` rows) & Physicians (`31` rows), while excluding empty `0`-observation `who_gho_malaria*` and `who_gho_tb*` files cleanly.

---

## 4. PostgreSQL / Prisma Data Model Relationships

Defined in `backend/prisma/schema.prisma` (PredictAI migration `20261214122826_add_predictai_ecosystem`):

- **Catalog & Ingestion Metadata:** `DiseaseCatalog` (`canonicalCode`, `category`, climate drivers, warning signs) and `PredictDatasetSource` (publisher, license, `dataTag`, cadence, SHA-256, `qualityReportJson`, `limitationsNote`).
- **Time-Series Observation Tables:**
  - `DiseaseSurveillanceSeries` (`diseaseId`, `cityId`, `state`, `district`, `periodStart`, `periodEnd`, `cadence`, `cases`, `deaths`, `dataTag`).
  - `WeatherObservation` (`cityId`, `observedDate`, `tempMeanC`, `tempMaxC`, `tempMinC`, `precipMm`, `rhMeanPct`, `dataTag`).
  - `ResourceDemandSeries` (`module`, `cityId`, `hospitalId`, `itemKey`, `periodStart`, `demandUnits`, `usableStockUnits`, `capacityUnits`, `dataTag`).
  - `ForecastModelRun` (stores persisted model/baseline metadata, holdout metrics, and status tags).
- **Personalisation, Consent & Paediatric Tables:**
  - `PredictAIConsent` (`userId`, optional `dependentId`, `scope` = `VAULT_PERSONALISATION` | `PAEDIATRIC_INTELLIGENCE`, `granted`, `consentVersion`, `revokedAt`).
  - `PredictClinicalContext` (`hasPriorCancerHistory`, `inActiveCancerTreatment`, `documentedImmunosuppression`, `isPregnant`, `trimester`, `activeMedicationsText`, `previousSurgeriesText`).
  - `DependentProfile` (`displayName`, `dateOfBirth`, `gender`, `gestationalWeeks`, `birthWeightGrams`, `allergies`, `chronicConditions`, `neonatalNotes`, `feedingMode`, `immunizationJson`) + `GuardianLink` (DPDP Act 2023 §9 guardian consent verification).
  - `PediatricGrowthRecord` (weight/height/head circumference + computed WHO LMS Z-scores) & `PatientSymptomCheckIn` (adult & paediatric fever/symptom/danger-sign logs).

---

## 5. Prediction Engine Architecture (`timeSeriesEngine.js`)

- **Model Pipeline (`predictai-stat-v1.1`):**
  1. Sort chronological series and enforce minimum history thresholds (`< 3` annual points or insufficient seasonal length -> `INSUFFICIENT_HISTORY` with `forecasts: []` and zero fabricated metrics).
  2. Split chronologically (`80%` train / `20%` holdout; `1` holdout point for short annual series, `>= 2` for finer cadences).
  3. Fit `SeasonalDecomposition+DampedTrend` (sub-annual series with `>= 2` full seasonal cycles) or `DampedLinearTrend+EmpiricalInterval` (short/annual series), incorporating rainfall/temperature/humidity lag covariates when statistically dense.
  4. Compare holdout errors against `Seasonal-Naive` (or `Persistence-Naive` for annual series): computes `MAE`, `RMSE`, `WAPE`, `sMAPE`, zero-guarded `MAPE`, and `calibrationCoverage` (80% empirical prediction intervals).
  5. **Experimental Gate (`beatsBaseline`):** If `modelMetrics.mae > baselineMetrics.mae`, the series status becomes `EXPERIMENTAL_BELOW_BASELINE` with an explicit limitation notice and UI warning badge.
- **Optional External ML Sidecar (`mlWorkerClient.js`):** Checks `PREDICTAI_ML_SERVICE_URL` via `assertSafeProviderUrl`; defaults to `NOT_CONFIGURED` so core forecasting executes deterministically in-process.

---

## 6. Prediction API Architecture

Mounted at `/api/predictai` (`backend/src/routes/index.js` -> `backend/src/routes/predictaiRoutes.js`):

- **Public Non-PII Endpoints:** `GET /health`, `GET /datasets`, `GET /environmental/outlook`.
- **Patient & Guardian Endpoints (`PATIENT` only, mutation routes protected by `predictaiMutationLimiter`):** `GET/PUT /me/consent`, `PUT /me/clinical-context`, `GET /me/summary`, `GET/POST /me/dependents`, `POST /me/growth`, `POST /me/symptom-check`.
- **Doctor Clinical Endpoints (`DOCTOR` only):** `GET /doctor/authorized-patients`, `GET /doctor/predictor` (requires active 6-digit `MedicalRecordAccess` pass or active `EmergencyAccessGrant` before returning any patient record; omits details under `EMERGENCY_MINIMUM`).
- **Hospital Member Endpoints (`HOSPITAL_STAFF`, `ADMINISTRATOR`, `GOVERNMENT`):** `GET /hospital/predictor`.
- **Administrator Prediction Centre (`ADMINISTRATOR`, `GOVERNMENT` + module-specific staff roles):** `GET /admin/monitoring`, `GET /admin/modules/{disease,beds,blood,medicine,hospital,staff}`, `POST /admin/datasets/ingest`, `POST /admin/weather/refresh`.

---

## 7. Patient Personalisation & Paediatric Intelligence Architectures

- **Adult Personalisation (`personalisationService.js`):**
  - Universal seasonal/environmental track runs for every user (even with zero Health Vault records), surfacing local temperature/humidity/rainfall context, disease awareness, hygiene, routine screening, and emergency escalation rules.
  - When explicit opt-in `VAULT_PERSONALISATION` consent is active, evaluates chronic conditions (`diabetes`, `asthma`, `heart`, `kidney`), prescriptions, allergies, pregnancy (`UIP_PREGNANCY_DOSES`), `LAB_REPORT` & `DISCHARGE_SUMMARY` records, `60+` elderly cautions, and strict oncology distinction (`hasPriorCancerHistory` without `inActiveCancerTreatment`/`documentedImmunosuppression` is never misclassified as immunocompromised).
- **Paediatric Intelligence (`uipSchedule.js`, `whoGrowthStandards.js`, `imciAndTriageRules.js`):**
  - Supports all 6 cohorts: `NEWBORN` (`0–28d`), `INFANT` (`1–12m`), `TODDLER` (`1–3y`), `PRESCHOOL` (`3–5y`), `SCHOOL_AGE` (`6–12y`), and `ADOLESCENT` (`13–17y`).
  - Evaluates WHO Child Growth Standards LMS (`0–60m`) using preterm corrected age when `gestationalWeeks < 37`, while keeping MoHFW UIP immunization milestones chronological.
  - Enforces clinical red-flag triage (`< 3 months` with fever `>= 38.0°C` triggers immediate 108/112 emergency hospital assessment guidance) and suppresses automated paediatric drug dosing.

---

## 8. Administrator Prediction Centre & Role Dashboards

- **Four Role Views (`index.html` + `assets/predictai.js` + `assets/caresphere-api.js`):**
  - **Patient (`Disease Predictor`):** Personal & Paediatric switcher, opt-in Health Vault consent checkbox (never pre-checked), optional clinical flags, symptom/fever safety check-in, 14-day precipitation & historical climate summary, and 10-point explainability cards.
  - **Doctor (`Predictor`):** Authorized patient switcher, 6-digit Access Pass redemption, `RECORDED_CLINICAL_FACT` panel (`labReports`, `hospitalisations`, prescriptions, oncology flags), `DECISION_SUPPORT_ONLY` prompts, and `PUBLIC_DATA` trends.
  - **Hospital Member (`Predictor`):** Facility demand overview (`LIVE_DATA` occupancy vs regional disease drivers) + authorized operational modules (`Disease`, `Beds`, `Blood`, `Medicine`, `Hospital`, `Staff`).
  - **System Administrator (`Predictor`):** All 6 Prediction Centre modules + **Data Quality & Model Monitoring** + **Ingested Dataset Sources** + CSV upload form.

---

## 9. Authentication, RBAC, Privacy, Monitoring & Integration Boundaries

- **Auth & Role Parity (`auth.js`, `roles.js`, `authController.js`, `caresphere-api.js`):**
  - JWT claims are cross-checked against live PostgreSQL `user.role` and `user.tokenVersion`; tokens missing a role claim or carrying a mismatched role fail closed (`401`). Public self-registration rejects non-`PATIENT` roles.
- **Consent & Audit (`PredictAIConsent`, `AuditLog`):**
  - Zero automatic reads of Health Vault without active consent; revocation immediately restores Vault isolation; every consent change, dependent registration, clinical context edit, growth log, symptom check, ingest, and patient Predictor view records an `AuditLog` entry.
- **External Boundaries (`backend/src/integrations/`):**
  - Adapters for HMS (`REST_HMS` / `FHIR_R4`), 108/112 CAD, ABDM HIP/HIU, UIDAI Aadhaar, TRAI DLT SMS, IHIP/IDSP, e-RaktKosh, and distributed TLS Redis remain strictly isolated behind `BLOCKED_EXTERNAL_ACCESS` guards until institutional credentials are configured.
