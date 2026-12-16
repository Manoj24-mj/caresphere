"use strict";

/**
 * CareSphere PredictAI — Individual Multi-Factor Disease Risk Assessment Engine
 *
 * SCIENTIFIC & CLINICAL HONESTY POLICY:
 * - CareSphere currently ingests aggregate surveillance series (e.g., annual district totals),
 *   historical weather (NASA POWER), short-range forecasts (Open-Meteo), WHO MGRS child growth,
 *   MoHFW UIP immunization schedules, and WHO IMCI triage rules.
 * - CareSphere does NOT contain a trained, validated individual patient-level diagnostic dataset.
 * - Therefore, this engine NEVER fabricates personal disease probabilities (%) or claims a model
 *   is trained/accurate on individual diagnoses. It computes explainable clinical + epidemiological
 *   risk categories, always runs IMCI / emergency red-flag escalation first, and omits numerical
 *   probability estimates cleanly with full methodological transparency.
 */

const {
  evaluatePaediatricEscalation,
  evaluateAdultClinicalEscalation
} = require("../clinical/imciAndTriageRules");

const VALID_SEVERITIES = new Set(["mild", "moderate", "severe"]);
const VALID_GENDERS = new Set(["female", "male", "other", "unspecified"]);
const VALID_POPULATION_GROUPS = new Set(["infant", "child", "adult", "elderly"]);

const SYMPTOM_DEFINITIONS = Object.freeze({
  FEVER: { code: "FEVER", label: "Fever / elevated temperature" },
  CHILLS: { code: "CHILLS", label: "Chills or rigors" },
  COUGH_COLD: { code: "COUGH_COLD", label: "Cough, nasal congestion, or cold" },
  SORE_THROAT: { code: "SORE_THROAT", label: "Sore throat" },
  BODY_ACHE_JOINT: { code: "BODY_ACHE_JOINT", label: "Severe body ache or joint pain" },
  RETRO_ORBITAL_HEADACHE: { code: "RETRO_ORBITAL_HEADACHE", label: "Headache / pain behind eyes" },
  RASH: { code: "RASH", label: "Skin rash" },
  VOMITING_DIARRHOEA: { code: "VOMITING_DIARRHOEA", label: "Vomiting or loose watery stools" },
  ABDOMINAL_PAIN: { code: "ABDOMINAL_PAIN", label: "Abdominal pain or cramps" },
  WHEEZE_BREATHLESSNESS: { code: "WHEEZE_BREATHLESSNESS", label: "Wheezing or mild shortness of breath" },
  BURNING_URINATION: { code: "BURNING_URINATION", label: "Painful or burning urination" },
  FATIGUE_WEAKNESS: { code: "FATIGUE_WEAKNESS", label: "Marked fatigue, weakness, or dizziness" }
});

const CONDITION_DEFINITIONS = Object.freeze({
  DIABETES: "Diabetes / elevated blood sugar",
  HYPERTENSION_HEART: "Hypertension or heart disease",
  ASTHMA_COPD: "Asthma, COPD, or chronic respiratory condition",
  KIDNEY_DISEASE: "Chronic kidney condition",
  PRIOR_CANCER_HISTORY: "Previous cancer history (not currently active)",
  ACTIVE_IMMUNOSUPPRESSION: "Active cancer therapy or documented immunosuppression",
  PREGNANCY: "Currently pregnant"
});

const RISK_FACTOR_DEFINITIONS = Object.freeze({
  MOSQUITO_EXPOSURE: "Frequent mosquito bites or stagnant water nearby",
  UNSAFE_WATER_FOOD: "Possible untreated water or outside/unrefrigerated food",
  OUTBREAK_CONTACT: "Recent close contact with an unwell person or local cluster",
  HEAT_EXPOSURE: "Prolonged outdoor heat or dehydration exposure",
  INDOOR_SMOKE_DUST: "High dust, air pollution, damp mould, or biomass smoke",
  INCOMPLETE_IMMUNIZATION: "Missed or uncertain age-due vaccinations"
});

function normalizeStringArray(raw, fieldName) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    return { invalid: `${fieldName} must be an array of values.` };
  }
  return Array.from(
    new Set(
      raw
        .map(v => String(v || "").trim().toUpperCase())
        .filter(Boolean)
    )
  ).slice(0, 30);
}

/**
 * Validates and normalizes all 9 input dimensions before risk evaluation.
 */
