"use strict";

/**
 * CareSphere PredictAI — India Universal Immunization Programme (UIP) Reference Rules
 * Source reference: Ministry of Health & Family Welfare (MoHFW), National Health Mission (NHM)
 * NOTE: Decision-support reference only. Endemic vaccines (e.g., JE) depend on district guidance;
 * patients/guardians must confirm final schedules and catch-up doses with a pediatrician/ANM.
 */

const UIP_SCHEDULE_VERSION = "MoHFW-UIP-NIS-v1";
const UIP_SOURCE_CITATION = "Ministry of Health & Family Welfare (MoHFW), National Health Mission — Universal Immunization Programme (UIP)";

const CHILD_AGE_GROUPS = Object.freeze([
  { id: "NEWBORN", label: "Newborn (0–28 days)", minDays: 0, maxDays: 28 },
  { id: "INFANT", label: "Infant (1–12 months)", minDays: 29, maxDays: 365 },
  { id: "TODDLER", label: "Toddler (1–3 years)", minDays: 366, maxDays: 1095 },
  { id: "PRESCHOOL", label: "Preschool child (3–5 years)", minDays: 1096, maxDays: 1825 },
  { id: "SCHOOL_AGE", label: "School-age child (6–12 years)", minDays: 1826, maxDays: 4745 },
  { id: "ADOLESCENT", label: "Adolescent (13–17 years)", minDays: 4746, maxDays: 6574 }
]);

