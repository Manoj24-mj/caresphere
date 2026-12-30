# CareSphere Clinical Governance — Reviewer Package (8-Item Evidence Bundle)

**Date:** 2026-12-18T10:30:00Z
**Status:** REVIEWER PACKAGE COMPLETE — SIGN-OFF STILL BLOCKED (requires qualified clinician action)
**Purpose:** Everything a licensed clinician needs to review and attest each of the 8 pre-pilot checklist items. No approvals have been fabricated; every item below is PENDING human sign-off.

---

## 1. How to Use This Package

1. Review the relevant item sections in `docs/CLINICAL_GOVERNANCE_FINAL_SIGNOFF_REPORT.md` (rules inventory, limitations).
2. Review the evidence checklist below for your assigned item(s).
3. Complete the attestation in Section 5 for each item you sign.
4. Return the signed package to the CareSphere clinical governance owner.
5. Engineering may then record the approved items in `docs/CLINICAL_GOVERNANCE_FINAL_SIGNOFF_REPORT.md`.

**No item may be marked APPROVED without a named licensed reviewer, their attestation, and a source-version reference.**

---

## 2. Reviewer Assignment Matrix

| # | Item | Required Reviewer Role | Reviewer Name (sign) | Review Scope | Evidence Checklist |
|---|------|----------------------|---------------------|--------------|-------------------|
| 1 | IMCI fever/escalation rules | Licensed paediatrician | ____________ | All 10 IMCI rule codes + 3 adult rules in `imciAndTriageRules.js` | [ ] Rules match WHO IMCI Chart Booklet | [ ] Thresholds correct for 0–89 days vs 90+ days | [ ] Emergency actions appropriate for India (108/112) | [ ] No dosage calculation |
| 2 | Paediatric fever thresholds & danger sign definitions | Medical Board | ____________ | `PAEDIATRIC_DANGER_SIGN_DEFINITIONS` and threshold constants | [ ] Danger sign definitions match WHO | [ ] Threshold ages verified | [ ] False reassurance risk assessed | [ ] Unnecessary escalation risk assessed |
| 3 | WHO LMS Z-score flag thresholds | Growth Specialist | ____________ | `whoGrowthStandards.js` — LMS tables, ±2 SD bands, 0–60 months cap | [ ] LMS tables match WHO MGRS | [ ] Z-score bands correct | [ ] Preterm correction only for growth | [ ] Age cap behaviour correct |
| 4 | UIP schedule validation | Immunization Specialist | ____________ | `uipSchedule.js` — 28 child doses + 3 pregnancy doses | [ ] Schedule matches current MoHFW/NHM | [ ] Endemic-only JE handling correct | [ ] Catch-up rules correct | [ ] Milestones red flags correct |
| 5 | Karnataka regional preventive guidance | Regional Health Authority | ____________ | `personalisationService.js` / `doctorPredictorService.js` guidance | [ ] Guidance is Karnataka-appropriate | [ ] Localization (EN/KN/HI) adequate | [ ] No unverified local claims |
| 6 | EN/KN/HI safety phrasing & disclaimer translation | Linguist + Clinician | ____________ | Patient-facing UI disclaimers in `predictai.js` / `predictai.css` | [ ] Disclaimers preserved in all 3 languages | [ ] Translations clinically accurate | [ ] No meaning loss in warnings |
| 7 | Institutional UAT acceptance for clinical decision-support | QA + Clinical Lead | ____________ | Full clinical workflow UAT | [ ] Workflow tested with clinical staff | [ ] No unsafe workflow gaps | [ ] Sign-off date recorded |
| 8 | Documentation of clinical disclaimers in patient-facing UI | UX + Legal | ____________ | `predictai.js`, `nowcastEngine.js`, `timeSeriesEngine.js` | [ ] "Not a medical diagnosis" present on all outputs | [ ] Disclaimer placement compliant | [ ] Legal review complete |

---

## 3. Per-Item Evidence Checklist (Automated Verification Results)

### Item 1 — IMCI Escalation Rules

| Evidence | Result |
|---------|--------|
| File: `backend/src/predictai/clinical/imciAndTriageRules.js` | Present, `CareSphere-Clinical-Safety-v1` |
| Test: `backend/tests/predictai-personalisation-paediatric.test.js` | PASS (10/10 clinical suite) |
| Test: `backend/tests/emergency-access-safeguard.test.js` | PASS (8 tests) |
| Behaviour verified: `< 3 months` + `>= 38.0°C` → `EMERGENCY_IMMEDIATE`, `clinicalReviewRequired: true` | Verified |
| Behaviour verified: danger signs from submitted input only (no fabrication) | Verified |
| Behaviour verified: no paediatric dosage calculation | Verified |