function validateAndNormalizeAssessmentInput(input = {}, fallbackProfile = {}) {
  const errors = [];

  // Population group & Age (supports infant/child/adult/elderly seamlessly)
  let populationGroup = input.populationGroup
    ? String(input.populationGroup).trim().toLowerCase()
    : null;
  if (populationGroup && !VALID_POPULATION_GROUPS.has(populationGroup)) {
    errors.push("populationGroup must be one of: infant, child, adult, elderly.");
  }

  const hasExplicitYears = input.ageYears !== undefined && input.ageYears !== null && input.ageYears !== "";
  const hasExplicitMonths = input.ageMonths !== undefined && input.ageMonths !== null && input.ageMonths !== "";
  const hasAnyExplicitAge = hasExplicitYears || hasExplicitMonths;

  let ageYears = null;
  if (hasExplicitYears) {
    const parsed = Number(input.ageYears);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 120) {
      errors.push("ageYears must be a number between 0 and 120.");
    } else {
      ageYears = parsed;
    }
  } else if (!hasExplicitMonths && typeof fallbackProfile.ageYears === "number" && Number.isFinite(fallbackProfile.ageYears)) {
    ageYears = fallbackProfile.ageYears;
  }

  let ageMonths = null;
  if (hasExplicitMonths) {
    const parsedMonths = Number(input.ageMonths);
    if (!Number.isFinite(parsedMonths) || parsedMonths < 0 || parsedMonths > 216) {
      errors.push("ageMonths must be a number between 0 and 216.");
    } else {
      ageMonths = parsedMonths;
      if (ageYears === null) ageYears = Number((parsedMonths / 12).toFixed(2));
    }
  } else if (!hasExplicitYears && typeof fallbackProfile.ageMonths === "number" && Number.isFinite(fallbackProfile.ageMonths)) {
    ageMonths = fallbackProfile.ageMonths;
  }

  let ageDays = !hasAnyExplicitAge && typeof fallbackProfile.ageDays === "number"
    ? fallbackProfile.ageDays
    : null;
  if (ageDays === null) {
    if (ageMonths !== null) ageDays = Math.round(ageMonths * 30.4375);
    else if (ageYears !== null) ageDays = Math.round(ageYears * 365.25);
  }

  // Exact clinical age-group boundary check: 0-24 months -> infant, >24m to <18y -> child, 18-59y -> adult, 60+ -> elderly
  const effectiveMonths = ageMonths !== null
    ? ageMonths
    : (ageYears !== null ? Number((ageYears * 12).toFixed(2)) : null);
  let ageBracketAdjustedNote = null;
  if (effectiveMonths !== null) {
    const derivedGroup = effectiveMonths <= 24
      ? "infant"
      : (effectiveMonths < 216 ? "child" : (effectiveMonths >= 720 ? "elderly" : "adult"));
    if (populationGroup && populationGroup !== derivedGroup) {
      ageBracketAdjustedNote = `Entered age (${ageMonths !== null ? `${ageMonths} months` : `${ageYears} years`}) belongs to the "${derivedGroup}" group rather than "${populationGroup}"; guidance automatically matched to actual age.`;
    }
    populationGroup = derivedGroup;
  } else if (!populationGroup) {
    populationGroup = "adult";
  } else if (populationGroup === "infant" && ageYears === null && ageMonths === null) {
    ageDays = null;
  }

  // Gender
  const rawGender = input.gender ?? fallbackProfile.gender ?? "unspecified";
  const gender = String(rawGender || "unspecified").trim().toLowerCase();
  const normalizedGender = VALID_GENDERS.has(gender) ? gender : "other";

  // Duration & Severity
  let durationDays = null;
  if (input.durationDays !== undefined && input.durationDays !== null && input.durationDays !== "") {
    const parsedDur = Number(input.durationDays);
    if (!Number.isInteger(parsedDur) || parsedDur < 0 || parsedDur > 365) {
      errors.push("durationDays must be a whole number between 0 and 365.");
    } else {
      durationDays = parsedDur;
    }
  }

  const rawSeverity = input.severity !== undefined && input.severity !== null && input.severity !== ""
    ? String(input.severity).trim().toLowerCase()
    : "mild";
  if (!VALID_SEVERITIES.has(rawSeverity)) {
    errors.push("severity must be one of: mild, moderate, severe.");
  }

  // Fever
  let feverCelsius = null;
  if (input.feverCelsius !== undefined && input.feverCelsius !== null && input.feverCelsius !== "") {
    const parsedTemp = Number(input.feverCelsius);
    if (!Number.isFinite(parsedTemp) || parsedTemp < 30 || parsedTemp > 45) {
      errors.push("feverCelsius must be between 30.0 and 45.0 °C.");
    } else {
      feverCelsius = Number(parsedTemp.toFixed(1));
    }
  }

  const symptoms = normalizeStringArray(input.symptoms, "symptoms");
  if (symptoms.invalid) errors.push(symptoms.invalid);

  const dangerSigns = normalizeStringArray(input.dangerSigns, "dangerSigns");
  if (dangerSigns.invalid) errors.push(dangerSigns.invalid);

  const medicalHistory = normalizeStringArray(
    input.medicalHistory || input.existingConditions,
    "medicalHistory"
  );
  if (medicalHistory.invalid) errors.push(medicalHistory.invalid);

  const riskFactors = normalizeStringArray(input.riskFactors, "riskFactors");
  if (riskFactors.invalid) errors.push(riskFactors.invalid);

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  // Merge fever symptom automatically if fever temperature >= 37.8 °C is provided
  const symptomSet = new Set(symptoms);
  if (feverCelsius !== null && feverCelsius >= 37.8) {
    symptomSet.add("FEVER");
  }

  const conditionSet = new Set([
    ...medicalHistory,
    ...(fallbackProfile.vaultConditions || [])
  ]);

  return {
    ok: true,
    normalized: {
      populationGroup,
      ageBracketAdjustedNote,
      ageYears,
      ageMonths,
      ageDays,
      gestationalWeeks: fallbackProfile.gestationalWeeks ?? null,
      gender: normalizedGender,
      symptoms: Array.from(symptomSet),
      dangerSigns,
      durationDays,
      severity: rawSeverity,
      feverCelsius,
      medicalHistory: Array.from(conditionSet),
      riskFactors
    }
  };
}

