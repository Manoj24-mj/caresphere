# CareSphere Stage 5 — Clinical Governance Master Report & Review Checklist

**Date:** 2026-12-18T08:43:00Z
**Status:** Rules implemented + unit tested — **NOT clinically signed off**
**Branch:** main

---

## 1. Clinical Decision-Support Boundaries (Non-Negotiable)

All PredictAI clinical code enforces:

1. **No medical diagnosis** — Every output includes explicit "not a medical diagnosis" disclaimer
2. **No drug dosages** — Paediatric medication dosing explicitly prohibited ("CareSphere PredictAI never calculates or prescribes paediatric medication dosages")
3. **Emergency escalation first** — IMCI red-flag triage runs before any preventive/seasonal guidance
4. **Consent-gated** — Paediatric features require guardian consent (never pre-checked)
5. **Role-isolated** — Clinical data scoped to patient/guardian accounts only
6. **Audit-logged** — Every consent change, growth log, symptom check, Predictor view records an AuditLog entry

---

## 2. Clinical Rules Inventory

### 2.1 IMCI Paediatric Escalation Rules

**File:** `backend/src/predictai/clinical/imciAndTriageRules.js`
**Source:** WHO Integrated Management of Childhood Illness (IMCI) Chart Booklet Guidelines
**Version:** `CareSphere-Clinical-Safety-v1 (Requires Clinician Sign-Off)`

| Rule Code | Condition | Severity | Age Range | Action |
|-----------|-----------|----------|-----------|--------|
| `YOUNG_INFANT_FEVER_GE_38C` | Infant < 3 months, fever >= 38.0°C | EMERGENCY_IMMEDIATE | 0–89 days | Immediate emergency hospital assessment; call 108/112 |
| `YOUNG_INFANT_HYPOTHERMIA` | Infant < 3 months, temp < 35.5°C | EMERGENCY_IMMEDIATE | 0–89 days | Keep warm during transport; urgent hospital evaluation |
| `HIGH_PAEDIATRIC_FEVER` | Child >= 3 months, fever >= 39.5°C | URGENT_SAME_DAY | 90–6574 days | Prompt paediatrician evaluation today |
| `IMCI_UNABLE_TO_DRINK_OR_BREASTFEED` | Danger sign | EMERGENCY_IMMEDIATE | 0–18 years | Call 108/112 or nearest emergency hospital |
| `IMCI_VOMITS_EVERYTHING` | Danger sign | EMERGENCY_IMMEDIATE | 0–18 years | Call 108/112 or nearest emergency hospital |
| `IMCI_CONVULSIONS` | Danger sign | EMERGENCY_IMMEDIATE | 0–18 years | Call 108/112 or nearest emergency hospital |
| `IMCI_LETHARGIC_OR_UNCONSCIOUS` | Danger sign | EMERGENCY_IMMEDIATE | 0–18 years | Call 108/112 or nearest emergency hospital |
| `IMCI_FAST_BREATHING_OR_CHEST_INDRAWING` | Danger sign | EMERGENCY_IMMEDIATE | 0–5 years | Call 108/112 or nearest emergency hospital |
| `IMCI_SEVERE_DEHYDRATION_SIGNS` | Danger sign | EMERGENCY_IMMEDIATE | 0–18 years | Call 108/112 or nearest emergency hospital |
| `IMCI_CHEST_PAIN_OR_PRESSURE` | Danger sign | EMERGENCY_IMMEDIATE | 0–18 years | Call 108/112 or nearest emergency hospital |

**Adult rules:** `ADULT_EMERGENCY_SYMPTOMS`, `FEBRILE_IMMUNOSUPPRESSION_PROTOCOL`, `PRIOR_CANCER_HISTORY_FEVER`

**Safety guarantees:**
- All IMCI alerts set `clinicalReviewRequired: true`
- Danger signs triggered **strictly from submitted user input** — no fabrication
- Infant fever threshold `< 3 months >= 38.0°C` is an **immediate emergency**
- Prematurity note when gestational age < 37 weeks (adjusted milestones guidance only)
- **Never** calculates or prescribes paediatric medication dosages

### 2.2 WHO Growth Standards (LMS Z-Scores)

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

### 2.3 Universal Immunisation Programme (UIP) Schedule

