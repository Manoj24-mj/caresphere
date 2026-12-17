"use strict";

const { getPrisma } = require("../config/database");
const { success, error } = require("../utils/response");
const { AppError } = require("../utils/errors");
const { recordAudit } = require("../middleware/audit");

const { getMlWorkerStatus } = require("../predictai/forecasting/mlWorkerClient");
const {
  KARNATAKA_OFFICIAL_DISTRICTS,
  KARNATAKA_SURVEILLANCE_TEMPLATE_HEADERS,
  KARNATAKA_SURVEILLANCE_CSV_TEMPLATE,
  ingestDiseaseCsvToDb,
  ingestResourceCsvToDb,
  parseDiseaseSurveillanceJson,
  evaluateAndPersistDiseaseModels
} = require("../predictai/ingestion/datasetIngestionService");
const { fetchLiveOpenMeteoForecast } = require("../predictai/ingestion/weatherIngestion");
const { computeAgeMetrics } = require("../predictai/clinical/uipSchedule");
const { evaluatePediatricGrowth } = require("../predictai/clinical/whoGrowthStandards");
const { evaluatePaediatricEscalation, evaluateAdultClinicalEscalation } = require("../predictai/clinical/imciAndTriageRules");

const { getEnvironmentalOutlook, generatePersonalHealthIntelligence } = require("../predictai/personalisation/personalisationService");
const { listAuthorizedPatientsForDoctor, generateDoctorPatientPredictor } = require("../predictai/personalisation/doctorPredictorService");
const { getDiseasePredictorReport, getAdminMonitoringReport } = require("../predictai/modules/diseasePredictor");
const { assessIndividualDiseaseRisk } = require("../predictai/modules/individualDiseaseRiskEngine");
const { getBedAvailabilityPredictorReport } = require("../predictai/modules/bedPredictor");
const { getBloodDemandPredictorReport } = require("../predictai/modules/bloodPredictor");
const { getMedicineDemandPredictorReport } = require("../predictai/modules/medicinePredictor");
const { getHospitalDemandPredictorReport, getHospitalPredictorWorkspace } = require("../predictai/modules/hospitalPredictor");
const { getStaffRequirementPredictorReport } = require("../predictai/modules/staffPredictor");

const PREDICTAI_CONSENT_VERSION = "2026-12-14-predictai-v1";

async function getHealth(req, res, next) {
  try {
    const prisma = getPrisma();
    const [sourcesCount, diseaseCatalogCount, weatherCount] = await Promise.all([
      prisma.predictDatasetSource.count(),
      prisma.diseaseCatalog.count(),
      prisma.weatherObservation.count()
    ]);

    return success(res, {
      service: "CareSphere PredictAI Intelligence Operator",
      engine: getMlWorkerStatus(),
      sourcesCount,
      discoveredDiseasesCount: diseaseCatalogCount,
      weatherObservationsCount: weatherCount,
      disclaimer: "Decision-support intelligence only; does not replace licensed physicians or emergency care (108/112)."
    }, "PredictAI intelligence status retrieved.");
  } catch (err) {
    next(err);
  }
}

async function listDatasetSources(req, res, next) {
  try {
    const prisma = getPrisma();
    const moduleFilter = req.query?.module ? String(req.query.module).toUpperCase() : undefined;
    const sources = await prisma.predictDatasetSource.findMany({
      where: moduleFilter ? { module: moduleFilter } : undefined,
      orderBy: { ingestedAt: "desc" },
      take: 40,
      select: {
        id: true,
        title: true,
        module: true,
        publisher: true,
        sourceUrl: true,
        licenseName: true,
        geographicCoverage: true,
        cadence: true,
        dataTag: true,
        startDate: true,
        endDate: true,
        rowCount: true,
        limitationsNote: true,
        ingestedAt: true
      }
    });
    return success(res, { sources }, `Retrieved ${sources.length} verified dataset source records.`);
  } catch (err) {
    next(err);
  }
}

async function getPublicEnvironmentalOutlook(req, res, next) {
  try {
    const cityId = req.query?.cityId ? String(req.query.cityId) : "bengaluru";
    const outlook = await getEnvironmentalOutlook(cityId);
    return success(res, outlook, "Public seasonal & environmental outlook retrieved.");
  } catch (err) {
    next(err);
  }
}

// ==========================================
// PATIENT & GUARDIAN INTELLIGENCE ENDPOINTS
// ==========================================

async function getMyConsents(req, res, next) {
  try {
    const prisma = getPrisma();
    const consents = await prisma.predictAIConsent.findMany({
      where: { userId: req.user.id },
      orderBy: { updatedAt: "desc" }
    });
    return success(res, { consentVersion: PREDICTAI_CONSENT_VERSION, consents }, "PredictAI consent preferences retrieved.");
  } catch (err) {
    next(err);
  }
}

