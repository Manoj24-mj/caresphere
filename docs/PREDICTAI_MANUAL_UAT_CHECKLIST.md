# CareSphere PredictAI — Manual Browser UAT & Verification Checklist

**Target URL (Single-Origin Mode):** `http://localhost:5000/index.html`  
**Automated Browser Status (`2026-12-15`):** `BLOCKED` on this host (`C:\Users\lenovo\AppData\Local\Google\Chrome\User Data\DevToolsActivePort` missing / `ENOENT`).  
**Honesty Rule:** Every row below remains **`NOT TESTED`** until verified interactively in Chrome/Edge by a human reviewer with DevTools Console & Network tabs open.

## Start Local Isolated Server for UAT

Use isolated `caresphere_test_db` (never write UAT fixtures into `caresphere_dev_db`):

```powershell
cd backend
node -e "require('./tests/helpers/testDbConfig').initializeTestDatabaseEnvironment(); process.env.PORT='5000'; process.env.SERVE_FRONTEND='true'; process.env.JWT_SECRET=process.env.JWT_SECRET||'caresphere-uat-secret-0123456789abcdef'; process.env.DOCUMENT_ENCRYPTION_KEY=process.env.DOCUMENT_ENCRYPTION_KEY||'0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'; require('./src/server').startServer();"
```

---

## 1. Role Authentication, Refresh & Security Isolation

| ID | Role / Scenario | Expected Result | Status |
|---|---|---|---|
| `UAT-AUTH-01` | Sign in with verified **Patient** account (`patient@caresphere.gov.in`) | Menu shows **Disease Predictor**; opens Patient Health Predictions workspace (`0` role mismatch flash). | `NOT TESTED` |
| `UAT-AUTH-02` | Sign in with verified **Doctor** account (`dr.priya@dgh.caresphere.gov.in`) | Menu shows **Predictor** (NOT **Disease Predictor** and NOT Patient dashboard); shows Doctor Decision-Support briefing. | `NOT TESTED` |
| `UAT-AUTH-03` | Sign in with verified **Hospital Staff** account (`staff@dgh.caresphere.gov.in`) | Menu shows **Predictor**; opens Facility Overview & 5 hospital operation tabs; cannot open Patient Vault. | `NOT TESTED` |
| `UAT-AUTH-04` | Sign in with verified **System Administrator** account (`admin@caresphere.gov.in`) | Menu shows **Predictor**; opens full 6-module Prediction Centre + Model Monitoring + Dataset Ingestion. | `NOT TESTED` |
| `UAT-AUTH-05` | Hard refresh (`F5`) inside each of the 4 authenticated workspaces | Role identity, sidebar menu, and active Predictor workspace persist identically from `/api/auth/me`. | `NOT TESTED` |
| `UAT-AUTH-06` | Sign Out -> Immediately sign in with another role in same browser tab | Previous user's cached state/token/recommendations are wiped completely; zero stale Patient fallback. | `NOT TESTED` |
| `UAT-AUTH-07` | Expired / tampered token or direct restricted route navigation as Patient -> Admin | Redirects / shows Role Verification / Access Denied error; backend API returns HTTP `401`/`403`. | `NOT TESTED` |
| `UAT-AUTH-08` | Mobile OTP login & 9-Role Create Account onboarding wizard | OTP error messages clear; role selection requires choice; `PATIENT` only created publicly. | `NOT TESTED` |

---

## 2. Patient — Disease Predictor (`VAULT_PERSONALISATION` & Paediatric)

