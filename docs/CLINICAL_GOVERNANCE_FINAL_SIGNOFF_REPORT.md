# CareSphere Workstream 5 — Clinical Governance Final Sign-off Report

**Date:** 2026-12-18T09:05:00Z
**Status:** Rules implemented + unit tested — CLINICAL SIGN-OFF BLOCKED (qualified clinician review required)
**Scope:** All 8 pre-pilot checklist items documented for clinician review

---

## 1. Clinical Decision-Support Boundaries (Non-Negotiable)

All PredictAI clinical code enforces:

1. **No medical diagnosis** — Every output includes explicit "not a medical diagnosis" disclaimer
2. **No drug dosages** — Paediatric medication dosing explicitly prohibited
3. **Emergency escalation first** — IMCI red-flag triage runs before any preventive/seasonal guidance
4. **Consent-gated** — Paediatric features require guardian consent (never pre-checked)
5. **Role-isolated** — Clinical data scoped to patient/guardian accounts only
6. **Audit-logged** — Every consent change, growth log, symptom check, Predictor view records an AuditLog entry

---

## 2. Clinical Sign-off Matrix — All 8 Items PENDING

| # | Item | Rule ID | Implementation | Reference Source | Source Version | Intended Population | Clinical Risk | Reviewer Requirement | Approval Status |
|---|------|---------|---------------|-----------------|----------------|-------------------|---------------|---------------------|-----------------|
| 1 | IMCI fever/escalation rules | `YOUNG_INFANT_FEVER_GE_38C`, `YOUNG_INFANT_HYPOTHERMIA`, `HIGH_PAEDIATRIC_FEVER`, danger signs | `imciAndTriageRules.js` — `evaluatePaediatricEscalation()` | WHO IMCI Chart Booklet Guidelines | CareSphere-Clinical-Safety-v1 | Paediatric (0–18 years) | HIGH — missed escalation = delayed emergency care | Licensed paediatrician | PENDING |
| 2 | Paediatric fever thresholds and danger sign definitions | `IMCI_UNABLE_TO_DRINK_OR_BREASTFEED`, `IMCI_VOMITS_EVERYTHING`, `IMCI_CONVULSIONS`, `IMCI_LETHARGIC_OR_UNCONSCIOUS`, `IMCI_FAST_BREATHING_OR_CHEST_INDRAWING`, `IMCI_SEVERE_DEHYDRATION_SIGNS`, `IMCI_CHEST_PAIN_OR_PRESSURE` | `imciAndTriageRules.js` — `PAEDIATRIC_DANGER_SIGN_DEFINITIONS` | WHO IMCI Chart Booklet Guidelines | CareSphere-Clinical-Safety-v1 | Paediatric (0–18 years) | HIGH — incorrect thresholds = false reassurance or unnecessary escalation | Medical Board | PENDING |
| 3 | WHO LMS Z-score flag thresholds and ±2 SD bands | Weight-for-age, length/height-for-age, head circumference-for-age Z-scores | `whoGrowthStandards.js` — `evaluatePediatricGrowth()` | WHO Child Growth Standards (MGRS LMS Tables via MIT who-growth-standards) | WHO MGRS 0–60 months | Paediatric (0–5 years) | MEDIUM — incorrect Z-score bands = missed growth faltering or false alarm | Growth Specialist | PENDING |
| 4 | UIP schedule validation | 28 child doses (BCG, bOPV, HepB, Pentavalent, fIPV, RVV, PCV, MR, JE endemic, Vitamin A, DPT boosters, Td) + pregnancy Td doses | `uipSchedule.js` — `UIP_CHILD_DOSES`, `UIP_PREGNANCY_DOSES` | MoHFW, NHM — Universal Immunization Programme | MoHFW-UIP-NIS-v1 | Children 0–18 years + pregnant women | MEDIUM — outdated schedule = missed or mistimed vaccination | Immunization Specialist | PENDING |
| 5 | Karnataka regional preventive guidance | Regional preventive guidance in PredictAI personalisation | `personalisationService.js`, `doctorPredictorService.js` | Karnataka state health guidelines | Not versioned | Karnataka residents | MEDIUM — non-localized guidance = reduced clinical relevance | Regional Health Authority | PENDING |
| 6 | EN/KN/HI safety phrasing and disclaimer translation | Clinical disclaimers in patient-facing UI | Frontend `predictai.js` disclaimers, `predictai.css` styling | Not applicable | Not versioned | Kannada/Hindi/English speakers | LOW — mistranslated disclaimer = reduced patient comprehension | Linguist + Clinician | PENDING |
| 7 | Institutional UAT acceptance for clinical decision-support | Full clinical workflow UAT | All clinical rule files + controller endpoints | Not applicable | Not versioned | Clinical staff + patients | MEDIUM — workflow gaps = unsafe clinical use | QA + Clinical Lead | PENDING |
| 8 | Documentation of clinical disclaimers in patient-facing UI | "not a medical diagnosis" disclaimers on all PredictAI outputs | `predictai.js` frontend, `nowcastEngine.js`, `timeSeriesEngine.js` | Not applicable | Not versioned | All patients | LOW — missing disclaimer = patient may mistake statistical estimate for diagnosis | UX + Legal | PENDING |

