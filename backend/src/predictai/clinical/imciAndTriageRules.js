"use strict";

/**
 * CareSphere PredictAI — Clinical Safety, IMCI Paediatric Escalation & Condition Rules
 *
 * SAFETY NOTICE:
 * Decision-support rules only — NOT a medical diagnosis, prescription engine, or
 * replacement for a qualified physician or emergency services (108 / 112).
 * All red-flag escalation criteria require qualified clinician sign-off before
 * clinical production rollout.
 */

const CLINICAL_RULES_VERSION = "CareSphere-Clinical-Safety-v1 (Requires Clinician Sign-Off)";
const IMCI_SOURCE = "WHO Integrated Management of Childhood Illness (IMCI) Chart Booklet Guidelines";

const PAEDIATRIC_DANGER_SIGN_DEFINITIONS = Object.freeze([
  { code: "UNABLE_TO_DRINK_OR_BREASTFEED", label: "Unable to drink, suck, or breastfeed", minAgeDays: 0, maxAgeDays: 6574, urgent: true },
  { code: "VOMITS_EVERYTHING", label: "Vomiting everything taken by mouth", minAgeDays: 0, maxAgeDays: 6574, urgent: true },
  { code: "CONVULSIONS", label: "Fits, seizures, or convulsions", minAgeDays: 0, maxAgeDays: 6574, urgent: true },
  { code: "LETHARGIC_OR_UNCONSCIOUS", label: "Abnormally sleepy, lethargic, difficult to wake, or unconscious", minAgeDays: 0, maxAgeDays: 6574, urgent: true },
  { code: "FAST_BREATHING_OR_CHEST_INDRAWING", label: "Fast breathing (>60/min in <2m, rapid labored breathing) or severe chest in-drawing", minAgeDays: 0, maxAgeDays: 1825, urgent: true },
  { code: "SEVERE_DEHYDRATION_SIGNS", label: "Sunken eyes, no tears, very dry mouth, or no urine for >6–8 hours", minAgeDays: 0, maxAgeDays: 6574, urgent: true },
  { code: "CHEST_PAIN_OR_PRESSURE", label: "Chest pain or severe breathing difficulty", minAgeDays: 0, maxAgeDays: 6574, urgent: true }
]);

const ADULT_URGENT_SYMPTOMS = Object.freeze([
  { code: "CHEST_PAIN_OR_PRESSURE", label: "Chest pain, pressure, or radiating discomfort" },
  { code: "BREATHING_DIFFICULTY", label: "Severe shortness of breath or difficulty speaking in full sentences" },
  { code: "FAST_BREATHING_OR_CHEST_INDRAWING", label: "Fast or laboured breathing" },
  { code: "CONFUSION_OR_FAINTING", label: "Sudden confusion, fainting, or severe dizziness" },
  { code: "LETHARGIC_OR_UNCONSCIOUS", label: "Unusually drowsy, lethargic, or hard to wake" },
  { code: "UNABLE_TO_DRINK_OR_BREASTFEED", label: "Unable to drink fluids or keep water down" },
  { code: "VOMITS_EVERYTHING", label: "Vomiting everything taken by mouth" },
  { code: "PERSISTENT_BLEEDING", label: "Unexplained bleeding, petechiae, or blood in vomit/stool" }
]);

function normalizeList(items) {
  if (!Array.isArray(items)) return [];
  return items.map(s => String(s || "").trim().toUpperCase()).filter(Boolean);
}

/**
 * Evaluates mandatory paediatric emergency escalation rules before any preventive
 * or seasonal guidance is ranked.
 */
function evaluatePaediatricEscalation({ ageDays, feverCelsius = null, dangerSigns = [], gestationalWeeks = null }) {
  const alerts = [];
  const normalizedSigns = new Set(normalizeList(dangerSigns));
  const temp = typeof feverCelsius === "number" && Number.isFinite(feverCelsius) ? feverCelsius : null;

  // Mandatory clinical rule: Infant under 3 months (~90 days) with fever >= 38.0 C
  if (typeof ageDays === "number" && ageDays < 90 && temp !== null && temp >= 38.0) {
    alerts.push({
      severity: "EMERGENCY_IMMEDIATE",
      code: "YOUNG_INFANT_FEVER_GE_38C",
      title: "Immediate Emergency Paediatric Assessment Required",
      summary: `A temperature of ${temp.toFixed(1)}°C in a baby under 3 months requires immediate emergency hospital evaluation. Call 108 / 112 or go to the nearest emergency department immediately.`,
      action: "Seek urgent in-person hospital/paediatric assessment now. Do not wait for symptoms to improve and do not give unprescribed fever medication doses.",
      source: IMCI_SOURCE,
      clinicalReviewRequired: true
    });
  }

  // Young infant hypothermia (< 35.5 C in < 90 days)
  if (typeof ageDays === "number" && ageDays < 90 && temp !== null && temp > 0 && temp < 35.5) {
    alerts.push({
      severity: "EMERGENCY_IMMEDIATE",
      code: "YOUNG_INFANT_HYPOTHERMIA",
      title: "Immediate Emergency Assessment Required (Low Body Temperature)",
      summary: `A low temperature of ${temp.toFixed(1)}°C in an infant under 3 months is a danger sign requiring urgent emergency care.`,
      action: "Keep the baby warm during immediate transport and seek urgent hospital evaluation (108 / 112).",
      source: IMCI_SOURCE,
      clinicalReviewRequired: true
    });
  }

  // Infant/child >= 3 months with high fever >= 39.5 C
  if (typeof ageDays === "number" && ageDays >= 90 && temp !== null && temp >= 39.5) {
    alerts.push({
      severity: "URGENT_SAME_DAY",
      code: "HIGH_PAEDIATRIC_FEVER",
      title: "Prompt Paediatric Evaluation Advised for High Fever",
      summary: `Reported temperature of ${temp.toFixed(1)}°C requires prompt medical evaluation by a paediatrician today.`,
      action: "Contact your paediatrician promptly; escalate to 108 / ED if any danger sign develops.",
      source: IMCI_SOURCE,
      clinicalReviewRequired: true
    });
  }

  // IMCI general danger signs — triggers strictly from submitted signs without fabrication
  for (const def of PAEDIATRIC_DANGER_SIGN_DEFINITIONS) {
    if (normalizedSigns.has(def.code)) {
      alerts.push({
        severity: "EMERGENCY_IMMEDIATE",
        code: `IMCI_${def.code}`,
        triggeredCode: def.code,
        triggeredByAnswer: def.label,
        title: "Emergency Warning Sign Detected",
        summary: `You reported: "${def.label}". Seek emergency medical care immediately.`,
        action: "Call 108 / 112 or take the child to the nearest emergency hospital right away.",
        source: IMCI_SOURCE,
        clinicalReviewRequired: true
      });
    }
  }

  const prematurityNote = typeof gestationalWeeks === "number" && gestationalWeeks > 0 && gestationalWeeks < 37
    ? `Premature birth documented (${gestationalWeeks} weeks gestation). Discuss adjusted developmental milestones and lower fever/respiratory thresholds directly with your neonatologist or paediatrician.`
    : null;

  return {
    hasImmediateEmergency: alerts.some(a => a.severity === "EMERGENCY_IMMEDIATE"),
    hasUrgentAlert: alerts.length > 0,
    alerts,
    prematurityNote,
    dosePolicyNote: "CareSphere PredictAI never calculates or prescribes paediatric medication dosages. Confirm all medicine doses with a qualified paediatrician."
  };
}