async function updateMyConsent(req, res, next) {
  try {
    const prisma = getPrisma();
    const scope = String(req.body?.scope || "").toUpperCase();
    if (scope !== "VAULT_PERSONALISATION" && scope !== "PAEDIATRIC_INTELLIGENCE") {
      return error(res, "scope must be VAULT_PERSONALISATION or PAEDIATRIC_INTELLIGENCE.", 400);
    }
    if (typeof req.body?.granted !== "boolean") {
      return error(res, "granted boolean flag is required (never pre-selected).", 400);
    }

    const granted = req.body.granted;
    const dependentId = req.body?.dependentId ? String(req.body.dependentId) : null;

    if (dependentId) {
      const link = await prisma.guardianLink.findFirst({
        where: { guardianUserId: req.user.id, dependentId, revokedAt: null }
      });
      if (!link) {
        return error(res, "Not authorized as guardian for this child profile.", 403);
      }
    }

    const existing = await prisma.predictAIConsent.findFirst({
      where: { userId: req.user.id, dependentId, scope }
    });

    const dataPayload = {
      granted,
      consentVersion: PREDICTAI_CONSENT_VERSION,
      purposeSummary: scope === "PAEDIATRIC_INTELLIGENCE"
        ? "Guardian-authorized paediatric immunization, WHO growth Z-score, and IMCI safety guidance (zero profiling)."
        : "Patient-authorized Health Vault personalisation for local seasonal and clinical safety guidance.",
      grantedAt: granted ? new Date() : existing?.grantedAt || null,
      revokedAt: granted ? null : new Date()
    };

    const saved = existing
      ? await prisma.predictAIConsent.update({ where: { id: existing.id }, data: dataPayload })
      : await prisma.predictAIConsent.create({ data: { userId: req.user.id, dependentId, scope, ...dataPayload } });

    await recordAudit(req.user.id, "UPDATE_PREDICTAI_CONSENT", "PREDICTAI_CONSENT", saved.id, req, {
      scope,
      granted,
      dependentId: dependentId ? "[LINKED]" : null
    });

    return success(res, { consent: saved }, granted ? "Explicit consent granted." : "Consent revoked.");
  } catch (err) {
    next(err);
  }
}

async function updateClinicalContext(req, res, next) {
  try {
    const prisma = getPrisma();
    const body = req.body || {};

    const hasPriorCancerHistory = Boolean(body.hasPriorCancerHistory);
    const inActiveCancerTreatment = Boolean(body.inActiveCancerTreatment);
    const documentedImmunosuppression = Boolean(body.documentedImmunosuppression);
    const isPregnant = Boolean(body.isPregnant);
    const trimester = body.trimester !== undefined && body.trimester !== null && body.trimester !== ""
      ? Number.parseInt(body.trimester, 10)
      : null;

    if (trimester !== null && (!Number.isFinite(trimester) || trimester < 1 || trimester > 3)) {
      return error(res, "trimester must be 1, 2, or 3.", 400);
    }

    const saved = await prisma.predictClinicalContext.upsert({
      where: { userId: req.user.id },
      update: {
        hasPriorCancerHistory,
        cancerHistoryDetails: body.cancerHistoryDetails ? String(body.cancerHistoryDetails).trim().slice(0, 255) : null,
        inActiveCancerTreatment,
        documentedImmunosuppression,
        immuneStatusNotes: body.immuneStatusNotes ? String(body.immuneStatusNotes).trim().slice(0, 255) : null,
        isPregnant,
        trimester,
        activeMedicationsText: body.activeMedicationsText ? String(body.activeMedicationsText).trim().slice(0, 1000) : null,
        previousSurgeriesText: body.previousSurgeriesText ? String(body.previousSurgeriesText).trim().slice(0, 1000) : null
      },
      create: {
        userId: req.user.id,
        hasPriorCancerHistory,
        cancerHistoryDetails: body.cancerHistoryDetails ? String(body.cancerHistoryDetails).trim().slice(0, 255) : null,
        inActiveCancerTreatment,
        documentedImmunosuppression,
        immuneStatusNotes: body.immuneStatusNotes ? String(body.immuneStatusNotes).trim().slice(0, 255) : null,
        isPregnant,
        trimester,
        activeMedicationsText: body.activeMedicationsText ? String(body.activeMedicationsText).trim().slice(0, 1000) : null,
        previousSurgeriesText: body.previousSurgeriesText ? String(body.previousSurgeriesText).trim().slice(0, 1000) : null
      }
    });

    await recordAudit(req.user.id, "UPDATE_CLINICAL_CONTEXT", "PREDICTAI_CONTEXT", saved.id, req);
    return success(res, { clinicalContext: saved }, "Clinical context saved cleanly.");
  } catch (err) {
    next(err);
  }
}