function getPopulationGroupMeta(populationGroup, ageYears, ageMonths) {
  if (populationGroup === "infant") {
    return {
      code: "INFANT_BABY",
      label: "Infants & Babies (0–24 months)",
      ageText: ageMonths !== null ? `${Math.round(ageMonths)} month(s)` : (ageYears !== null ? `${Math.round(ageYears * 12)} month(s)` : "0–24 months"),
      guidanceNote: "Young babies need quick check-ups for fever, poor feeding, or fast breathing."
    };
  }
  if (populationGroup === "child") {
    const childAgeLabel = ageMonths !== null && ageMonths < 36
      ? `${Math.round(ageMonths)} month(s)`
      : (ageYears !== null ? `${Math.floor(ageYears)} year(s)` : "2–17 years");
    return {
      code: "CHILD",
      label: "Children & Adolescents (2–17 years)",
      ageText: childAgeLabel,
      guidanceNote: "Children should stay hydrated, keep eating safely, and follow regular vaccines and mosquito safety."
    };
  }
  if (populationGroup === "elderly") {
    return {
      code: "ELDERLY",
      label: "Older Adults / Elderly (60+ years)",
      ageText: ageYears !== null ? `${Math.floor(ageYears)} year(s)` : "60+ years",
      guidanceNote: "Older adults do not always get a high fever during illness. Sudden weakness, confusion, or low water intake should be checked early."
    };
  }
  return {
    code: "ADULT",
    label: "Adults (18–59 years)",
    ageText: ageYears !== null ? `${Math.floor(ageYears)} year(s)` : "18–59 years",
    guidanceNote: "Adult guidance looks at your symptoms, how long they lasted, past health conditions, and your city season."
  };
}

/**
 * Computes explainable multi-factor Disease Predictor guidance.
 */