const UIP_CHILD_DOSES = Object.freeze([
  { code: "BCG", label: "BCG", targetAgeLabel: "At birth (up to 1 year if missed)", targetDays: 0, windowMaxDays: 365, diseases: ["Childhood Tuberculosis"] },
  { code: "BOPV_0", label: "bOPV-0 (Birth Dose)", targetAgeLabel: "At birth (within 15 days)", targetDays: 0, windowMaxDays: 15, diseases: ["Poliomyelitis"] },
  { code: "HEPB_BIRTH", label: "Hepatitis B (Birth Dose)", targetAgeLabel: "At birth (within 24 hours)", targetDays: 0, windowMaxDays: 1, diseases: ["Hepatitis B"] },

  { code: "BOPV_1", label: "bOPV-1", targetAgeLabel: "6 weeks", targetDays: 42, windowMaxDays: 1825, diseases: ["Poliomyelitis"] },
  { code: "PENTAVALENT_1", label: "Pentavalent-1 (DPT+HepB+Hib)", targetAgeLabel: "6 weeks", targetDays: 42, windowMaxDays: 365, diseases: ["Diphtheria", "Pertussis", "Tetanus", "Hepatitis B", "Hib"] },
  { code: "FIPV_1", label: "fIPV-1", targetAgeLabel: "6 weeks", targetDays: 42, windowMaxDays: 365, diseases: ["Poliomyelitis"] },
  { code: "RVV_1", label: "Rotavirus (RVV-1)", targetAgeLabel: "6 weeks", targetDays: 42, windowMaxDays: 365, diseases: ["Rotavirus Diarrhea"] },
  { code: "PCV_1", label: "PCV-1", targetAgeLabel: "6 weeks", targetDays: 42, windowMaxDays: 365, diseases: ["Pneumococcal Pneumonia & Meningitis"] },

  { code: "BOPV_2", label: "bOPV-2", targetAgeLabel: "10 weeks", targetDays: 70, windowMaxDays: 1825, diseases: ["Poliomyelitis"] },
  { code: "PENTAVALENT_2", label: "Pentavalent-2 (DPT+HepB+Hib)", targetAgeLabel: "10 weeks", targetDays: 70, windowMaxDays: 365, diseases: ["Diphtheria", "Pertussis", "Tetanus", "Hepatitis B", "Hib"] },
  { code: "RVV_2", label: "Rotavirus (RVV-2)", targetAgeLabel: "10 weeks", targetDays: 70, windowMaxDays: 365, diseases: ["Rotavirus Diarrhea"] },

  { code: "BOPV_3", label: "bOPV-3", targetAgeLabel: "14 weeks", targetDays: 98, windowMaxDays: 1825, diseases: ["Poliomyelitis"] },
  { code: "PENTAVALENT_3", label: "Pentavalent-3 (DPT+HepB+Hib)", targetAgeLabel: "14 weeks", targetDays: 98, windowMaxDays: 365, diseases: ["Diphtheria", "Pertussis", "Tetanus", "Hepatitis B", "Hib"] },
  { code: "FIPV_2", label: "fIPV-2", targetAgeLabel: "14 weeks", targetDays: 98, windowMaxDays: 365, diseases: ["Poliomyelitis"] },
  { code: "RVV_3", label: "Rotavirus (RVV-3)", targetAgeLabel: "14 weeks", targetDays: 98, windowMaxDays: 365, diseases: ["Rotavirus Diarrhea"] },
  { code: "PCV_2", label: "PCV-2", targetAgeLabel: "14 weeks", targetDays: 98, windowMaxDays: 365, diseases: ["Pneumococcal Pneumonia & Meningitis"] },

  { code: "MR_1", label: "Measles-Rubella (MR-1)", targetAgeLabel: "9–11 months", targetDays: 270, windowMaxDays: 1825, diseases: ["Measles", "Rubella"] },
  { code: "PCV_BOOSTER", label: "PCV Booster", targetAgeLabel: "9–11 months", targetDays: 270, windowMaxDays: 730, diseases: ["Pneumococcal Disease"] },
  { code: "FIPV_3", label: "fIPV-3", targetAgeLabel: "9–11 months", targetDays: 270, windowMaxDays: 1825, diseases: ["Poliomyelitis"] },
  { code: "JE_1", label: "JE-1 (Endemic Districts Only)", targetAgeLabel: "9–11 months (district-conditional)", targetDays: 270, windowMaxDays: 5475, endemicOnly: true, diseases: ["Japanese Encephalitis"] },
  { code: "VITAMIN_A_1", label: "Vitamin A (1st Dose)", targetAgeLabel: "9 months", targetDays: 270, windowMaxDays: 1825, diseases: ["Vitamin A Deficiency"] },

  { code: "MR_2", label: "Measles-Rubella (MR-2)", targetAgeLabel: "16–24 months", targetDays: 485, windowMaxDays: 1825, diseases: ["Measles", "Rubella"] },
  { code: "JE_2", label: "JE-2 (Endemic Districts Only)", targetAgeLabel: "16–24 months (district-conditional)", targetDays: 485, windowMaxDays: 5475, endemicOnly: true, diseases: ["Japanese Encephalitis"] },
  { code: "DPT_BOOSTER_1", label: "DPT Booster-1", targetAgeLabel: "16–24 months", targetDays: 485, windowMaxDays: 2555, diseases: ["Diphtheria", "Pertussis", "Tetanus"] },
  { code: "BOPV_BOOSTER", label: "bOPV Booster", targetAgeLabel: "16–24 months", targetDays: 485, windowMaxDays: 1825, diseases: ["Poliomyelitis"] },

  { code: "DPT_BOOSTER_2", label: "DPT Booster-2", targetAgeLabel: "5–6 years", targetDays: 1825, windowMaxDays: 2555, diseases: ["Diphtheria", "Pertussis", "Tetanus"] },
  { code: "TD_10Y", label: "Td (10 Years)", targetAgeLabel: "10 years", targetDays: 3650, windowMaxDays: 5475, diseases: ["Tetanus", "Diphtheria"] },
  { code: "TD_16Y", label: "Td (16 Years)", targetAgeLabel: "16 years", targetDays: 5840, windowMaxDays: 6574, diseases: ["Tetanus", "Diphtheria"] }
]);

const UIP_PREGNANCY_DOSES = Object.freeze([
  { code: "TD_1_ANC", label: "Td-1 (Antenatal)", timing: "Early in pregnancy at first ANC visit", diseases: ["Maternal & Neonatal Tetanus"] },
  { code: "TD_2_ANC", label: "Td-2 (Antenatal)", timing: "Minimum 4 weeks after Td-1", diseases: ["Maternal & Neonatal Tetanus"] },
  { code: "TD_BOOSTER_ANC", label: "Td Booster (Antenatal)", timing: "If 2 Td/TT doses were received in a prior pregnancy within the last 3 years", diseases: ["Maternal & Neonatal Tetanus"] }
]);