### Item 2 — Fever Thresholds & Danger Sign Definitions

| Evidence | Result |
|---------|--------|
| Constants in `imciAndTriageRules.js` (`PAEDIATRIC_DANGER_SIGN_DEFINITIONS`, thresholds) | Present |
| Test: `predictai-personalisation-paediatric.test.js` | PASS |
| Danger sign codes covered: unable to drink/breastfeed, vomits everything, convulsions, lethargic/unconscious, fast breathing/chest indrawing, severe dehydration, chest pain/pressure | Verified |
| `clinicalReviewRequired` set on all IMCI alerts | Verified |

### Item 3 — WHO Growth Standards (LMS Z-Scores)

| Evidence | Result |
|---------|--------|
| File: `backend/src/predictai/clinical/whoGrowthStandards.js` | Present |
| Source: WHO MGRS 0–60 months via MIT `who-growth-standards` | Documented |
| Features: WFA, LFA, HC-for-age Z-scores; ±2 SD bands; preterm corrected age; 1,856-day age cap | Documented |
| Test: `predictai-personalisation-paediatric.test.js` (age cohorts 0–60 months) | PASS |
| Boundary: > 5 years defers to paediatrician | Verified |

### Item 4 — UIP Schedule

| Evidence | Result |
|---------|--------|
| File: `backend/src/predictai/clinical/uipSchedule.js` | Present |
| 28 child doses across BCG, bOPV, HepB, Pentavalent, fIPV, RVV, PCV, MR, JE (endemic), Vitamin A, DPT boosters, Td | Documented |
| 3 pregnancy doses (Td-1, Td-2, Td Booster) | Documented |
| `endemicOnly` flag on JE-1/JE-2 | Verified |
| Test: `predictai-personalisation-paediatric.test.js` | PASS |
| Catch-up requires paediatrician/ANM verification (no invented history) | Verified |

### Item 5 — Karnataka Regional Guidance

| Evidence | Result |
|---------|--------|
| Files: `personalisationService.js`, `doctorPredictorService.js` | Present |
| Regional guidance present in personalisation | Documented |
| Source version: **Not versioned** — requires Regional Health Authority review | OPEN |
| Risk: non-localized guidance reduces clinical relevance | DOCUMENTED |

### Item 6 — EN/KN/HI Safety Phrasing

| Evidence | Result |
|---------|--------|
| Files: frontend `predictai.js`, `predictai.css` | Present |
| Disclaimers present in patient-facing UI | Documented |
| Translation versions: **Not versioned** — requires Linguist + Clinician review | OPEN |
| Risk: mistranslated disclaimer reduces comprehension | DOCUMENTED |

### Item 7 — Institutional UAT

| Evidence | Result |
|---------|--------|
| Clinical workflow endpoints + rules under `predictaiController.js` | Present |
| QA regression: 10/10 clinical suite, 8 emergency-access tests | PASS |
| Institutional UAT: **NOT PERFORMED** — requires clinical staff participation | OPEN |
| Risk: workflow gaps = unsafe clinical use | DOCUMENTED |

### Item 8 — Disclaimer Documentation

| Evidence | Result |
|---------|--------|
| Files: `predictai.js`, `nowcastEngine.js`, `timeSeriesEngine.js` | Present |
| "Not a medical diagnosis" disclaimer on outputs | Documented |
| UX + Legal review: **NOT PERFORMED** | OPEN |
| Risk: missing disclaimer = patient may mistake estimate for diagnosis | DOCUMENTED |

---

## 4. Blocking Conditions for Production (Unchanged)

- Clinical governance sign-off on items #1–8 by qualified reviewers
- Institutional UAT participation (item #7)
- Translation/legal review completion (items #5, #6, #8)
- Clinical features remain **BLOCKED** in production and **NOT for real patient care** in staging until sign-off

---

## 5. Attestation Template

```
I, <Reviewer Name>, <Credential / Role>, review this CareSphere Clinical Governance
Reviewer Package for item(s) <1-8> as of <date>.

Source versions reviewed:
- CareSphere-Clinical-Safety-v1 (IMCI, growth, personalisation)
- MoHFW-UIP-NIS-v1 (UIP schedule)

I confirm that:
[ ] The rules and thresholds match the cited authoritative sources for my scope
[ ] The behaviour evidence in Section 3 was reviewed and is accurate for my scope
[ ] Known limitations in Section 6 of the sign-off report are acceptable for the intended population
[ ] I have no unresolved safety concern for my assigned scope

Attestation: <SIGN> / <DATE> / <CREDENTIAL NUMBER>
```

---

## 6. Next Step

Clinical governance sign-off requires qualified human reviewers. Engineering will record approved items only after receiving the completed, signed package. No clinical feature may be exposed to real patients before then.