/**
 * Evaluates structured adult/oncology/chronic context without making false assumptions
 * (e.g., past cancer history alone is never assumed to equal active immunosuppression).
 */
function evaluateAdultClinicalEscalation({
  ageYears = null,
  chronicConditions = "",
  clinicalContext = null,
  feverCelsius = null,
  symptoms = [],
  dangerSigns = []
}) {
  const alerts = [];
  const normalizedSymptoms = new Set(normalizeList([...symptoms, ...dangerSigns]));
  const temp = typeof feverCelsius === "number" && Number.isFinite(feverCelsius) ? feverCelsius : null;
  const chronicLower = String(chronicConditions || "").toLowerCase();

  const hasUrgentSymptom = ADULT_URGENT_SYMPTOMS.filter(item => normalizedSymptoms.has(item.code));
  if (hasUrgentSymptom.length > 0) {
    alerts.push({
      severity: "EMERGENCY_IMMEDIATE",
      code: "ADULT_EMERGENCY_SYMPTOMS",
      triggeredCode: hasUrgentSymptom.map(i => i.code).join(","),
      triggeredByAnswer: hasUrgentSymptom.map(i => i.label).join("; "),
      title: "Emergency Medical Attention Needed",
      summary: `You reported: ${hasUrgentSymptom.map(i => i.label).join("; ")}. Seek emergency medical care immediately.`,
      action: "Call 108 / 112 or go to the nearest emergency hospital immediately. Do not wait for symptoms to get worse.",
      source: CLINICAL_RULES_VERSION
    });
  }

  const hasPriorCancerHistory = Boolean(
    clinicalContext?.hasPriorCancerHistory || /\b(cancer|carcinoma|leukemia|lymphoma|oncology|malignancy)\b/i.test(chronicLower)
  );
  const activeImmunosuppressed = Boolean(
    clinicalContext?.inActiveCancerTreatment || clinicalContext?.documentedImmunosuppression
  );
  const hasFever = temp !== null ? temp >= 38.0 : normalizedSymptoms.has("FEVER");

  // Crucial safety distinction: Active oncology/immunosuppression vs past non-active cancer history
  if (activeImmunosuppressed && hasFever) {
    alerts.push({
      severity: "EMERGENCY_IMMEDIATE",
      code: "FEBRILE_IMMUNOSUPPRESSION_PROTOCOL",
      title: "Urgent Oncology / Immunosuppression Fever Alert",
      summary: "Documented active cancer treatment or immunosuppression with fever requires urgent assessment per oncology febrile-neutropenia protocols.",
      action: "Contact your treating oncology team immediately, follow their emergency fever instructions, and seek urgent ED evaluation without delay.",
      source: CLINICAL_RULES_VERSION
    });
  } else if (hasPriorCancerHistory && !activeImmunosuppressed && hasFever) {
    alerts.push({
      severity: "PROMPT_CLINICIAN_REVIEW",
      code: "PRIOR_CANCER_HISTORY_FEVER",
      title: "Fever With Documented Prior Cancer History",
      summary: "Your records show a past cancer history, with no active chemotherapy or immunosuppression currently documented. A historical diagnosis alone does not confirm current immune suppression.",
      action: "Contact your physician/oncology follow-up clinic promptly regarding fever during local infectious season, and clarify whether you are currently on any immune-affecting therapy.",
      source: CLINICAL_RULES_VERSION
    });
  }

  return {
    hasImmediateEmergency: alerts.some(a => a.severity === "EMERGENCY_IMMEDIATE"),
    hasPriorCancerHistory,
    activeImmunosuppressed,
    isElderly: typeof ageYears === "number" && ageYears >= 60,
    alerts
  };
}

module.exports = {
  CLINICAL_RULES_VERSION,
  IMCI_SOURCE,
  PAEDIATRIC_DANGER_SIGN_DEFINITIONS,
  ADULT_URGENT_SYMPTOMS,
  evaluatePaediatricEscalation,
  evaluateAdultClinicalEscalation
};
