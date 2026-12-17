"use strict";

const { getPrisma } = require("../../config/database");
const { AppError } = require("../../utils/errors");
const { getIndianSeasonLabel } = require("../ingestion/catalogMapper");
const {
  computeAgeMetrics,
  evaluateChildImmunization,
  getDevelopmentalMilestones,
  UIP_PREGNANCY_DOSES
} = require("../clinical/uipSchedule");
const { evaluatePediatricGrowth } = require("../clinical/whoGrowthStandards");
const { evaluatePaediatricEscalation, evaluateAdultClinicalEscalation } = require("../clinical/imciAndTriageRules");
const { getDiseasePredictorReport } = require("../modules/diseasePredictor");

const DISCLAIMER_TEXT = {
  en: "Decision-support guidance only — not a medical diagnosis, prescription, or probability of personal illness. Call 108 / 112 immediately for emergencies.",
  kn: "ಮಾರ್ಗದರ್ಶನ ಮಾತ್ರ — ವೈದ್ಯಕೀಯ ರೋಗನಿರ್ಣಯ ಅಥವಾ ಚಿಕಿತ್ಸೆಯಲ್ಲ. ತುರ್ತು ಪರಿಸ್ಥಿತಿಯಲ್ಲಿ ತಕ್ಷಣ 108 / 112 ಗೆ ಕರೆ ಮಾಡಿ.",
  hi: "केवल स्वास्थ्य मार्गदर्शन — यह चिकित्सीय निदान या दवा का नुस्खा नहीं है। आपातकाल में तुरंत 108 / 112 पर कॉल करें।"
};

/**
 * Builds the mandatory 10-point explainability card structure required for every recommendation.
 */
function buildRecommendationCard({
  id,
  priority = "ROUTINE",
  concern,
  whyRelevantToYou,
  personalFactorsConsidered = [],
  seasonalGeoFactors = [],
  precautions = [],
  warningSigns = [],
  whenToContactDoctor,
  dataSource,
  dataFreshness,
  limitations = []
}) {
  return {
    id,
    priority,
    concern,
    whyRelevantToYou,
    personalFactorsConsidered,
    seasonalGeoFactors,
    precautions,
    warningSigns,
    whenToContactDoctor,
    dataSource,
    dataFreshness,
    limitations
  };
}

/**
 * Retrieves public regional seasonal & environmental outlook for any CareSphere City without exposing PII.
 */