async function getMyPredictionSummary(req, res, next) {
  try {
    const dependentId = req.query?.dependentId ? String(req.query.dependentId) : null;
    const cityIdOverride = req.query?.cityId ? String(req.query.cityId) : null;
    const language = req.query?.lang ? String(req.query.lang) : "en";

    const report = await generatePersonalHealthIntelligence({
      userId: req.user.id,
      dependentId,
      cityIdOverride,
      language
    });

    await recordAudit(req.user.id, "VIEW_PREDICTAI_PERSONAL_SUMMARY", dependentId ? "DEPENDENT_HEALTH" : "MEDICAL_VAULT", dependentId || req.user.id, req, {
      profileType: report.profileType
    });

    return success(res, report, "Personalised preventive health intelligence generated.");
  } catch (err) {
    next(err);
  }
}

async function listMyDependents(req, res, next) {
  try {
    const prisma = getPrisma();
    const links = await prisma.guardianLink.findMany({
      where: { guardianUserId: req.user.id, revokedAt: null },
      include: {
        dependent: {
          include: {
            growthRecords: { orderBy: { measuredAt: "desc" }, take: 1 }
          }
        }
      },
      orderBy: { createdAt: "desc" }
    });

    const dependents = links.map(l => {
      const age = computeAgeMetrics(l.dependent.dateOfBirth);
      return {
        id: l.dependent.id,
        displayName: l.dependent.displayName,
        dateOfBirth: l.dependent.dateOfBirth.toISOString().slice(0, 10),
        ageGroup: age.ageGroup,
        ageDays: age.ageDays,
        ageMonths: age.ageMonths,
        gender: l.dependent.gender,
        cityId: l.dependent.cityId,
        relationship: l.relationship,
        guardianConsentGiven: l.guardianConsentGiven,
        gestationalWeeks: l.dependent.gestationalWeeks,
        birthWeightGrams: l.dependent.birthWeightGrams,
        allergies: l.dependent.allergies,
        chronicConditions: l.dependent.chronicConditions,
        neonatalNotes: l.dependent.neonatalNotes,
        feedingMode: l.dependent.feedingMode,
        latestGrowth: l.dependent.growthRecords[0] || null
      };
    });

    return success(res, { dependents }, `Retrieved ${dependents.length} child/dependent profile(s).`);
  } catch (err) {
    next(err);
  }
}

async function createDependentProfile(req, res, next) {
  try {
    const prisma = getPrisma();
    const body = req.body || {};
    const displayName = String(body.displayName || "").trim();
    const dobStr = String(body.dateOfBirth || "").trim();
    const relationship = String(body.relationship || "").trim().toUpperCase();

    if (displayName.length < 2 || displayName.length > 120) {
      return error(res, "displayName must be between 2 and 120 characters.", 400);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dobStr)) {
      return error(res, "dateOfBirth must be in YYYY-MM-DD format.", 400);
    }
    const dob = new Date(`${dobStr}T00:00:00.000Z`);
    const age = computeAgeMetrics(dob);
    if (!age.known || !age.isMinor) {
      return error(res, "Dependent paediatric profile must belong to a minor aged 0–17 years.", 400);
    }
    if (!["MOTHER", "FATHER", "LEGAL_GUARDIAN"].includes(relationship)) {
      return error(res, "relationship must be MOTHER, FATHER, or LEGAL_GUARDIAN.", 400);
    }
    if (body.guardianConsentGiven !== true) {
      return error(res, "Verifiable parent/guardian consent is required before creating a child profile (DPDP Act 2023 §9).", 400, { code: "CONSENT_REQUIRED" });
    }

    const gestationalWeeks = body.gestationalWeeks !== undefined && body.gestationalWeeks !== "" && body.gestationalWeeks !== null
      ? Number(body.gestationalWeeks)
      : null;
    if (gestationalWeeks !== null && (!Number.isInteger(gestationalWeeks) || gestationalWeeks < 22 || gestationalWeeks > 44)) {
      return error(res, "gestationalWeeks must be a whole number between 22 and 44 weeks.", 400);
    }

    const rawBirthWeight = body.birthWeightGrams;
    const birthWeightGrams = rawBirthWeight !== undefined && rawBirthWeight !== "" && rawBirthWeight !== null
      ? Number(rawBirthWeight)
      : null;
    if (birthWeightGrams !== null && (!Number.isInteger(birthWeightGrams) || birthWeightGrams < 300 || birthWeightGrams > 7500)) {
      return error(res, "birthWeightGrams must be a whole number between 300 and 7500 grams.", 400);
    }

    const vaccines = Array.isArray(body.documentedVaccines)
      ? body.documentedVaccines.map(v => String(v || "").trim()).filter(Boolean)
      : [];

    const created = await prisma.$transaction(async (tx) => {
      const dependent = await tx.dependentProfile.create({
        data: {
          displayName,
          dateOfBirth: dob,
          gender: body.gender ? String(body.gender).trim().slice(0, 30) : null,
          cityId: body.cityId ? String(body.cityId).trim().toLowerCase() : (req.user.cityId || "bengaluru"),
          bloodGroup: body.bloodGroup ? String(body.bloodGroup).trim().slice(0, 10) : null,
          allergies: body.allergies ? String(body.allergies).trim().slice(0, 500) : null,
          chronicConditions: body.chronicConditions ? String(body.chronicConditions).trim().slice(0, 500) : null,
          gestationalWeeks,
          birthWeightGrams,
          neonatalNotes: body.neonatalNotes ? String(body.neonatalNotes).trim().slice(0, 500) : null,
          feedingMode: body.feedingMode ? String(body.feedingMode).trim().slice(0, 60) : null,
          immunizationJson: vaccines.length ? JSON.stringify(vaccines) : null
        }
      });

      const link = await tx.guardianLink.create({
        data: {
          guardianUserId: req.user.id,
          dependentId: dependent.id,
          relationship,
          verificationStatus: "SELF_ATTESTED",
          guardianConsentGiven: true,
          consentGrantedAt: new Date()
        }
      });

      await tx.predictAIConsent.create({
        data: {
          userId: req.user.id,
          dependentId: dependent.id,
          scope: "PAEDIATRIC_INTELLIGENCE",
          granted: true,
          consentVersion: PREDICTAI_CONSENT_VERSION,
          purposeSummary: "Guardian-authorized paediatric immunization, WHO growth Z-score, and IMCI safety guidance.",
          grantedAt: new Date()
        }
      });

      return { dependent, link };
    });

    await recordAudit(req.user.id, "CREATE_PAEDIATRIC_DEPENDENT", "DEPENDENT_HEALTH", created.dependent.id, req, {
      relationship
    });

    return success(res, {
      dependent: {
        id: created.dependent.id,
        displayName: created.dependent.displayName,
        ageGroup: age.ageGroup
      }
    }, "Paediatric dependent profile registered under guardian consent.", 201);
  } catch (err) {
    next(err);
  }
}

