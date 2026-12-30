# CareSphere PredictAI — Clinical Governance & Safety Package

**Date:** 2026-12-18  
**Status:** Rules implemented, code audited, tests passing — **NOT clinically signed off**  
**Scope:** PredictAI paediatric & clinical triage decision-support rules (IMCI, WHO growth, UIP immunisation)

---

## 1. Overview

CareSphere PredictAI clinical rules are **decision-support only** — not a medical diagnosis, prescription engine, or replacement for a qualified physician or emergency services (108 / 112). All rules carry explicit disclaimers and require **qualified clinician sign-off** before any clinical production rollout or pilot patient exposure.

---

## 2. Clinical Rules Inventory

### 2.1 IMCI Paediatric Escalation Rules

**File:** `backend/src/predictai/clinical/imciAndTriageRules.js`  
**Source:** WHO Integrated Management of Childhood Illness (IMCI) Chart Booklet Guidelines  
**Version:** `CareSphere-Clinical-Safety-v1 (Requires Clinician Sign-Off)`

| Rule Code | Condition | Severity | Age Range | Action |
|-----------|-----------|----------|-----------|--------|
| `YOUNG_INFANT_FEVER_GE_38C` | Infant < 3 months, fever >= 38.0°C | `EMERGENCY_IMMEDIATE` | 0–89 days | Immediate emergency hospital assessment; call 108/112 |
| `YOUNG_INFANT_HYPOTHERMIA` | Infant < 3 months, temp < 35.5°C | `EMERGENCY_IMMEDIATE` | 0–89 days | Keep warm during transport; urgent hospital evaluation |
| `HIGH_PAEDIATRIC_FEVER` | Child >= 3 months, fever >= 39.5°C | `URGENT_SAME_DAY` | 90–6574 days | Prompt paediatrician evaluation today |
| `IMCI_UNABLE_TO_DRINK_OR_BREASTFEED` | Reported danger sign | `EMERGENCY_IMMEDIATE` | 0–18 years | Call 108/112 or nearest emergency hospital |
| `IMCI_VOMITS_EVERYTHING` | Reported danger sign | `EMERGENCY_IMMEDIATE` | 0–18 years | Call 108/112 or nearest emergency hospital |
| `IMCI_CONVULSIONS` | Reported danger sign | `EMERGENCY_IMMEDIATE` | 0–18 years | Call 108/112 or nearest emergency hospital |
| `IMCI_LETHARGIC_OR_UNCONSCIOUS` | Reported danger sign | `EMERGENCY_IMMEDIATE` | 0–18 years | Call 108/112 or nearest emergency hospital |
| `IMCI_FAST_BREATHING_OR_CHEST_INDRAWING` | Reported danger sign | `EMERGENCY_IMMEDIATE` | 0–5 years | Call 108/112 or nearest emergency hospital |
| `IMCI_SEVERE_DEHYDRATION_SIGNS` | Reported danger sign | `EMERGENCY_IMMEDIATE` | 0–18 years | Call 108/112 or nearest emergency hospital |
| `IMCI_CHEST_PAIN_OR_PRESSURE` | Reported danger sign | `EMERGENCY_IMMEDIATE` | 0–18 years | Call 108/112 or nearest emergency hospital |

**Safety guarantees:**
- All IMCI alerts set `clinicalReviewRequired: true`
- Danger signs triggered **strictly from submitted user input** — no fabrication
- Infant fever threshold `< 3 months >= 38.0°C` is an **immediate emergency**
- Prematurity note added when gestational age < 37 weeks (adjusted milestones guidance)
- **Never** calculates or prescribes paediatric medication dosages
- Dose policy note: *"CareSphere PredictAI never calculates or prescribes paediatric medication dosages. Confirm all medicine doses with a qualified paediatrician."*

### 2.2 Adult Clinical Escalation Rules

**File:** `backend/src/predictai/clinical/imciAndTriageRules.js`