async function getEnvironmentalOutlook(cityId = "bengaluru") {
  const prisma = getPrisma();
  const normalizedCityId = String(cityId || "bengaluru").trim().toLowerCase();
  const city = await prisma.city.findFirst({
    where: { id: { equals: normalizedCityId, mode: "insensitive" } }
  });

  const season = getIndianSeasonLabel();
  const diseaseWhere = city
    ? { OR: [{ cityId: city.id }, { state: city.state, district: city.district }] }
    : {};

  const diseaseRows = await prisma.diseaseSurveillanceSeries.findMany({
    where: diseaseWhere,
    include: { disease: true, datasetSource: true },
    orderBy: { periodStart: "desc" }
  });

  const [forecastWeatherRaw, historicalWeatherRaw, stateTrendReport] = city
    ? await Promise.all([
        prisma.weatherObservation.findMany({
          where: { cityId: city.id, dataTag: "FORECAST" },
          orderBy: { observedDate: "asc" },
          take: 14
        }),
        prisma.weatherObservation.findMany({
          where: { cityId: city.id, dataTag: { not: "FORECAST" } },
          orderBy: { observedDate: "desc" },
          take: 1850
        }),
        getDiseasePredictorReport({ state: city.state, limit: 60 })
      ])
    : [[], [], { trends: [] }];

  const forecastWeather = forecastWeatherRaw;
  const historicalWeather = historicalWeatherRaw.slice().sort((a, b) => a.observedDate - b.observedDate);
  const recentHistWindow = historicalWeather.slice(-30);
  const histTemps = recentHistWindow.map(w => w.tempMeanC).filter(Number.isFinite);
  const histRh = recentHistWindow.map(w => w.rhMeanPct).filter(Number.isFinite);
  const histPrecip = recentHistWindow.map(w => w.precipMm).filter(Number.isFinite);

  // Aggregate real historical NASA POWER daily weather by calendar month (Jan..Dec) across observed years
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const monthBuckets = Array.from({ length: 12 }, (_, idx) => ({
    monthIndex: idx + 1,
    monthLabel: monthNames[idx],
    tempSum: 0,
    tempCount: 0,
    rhSum: 0,
    rhCount: 0,
    precipSum: 0,
    years: new Set()
  }));
  for (const w of historicalWeather) {
    const m = w.observedDate.getUTCMonth();
    const y = w.observedDate.getUTCFullYear();
    const b = monthBuckets[m];
    b.years.add(y);
    if (Number.isFinite(w.tempMeanC)) {
      b.tempSum += w.tempMeanC;
      b.tempCount += 1;
    }
    if (Number.isFinite(w.rhMeanPct)) {
      b.rhSum += w.rhMeanPct;
      b.rhCount += 1;
    }
    if (Number.isFinite(w.precipMm)) {
      b.precipSum += w.precipMm;
    }
  }
  const historicalClimateMonthly = monthBuckets
    .filter(b => b.tempCount > 0 || b.rhCount > 0 || b.years.size > 0)
    .map(b => ({
      monthIndex: b.monthIndex,
      monthLabel: b.monthLabel,
      meanTempC: b.tempCount ? Number((b.tempSum / b.tempCount).toFixed(1)) : null,
      meanHumidityPct: b.rhCount ? Number((b.rhSum / b.rhCount).toFixed(1)) : null,
      meanMonthlyPrecipMm: b.years.size ? Number((b.precipSum / b.years.size).toFixed(1)) : null,
      observedYearsCount: b.years.size
    }));

  // Aggregate unique discovered diseases for this geography
  const byDisease = new Map();
  for (const row of diseaseRows) {
    if (!byDisease.has(row.disease.canonicalCode)) {
      let drivers = [];
      let signs = [];
      try { drivers = JSON.parse(row.disease.climateDriversJson || "[]"); } catch { drivers = []; }
      try { signs = JSON.parse(row.disease.warningSignsJson || "[]"); } catch { signs = []; }
      byDisease.set(row.disease.canonicalCode, {
        diseaseCode: row.disease.canonicalCode,
        displayName: row.disease.displayName,
        category: row.disease.category,
        latestPeriod: row.periodStart.toISOString().slice(0, 10),
        latestCases: row.cases,
        cadence: row.cadence,
        dataTag: row.dataTag,
        sourceTitle: row.datasetSource?.title || "Ingested Public Surveillance",
        climateDrivers: drivers,
        warningSigns: signs
      });
    }
  }

  return {
    city: city ? { id: city.id, name: city.name, state: city.state, district: city.district, status: city.status } : { id: normalizedCityId, name: normalizedCityId, state: "India", district: normalizedCityId, status: "upcoming" },
    season,
    weatherSummary: {
      forecastDaysAvailable: forecastWeather.length,
      upcoming14Day: forecastWeather.map(w => ({
        date: w.observedDate.toISOString().slice(0, 10),
        tempMaxC: w.tempMaxC,
        tempMinC: w.tempMinC,
        precipMm: w.precipMm,
        rhMeanPct: w.rhMeanPct,
        dataTag: "FORECAST"
      })),
      latestHistoricalDate: historicalWeather.length ? historicalWeather[historicalWeather.length - 1].observedDate.toISOString().slice(0, 10) : null,
      historicalClimateContext: recentHistWindow.length ? {
        windowDays: recentHistWindow.length,
        meanTempC: histTemps.length ? Number((histTemps.reduce((a, b) => a + b, 0) / histTemps.length).toFixed(1)) : null,
        meanHumidityPct: histRh.length ? Number((histRh.reduce((a, b) => a + b, 0) / histRh.length).toFixed(1)) : null,
        totalWindowPrecipMm: histPrecip.length ? Number(histPrecip.reduce((a, b) => a + b, 0).toFixed(1)) : null
      } : null,
      historicalClimateMonthly,
      attribution: forecastWeather.length ? "Open-Meteo.com (CC BY 4.0) / NASA POWER" : "NASA POWER Historical Weather"
    },
    regionalDiseases: Array.from(byDisease.values()),
    regionalDiseaseTrends: (stateTrendReport?.trends || []).slice(0, 40),
    nationalDiseaseTrends: (stateTrendReport?.nationalTrends || []).slice(0, 12),
    discoveredDiseases: stateTrendReport?.discoveredDiseases || [],
    dataCompletenessNote: byDisease.size === 0
      ? `No historical disease surveillance series is yet available for ${city?.name || normalizedCityId}. Guidance uses verified seasonal & weather context without inventing surveillance numbers.`
      : `Historical disease records shown are labeled strictly with their observation date (${Array.from(byDisease.values())[0].latestPeriod}) and are not claimed to be real-time weekly outbreak totals.`
  };
}

function normalizeConditionTags(chronicText = "", clinicalContext = null) {
  const lower = String(chronicText || "").toLowerCase();
  return {
    diabetes: /\b(diabet|hyperglyc|hba1c|type\s*[12])\b/.test(lower),
    asthma: /\b(asthma|copd|bronch|wheez|respirat)\b/.test(lower),
    heart: /\b(heart|cardiac|hypertension|coronary|cad|arrhythm|blood pressure)\b/.test(lower),
    kidney: /\b(kidney|renal|ckd|nephro|dialysis)\b/.test(lower),
    pregnant: Boolean(clinicalContext?.isPregnant || /\b(pregnan|antenatal|gestation)\b/.test(lower))
  };
}

/**
 * Generates Universal Personalised & Preventive Health Intelligence for:
 * - Track A: Healthy individuals
 * - Track B: Paediatric dependents (0–17y) via verified guardian
 * - Track C: Individuals with medical conditions, oncology history vs active immunosuppression, pregnancy, elderly (60+)
 * Strictly consent-gated for personal health records and zero-PII external leakage.
 */