async function addPediatricGrowthRecord(req, res, next) {
  try {
    const prisma = getPrisma();
    const dependentId = String(req.body?.dependentId || "").trim();
    if (!dependentId) return error(res, "dependentId is required.", 400);

    const link = await prisma.guardianLink.findFirst({
      where: { guardianUserId: req.user.id, dependentId, revokedAt: null },
      include: { dependent: true }
    });
    if (!link) return error(res, "Not authorized as guardian for this child profile.", 403);

    const weightKg = req.body.weightKg !== undefined && req.body.weightKg !== "" && req.body.weightKg !== null
      ? Number(req.body.weightKg) : null;
    const heightCm = req.body.heightCm !== undefined && req.body.heightCm !== "" && req.body.heightCm !== null
      ? Number(req.body.heightCm) : null;
    const headCircumferenceCm = req.body.headCircumferenceCm !== undefined && req.body.headCircumferenceCm !== "" && req.body.headCircumferenceCm !== null
      ? Number(req.body.headCircumferenceCm) : null;

    if (weightKg === null && heightCm === null && headCircumferenceCm === null) {
      return error(res, "At least one measurement (weightKg, heightCm, or headCircumferenceCm) is required.", 400);
    }
    if (weightKg !== null && (!Number.isFinite(weightKg) || weightKg < 0.5 || weightKg > 150)) {
      return error(res, "weightKg must be between 0.5 and 150 kg.", 400);
    }
    if (heightCm !== null && (!Number.isFinite(heightCm) || heightCm < 20 || heightCm > 240)) {
      return error(res, "heightCm must be between 20 and 240 cm.", 400);
    }
    if (headCircumferenceCm !== null && (!Number.isFinite(headCircumferenceCm) || headCircumferenceCm < 15 || headCircumferenceCm > 80)) {
      return error(res, "headCircumferenceCm must be between 15 and 80 cm.", 400);
    }

    const evaluation = evaluatePediatricGrowth({
      dateOfBirth: link.dependent.dateOfBirth,
      gender: link.dependent.gender,
      measuredAt: new Date(),
      weightKg,
      heightCm,
      headCircumferenceCm,
      gestationalWeeks: link.dependent.gestationalWeeks
    });

    const record = await prisma.pediatricGrowthRecord.create({
      data: {
        dependentId,
        weightKg,
        heightCm,
        headCircumferenceCm,
        weightForAgeZ: evaluation.results?.weightForAge?.zScore ?? null,
        heightForAgeZ: evaluation.results?.lengthHeightForAge?.zScore ?? null,
        notes: req.body.notes ? String(req.body.notes).trim().slice(0, 300) : null
      }
    });

    await recordAudit(req.user.id, "LOG_PAEDIATRIC_GROWTH", "DEPENDENT_HEALTH", dependentId, req);
    return success(res, { record, evaluation }, "Child growth measurement saved and evaluated against WHO standards.", 201);
  } catch (err) {
    next(err);
  }
}