---

## 3. Clinical Rules Inventory

### 3.1 IMCI Paediatric Escalation Rules

**File:** `backend/src/predictai/clinical/imciAndTriageRules.js`
**Version:** `CareSphere-Clinical-Safety-v1 (Requires Clinician Sign-Off)`
**Source:** WHO Integrated Management of Childhood Illness (IMCI) Chart Booklet Guidelines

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
- Danger signs triggered strictly from submitted user input — no fabrication
- Infant fever threshold `< 3 months >= 38.0°C` is an immediate emergency
- Prematurity note when gestational age < 37 weeks (adjusted milestones guidance only)
- **Never** calculates or prescribes paediatric medication dosages

### 3.2 WHO Growth Standards (LMS Z-Scores)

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

### 3.3 Universal Immunisation Programme (UIP) Schedule

**File:** `backend/src/predictai/clinical/uipSchedule.js`
**Source:** MoHFW, NHM — Universal Immunization Programme (UIP)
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

## 4. Files Under Clinical Governance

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

## 5. Test Coverage

| Test File | Tests | Description | Status |
|-----------|-------|-------------|--------|
| `predictai-personalisation-paediatric.test.js` | Paediatric clinical rules | All 6 age cohorts, WHO LMS Z-scores, preterm correction, <3m >=38C escalation | PASS |
| `predictai-personalisation-paediatric.test.js` | Paediatric personalisation | Guardian isolation, DPDP §9, oncology distinction | PASS |
| `emergency-access-safeguard.test.js` | Emergency access safeguard | Synthetic patient rejection, break-glass rules, zero audit on rejection | PASS (8 tests) |

---

## 6. Known Limitations Requiring Clinician Review

1. **IMCI fever/escalation wording** — needs paediatrician validation for Indian clinical context
2. **Karnataka regional preventive guidance** — needs localization review (EN/KN/HI)
3. **Danger sign threshold ages** — IMCI standard thresholds vs. local protocol variations
4. **Newborn alerts** — `< 3 months` thresholds need neonatologist sign-off
5. **Localized safety phrasing** — Kannada/Hindi translations need clinical review
6. **UIP schedule currency** — validate against latest MoHFW guidelines (may have changed since MoHFW-UIP-NIS-v1)

---

## 7. Deployment Restrictions by Environment

| Environment | Clinical Rules Status |
|-------------|----------------------|
| Development / Test | Enabled with explicit disclaimers; **NOT for real patient care** |
| Staging | **NOT approved** without clinical governance sign-off |
| Production | **BLOCKED** — requires clinical sign-off, institutional agreements, and regulatory review |

---

## 8. Next Step

**Clinical governance sign-off is required before any pilot patient exposure or production rollout.** Items #1–8 above are all PENDING qualified human review. No clinical feature should be exposed to real patients until a qualified clinician reviews and signs off on each item. No medical thresholds or recommendations have been invented or altered by engineering — all rules reference established WHO/MoHFW sources.