async function generatePersonalHealthIntelligence({
  userId,
  dependentId = null,
  cityIdOverride = null,
  language = "en"
}) {
  const prisma = getPrisma();
  const lang = ["en", "kn", "hi"].includes(String(language || "").toLowerCase())
    ? String(language).toLowerCase()
    : "en";

  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      profile: true,
      predictConsents: true
    }
  });
  if (!user) throw new AppError("User account not found.", 404);

  // Branch 1: Paediatric Dependent Intelligence (Guardian Access Controlled)
  if (dependentId) {
    const guardianLink = await prisma.guardianLink.findFirst({
      where: {
        guardianUserId: userId,
        dependentId,
        revokedAt: null
      },
      include: {
        dependent: {
          include: {
            growthRecords: { orderBy: { measuredAt: "desc" }, take: 3 },
            symptomCheckIns: { orderBy: { checkedAt: "desc" }, take: 1 }
          }
        }
      }
    });

    if (!guardianLink) {
      throw new AppError("Access denied: you are not an authorized guardian for this child profile.", 403);
    }
    if (!guardianLink.guardianConsentGiven) {
      throw new AppError("Verifiable guardian consent is required before accessing Paediatric Intelligence.", 403, { code: "CONSENT_REQUIRED" });
    }

    const child = guardianLink.dependent;
    const effectiveCityId = cityIdOverride || child.cityId || user.cityId || "bengaluru";
    const outlook = await getEnvironmentalOutlook(effectiveCityId);
    const age = computeAgeMetrics(child.dateOfBirth);

    const paediatricConsent = user.predictConsents.find(
      c => c.dependentId === child.id && c.scope === "PAEDIATRIC_INTELLIGENCE" && c.granted && !c.revokedAt
    ) || user.predictConsents.find(
      c => !c.dependentId && c.scope === "PAEDIATRIC_INTELLIGENCE" && c.granted && !c.revokedAt
    );

    const latestCheckIn = child.symptomCheckIns[0] || null;
    let parsedSymptoms = [];
    let parsedDangerSigns = [];
    if (latestCheckIn) {
      try { parsedSymptoms = JSON.parse(latestCheckIn.symptomsJson || "[]"); } catch { parsedSymptoms = []; }
      try { parsedDangerSigns = JSON.parse(latestCheckIn.dangerSignsJson || "[]"); } catch { parsedDangerSigns = []; }
    }

    const escalation = evaluatePaediatricEscalation({
      ageDays: age.ageDays,
      feverCelsius: latestCheckIn?.feverCelsius ?? null,
      dangerSigns: parsedDangerSigns,
      gestationalWeeks: child.gestationalWeeks
    });

    let documentedVaccines = [];
    if (child.immunizationJson) {
      try { documentedVaccines = JSON.parse(child.immunizationJson); } catch { documentedVaccines = []; }
    }
    const immunization = evaluateChildImmunization({
      dateOfBirth: child.dateOfBirth,
      documentedVaccines,
      hasImmunizationHistory: documentedVaccines.length > 0
    });

    const latestGrowth = child.growthRecords[0] || null;
    const growthEvaluation = latestGrowth
      ? evaluatePediatricGrowth({
          dateOfBirth: child.dateOfBirth,
          gender: child.gender,
          measuredAt: latestGrowth.measuredAt,
          weightKg: latestGrowth.weightKg,
          heightCm: latestGrowth.heightCm,
          headCircumferenceCm: latestGrowth.headCircumferenceCm,
          gestationalWeeks: child.gestationalWeeks
        })
      : {
          evaluable: false,
          reason: "NO_GROWTH_RECORDS",
          message: "No weight or height measurements logged yet. CareSphere never estimates child growth metrics without measurements."
        };

    const recommendations = [];

    // Vector & seasonal paediatric card tailored by exact age group
    const ageGroupLabel = age.ageGroup?.label || "Child";
    const isUnder6Months = typeof age.ageDays === "number" && age.ageDays < 183;
    recommendations.push(buildRecommendationCard({
      id: "paed-seasonal-protection",
      priority: escalation.hasImmediateEmergency ? "HIGH" : "ROUTINE",
      concern: `Seasonal & Vector-Borne Prevention for ${ageGroupLabel}`,
      whyRelevantToYou: `${child.displayName} is in the ${ageGroupLabel} bracket in ${outlook.city.name} during ${outlook.season.label}. This awareness card reflects local seasonal environment and does NOT claim your child will contract any illness.`,
      personalFactorsConsidered: [
        `Age group: ${ageGroupLabel} (${age.ageDays ?? "?"} days)`,
        child.gestationalWeeks ? `Birth gestation documented: ${child.gestationalWeeks} weeks` : "Gestational age not documented",
        child.allergies ? `Documented allergies: ${child.allergies}` : "No allergies documented"
      ],
      seasonalGeoFactors: [
        `${outlook.city.name} (${outlook.city.state}): ${outlook.season.label}`,
        ...(outlook.regionalDiseases.slice(0, 3).map(d => `${d.displayName} (${d.category}, ${d.latestPeriod} ${d.dataTag})`))
      ],
      precautions: isUnder6Months
        ? [
            "Use fine-mesh mosquito nets over the crib/stroller day and night; cover arms and legs with light cotton clothing.",
            "Avoid DEET or chemical mosquito sprays directly on infants under 2–6 months; ask a paediatrician before any topical repellent.",
            "Keep boiled/safe water for any formula prep (exclusively breastfeed 0–6 months unless advised by a paediatrician)."
          ]
        : [
            "Use long-sleeved breathable clothing, window screens, and paediatrician-approved mosquito protection during dawn/dusk.",
            "Ensure safe boiled/filtered drinking water and freshly cooked age-appropriate meals.",
            "Wash hands and toys regularly; avoid stagnant water in balcony planters or coolers."
          ],
      warningSigns: [
        "Baby under 3 months with temperature >= 38.0°C (100.4°F) or abnormally cold skin (<35.5°C)",
        "Unable to breastfeed/drink, vomiting everything, convulsions, unusual drowsiness/lethargy, or fast chest-indrawing breathing"
      ],
      whenToContactDoctor: "Call 108 / 112 immediately for any danger sign or fever >= 38.0°C in an infant under 3 months; otherwise contact your paediatrician if fever lasts >24–48h or oral intake drops.",
      dataSource: `${outlook.weatherSummary.attribution}; WHO IMCI; MoHFW UIP`,
      dataFreshness: outlook.weatherSummary.latestHistoricalDate || new Date().toISOString().slice(0, 10),
      limitations: [
        "Seasonal awareness does not diagnose illness or calculate paediatric drug dosages.",
        ...(paediatricConsent ? [] : ["Expanded PredictAI child health consent is not active; using guardian-verified child age & city context only."])
      ]
    }));

    recommendations.push(buildRecommendationCard({
      id: "paed-nutrition-immunization",
      priority: immunization.dueNow.length > 0 ? "MEDIUM" : "ROUTINE",
      concern: "Child Nutrition, Growth & UIP Immunisation Readiness",
      whyRelevantToYou: `Age-tailored nutrition and immunization tracking for ${ageGroupLabel}.`,
      personalFactorsConsidered: [
        child.feedingMode ? `Feeding mode: ${child.feedingMode}` : "Feeding history not specified",
        immunization.historyDocumented ? `${immunization.completed.length} documented UIP dose(s)` : "Vaccination history not yet uploaded"
      ],
      seasonalGeoFactors: [`UIP National Schedule applied (${outlook.city.state})`],
      precautions: [
        isUnder6Months
          ? "Exclusive breastfeeding on demand (0–6 months) supports passive immunity and hydration."
          : "Offer safe, nutrient-dense family foods alongside safe hydration; continue regular growth plotting.",
        ...(immunization.dueNow.length > 0 ? [`Due/verify UIP doses: ${immunization.dueNow.map(d => d.label).join(", ")}`] : [])
      ],
      warningSigns: ["Poor weight gain across consecutive visits", "Persistent refusal of feeds or reduced wet diapers"],
      whenToContactDoctor: "Bring your child's U-WIN / immunization card to your PHC or paediatrician at scheduled milestones or if growth measurements drop.",
      dataSource: `${immunization.source}; WHO MGRS Growth Standards`,
      dataFreshness: UIP_VERSION_TAG(),
      limitations: [immunization.missingHistoryNotice || growthEvaluation.message || "Verify all growth and vaccination entries with a clinician."]
    }));

    if (child.chronicConditions || child.neonatalNotes || child.allergies) {
      recommendations.push(buildRecommendationCard({
        id: "paed-medical-and-neonatal-history",
        priority: child.chronicConditions ? "MEDIUM" : "ROUTINE",
        concern: "Documented Paediatric Allergies, Chronic Conditions & Neonatal/Illness History",
        whyRelevantToYou: `Guardian-provided clinical notes for ${child.displayName} help clinicians factor birth/neonatal history, allergies, and prior illnesses into seasonal care.`,
        personalFactorsConsidered: [
          child.allergies ? `Allergies: ${child.allergies}` : "No allergies documented",
          child.chronicConditions ? `Chronic / congenital conditions: ${child.chronicConditions}` : "No chronic conditions documented",
          child.neonatalNotes ? `Neonatal / illness history: ${child.neonatalNotes}` : "No additional neonatal/illness notes documented",
          child.birthWeightGrams ? `Birth weight: ${child.birthWeightGrams} g` : null
        ].filter(Boolean),
        seasonalGeoFactors: [`${outlook.season.label} environmental caution in ${outlook.city.name}`],
        precautions: [
          "Keep written allergy details and prior paediatric hospital/neonatal summaries accessible during acute fever visits.",
          "Never administer unverified weight-based medication doses without a paediatrician or pharmacist confirming the exact formulation."
        ],
        warningSigns: ["Worsening wheeze/breathing difficulty, drug reaction rash/swelling, or inability to keep fluids down"],
        whenToContactDoctor: "Share these documented child history notes with your paediatrician before starting any new medication.",
        dataSource: "Guardian-Verified Child Profile (DPDP Act 2023 §9)",
        dataFreshness: child.updatedAt ? child.updatedAt.toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10),
        limitations: ["CareSphere does not invent paediatric diagnoses or auto-calculate drug dosages."]
      }));
    }

    return {
      profileType: "PAEDIATRIC_DEPENDENT",
      subject: {
        id: child.id,
        displayName: child.displayName,
        ageGroup: age.ageGroup,
        ageDays: age.ageDays,
        ageMonths: age.ageMonths,
        gender: child.gender,
        birthWeightGrams: child.birthWeightGrams ?? null,
        gestationalWeeks: child.gestationalWeeks ?? null,
        allergies: child.allergies || null,
        chronicConditions: child.chronicConditions || null,
        neonatalNotes: child.neonatalNotes || null,
        city: outlook.city.name
      },
      consent: {
        guardianConsentVerified: guardianLink.guardianConsentGiven,
        paediatricScopeOptIn: Boolean(paediatricConsent),
        dpdpComplianceNote: "Processed strictly under guardian authorization (DPDP Act 2023 §9); zero behavioural tracking or profiling."
      },
      urgentEscalations: escalation,
      environmentalOutlook: outlook,
      immunization,
      developmentalMilestones: getDevelopmentalMilestones(age.ageGroup?.id),
      growthEvaluation,
      recommendations,
      disclaimer: DISCLAIMER_TEXT[lang] || DISCLAIMER_TEXT.en
    };
  }

  // Branch 2: Adult / Patient Personal Intelligence
  const consentRecord = user.predictConsents.find(
    c => !c.dependentId && c.scope === "VAULT_PERSONALISATION" && c.granted && !c.revokedAt
  );
  const vaultAuthorized = Boolean(consentRecord);

  const effectiveCityId = cityIdOverride || user.cityId || "bengaluru";
  const [outlook, diseaseForecastReport] = await Promise.all([
    getEnvironmentalOutlook(effectiveCityId),
    getDiseasePredictorReport({ cityId: effectiveCityId, limit: 8 })
  ]);
  const age = computeAgeMetrics(user.profile?.dateOfBirth);

  // Strict privacy guard: NEVER fetch Health Vault tables if user has NOT granted VAULT_PERSONALISATION consent
  let medProfile = null;
  let clinicalContext = null;
  let recentRecords = [];
  let activePrescriptions = [];
  let latestCheckIn = null;

  if (vaultAuthorized) {
    [medProfile, clinicalContext, recentRecords, activePrescriptions, latestCheckIn] = await Promise.all([
      prisma.patientMedicalProfile.findUnique({ where: { userId } }),
      prisma.predictClinicalContext.findUnique({ where: { userId } }),
      prisma.medicalRecord.findMany({ where: { patientId: userId }, orderBy: { recordDate: "desc" }, take: 20 }),
      prisma.prescription.findMany({ where: { patientId: userId, status: "Active" }, take: 15 }),
      prisma.patientSymptomCheckIn.findFirst({ where: { userId, dependentId: null }, orderBy: { checkedAt: "desc" } })
    ]);
  }

  let symptomList = [];
  let dangerSigns = [];
  if (latestCheckIn) {
    try { symptomList = JSON.parse(latestCheckIn.symptomsJson || "[]"); } catch { symptomList = []; }
    try { dangerSigns = JSON.parse(latestCheckIn.dangerSignsJson || "[]"); } catch { dangerSigns = []; }
  }

  const recordSummaries = recentRecords.map(r => `${r.title} ${r.summary || ""}`).join(" ");
  const combinedConditions = [medProfile?.chronicConditions || "", clinicalContext?.cancerHistoryDetails || "", recordSummaries].join(" ");
  const tags = vaultAuthorized ? normalizeConditionTags(combinedConditions, clinicalContext) : {};
  const adultEscalation = evaluateAdultClinicalEscalation({
    ageYears: age.ageYears,
    chronicConditions: combinedConditions,
    clinicalContext,
    feverCelsius: latestCheckIn?.feverCelsius ?? null,
    symptoms: symptomList,
    dangerSigns
  });

  const isHealthyTrack = !vaultAuthorized || (
    !adultEscalation.hasPriorCancerHistory &&
    !adultEscalation.activeImmunosuppressed &&
    !tags.diabetes &&
    !tags.asthma &&
    !tags.heart &&
    !tags.kidney &&
    !tags.pregnant
  );

  const recommendations = [];

  const medicationLabels = activePrescriptions.map(p => `${p.medicationName}${p.strength ? ` ${p.strength}` : ""} (${p.dosage || p.status})`);
  const documentedAllergies = medProfile?.allergies && medProfile.allergies !== "None reported" ? medProfile.allergies : null;

  // Card 1: Universal Local Seasonal & Environmental Guidance (present for EVERY user, even with zero records)
  recommendations.push(buildRecommendationCard({
    id: "universal-seasonal-outlook",
    priority: adultEscalation.hasImmediateEmergency ? "HIGH" : "ROUTINE",
    concern: `${outlook.season.label} Preventive Health & Regional Awareness in ${outlook.city.name}`,
    whyRelevantToYou: `Tailored to your location (${outlook.city.name}, ${outlook.city.state}) and current seasonal weather conditions${age.known ? ` for age ${Math.floor(age.ageYears)} years` : ""}. Regional surveillance data increases awareness without predicting individual disease certainty.`,
    personalFactorsConsidered: [
      `City: ${outlook.city.name} (${outlook.city.state})`,
      age.known ? `Age bracket: ${age.ageGroup.label}` : "Date of birth not set in profile",
      vaultAuthorized
        ? `Health Vault consent: ACTIVE (${recentRecords.length} record(s), ${medicationLabels.length} active prescription(s)${documentedAllergies ? `, allergies: ${documentedAllergies}` : ""})`
        : "Health Vault consent not enabled — environmental track active only"
    ],
    seasonalGeoFactors: [
      outlook.season.summary,
      ...(diseaseForecastReport.trends.slice(0, 4).map(t => {
        const fcNext = t.forecastPoints[0];
        return `${t.diseaseName} (${t.category}, ${t.latestPeriod}: ${t.latestObservedCases} cases${fcNext ? `; forecast ${fcNext.date}: ${fcNext.predictedCases} [${fcNext.lower80}–${fcNext.upper80}]` : ""})`;
      }))
    ],
    precautions: [
      "Prevent mosquito breeding around living areas (empty stagnant trays/buckets weekly; use screens/bed nets).",
      "Drink boiled or verified safe drinking water and maintain hand hygiene before meals.",
      "Maintain balanced nutrition, regular physical activity suitable to your mobility, and age-appropriate preventive check-ups."
    ],
    warningSigns: [
      "Persistent high fever (>48–72 hours), severe dehydration, shortness of breath, chest pain, or unusual bleeding"
    ],
    whenToContactDoctor: "Book a physician consultation via CareSphere Doctors if fever persists beyond 48 hours or warning signs appear; call 108/112 immediately for emergencies.",
    dataSource: `${outlook.weatherSummary.attribution}; CareSphere Regional Disease Registry`,
    dataFreshness: outlook.weatherSummary.latestHistoricalDate || new Date().toISOString().slice(0, 10),
    limitations: [
      outlook.dataCompletenessNote,
      ...(vaultAuthorized ? [] : ["Grant PredictAI Health Vault consent below to include your documented medical history, allergies, and medications."])
    ]
  }));

  // Card 2+: Condition-Specific Personalisation (when Vault Consent Granted)
  if (vaultAuthorized && (documentedAllergies || medicationLabels.length > 0)) {
    recommendations.push(buildRecommendationCard({
      id: "medications-and-allergies-context",
      priority: "ROUTINE",
      concern: "Documented Medications & Allergy Precautions",
      whyRelevantToYou: "Your authorized CareSphere Health Vault lists current prescriptions and/or allergies that clinicians check before advising fever or seasonal care.",
      personalFactorsConsidered: [
        documentedAllergies ? `Allergies: ${documentedAllergies}` : "No allergies documented",
        medicationLabels.length ? `Active medications: ${medicationLabels.slice(0, 5).join("; ")}` : "No active prescriptions on file"
      ],
      seasonalGeoFactors: [`Medication safety during ${outlook.season.label} in ${outlook.city.name}`],
      precautions: [
        "Share your allergy list and current prescriptions before taking over-the-counter fever, pain, or allergy medicines.",
        "Store temperature-sensitive medicines safely away from high heat and damp humidity."
      ],
      warningSigns: ["Skin rash, lip/facial swelling, wheezing after medication, or severe stomach upset"],
      whenToContactDoctor: "Seek urgent medical help for allergic symptoms or check with your CareSphere doctor before stopping or combining prescribed medicines.",
      dataSource: "Authorized CareSphere Health Vault Prescriptions & Medical Profile",
      dataFreshness: medProfile?.updatedAt?.toISOString().slice(0, 10) || new Date().toISOString().slice(0, 10),
      limitations: ["Self-reported/external over-the-counter supplements not recorded in your Vault are excluded."]
    }));
  }

  if (vaultAuthorized) {
    if (adultEscalation.hasPriorCancerHistory || adultEscalation.activeImmunosuppressed) {
      recommendations.push(buildRecommendationCard({
        id: "oncology-history-personalisation",
        priority: adultEscalation.activeImmunosuppressed ? "HIGH" : "MEDIUM",
        concern: adultEscalation.activeImmunosuppressed
          ? "Active Immunosuppression / Cancer Treatment Infection Precautions"
          : "Previous Cancer History — Balanced Infection & Fever Guidance",
        whyRelevantToYou: adultEscalation.activeImmunosuppressed
          ? "Your authorized clinical context indicates active cancer therapy or documented immunosuppression."
          : "Your authorized history records a previous cancer diagnosis without documented active chemotherapy or immunosuppression. A past history alone is NOT assumed to mean current immunosuppression.",
        personalFactorsConsidered: [
          adultEscalation.activeImmunosuppressed ? "Active therapy / immunosuppression documented" : "Prior cancer history without active immunosuppression",
          latestCheckIn?.feverCelsius ? `Latest check-in temperature: ${latestCheckIn.feverCelsius}°C` : "No active fever temperature logged",
          clinicalContext?.immuneStatusNotes ? `Immune status note: ${clinicalContext.immuneStatusNotes}` : "Immune/WBC lab status not separately documented"
        ],
        seasonalGeoFactors: [`${outlook.season.label} infectious circulation in ${outlook.city.name}`],
        precautions: adultEscalation.activeImmunosuppressed
          ? [
              "Follow your treating oncologist's neutropenia / infection-avoidance protocol strictly (masking in crowded clinics, strict food/water safety).",
              "Keep your oncology emergency triage helpline number accessible at all times."
            ]
          : [
              "Keep follow-up oncology schedules current and inform attending clinicians of your prior treatment history.",
              "Observe standard seasonal hygiene and check with your doctor whether routine seasonal vaccinations (e.g., annual influenza) are appropriate for you."
            ],
        warningSigns: ["Temperature >= 38.0°C (100.4°F), chills, rigors, persistent cough, or painful urination"],
        whenToContactDoctor: adultEscalation.activeImmunosuppressed
          ? "Contact your treating oncology team IMMEDIATELY for fever >= 38.0°C or chills, or go straight to an emergency department."
          : "Consult your physician promptly for persistent fever or signs of infection, especially if your treatment or immune status changed recently.",
        dataSource: "Authorized CareSphere Medical Vault & Clinical Safety Rules",
        dataFreshness: clinicalContext?.updatedAt?.toISOString().slice(0, 10) || new Date().toISOString().slice(0, 10),
        limitations: ["CareSphere does not access live laboratory ANC/WBC counts unless explicitly documented; confirm immune status with your treating physician."]
      }));
    }

    if (tags.diabetes) {
      recommendations.push(buildRecommendationCard({
        id: "condition-diabetes",
        priority: "MEDIUM",
        concern: "Diabetes-Aware Seasonal Infection & Hydration Protection",
        whyRelevantToYou: "Authorized Health Vault documents diabetes/glycaemic history.",
        personalFactorsConsidered: ["Documented diabetes profile", `Prescriptions on file: ${activePrescriptions.length}`],
        seasonalGeoFactors: [`${outlook.season.label} infectious & gastrointestinal trends in ${outlook.city.name}`],
        precautions: [
          "During acute viral or diarrhoeal illness, monitor blood glucose more frequently and prevent dehydration.",
          "Inspect feet daily during monsoon moisture to prevent minor cuts from developing skin infections."
        ],
        warningSigns: ["Persistent vomiting preventing fluids, high glucose with rapid breathing, confusion, or spreading skin redness"],
        whenToContactDoctor: "Consult your physician early if fever or stomach illness disrupts eating or glucose readings.",
        dataSource: "Authorized CareSphere Health Vault",
        dataFreshness: medProfile?.updatedAt?.toISOString().slice(0, 10) || new Date().toISOString().slice(0, 10),
        limitations: ["Does not adjust insulin or oral hypoglycaemic dosages; follow your prescriber's sick-day rules."]
      }));
    }

    if (tags.asthma) {
      recommendations.push(buildRecommendationCard({
        id: "condition-respiratory",
        priority: "MEDIUM",
        concern: "Asthma / Respiratory Environmental Triggers",
        whyRelevantToYou: "Authorized Health Vault documents asthma/respiratory sensitivity.",
        personalFactorsConsidered: ["Documented respiratory history", `City weather humidity/temperature outlook`],
        seasonalGeoFactors: [`${outlook.city.name} humidity & seasonal temperature shifts`],
        precautions: [
          "Keep prescribed reliever inhalers accessible during damp weather, sudden temperature drops, or high particulate days.",
          "Minimize indoor mould/dampness during monsoon months."
        ],
        warningSigns: ["Increasing wheeze, shortness of breath at rest, or reliever inhaler needed more frequently than usual"],
        whenToContactDoctor: "Seek urgent care if reliever puffs do not quickly relieve breathing tightness.",
        dataSource: "Authorized CareSphere Health Vault & Weather Feed",
        dataFreshness: outlook.weatherSummary.latestHistoricalDate || new Date().toISOString().slice(0, 10),
        limitations: ["Local ambient pollen/AQI telemetry is not currently connected."]
      }));
    }

    if (tags.heart || tags.kidney) {
      recommendations.push(buildRecommendationCard({
        id: "condition-cardiorenal",
        priority: "MEDIUM",
        concern: "Cardiovascular & Renal Seasonal Caution",
        whyRelevantToYou: "Authorized Health Vault records heart or kidney condition considerations.",
        personalFactorsConsidered: [tags.heart ? "Cardiovascular condition" : "", tags.kidney ? "Renal condition" : ""].filter(Boolean),
        seasonalGeoFactors: [`${outlook.season.label} heat/hydration stress in ${outlook.city.name}`],
        precautions: [
          "Avoid self-medicating fever with over-the-counter NSAID painkillers unless cleared by your physician (renal/cardiac protection).",
          "Follow your physician's personalized fluid intake target during hot spells or fever."
        ],
        warningSigns: ["Chest tightness, sudden leg swelling, reduced urine output, or fainting"],
        whenToContactDoctor: "Call 108/112 for chest pain or shortness of breath; consult your physician before taking fever painkillers.",
        dataSource: "Authorized CareSphere Health Vault",
        dataFreshness: medProfile?.updatedAt?.toISOString().slice(0, 10) || new Date().toISOString().slice(0, 10),
        limitations: ["Personalized fluid/salt targets must be set by your cardiologist/nephrologist."]
      }));
    }

    if (tags.pregnant) {
      recommendations.push(buildRecommendationCard({
        id: "condition-pregnancy",
        priority: "MEDIUM",
        concern: "Maternal Preventive Care & Antenatal UIP Schedule",
        whyRelevantToYou: "Authorized clinical context documents pregnancy.",
        personalFactorsConsidered: [clinicalContext?.trimester ? `Trimester ${clinicalContext.trimester}` : "Pregnancy documented"],
        seasonalGeoFactors: [`Vector-borne/mosquito awareness in ${outlook.city.name}`],
        precautions: [
          "Prioritize mosquito protection (bed nets, long sleeves) and safe hydration/food hygiene.",
          `Confirm UIP antenatal Tetanus-Diphtheria doses: ${UIP_PREGNANCY_DOSES.map(d => `${d.label} (${d.timing})`).join("; ")}.`
        ],
        warningSigns: ["Fever, severe headache, visual blurring, sudden swelling, bleeding, or decreased fetal movement"],
        whenToContactDoctor: "Contact your obstetrician / ANC clinic immediately for fever or any obstetric danger sign.",
        dataSource: "Authorized CareSphere Context & MoHFW UIP",
        dataFreshness: new Date().toISOString().slice(0, 10),
        limitations: ["Routine obstetric monitoring schedules vary individually; follow your OB-GYN's plan."]
      }));
    }

    const labAndHospitalRecords = recentRecords.filter(r =>
      ["LAB_REPORT", "DISCHARGE_SUMMARY"].includes(String(r.recordType || "").toUpperCase())
    );
    if (labAndHospitalRecords.length > 0) {
      const labsCount = labAndHospitalRecords.filter(r => String(r.recordType).toUpperCase() === "LAB_REPORT").length;
      const hospCount = labAndHospitalRecords.filter(r => String(r.recordType).toUpperCase() === "DISCHARGE_SUMMARY").length;
      recommendations.push(buildRecommendationCard({
        id: "lab-and-hospitalisation-context",
        priority: hospCount > 0 ? "MEDIUM" : "ROUTINE",
        concern: "Documented Lab Reports & Past Hospitalisation Follow-Up",
        whyRelevantToYou: `Your authorized CareSphere Health Vault includes ${labsCount} laboratory report(s) and ${hospCount} hospital discharge summary(ies) relevant to seasonal health follow-up.`,
        personalFactorsConsidered: labAndHospitalRecords.slice(0, 4).map(r =>
          `${r.recordType}: ${r.title} (${r.recordDate.toISOString().slice(0, 10)})`
        ),
        seasonalGeoFactors: [`Seasonal fever/infection recovery precautions in ${outlook.city.name}`],
        precautions: [
          "Keep recent lab reference values and hospital discharge instructions accessible when discussing new fever or seasonal symptoms with your doctor.",
          hospCount > 0
            ? "After any prior hospitalisation, monitor early signs of infection, hydration, and scheduled follow-up blood work closely."
            : "Confirm with your clinician whether periodic repeat lab tests are due."
        ],
        warningSigns: ["Recurrent symptoms similar to your prior hospital admission or newly abnormal fatigue/fever"],
        whenToContactDoctor: "Share these specific CareSphere Health Vault reports via your 6-digit Access Pass at your next consultation.",
        dataSource: "Authorized CareSphere Health Vault (LAB_REPORT / DISCHARGE_SUMMARY)",
        dataFreshness: labAndHospitalRecords[0].recordDate.toISOString().slice(0, 10),
        limitations: ["CareSphere summarises recorded report titles/dates only; laboratory numeric interpretation must be performed by a licensed clinician."]
      }));
    }
  }

  if (age.known && age.ageYears >= 60) {
    recommendations.push(buildRecommendationCard({
      id: "elderly-preventive-care",
      priority: "ROUTINE",
      concern: "Older Adult (60+) Seasonal & Preventive Care Considerations",
      whyRelevantToYou: "Adults aged 60+ benefit from earlier hydration, heat/cold stress, and respiratory protection.",
      personalFactorsConsidered: [`Age: ${Math.floor(age.ageYears)} years`],
      seasonalGeoFactors: [`${outlook.season.label} in ${outlook.city.name}`],
      precautions: [
        "Monitor hydration proactively even when thirst signals feel mild; avoid midday outdoor heat.",
        "Review annual influenza and pneumococcal vaccination eligibility with your physician.",
        "Maintain fall-safe lighting and non-slip footwear during rainy weather."
      ],
      warningSigns: ["New confusion, dizziness/falls, mild fever with weakness, or reduced appetite"],
      whenToContactDoctor: "Older adults can develop serious infections with mild fever — seek medical review early if energy or alertness drops.",
      dataSource: "CareSphere Age-Stratified Preventive Guidelines",
      dataFreshness: new Date().toISOString().slice(0, 10),
      limitations: ["General age-specific guidance; coordinate medication changes with your regular doctor."]
    }));
  }

  // Track A fallback preventative wellness checkups card when healthy & no condition card triggered
  if (isHealthyTrack) {
    recommendations.push(buildRecommendationCard({
      id: "healthy-preventive-planner",
      priority: "ROUTINE",
      concern: "Routine Preventive Screening & Wellness Guidance",
      whyRelevantToYou: vaultAuthorized
        ? "No chronic illnesses are documented in your authorized vault — staying preventive keeps risk low. Absence of recorded diagnoses does not prove that a person has no medical condition."
        : "Universal preventive guidance provided regardless of prior medical history. Absence of recorded diagnoses does not prove that a person has no medical condition.",
      personalFactorsConsidered: [
        age.known ? `Age: ${Math.floor(age.ageYears)} years` : "Age not specified",
        medProfile?.bloodGroup ? `Blood group documented: ${medProfile.bloodGroup}` : "Blood group not yet documented",
        "Absence of recorded diagnoses is not clinical proof of zero underlying conditions"
      ],
      seasonalGeoFactors: [`${outlook.city.name} routine primary care calendar`],
      precautions: [
        "Schedule annual blood pressure, fasting blood glucose, and general preventive check-ups as advised by primary care guidelines.",
        "Verify tetanus/adult booster and hepatitis-B immunization status with your clinician.",
        "Aim for 150 minutes/week of moderate physical activity and balanced nutrition."
      ],
      warningSigns: ["Unexplained weight loss, persistent fatigue >2 weeks, or prolonged fever"],
      whenToContactDoctor: "Use CareSphere Doctors to book a routine preventive consultation.",
      dataSource: "Standard Adult Preventive Guidelines",
      dataFreshness: new Date().toISOString().slice(0, 10),
      limitations: ["Does not substitute for individualized screening tests advised by your doctor."]
    }));
  }

  return {
    profileType: isHealthyTrack ? "HEALTHY_INDIVIDUAL" : "CONDITION_AWARE_ADULT",
    subject: {
      userId,
      ageGroup: age.ageGroup,
      ageYears: age.known ? Math.floor(age.ageYears) : null,
      city: outlook.city.name
    },
    consent: {
      vaultPersonalisationGranted: vaultAuthorized,
      grantedAt: consentRecord?.grantedAt || null,
      recordsAccessed: vaultAuthorized,
      privacyNote: vaultAuthorized
        ? "Authorized local CareSphere records evaluated privately inside CareSphere; zero PII shared with external AI services."
        : "Private medical records were NOT read because PredictAI Health Vault consent is currently off."
    },
    urgentEscalations: adultEscalation,
    environmentalOutlook: outlook,
    regionalDiseaseTrends: diseaseForecastReport.trends,
    nationalDiseaseTrends: diseaseForecastReport.nationalTrends || outlook.nationalDiseaseTrends || [],
    recommendations,
    disclaimer: DISCLAIMER_TEXT[lang] || DISCLAIMER_TEXT.en
  };
}

function UIP_VERSION_TAG() {
  return "2026-MoHFW-UIP";
}

module.exports = {
  DISCLAIMER_TEXT,
  getEnvironmentalOutlook,
  generatePersonalHealthIntelligence
};