async function submitSymptomCheckIn(req, res, next) {
  try {
    const prisma = getPrisma();
    const dependentId = req.body?.dependentId ? String(req.body.dependentId).trim() : null;
    const feverCelsius = req.body?.feverCelsius !== undefined && req.body.feverCelsius !== "" && req.body.feverCelsius !== null
      ? Number(req.body.feverCelsius)
      : null;

    if (feverCelsius !== null && (!Number.isFinite(feverCelsius) || feverCelsius < 30 || feverCelsius > 45)) {
      return error(res, "feverCelsius must be between 30.0 and 45.0 °C.", 400);
    }

    const durationDays = req.body?.durationDays !== undefined && req.body?.durationDays !== "" && req.body?.durationDays !== null
      ? Number(req.body.durationDays)
      : null;
    if (durationDays !== null && (!Number.isInteger(durationDays) || durationDays < 0 || durationDays > 365)) {
      return error(res, "durationDays must be a whole number between 0 and 365.", 400);
    }

    const symptoms = Array.isArray(req.body?.symptoms) ? req.body.symptoms.map(s => String(s).trim()).filter(Boolean) : [];
    const dangerSigns = Array.isArray(req.body?.dangerSigns) ? req.body.dangerSigns.map(s => String(s).trim()).filter(Boolean) : [];

    let escalation;
    if (dependentId) {
      const link = await prisma.guardianLink.findFirst({
        where: { guardianUserId: req.user.id, dependentId, revokedAt: null },
        include: { dependent: true }
      });
      if (!link) return error(res, "Not authorized as guardian for this child profile.", 403);
      const age = computeAgeMetrics(link.dependent.dateOfBirth);
      escalation = evaluatePaediatricEscalation({
        ageDays: age.ageDays,
        feverCelsius,
        dangerSigns,
        gestationalWeeks: link.dependent.gestationalWeeks
      });
    } else {
      const user = await prisma.user.findUnique({
        where: { id: req.user.id },
        include: { profile: true, medicalProfile: true, clinicalContext: true }
      });
      const age = computeAgeMetrics(user?.profile?.dateOfBirth);
      escalation = evaluateAdultClinicalEscalation({
        ageYears: age.ageYears,
        chronicConditions: user?.medicalProfile?.chronicConditions || "",
        clinicalContext: user?.clinicalContext || null,
        feverCelsius,
        symptoms,
        dangerSigns
      });
    }

    const saved = await prisma.patientSymptomCheckIn.create({
      data: {
        userId: req.user.id,
        dependentId,
        feverCelsius,
        symptomsJson: JSON.stringify(symptoms.slice(0, 20)),
        dangerSignsJson: JSON.stringify(dangerSigns.slice(0, 20)),
        durationDays,
        notes: req.body?.notes ? String(req.body.notes).trim().slice(0, 500) : null
      }
    });

    await recordAudit(req.user.id, "SUBMIT_SYMPTOM_CHECKIN", dependentId ? "DEPENDENT_HEALTH" : "MEDICAL_VAULT", dependentId || saved.id, req, {
      hasImmediateEmergency: Boolean(escalation?.hasImmediateEmergency)
    });

    return success(res, { checkInId: saved.id, escalation }, "Symptom check-in evaluated.", 201);
  } catch (err) {
    next(err);
  }
}

/**
 * Multi-factor individual Disease Predictor assessment (Patient & verified Guardian scope).
 * POST /api/predictai/me/disease-assessment
 */