function computeAgeMetrics(dateOfBirth, referenceDate = new Date()) {
  if (!dateOfBirth) {
    return { known: false, ageDays: null, ageMonths: null, ageYears: null, isMinor: null, ageGroup: null };
  }
  const dob = new Date(dateOfBirth);
  if (Number.isNaN(dob.getTime()) || dob > referenceDate) {
    return { known: false, ageDays: null, ageMonths: null, ageYears: null, isMinor: null, ageGroup: null };
  }
  const ageDays = Math.max(0, Math.floor((referenceDate.getTime() - dob.getTime()) / 86400000));
  const ageMonths = Number((ageDays / 30.4375).toFixed(1));
  const ageYears = Number((ageDays / 365.25).toFixed(2));
  const isMinor = ageYears < 18;

  let ageGroup;
  if (!isMinor) {
    ageGroup = ageYears >= 60
      ? { id: "ELDERLY", label: "Elderly adult (60+ years)" }
      : { id: "ADULT", label: "Adult (18–59 years)" };
  } else {
    ageGroup = CHILD_AGE_GROUPS.find(g => ageDays >= g.minDays && ageDays <= g.maxDays)
      || CHILD_AGE_GROUPS[CHILD_AGE_GROUPS.length - 1];
  }

  return { known: true, ageDays, ageMonths, ageYears, isMinor, ageGroup };
}

function normalizeRecordedVaccineSet(documentedCodes = []) {
  const out = new Set();
  for (const item of documentedCodes) {
    const clean = String(item || "").trim().toUpperCase().replace(/[\s-]+/g, "_");
    if (clean) out.add(clean);
  }
  return out;
}

function evaluateChildImmunization({ dateOfBirth, documentedVaccines = [], hasImmunizationHistory = false, referenceDate = new Date() }) {
  const age = computeAgeMetrics(dateOfBirth, referenceDate);
  if (!age.known || !age.isMinor) {
    return {
      applicable: false,
      scheduleVersion: UIP_SCHEDULE_VERSION,
      source: UIP_SOURCE_CITATION,
      historyDocumented: false,
      completed: [],
      dueNow: [],
      upcomingSoon: [],
      verifyCatchUpWithClinician: [],
      missingHistoryNotice: !age.known
        ? "Date of birth is not documented; age-specific vaccination schedule cannot be calculated."
        : "Adult profile (>=18 years); paediatric UIP schedule is not applicable."
    };
  }

  const recordedSet = normalizeRecordedVaccineSet(documentedVaccines);
  const completed = [];
  const dueNow = [];
  const upcomingSoon = [];
  const verifyCatchUpWithClinician = [];

  for (const dose of UIP_CHILD_DOSES) {
    const isCompleted = recordedSet.has(dose.code);
    if (isCompleted) {
      completed.push({ ...dose, status: "DOCUMENTED" });
      continue;
    }

    // Due window starts 7 days before target date through target + 35 days
    const windowStart = Math.max(0, dose.targetDays - 7);
    if (age.ageDays >= windowStart && age.ageDays <= dose.targetDays + 35) {
      dueNow.push({
        ...dose,
        status: hasImmunizationHistory ? "DUE_NOW" : "VERIFY_IF_DUE",
        note: dose.endemicOnly ? "Verify endemic district eligibility with your pediatrician/PHC." : undefined
      });
    } else if (age.ageDays < windowStart && dose.targetDays - age.ageDays <= 60) {
      upcomingSoon.push({ ...dose, status: "UPCOMING" });
    } else if (age.ageDays > dose.targetDays + 35 && age.ageDays <= dose.windowMaxDays) {
      verifyCatchUpWithClinician.push({
        ...dose,
        status: hasImmunizationHistory ? "CATCH_UP_RECOMMENDED" : "STATUS_UNKNOWN",
        note: "Confirm prior U-WIN / immunization card entries with a pediatrician or PHC before catch-up dosing."
      });
    }
  }

  return {
    applicable: true,
    ageGroup: age.ageGroup,
    ageDays: age.ageDays,
    ageMonths: age.ageMonths,
    scheduleVersion: UIP_SCHEDULE_VERSION,
    source: UIP_SOURCE_CITATION,
    historyDocumented: hasImmunizationHistory || completed.length > 0,
    completed,
    dueNow,
    upcomingSoon,
    verifyCatchUpWithClinician,
    missingHistoryNotice: (!hasImmunizationHistory && completed.length === 0)
      ? "No immunization records are documented in CareSphere yet. Add verified card entries or check U-WIN / your pediatrician; CareSphere never invents past vaccinations."
      : null
  };
}