function assessIndividualDiseaseRisk({
  input = {},
  profile = {},
  environmentalOutlook = null,
  diseaseTrends = []
} = {}) {
  const validated = validateAndNormalizeAssessmentInput(input, profile);
  if (!validated.ok) {
    return { ok: false, errors: validated.errors };
  }

  const n = validated.normalized;
  const popMeta = getPopulationGroupMeta(n.populationGroup, n.ageYears, n.ageMonths);
  const symSet = new Set(n.symptoms);
  const condSet = new Set(n.medicalHistory);
  const rfSet = new Set(n.riskFactors);

  const isPediatric = n.populationGroup === "infant" || n.populationGroup === "child";
  const effectiveAgeDaysForTriage = n.ageDays !== null
    ? n.ageDays
    : (n.populationGroup === "infant" ? 180 : 3650);

  // 1. Always evaluate safety / IMCI emergency rules FIRST
  const urgentEscalations = isPediatric
    ? evaluatePaediatricEscalation({
        ageDays: effectiveAgeDaysForTriage,
        feverCelsius: n.feverCelsius,
        dangerSigns: n.dangerSigns,
        gestationalWeeks: n.gestationalWeeks
      })
    : evaluateAdultClinicalEscalation({
        ageYears: n.ageYears ?? (n.populationGroup === "elderly" ? 65 : 30),
        chronicConditions: Array.from(condSet).join(", "),
        clinicalContext: {
          hasPriorCancerHistory: condSet.has("PRIOR_CANCER_HISTORY") || Boolean(profile.clinicalContext?.hasPriorCancerHistory),
          inActiveCancerTreatment: condSet.has("ACTIVE_IMMUNOSUPPRESSION") || Boolean(profile.clinicalContext?.inActiveCancerTreatment),
          documentedImmunosuppression: condSet.has("ACTIVE_IMMUNOSUPPRESSION") || Boolean(profile.clinicalContext?.documentedImmunosuppression),
          isPregnant: condSet.has("PREGNANCY") || Boolean(profile.clinicalContext?.isPregnant)
        },
        feverCelsius: n.feverCelsius,
        symptoms: n.symptoms,
        dangerSigns: n.dangerSigns
      });

  // 2. Environmental & Regional Surveillance Signals from ingested CareSphere datasets
  const season = environmentalOutlook?.season || { id: "monsoon_post", label: "Seasonal Outlook", summary: "Regional seasonal awareness active" };
  const city = environmentalOutlook?.city || { name: "Bengaluru", state: "Karnataka" };
  const weatherCtx = environmentalOutlook?.weatherSummary?.historicalClimateContext || null;
  const forecast14 = environmentalOutlook?.weatherSummary?.upcoming14Day || [];
  const nextRainMm = forecast14.reduce((sum, d) => sum + (Number(d.precipMm) || 0), 0);
  const peakMaxTempC = forecast14.reduce((max, d) => Math.max(max, Number(d.tempMaxC) || 0), 0);

  const isVectorSeason = ["monsoon", "post_monsoon", "summer_pre_monsoon"].includes(String(season.id || "").toLowerCase()) || nextRainMm >= 10;
  const isHeatPeriod = String(season.id || "").toLowerCase().includes("summer") || peakMaxTempC >= 33;
  const isRespiratorySeason = String(season.id || "").toLowerCase().includes("winter") || String(season.id || "").toLowerCase().includes("monsoon");

  const vectorTrends = (diseaseTrends || []).filter(t => String(t.category || "").toUpperCase().includes("VECTOR"));
  const respTrends = (diseaseTrends || []).filter(t => String(t.category || "").toUpperCase().includes("RESPIRATORY"));
  const waterTrends = (diseaseTrends || []).filter(t => String(t.category || "").toUpperCase().includes("WATER"));

  const isSevere = n.severity === "severe";
  const isModerate = n.severity === "moderate";
  const prolonged = n.durationDays !== null && n.durationDays >= 3;
  const veryProlonged = n.durationDays !== null && n.durationDays >= 5;
  const asymptomaticMode = n.symptoms.length === 0 && !urgentEscalations.hasImmediateEmergency && (n.feverCelsius === null || n.feverCelsius < 37.5);

  const possibleDiseaseRisks = [];

  if (!asymptomaticMode) {
    // Candidate 1: Vector-Borne Febrile Risk (Dengue / Chikungunya pattern)
    const vectorSymHits = ["FEVER", "CHILLS", "BODY_ACHE_JOINT", "RETRO_ORBITAL_HEADACHE", "RASH"].filter(c => symSet.has(c));
    if (vectorSymHits.length >= 2 || (symSet.has("FEVER") && (isVectorSeason || rfSet.has("MOSQUITO_EXPOSURE")))) {
      const drivers = vectorSymHits.map(c => SYMPTOM_DEFINITIONS[c]?.label || c);
      const riskDrivers = [];
      if (rfSet.has("MOSQUITO_EXPOSURE")) riskDrivers.push(RISK_FACTOR_DEFINITIONS.MOSQUITO_EXPOSURE);
      if (isModerate || isSevere) riskDrivers.push(`Symptom severity reported as ${n.severity}`);
      if (prolonged) riskDrivers.push(`Duration of ${n.durationDays} day(s) increases need for febrile testing`);
      if (condSet.has("PREGNANCY")) riskDrivers.push("Pregnancy increases priority for early fever/vector evaluation");
      if (condSet.has("DIABETES") || n.populationGroup === "elderly" || n.populationGroup === "infant") {
        riskDrivers.push(`${popMeta.label} / comorbidity profile warrants early hydration monitoring`);
      }

      const regionalSignals = [
        `${city.name}: ${season.label}`,
        ...vectorTrends.slice(0, 2).map(t => `${t.diseaseName} (${t.latestPeriod}: ${t.latestObservedCases} cases, ${t.dataTag})`)
      ];
      if (vectorTrends.length === 0) {
        regionalSignals.push(`No sub-annual vector count loaded for ${city.name}; seasonal monsoon/mosquito context used.`);
      }

      const tier = (isSevere || veryProlonged || (vectorSymHits.length >= 3 && (isModerate || prolonged)) || n.populationGroup === "infant")
        ? "ELEVATED"
        : "MODERATE";

      possibleDiseaseRisks.push({
        id: "vector-borne-febrile",
        name: "Mosquito-Spread Fever Check (such as Dengue or Chikungunya)",
        category: "VECTOR_BORNE",
        riskCategory: tier,
        estimatedProbability: null,
        probabilityStatus: "OMITTED_NO_INDIVIDUAL_TRAINING_DATA",
        summary: "Your fever, body or joint pain, headache, or mosquito exposure match common signs of mosquito-spread fevers. A doctor can confirm this with a simple blood test.",
        contributingSymptoms: drivers,
        contributingRiskFactors: riskDrivers.length ? riskDrivers : ["Seasonal vector compatibility"],
        regionalSeasonalSignals: regionalSignals,
        recommendedPrecautions: [
          "Stay well hydrated with safe water or oral rehydration fluids unless fluid-restricted by a physician.",
          "Avoid self-medicating fever with aspirin or NSAIDs (like ibuprofen/diclofenac) until dengue is ruled out by a clinician.",
          "Use mosquito nets and bite prevention to reduce secondary household spread."
        ],
        whenToConsultDoctor: n.populationGroup === "infant"
          ? "Consult a paediatrician today for any unexplained infant fever; seek urgent ER care for baby <3 months with temperature >=38.0°C."
          : "Consult a CareSphere physician promptly (within 24–48 hours of fever) for clinical examination and blood counts.",
        emergencyWarningSigns: [
          "Persistent vomiting, severe abdominal pain, bleeding gums/nose, blood spots on skin, cold/clammy extremities, or sudden dizziness"
        ]
      });
    }

    // Candidate 2: Seasonal Viral Respiratory / Influenza-Like Illness
    const respSymHits = ["COUGH_COLD", "SORE_THROAT", "FEVER", "WHEEZE_BREATHLESSNESS", "FATIGUE_WEAKNESS"].filter(c => symSet.has(c));
    if (symSet.has("COUGH_COLD") || symSet.has("SORE_THROAT") || symSet.has("WHEEZE_BREATHLESSNESS")) {
      const drivers = respSymHits.map(c => SYMPTOM_DEFINITIONS[c]?.label || c);
      const riskDrivers = [];
      if (condSet.has("ASTHMA_COPD")) riskDrivers.push(CONDITION_DEFINITIONS.ASTHMA_COPD);
      if (condSet.has("ACTIVE_IMMUNOSUPPRESSION")) riskDrivers.push(CONDITION_DEFINITIONS.ACTIVE_IMMUNOSUPPRESSION);
      if (rfSet.has("OUTBREAK_CONTACT")) riskDrivers.push(RISK_FACTOR_DEFINITIONS.OUTBREAK_CONTACT);
      if (rfSet.has("INDOOR_SMOKE_DUST")) riskDrivers.push(RISK_FACTOR_DEFINITIONS.INDOOR_SMOKE_DUST);
      if (isModerate || isSevere) riskDrivers.push(`Reported severity: ${n.severity}`);
      if (prolonged) riskDrivers.push(`Duration: ${n.durationDays} day(s)`);

      const regionalSignals = [`${city.name}: ${season.label}`];
      if (weatherCtx?.meanHumidityPct != null) {
        regionalSignals.push(`Recent humidity ${weatherCtx.meanHumidityPct}% / avg temp ${weatherCtx.meanTempC ?? "N/A"}°C`);
      }
      if (respTrends.length > 0) {
        respTrends.slice(0, 2).forEach(t => regionalSignals.push(`${t.diseaseName} (${t.latestPeriod}: ${t.latestObservedCases}, ${t.dataTag})`));
      } else {
        regionalSignals.push("No local weekly influenza surveillance dataset is ingested in CareSphere; respiratory guidance reflects symptom + climate context.");
      }

      const tier = (isSevere || symSet.has("WHEEZE_BREATHLESSNESS") || condSet.has("ACTIVE_IMMUNOSUPPRESSION") || n.populationGroup === "infant" || (n.populationGroup === "elderly" && prolonged))
        ? "ELEVATED"
        : (isModerate || prolonged ? "MODERATE" : "LOW");

      possibleDiseaseRisks.push({
        id: "seasonal-respiratory-ili",
        name: "Breathing, Cough or Seasonal Flu-Like Check",
        category: "RESPIRATORY",
        riskCategory: tier,
        estimatedProbability: null,
        probabilityStatus: "OMITTED_NO_INDIVIDUAL_TRAINING_DATA",
        summary: "Your cough, fever or throat pain may be linked to a breathing-related infection or dusty air irritation.",
        contributingSymptoms: drivers,
        contributingRiskFactors: riskDrivers.length ? riskDrivers : ["Respiratory symptom cluster"],
        regionalSeasonalSignals: regionalSignals,
        recommendedPrecautions: [
          "Rest, maintain warm hydration, wear a clean mask around vulnerable family members, and wash hands frequently.",
          condSet.has("ASTHMA_COPD")
            ? "Follow your prescribed asthma/COPD action plan and keep reliever inhalers accessible."
            : "Avoid dusty or smoky environments while airways recover.",
          isPediatric ? "Never give adult cough suppressants or unprescribed medicines to infants or young children." : "Consult a clinician before taking antibiotics, which do not treat viral colds."
        ],
        whenToConsultDoctor: "See a doctor if fever persists >48h, cough worsens after day 4–5, or underlying asthma/heart/elderly frailty is present.",
        emergencyWarningSigns: [
          "Fast or laboured breathing, chest tightness, bluish lips/nails, noisy chest in-drawing in a child, or inability to complete sentences"
        ]
      });
    }

    // Candidate 3: Acute Gastroenteritis / Water-Food-Borne Illness
    const giSymHits = ["VOMITING_DIARRHOEA", "ABDOMINAL_PAIN", "FEVER", "FATIGUE_WEAKNESS"].filter(c => symSet.has(c));
    if (symSet.has("VOMITING_DIARRHOEA") || symSet.has("ABDOMINAL_PAIN")) {
      const drivers = giSymHits.map(c => SYMPTOM_DEFINITIONS[c]?.label || c);
      const riskDrivers = [];
      if (rfSet.has("UNSAFE_WATER_FOOD")) riskDrivers.push(RISK_FACTOR_DEFINITIONS.UNSAFE_WATER_FOOD);
      if (condSet.has("KIDNEY_DISEASE") || condSet.has("DIABETES")) riskDrivers.push("Diabetes or kidney disease elevates dehydration vulnerability");
      if (n.populationGroup === "infant" || n.populationGroup === "elderly") riskDrivers.push(`${popMeta.label} carries higher rapid dehydration risk`);
      if (isModerate || isSevere) riskDrivers.push(`Severity: ${n.severity}`);

      const regionalSignals = [`${city.name}: ${season.label}`];
      if (nextRainMm >= 10) regionalSignals.push(`Upcoming rainfall (~${Math.round(nextRainMm)} mm) increases seasonal water-contamination vigilance.`);
      if (waterTrends.length > 0) {
        waterTrends.slice(0, 2).forEach(t => regionalSignals.push(`${t.diseaseName} (${t.latestPeriod}: ${t.latestObservedCases})`));
      }

      const tier = (isSevere || symSet.has("VOMITING_DIARRHOEA") && (n.populationGroup === "infant" || n.populationGroup === "elderly" || prolonged))
        ? "ELEVATED"
        : "MODERATE";

      possibleDiseaseRisks.push({
        id: "acute-gastro-waterborne",
        name: "Stomach Infection & Water-Loss Check",
        category: "WATER_FOOD_BORNE",
        riskCategory: tier,
        estimatedProbability: null,
        probabilityStatus: "OMITTED_NO_INDIVIDUAL_TRAINING_DATA",
        summary: "Vomiting, loose motions, or stomach cramps are common signs of a stomach infection or unsafe water/food. Drinking fluids right away helps prevent water loss.",
        contributingSymptoms: drivers,
        contributingRiskFactors: riskDrivers.length ? riskDrivers : ["Gastrointestinal symptom presentation"],
        regionalSeasonalSignals: regionalSignals,
        recommendedPrecautions: [
          "Take frequent small sips of WHO Oral Rehydration Solution (ORS) and safe boiled/filtered water.",
          n.populationGroup === "infant"
            ? "Continue frequent breastfeeding or paediatrician-advised ORS sips after loose stools."
            : "Eat bland, freshly cooked light meals; avoid spicy, greasy, or unpasteurized street foods until recovered."
        ],
        whenToConsultDoctor: "Consult a clinician promptly if diarrhoea lasts >24–48h, fever accompanies stools, or an infant/elderly person stops tolerating fluids.",
        emergencyWarningSigns: [
          "Inability to keep fluids down, sunken eyes, no urine for >6–8 hours, blood in stools/vomit, or severe persistent abdominal pain"
        ]
      });
    }

    // Candidate 4: Urinary Symptom Evaluation
    if (symSet.has("BURNING_URINATION")) {
      const riskDrivers = [SYMPTOM_DEFINITIONS.BURNING_URINATION.label];
      if (n.gender === "female") riskDrivers.push("Female anatomy raises likelihood of uncomplicated urinary tract evaluation");
      if (condSet.has("PREGNANCY")) riskDrivers.push("Pregnancy requires prompt medical urine testing even for mild urinary symptoms");
      if (condSet.has("DIABETES")) riskDrivers.push("Diabetes increases priority for clinician urine review");

      possibleDiseaseRisks.push({
        id: "urinary-evaluation",
        name: "Urinary Burning & Hydration Check",
        category: "GENERAL_CLINICAL",
        riskCategory: (condSet.has("PREGNANCY") || symSet.has("FEVER") || isSevere) ? "ELEVATED" : "MODERATE",
        estimatedProbability: null,
        probabilityStatus: "OMITTED_NO_INDIVIDUAL_TRAINING_DATA",
        summary: "Pain or burning while passing urine needs a simple urine test from a doctor before taking any antibiotic medicine.",
        contributingSymptoms: ["BURNING_URINATION", "FEVER", "ABDOMINAL_PAIN"].filter(c => symSet.has(c)).map(c => SYMPTOM_DEFINITIONS[c]?.label || c),
        contributingRiskFactors: riskDrivers,
        regionalSeasonalSignals: [isHeatPeriod ? "Warm weather can worsen concentrated urine / mild dehydration" : `${city.name}: ${season.label}`],
        recommendedPrecautions: [
          "Maintain safe hydration unless fluid-restricted by a physician.",
          "Avoid taking leftover antibiotics before a doctor/lab confirms infection."
        ],
        whenToConsultDoctor: "Schedule an outpatient physician visit promptly (same-day if pregnant, diabetic, or febrile).",
        emergencyWarningSigns: ["High fever with chills, severe lower-back/flank pain, vomiting, or inability to pass urine"]
      });
    }

    // Fallback non-empty symptom card if general/unspecified symptoms only (e.g., Fatigue or standalone Fever)
    if (possibleDiseaseRisks.length === 0) {
      possibleDiseaseRisks.push({
        id: "general-febrile-or-constitutional",
        name: "Undifferentiated Symptom Evaluation Needed",
        category: "GENERAL_CLINICAL",
        riskCategory: (isSevere || prolonged || n.populationGroup === "infant" || condSet.has("ACTIVE_IMMUNOSUPPRESSION")) ? "ELEVATED" : "LOW",
        estimatedProbability: null,
        probabilityStatus: "OMITTED_NO_INDIVIDUAL_TRAINING_DATA",
        summary: "Your reported symptoms do not map narrowly to a single seasonal syndrome without a physical exam and targeted lab tests.",
        contributingSymptoms: n.symptoms.map(c => SYMPTOM_DEFINITIONS[c]?.label || c),
        contributingRiskFactors: [
          n.durationDays !== null ? `Duration: ${n.durationDays} day(s)` : "Duration not specified",
          `Severity: ${n.severity}`,
          ...Array.from(condSet).map(c => CONDITION_DEFINITIONS[c] || c)
        ],
        regionalSeasonalSignals: [`${city.name}: ${season.label}`],
        recommendedPrecautions: [
          "Record temperature readings and symptom progression to share with your physician.",
          "Maintain safe hydration and rest."
        ],
        whenToConsultDoctor: "Consult a licensed CareSphere clinician if symptoms persist beyond 48 hours or intensify.",
        emergencyWarningSigns: ["High persistent fever, breathing difficulty, chest pain, severe drowsiness, or inability to drink"]
      });
    }
  } else {
    // Asymptomatic Mode — Preventive & Seasonal/Regional Risk Guidance
    const preventiveRegional = [];
    if (isVectorSeason || vectorTrends.length > 0) {
      preventiveRegional.push({
        id: "asymptomatic-vector-prevention",
        name: "Preventive Seasonal Vector & Water-Borne Risk Awareness",
        category: "PREVENTIVE_SEASONAL",
        riskCategory: (rfSet.has("MOSQUITO_EXPOSURE") || rfSet.has("UNSAFE_WATER_FOOD")) ? "MODERATE" : "LOW",
        estimatedProbability: null,
        probabilityStatus: "OMITTED_NO_INDIVIDUAL_TRAINING_DATA",
        summary: "You reported no active symptoms today. Because environmental vectors and regional seasonal patterns remain relevant in your area, preventive measures help keep personal risk low.",
        contributingSymptoms: [],
        contributingRiskFactors: [
          `Population group: ${popMeta.label}`,
          ...(Array.from(rfSet).map(r => RISK_FACTOR_DEFINITIONS[r] || r)),
          ...(Array.from(condSet).map(c => CONDITION_DEFINITIONS[c] || c))
        ],
        regionalSeasonalSignals: [
          `${city.name}: ${season.label}`,
          ...vectorTrends.slice(0, 2).map(t => `${t.diseaseName} (${t.latestPeriod}: ${t.latestObservedCases}, ${t.dataTag})`)
        ],
        recommendedPrecautions: [
          n.populationGroup === "infant"
            ? "Protect babies with crib mosquito nets and light cotton sleeves; check UIP vaccination milestones at your PHC."
            : "Eliminate standing water containers weekly, use window screens/repellents, and drink boiled/filtered water.",
          isHeatPeriod ? "Hydrate proactively and limit strenuous midday sun exposure." : "Keep surroundings dry and clean."
        ],
        whenToConsultDoctor: "Book routine preventive wellness check-ups via CareSphere Doctors or seek early review if any sudden fever starts.",
        emergencyWarningSigns: ["Sudden high fever, breathing difficulty, chest pain, fits/convulsions, or severe dehydration"]
      });
    }

    preventiveRegional.push({
      id: "asymptomatic-age-comorbidity-wellness",
      name: `${popMeta.label} Preventive Care & Monitoring Guidance`,
      category: "PREVENTIVE_BASELINE",
      riskCategory: condSet.has("ACTIVE_IMMUNOSUPPRESSION") ? "MODERATE" : "LOW",
      estimatedProbability: null,
      probabilityStatus: "OMITTED_NO_INDIVIDUAL_TRAINING_DATA",
      summary: popMeta.guidanceNote,
      contributingSymptoms: [],
      contributingRiskFactors: [
        `Age group: ${popMeta.label}`,
        n.gender !== "unspecified" ? `Gender context: ${n.gender}` : "Gender context optional",
        ...(Array.from(condSet).map(c => CONDITION_DEFINITIONS[c] || c))
      ],
      regionalSeasonalSignals: [`${city.name}: ${season.label}`],
      recommendedPrecautions: [
        n.populationGroup === "elderly"
          ? "Maintain regular BP/sugar/medication adherence reviews and check seasonal influenza/pneumococcal vaccine eligibility."
          : n.populationGroup === "infant" || n.populationGroup === "child"
            ? "Track WHO growth weight/height measurements and keep U-WIN / UIP immunizations up to date."
            : "Maintain balanced nutrition, regular physical activity, and annual blood pressure/glucose screenings."
      ],
      whenToConsultDoctor: "Schedule routine primary-care check-ups and contact a clinician promptly whenever new symptoms persist >24–48 hours.",
      emergencyWarningSigns: ["Chest pain, shortness of breath, sudden confusion, or infant <3 months fever >=38.0°C"]
    });

    possibleDiseaseRisks.push(...preventiveRegional);
  }

  // Determine overall highest category
  let overallRiskCategory = "LOW";
  if (urgentEscalations.hasImmediateEmergency) {
    overallRiskCategory = "URGENT_EMERGENCY";
  } else if (possibleDiseaseRisks.some(r => r.riskCategory === "ELEVATED") || urgentEscalations.alerts?.length > 0) {
    overallRiskCategory = "ELEVATED";
  } else if (possibleDiseaseRisks.some(r => r.riskCategory === "MODERATE")) {
    overallRiskCategory = "MODERATE";
  }

  const contributingFactorsSummary = [
    `Population Group: ${popMeta.label} (${popMeta.ageText})`,
    n.gender !== "unspecified" ? `Gender: ${n.gender}` : null,
    n.symptoms.length
      ? `Symptoms (${n.symptoms.length}, severity: ${n.severity}${n.durationDays !== null ? `, ${n.durationDays} day(s)` : ""}): ${n.symptoms.map(s => SYMPTOM_DEFINITIONS[s]?.label || s).join("; ")}`
      : "No active symptoms reported (Asymptomatic Preventive Mode)",
    n.feverCelsius !== null ? `Measured Temperature: ${n.feverCelsius}°C` : null,
    n.medicalHistory.length ? `Existing Conditions / History: ${n.medicalHistory.map(c => CONDITION_DEFINITIONS[c] || c).join("; ")}` : "No documented medical conditions selected",
    n.riskFactors.length ? `Risk Factors: ${n.riskFactors.map(r => RISK_FACTOR_DEFINITIONS[r] || r).join("; ")}` : null,
    `Seasonal & Geographic Context: ${city.name}, ${city.state} — ${season.label}`
  ].filter(Boolean);

  return {
    ok: true,
    assessment: {
      generatedAt: new Date().toISOString(),
      asymptomaticMode,
      overallRiskCategory,
      populationGroup: popMeta,
      urgentEscalations: {
        ...urgentEscalations,
        triggeredDangerSigns: n.dangerSigns
      },
      ageBracketAdjustedNote: n.ageBracketAdjustedNote,
      contributingFactorsSummary,
      possibleDiseaseRisks,
      regionalSeasonalContext: {
        cityName: city.name,
        state: city.state,
        seasonLabel: season.label,
        seasonSummary: season.summary,
        dataCompletenessNote: environmentalOutlook?.dataCompletenessNote || "Local seasonal guidance reflects ingested CareSphere public datasets.",
        surveillanceSeriesMatched: (diseaseTrends || []).slice(0, 5).map(t => ({
          diseaseName: t.diseaseName,
          category: t.category,
          latestPeriod: t.latestPeriod,
          latestObservedCases: t.latestObservedCases,
          dataTag: t.dataTag
        }))
      },
      modelTransparency: {
        modelType: "Multi-Factor Clinical Triage & Regional Surveillance Decision Support",
        isTrainedMlClassifier: false,
        probabilitySupported: false,
        probabilityNote: "Estimated disease probabilities (%) are omitted because CareSphere does not yet possess a validated individual-level clinical outcome dataset for statistical probability calibration.",
        limitations: [
          "Risk categories reflect structured clinical triage rules, user-entered symptoms/history, and aggregate regional surveillance trends — NOT a confirmed medical diagnosis.",
          environmentalOutlook?.dataCompletenessNote || "Regional infectious disease totals reflect ingested historical/public surveillance records."
        ]
      },
      disclaimer: "Decision-support risk guidance only — NOT a medical diagnosis or prescription. In an emergency, dial 108 / 112 immediately."
    }
  };
}

module.exports = {
  SYMPTOM_DEFINITIONS,
  CONDITION_DEFINITIONS,
  RISK_FACTOR_DEFINITIONS,
  validateAndNormalizeAssessmentInput,
  assessIndividualDiseaseRisk
};