**File:** `backend/src/predictai/clinical/uipSchedule.js`
**Source:** MoHFW, National Health Mission — Universal Immunization Programme (UIP)
**Version:** `MoHFW-UIP-NIS-v1`

| Item | Detail |
|------|--------|
| Child age groups | 6 cohorts (Newborn through Adolescent, 0–18 years) |
| Child vaccine doses | 28 doses across BCG, bOPV, HepB, Pentavalent, fIPV, RVV, PCV, MR, JE (endemic only), Vitamin A, DPT boosters, Td |
| Pregnancy doses | Td-1, Td-2, Td Booster (antenatal) |
| Endemic-only vaccines | JE-1/JE-2 marked `endemicOnly: true` — district-conditional |
| Developmental milestones | 6 age cohorts with key checks and red flags |
| Safety rules | Never invents past vaccinations; catch-up requires pediatrician/ANM verification |

---

## 3. Files Under Clinical Governance

| File | Purpose | Review Status | Required Sign-Off |
|------|---------|---------------|-------------------|
| `backend/src/predictai/clinical/imciAndTriageRules.js` | IMCI paediatric + adult clinical escalation rules | Implemented + unit tested | Licensed paediatrician / clinical reviewer |
| `backend/src/predictai/clinical/whoGrowthStandards.js` | WHO MGRS LMS growth Z-scores (0–60 months) | Implemented + unit tested | Licensed paediatrician / growth specialist |
| `backend/src/predictai/clinical/uipSchedule.js` | MoHFW UIP immunisation schedule + developmental milestones | Implemented + unit tested | Paediatrician / immunization specialist |
| `backend/src/predictai/personalisation/personalisationService.js` | Paediatric consent cards + clinical context | Implemented + unit tested | Clinical reviewer |
| `backend/src/predictai/personalisation/doctorPredictorService.js` | Doctor-facing clinical escalation | Implemented + unit tested | Clinical reviewer |
| `backend/src/controllers/predictaiController.js` | Clinical endpoints + red-flag triage enforcement | Implemented + unit tested | Clinical reviewer |
| `backend/tests/predictai-personalisation-paediatric.test.js` | Paediatric rule regression tests | PASS | QA |
| `backend/tests/emergency-access-safeguard.test.js` | Emergency access + synthetic patient protection | PASS (8 tests) | QA |

---

## 4. Test Coverage

| Test File | Tests | Description | Status |
|-----------|-------|-------------|--------|
| `backend/tests/predictai-personalisation-paediatric.test.js` | PAEDIATRIC CLINICAL RULES | All 6 age cohorts, WHO LMS Z-scores, preterm correction, <3m >=38C escalation | PASS |
| `backend/tests/predictai-personalisation-paediatric.test.js` | PAEDIATRIC PERSONALISATION | Guardian isolation, DPDP §9, oncology distinction | PASS |
| `backend/tests/emergency-access-safeguard.test.js` | Emergency access safeguard | Synthetic patient rejection, break-glass rules, zero audit on rejection | PASS (8 tests) |

---

## 5. Known Limitations Requiring Clinician Review

1. **IMCI fever/escalation wording** — needs paediatrician validation for Indian clinical context
2. **Karnataka regional preventive guidance** — needs localization review (EN/KN/HI)
3. **Danger sign threshold ages** — IMCI standard thresholds vs. local protocol variations
4. **Newborn alerts** — `< 3 months` thresholds need neonatologist sign-off
5. **Localized safety phrasing** — Kannada/Hindi translations need clinical review
6. **UIP schedule currency** — validate against latest MoHFW guidelines (may have changed since MoHFW-UIP-NIS-v1)

---

## 6. Pre-Pilot Governance Checklist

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

## 7. Deployment Restrictions by Environment

| Environment | Clinical Rules Status |
|-------------|----------------------|
| Development / Test | Enabled with explicit disclaimers; **NOT for real patient care** |
| Staging | **NOT approved** without clinical governance sign-off |
| Production | **BLOCKED** — requires clinical sign-off, institutional agreements, and regulatory review |

---

## 8. Next Step

**Clinical governance sign-off is required before any pilot patient exposure or production rollout.** The rules are implemented and tested locally but carry explicit "Requires Clinician Sign-Off" markers throughout. No clinical feature should be exposed to real patients until a qualified clinician reviews and signs off on items #1–8 in Section 6.