async function assessDiseaseRisk(req, res, next) {
  try {
    const prisma = getPrisma();
    const body = req.body || {};
    const dependentId = body.dependentId ? String(body.dependentId).trim() : null;
    let fallbackProfile = {};
    let cityId = body.cityId ? String(body.cityId).trim().toLowerCase() : "bengaluru";

    if (dependentId) {
      const link = await prisma.guardianLink.findFirst({
        where: { guardianUserId: req.user.id, dependentId, revokedAt: null },
        include: { dependent: true }
      });
      if (!link) {
        return error(res, "Not authorized as guardian for this child profile.", 403);
      }
      const age = computeAgeMetrics(link.dependent.dateOfBirth);
      cityId = body.cityId ? String(body.cityId).trim().toLowerCase() : (link.dependent.cityId || "bengaluru");
      const chronicText = String(link.dependent.chronicConditions || "").toLowerCase();
      const depConditions = [];
      if (/\b(asthma|copd|wheez)\b/.test(chronicText)) depConditions.push("ASTHMA_COPD");
      if (/\b(diabet)\b/.test(chronicText)) depConditions.push("DIABETES");
      if (/\b(heart|cardiac|congenital)\b/.test(chronicText)) depConditions.push("HYPERTENSION_HEART");
      fallbackProfile = {
        ageYears: age.ageYears,
        ageMonths: age.ageMonths,
        ageDays: age.ageDays,
        gender: link.dependent.gender,
        gestationalWeeks: link.dependent.gestationalWeeks,
        vaultConditions: depConditions
      };
    } else {
      const user = await prisma.user.findUnique({
        where: { id: req.user.id },
        include: { profile: true, predictConsents: true }
      });
      if (!user) return error(res, "User account not found.", 404);
      cityId = body.cityId ? String(body.cityId).trim().toLowerCase() : (user.cityId || "bengaluru");
      const age = computeAgeMetrics(user.profile?.dateOfBirth);

      // Strictly respect Health Vault consent before reading medical records/context
      const vaultAuthorized = Boolean(
        user.predictConsents.find(
          c => !c.dependentId && c.scope === "VAULT_PERSONALISATION" && c.granted && !c.revokedAt
        )
      );
      let vaultConditions = [];
      let clinicalContext = null;
      if (vaultAuthorized) {
        const [medProfile, ctx] = await Promise.all([
          prisma.patientMedicalProfile.findUnique({ where: { userId: req.user.id } }),
          prisma.predictClinicalContext.findUnique({ where: { userId: req.user.id } })
        ]);
        clinicalContext = ctx;
        const rawChronic = `${medProfile?.chronicConditions || ""} ${ctx?.cancerHistoryDetails || ""}`.toLowerCase();
        if (/\b(diabet|hyperglyc|hba1c)/.test(rawChronic)) vaultConditions.push("DIABETES");
        if (/\b(asthma|copd|bronch)/.test(rawChronic)) vaultConditions.push("ASTHMA_COPD");
        if (/\b(heart|cardiac|hypertens)/.test(rawChronic)) vaultConditions.push("HYPERTENSION_HEART");
        if (/\b(kidney|renal|ckd)/.test(rawChronic)) vaultConditions.push("KIDNEY_DISEASE");
        if (ctx?.hasPriorCancerHistory) vaultConditions.push("PRIOR_CANCER_HISTORY");
        if (ctx?.inActiveCancerTreatment || ctx?.documentedImmunosuppression) {
          vaultConditions.push("ACTIVE_IMMUNOSUPPRESSION");
        }
        if (ctx?.isPregnant) vaultConditions.push("PREGNANCY");
      }

      fallbackProfile = {
        ageYears: age.ageYears,
        ageMonths: age.ageMonths,
        ageDays: age.ageDays,
        gender: user.profile?.gender || null,
        vaultConditions,
        clinicalContext
      };
    }

    const [outlook, diseaseReport] = await Promise.all([
      getEnvironmentalOutlook(cityId),
      getDiseasePredictorReport({ cityId, limit: 8 })
    ]);

    const result = assessIndividualDiseaseRisk({
      input: body,
      profile: fallbackProfile,
      environmentalOutlook: outlook,
      diseaseTrends: diseaseReport?.trends || []
    });

    if (!result.ok) {
      return error(res, result.errors[0] || "Invalid disease assessment input.", 400, {
        code: "INVALID_ASSESSMENT_INPUT",
        details: result.errors
      });
    }

    await recordAudit(
      req.user.id,
      "ASSESS_PREDICTAI_DISEASE_RISK",
      dependentId ? "DEPENDENT_HEALTH" : "MEDICAL_VAULT",
      dependentId || req.user.id,
      req,
      {
        overallRiskCategory: result.assessment.overallRiskCategory,
        asymptomaticMode: result.assessment.asymptomaticMode
      }
    );

    return success(res, { assessment: result.assessment }, "Disease Predictor assessment completed.");
  } catch (err) {
    next(err);
  }
}

// ==========================================
// ADMINISTRATOR PREDICTION CENTRE (6 MODULES)
// ==========================================

async function getAdminDiseaseModule(req, res, next) {
  try {
    const report = await getDiseasePredictorReport({
      cityId: req.query?.cityId,
      state: req.query?.state,
      district: req.query?.district,
      category: req.query?.category,
      diseaseCode: req.query?.diseaseCode,
      scope: req.query?.scope,
      limit: req.query?.limit
    });
    return success(res, report, "Disease Predictor module report retrieved.");
  } catch (err) {
    next(err);
  }
}

async function getAdminBedModule(req, res, next) {
  try {
    const report = await getBedAvailabilityPredictorReport({
      cityId: req.query?.cityId,
      hospitalId: req.query?.hospitalId,
      state: req.query?.state,
      district: req.query?.district
    });
    return success(res, report, "Bed Availability Predictor module report retrieved.");
  } catch (err) {
    next(err);
  }
}