| Rule Code | Condition | Severity | Distinction |
|-----------|-----------|----------|-------------|
| `ADULT_EMERGENCY_SYMPTOMS` | Chest pain, breathing difficulty, confusion, fainting, bleeding, etc. | `EMERGENCY_IMMEDIATE` | Call 108/112 immediately |
| `FEBRILE_IMMUNOSUPPRESSION_PROTOCOL` | Active cancer treatment/immunosuppression + fever >= 38.0°C | `EMERGENCY_IMMEDIATE` | Oncology febrile-neutropenia protocol |
| `PRIOR_CANCER_HISTORY_FEVER` | Past cancer history (non-active) + fever | `PROMPT_CLINICIAN_REVIEW` | Distinguishes active vs. historical — no false immunosuppression assumption |

### 2.3 WHO Growth Standards (LMS Z-Scores)

**File:** `backend/src/predictai/clinical/whoGrowthStandards.js`  
**Source:** WHO Child Growth Standards (0–60 months MGRS LMS Tables via MIT who-growth-standards)

| Feature | Behavior |
|---------|----------|
| Weight-for-age Z-score | -2 to +2 SD typical; flags outside range |
| Length/height-for-age Z-score | -2 to +2 SD typical; flags outside range |
| Head circumference-for-age Z-score | -2 to +2 SD typical; flags outside range |
| Preterm corrected age | Applied for growth only (<37 weeks, <= 24 months), never alters immunization timing |
| Age cap | WHO standards apply to 0–5 years (1,856 days); above → defer to pediatrician |
| Biological sex | Required to select sex-specific LMS curves |
| Validation | Rejects invalid dates, missing measurements, out-of-range values |

**Disclaimer:** WHO growth Z-scores describe position relative to the 2006 MGRS reference population and are **not a standalone medical diagnosis**.

### 2.4 Universal Immunisation Programme (UIP) Schedule

**File:** `backend/src/predictai/clinical/uipSchedule.js`  
**Source:** Ministry of Health & Family Welfare (MoHFW), National Health Mission — Universal Immunization Programme (UIP)  
**Version:** `MoHFW-UIP-NIS-v1`

| Item | Detail |
|------|--------|
| Child age groups | Newborn, Infant, Toddler, Preschool, School-age, Adolescent (6 cohorts) |
| Child vaccine doses | 28 doses across BCG, bOPV, HepB, Pentavalent, fIPV, RVV, PCV, MR, JE (endemic only), Vitamin A, DPT boosters, Td |
| Pregnancy doses | Td-1, Td-2, Td Booster (antenatal) |
| Endemic-only vaccines | JE-1/JE-2 marked `endemicOnly: true` — district-conditional |
| Developmental milestones | 6 age cohorts with key checks and red flags |
| Safety rules | Never invents past vaccinations; catch-up requires pediatrician/PHC verification |

---

## 3. Safety Architecture

### 3.1 Decision-Support Boundaries

All clinical code enforces:

1. **No diagnosis** — Every output includes "not a medical diagnosis" disclaimer
2. **No drug dosages** — Paediatric medication dosing explicitly prohibited
3. **Emergency escalation first** — IMCI red-flag triage runs before any preventive guidance
4. **Consent-gated** — Paediatric features require guardian consent (never pre-checked)
5. **Role-isolated** — Clinical data scoped to patient/guardian accounts only
6. **Audit-logged** — Every consent change, growth log, symptom check, and Predictor view records an `AuditLog` entry

### 3.2 Clinical Review Markers

| File | Review Status | Required Sign-Off |
|------|---------------|-------------------|
| `imciAndTriageRules.js` | Implemented + unit tested | Licensed paediatrician / clinical reviewer |
| `whoGrowthStandards.js` | Implemented + unit tested | Licensed paediatrician / growth specialist |
| `uipSchedule.js` | Implemented + unit tested | Paediatrician / immunization specialist |
| `personalisationService.js` | Implemented + unit tested | Clinical reviewer |
| `doctorPredictorService.js` | Implemented + unit tested | Clinical reviewer |