| ID | Test Case | Expected Result | Status |
|---|---|---|---|
| `UAT-PAT-01` | Patient with zero medical records & Health Vault consent unchecked | Displays local seasonal trends, weather precipitation + avg temperature/humidity baseline, and healthy preventive tips. | `NOT TESTED` |
| `UAT-PAT-02` | Enable Health Vault opt-in consent checkbox -> Refresh view | Persists explicit consent; surfaces personalized condition, medication/allergy, elderly (`60+`), and `LAB_REPORT`/`DISCHARGE_SUMMARY` cards; unchecking immediately removes Vault insights. | `NOT TESTED` |
| `UAT-PAT-03` | Toggle structured Oncology / Clinical Context (`Previous cancer diagnosis` ONLY vs `Active chemo / immunosuppression`) | Past cancer alone without active therapy does NOT classify user as actively immunocompromised; active therapy + fever triggers urgent febrile immunosuppression alert. | `NOT TESTED` |
| `UAT-PAT-04` | Register Child / Dependent (`birthWeightGrams`, `gestationalWeeks`, `allergies`, `chronicConditions`, `neonatalNotes`, unchecked guardian consent required) | Requires explicit DPDP §9 consent; displays age group, UIP schedule, WHO LMS growth form, and **Developmental Milestones** across chosen age cohort. | `NOT TESTED` |
| `UAT-PAT-05` | Submit infant (`< 3 months`) fever `>= 38.0 °C` in Symptom Check-In | Immediate `108 / 112` emergency medical assessment banner appears ahead of preventive cards; zero drug dosage generated. | `NOT TESTED` |

---

## 3. Doctor, Hospital Member & Admin Prediction Centre (All 6 Modules)

| ID | Role / Module | Expected Result | Status |
|---|---|---|---|
| `UAT-DOC-01` | Doctor enters invalid/unauthorized patient vs valid 6-digit Patient Access Pass | Unauthorized rejected (`403`); authorized pass loads separate `RECORDED_CLINICAL_FACT` (allergies, prescriptions, `labReports`, `hospitalisations`), `PUBLIC_DATA`, and `DECISION_SUPPORT_ONLY` panels. | `NOT TESTED` |
| `UAT-HOSP-01` | Hospital Member switches between Overview, Disease, Beds, Blood, Medicine, Hospital, Staff tabs | Renders facility `LIVE_DATA` occupancy & resource module states with zero private patient PII. | `NOT TESTED` |
| `UAT-ADM-01` | System Admin inspects **Disease Predictor** | Multi-disease charts distinguish Historical vs Forecast (`80%` band), show `MAE`/`RMSE`/`WAPE`/`sMAPE`, display **Experimental (Below Baseline)** badges on below-baseline series, and mark IHIP `BLOCKED_EXTERNAL_ACCESS`. | `NOT TESTED` |
| `UAT-ADM-02` | System Admin inspects **Beds**, **Blood**, **Medicine**, **Hospital**, and **Staff** modules | Live inventory renders cleanly; national WHO GHO benchmarks (`Beds` / `Staff`) evaluate cleanly while absent city-level historical series show honest `insufficientDataNotice`. | `NOT TESTED` |
| `UAT-ADM-03` | System Admin inspects **Model Monitoring** & uploads valid vs invalid CSV | Monitoring shows counts & quality indicators; valid multi-disease CSV ingests (`201`), malformed CSV shows clear validation error (`400`). | `NOT TESTED` |

---

## 4. Accessibility, Localization, Themes & Responsive Viewport

| ID | Test Case | Expected Result | Status |
|---|---|---|---|
| `UAT-UX-01` | Desktop viewport (~`1280×800`) across all 4 roles | Zero console errors, zero CSP violations, SVG charts readable, tables aligned. | `NOT TESTED` |
| `UAT-UX-02` | Mobile viewport (~`390×844`) across Patient Disease Predictor & Admin 6-module tabs | Single-column forms/grids, scrollable `.predictai-table-wrap` without clipping, accessible controls. | `NOT TESTED` |
| `UAT-UX-03` | Switch language: **English (`en`)** -> **Kannada (`kn`)** -> **Hindi (`hi`)** | Role headings (`Disease Predictor` / `Predictor`), data tags, disclaimers, and milestones remain legible cleanly. | `NOT TESTED` |
| `UAT-UX-04` | Switch **Dark Theme**, High Contrast, Compact Density, and Keyboard Tab navigation | Dark warnings/error banners keep contrast; visible `:focus-visible` ring on tabs & form inputs. | `NOT TESTED` |