async function getAdminBloodModule(req, res, next) {
  try {
    const report = await getBloodDemandPredictorReport({
      cityId: req.query?.cityId,
      state: req.query?.state,
      district: req.query?.district
    });
    return success(res, report, "Blood Demand Predictor module report retrieved.");
  } catch (err) {
    next(err);
  }
}

async function getAdminMedicineModule(req, res, next) {
  try {
    const report = await getMedicineDemandPredictorReport({
      cityId: req.query?.cityId,
      state: req.query?.state,
      district: req.query?.district
    });
    return success(res, report, "Medicine Demand Predictor module report retrieved.");
  } catch (err) {
    next(err);
  }
}

async function getAdminHospitalModule(req, res, next) {
  try {
    const report = await getHospitalDemandPredictorReport({
      cityId: req.query?.cityId,
      state: req.query?.state,
      district: req.query?.district
    });
    return success(res, report, "Hospital Demand Predictor module report retrieved.");
  } catch (err) {
    next(err);
  }
}

async function getAdminStaffModule(req, res, next) {
  try {
    const report = await getStaffRequirementPredictorReport({
      cityId: req.query?.cityId,
      state: req.query?.state,
      district: req.query?.district
    });
    return success(res, report, "Staff Requirement Predictor module report retrieved.");
  } catch (err) {
    next(err);
  }
}

async function getDatasetTemplate(req, res, next) {
  try {
    return success(res, {
      templateType: "karnataka_surveillance",
      filename: "karnataka_district_surveillance_template.csv",
      headers: KARNATAKA_SURVEILLANCE_TEMPLATE_HEADERS,
      csvTemplate: KARNATAKA_SURVEILLANCE_CSV_TEMPLATE,
      allowedFrequencies: ["daily", "weekly", "monthly", "annual"],
      allowedState: "Karnataka",
      allowedDistricts: KARNATAKA_OFFICIAL_DISTRICTS,
      provenanceRequirements: {
        requiredFields: ["title", "publisher", "sourceUrl", "licenseName", "geographicCoverage", "cadence", "authorizedInstitution"],
        note: "Passing CSV format validation does not verify clinical live telemetry; institutional authorization (e.g. IHIP / PRISM-H / DSO) is mandatory."
      }
    }, "Karnataka district surveillance CSV template retrieved.");
  } catch (err) {
    next(err);
  }
}

async function ingestAdminDataset(req, res, next) {
  try {
    const { moduleType, csvText, jsonRecords, provenance } = req.body || {};
    const hasJson = jsonRecords !== undefined && jsonRecords !== null;
    if (!hasJson && (typeof csvText !== "string" || !csvText.trim())) {
      return error(res, "csvText or jsonRecords payload is required.", 400);
    }
    const serializedRaw = hasJson
      ? (typeof jsonRecords === "string" ? jsonRecords : JSON.stringify(jsonRecords))
      : csvText;
    if (Buffer.byteLength(serializedRaw, "utf8") > 5 * 1024 * 1024) {
      return error(res, "Dataset payload exceeds 5 MB ingestion limit.", 413);
    }

    const mod = String(moduleType || provenance?.module || "").trim().toUpperCase();
    if (!["DISEASE", "BED", "BLOOD", "MEDICINE", "HOSPITAL", "STAFF"].includes(mod)) {
      return error(res, "moduleType must be one of DISEASE, BED, BLOOD, MEDICINE, HOSPITAL, or STAFF.", 400);
    }

    let preParsedJson = null;
    if (mod === "DISEASE" && hasJson) {
      preParsedJson = parseDiseaseSurveillanceJson(jsonRecords, {
        cadence: provenance?.cadence || "monthly",
        state: provenance?.state || "",
        defaultDiseaseName: provenance?.defaultDiseaseName || "",
        defaultCategory: provenance?.defaultCategory || ""
      });
    }

    const out = mod === "DISEASE"
      ? await ingestDiseaseCsvToDb({
          csvText: serializedRaw,
          preParsed: preParsedJson,
          provenance: { ...(provenance || {}), module: "DISEASE" },
          uploadedByUserId: req.user.id
        })
      : await ingestResourceCsvToDb({ csvText: serializedRaw, provenance: { ...(provenance || {}), module: mod }, uploadedByUserId: req.user.id });

    if (!out.ok) {
      return error(res, out.errors?.[0] || "Dataset validation failed.", 400, { details: out });
    }

    let modelEvaluation = null;
    if (mod === "DISEASE") {
      modelEvaluation = await evaluateAndPersistDiseaseModels({
        datasetSourceId: out.datasetSourceId,
        diseaseCodes: out.discoveredDiseases || []
      });
    }

    await recordAudit(req.user.id, "INGEST_PREDICTAI_DATASET", "PREDICTAI_DATASET", out.datasetSourceId, req, {
      module: mod,
      inserted: out.inserted,
      modelsEvaluated: modelEvaluation?.evaluatedSeriesCount || 0
    });

    return success(res, { ...out, modelEvaluation }, `Ingested ${out.inserted} validated observation(s) cleanly.`, 201);
  } catch (err) {
    next(err);
  }
}