const DEVELOPMENTAL_MILESTONES = Object.freeze({
  NEWBORN: {
    ageGroupId: "NEWBORN",
    label: "Newborn (0–28 days)",
    keyChecks: [
      "Thermal stability & room warmth without overheating; dry clean umbilical cord care.",
      "Feeding frequency (8–12 effective breastfeeds per 24h) and adequate wet diapers (>=6/day after day 4).",
      "Jaundice screening within first 48–72h and timely birth-dose UIP vaccines."
    ],
    redFlags: [
      "Temperature >= 38.0°C (100.4°F) or < 35.5°C requires IMMEDIATE emergency hospital assessment.",
      "Poor sucking, lethargy, fast breathing (>=60/min), chest indrawing, or yellow palms/soles."
    ]
  },
  INFANT: {
    ageGroupId: "INFANT",
    label: "Infant (1–12 months)",
    keyChecks: [
      "Head control (~3–4m), rolling (~5–6m), independent sitting (~7–9m), responsive babbling & social smile.",
      "Exclusive breastfeeding to 6 months; iron-rich safe complementary foods starting at 6 months.",
      "Monthly weight/length plotting against WHO MGRS growth charts and 6/10/14-week + 9m UIP schedule."
    ],
    redFlags: [
      "Under 3 months with fever >= 38.0°C is an immediate emergency; older infants with persistent high fever or poor intake need prompt medical review.",
      "Absence of social smile by 3m, head lag after 4m, or unable to sit with support by 9m."
    ]
  },
  TODDLER: {
    ageGroupId: "TODDLER",
    label: "Toddler (1–3 years)",
    keyChecks: [
      "Walking independently (12–18m), two-word phrases by 24m, pointing & social imitation.",
      "Safe drinking water hygiene, mosquito protection during dusk/dawn, and booster doses (MR-2, DPT-B1, OPV-B).",
      "Diverse home-cooked iron/vitamin-A rich foods and dental/handwashing habits."
    ],
    redFlags: [
      "Loss of previously learned words/motor skills, persistent vomiting, convulsions, or sunken-eye dehydration.",
      "No single meaningful words by 18m or no 2-word phrases by 24m — discuss with paediatrician."
    ]
  },
  PRESCHOOL: {
    ageGroupId: "PRESCHOOL",
    label: "Preschool child (3–5 years)",
    keyChecks: [
      "Clear conversational speech, hopping/balance, cooperative play, and independent toilet/handwashing skills.",
      "Annual vision/hearing checks, 5-year DPT Booster-2, and safe outdoor sanitation awareness."
    ],
    redFlags: [
      "Recurrent wheeze/night cough, persistent unexplained weight loss, or blurred vision/squint."
    ]
  },
  SCHOOL_AGE: {
    ageGroupId: "SCHOOL_AGE",
    label: "School-age child (6–12 years)",
    keyChecks: [
      "Annual growth plotting, eyesight/school readiness checks, balanced nutrition & active play (>=60 min/day).",
      "UIP Td (Tetanus & adult Diphtheria) booster at 10 years plus dengue/water hygiene habits."
    ],
    redFlags: [
      "Persistent fatigue/pallor, recurring abdominal pain, joint swelling, or fever > 48–72 hours."
    ]
  },
  ADOLESCENT: {
    ageGroupId: "ADOLESCENT",
    label: "Adolescent (13–17 years)",
    keyChecks: [
      "Pubertal growth tracking, anaemia/nutrition awareness, sleep hygiene (8–10h), and mental wellbeing check-ins.",
      "UIP Td dose at 16 years and reproductive/preventive health education."
    ],
    redFlags: [
      "Unexplained weight loss, persistent low mood/sleep disruption, fainting on exertion, or high prolonged fever."
    ]
  }
});

function getDevelopmentalMilestones(ageGroupId) {
  const key = String(ageGroupId || "").toUpperCase();
  return DEVELOPMENTAL_MILESTONES[key] || {
    ageGroupId: key || "CHILD",
    label: "Paediatric Milestone Guidance",
    keyChecks: ["Track WHO growth measurements, age-appropriate UIP vaccinations, safe water, and sleep/nutrition habits."],
    redFlags: ["Seek urgent paediatric evaluation for high fever, fast breathing, convulsions, or poor oral intake."]
  };
}

module.exports = {
  UIP_SCHEDULE_VERSION,
  UIP_SOURCE_CITATION,
  CHILD_AGE_GROUPS,
  UIP_CHILD_DOSES,
  UIP_PREGNANCY_DOSES,
  DEVELOPMENTAL_MILESTONES,
  getDevelopmentalMilestones,
  computeAgeMetrics,
  evaluateChildImmunization
};