### 3.3 Known Limitations Requiring Clinician Review

1. **IMCI fever/escalation wording** — needs paediatrician validation for Indian clinical context
2. **Karnataka regional preventive guidance** — needs localization review (EN/KN/HI)
3. **Danger sign threshold ages** — IMCI standard thresholds vs. local protocol variations
4. **Newborn alerts** — `< 3 months` thresholds need neonatologist sign-off
5. **Localized safety phrasing** — Kannada/Hindi translations need clinical review

---

## 4. Test Coverage

**File:** `backend/tests/predictai-personalisation-paediatric.test.js`

| Test | Description | Status |
|------|-------------|--------|
| PAEDIATRIC CLINICAL RULES | All 6 age cohorts, WHO LMS Z-scores, preterm correction, <3m >=38C escalation | PASS |
| PAEDIATRIC PERSONALISATION | Guardian isolation, DPDP §9, oncology distinction | PASS |

**File:** `backend/tests/emergency-access-safeguard.test.js`

| Test | Description | Status |
|------|-------------|--------|
| Emergency access safeguard | Synthetic patient rejection, break-glass rules, zero audit on rejection | PASS (8 tests) |

---

## 5. Governance Checklist (Pre-Pilot)

| # | Item | Owner | Status |
|---|------|-------|--------|
| 1 | Licensed clinician review of IMCI escalation rules (`<3m >=38.0°C`, hypothermia, high fever) | Paediatrician | PENDING |
| 2 | Medical board sign-off on paediatric fever thresholds and danger sign definitions | Medical Board | PENDING |
| 3 | Review of WHO LMS Z-score flag thresholds and ±2 SD bands | Growth Specialist | PENDING |
| 4 | UIP schedule validation against MoHFW current guidelines | Immunization Specialist | PENDING |
| 5 | Karnataka regional preventive guidance review | Regional Health Authority | PENDING |
| 6 | EN/KN/HI safety phrasing and disclaimer translation review | Linguist + Clinician | PENDING |
| 7 | Institutional UAT acceptance for clinical decision-support | QA + Clinical Lead | PENDING |
| 8 | Documentation of clinical disclaimers in patient-facing UI | UX + Legal | PENDING |

---

## 6. Deployment Restrictions

| Environment | Clinical Rules Status |
|-------------|----------------------|
| Development / Test | Enabled with explicit disclaimers; NOT for real patient care |
| Staging | NOT approved without clinical governance sign-off |
| Production | BLOCKED — requires clinical sign-off, institutional agreements, and regulatory review |

---

## 7. Files Audited

| File | Purpose |
|------|---------|
| `backend/src/predictai/clinical/imciAndTriageRules.js` | IMCI paediatric + adult clinical escalation rules |
| `backend/src/predictai/clinical/whoGrowthStandards.js` | WHO MGRS LMS growth Z-scores (0–60 months) |
| `backend/src/predictai/clinical/uipSchedule.js` | MoHFW UIP immunisation schedule + developmental milestones |
| `backend/src/predictai/personalisation/personalisationService.js` | Paediatric consent cards + clinical context |
| `backend/src/predictai/personalisation/doctorPredictorService.js` | Doctor-facing clinical escalation |
| `backend/src/controllers/predictaiController.js` | Clinical endpoints + red-flag triage enforcement |
| `backend/tests/predictai-personalisation-paediatric.test.js` | Paediatric rule regression tests |
| `backend/tests/emergency-access-safeguard.test.js` | Emergency access + synthetic patient protection |
| `docs/PREDICTAI_EXTERNAL_INTEGRATION_BLOCKERS.md` | Clinical governance blocker tracking |

---

## 8. Next Step

Clinical governance sign-off is required before **Stage 5** (live SMS/email delivery) and any pilot patient exposure. The rules are implemented and tested locally but carry explicit "Requires Clinician Sign-Off" markers throughout.