async function refreshCityWeatherForecast(req, res, next) {
  try {
    const prisma = getPrisma();
    const cityId = String(req.body?.cityId || "bengaluru").trim().toLowerCase();
    const city = await prisma.city.findFirst({ where: { id: { equals: cityId, mode: "insensitive" } } });
    if (!city) return error(res, "City not found.", 404);

    const live = await fetchLiveOpenMeteoForecast(city);
    if (!live.ok) {
      return error(res, `Open-Meteo weather refresh unavailable (${live.reason}).`, 503);
    }

    const src = await prisma.predictDatasetSource.create({
      data: {
        title: `Open-Meteo 14-Day Weather Forecast — ${city.name}`,
        module: "DISEASE",
        publisher: "Open-Meteo (ECMWF)",
        sourceUrl: "https://api.open-meteo.com/v1/forecast",
        licenseName: "CC BY 4.0",
        geographicCoverage: `${city.state} / ${city.district}`,
        cadence: "daily",
        dataTag: "FORECAST",
        rowCount: live.observations.length,
        limitationsNote: live.source,
        uploadedByUserId: req.user.id
      }
    });

    await prisma.weatherObservation.createMany({
      data: live.observations.map(o => ({ ...o, datasetSourceId: src.id })),
      skipDuplicates: true
    });

    await recordAudit(req.user.id, "REFRESH_PREDICTAI_WEATHER", "WEATHER", city.id, req);
    return success(res, { cityId: city.id, count: live.observations.length, source: live.source }, "Weather forecast refreshed.");
  } catch (err) {
    next(err);
  }
}

// ==========================================
// DOCTOR DECISION-SUPPORT & HOSPITAL PREDICTOR & ADMIN MONITORING
// ==========================================

async function getDoctorAuthorizedPatients(req, res, next) {
  try {
    const patients = await listAuthorizedPatientsForDoctor(req.user.id);
    return success(res, { patients }, `Found ${patients.length} patient(s) with active medical-record authorization.`);
  } catch (err) {
    next(err);
  }
}

async function getDoctorPredictor(req, res, next) {
  try {
    const patientId = req.query?.patientId ? String(req.query.patientId) : null;
    const accessPassCode = req.query?.accessPassCode ? String(req.query.accessPassCode) : null;
    const cityIdOverride = req.query?.cityId ? String(req.query.cityId) : null;

    const report = await generateDoctorPatientPredictor({
      doctorUserId: req.user.id,
      patientId,
      accessPassCode,
      cityIdOverride
    });

    if (report.patientSelected && report.recordedClinicalFacts?.patientSummary?.patientId) {
      await recordAudit(
        req.user.id,
        "VIEW_DOCTOR_PATIENT_PREDICTOR",
        "MEDICAL_VAULT",
        report.recordedClinicalFacts.patientSummary.patientId,
        req,
        { accessScope: report.recordedClinicalFacts.accessScope }
      );
    }

    return success(res, report, "Doctor clinical Predictor report generated.");
  } catch (err) {
    next(err);
  }
}

async function getHospitalPredictor(req, res, next) {
  try {
    const report = await getHospitalPredictorWorkspace({
      cityId: req.query?.cityId,
      hospitalId: req.query?.hospitalId
    });
    return success(res, report, "Hospital Member Predictor report retrieved.");
  } catch (err) {
    next(err);
  }
}

async function getAdminMonitoring(req, res, next) {
  try {
    const report = await getAdminMonitoringReport();
    return success(res, report, "Administrator PredictAI monitoring report retrieved.");
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getHealth,
  listDatasetSources,
  getPublicEnvironmentalOutlook,
  getMyConsents,
  updateMyConsent,
  updateClinicalContext,
  getMyPredictionSummary,
  listMyDependents,
  createDependentProfile,
  addPediatricGrowthRecord,
  submitSymptomCheckIn,
  assessDiseaseRisk,
  getDoctorAuthorizedPatients,
  getDoctorPredictor,
  getHospitalPredictor,
  getAdminMonitoring,
  getAdminDiseaseModule,
  getAdminBedModule,
  getAdminBloodModule,
  getAdminMedicineModule,
  getAdminHospitalModule,
  getAdminStaffModule,
  getDatasetTemplate,
  ingestAdminDataset,
  refreshCityWeatherForecast
};
