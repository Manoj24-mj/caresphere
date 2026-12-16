"use strict";

const { getPrisma } = require("../../config/database");
const { AppError } = require("../../utils/errors");
const medicalRecordRepository = require("../../repositories/medicalRecordRepository");
const { computeAgeMetrics } = require("../clinical/uipSchedule");
const { evaluateAdultClinicalEscalation } = require("../clinical/imciAndTriageRules");
const { getEnvironmentalOutlook } = require("./personalisationService");
const { getDiseasePredictorReport } = require("../modules/diseasePredictor");

/**
 * Lists patients who currently have an active Clinician Access Pass or non-expired
 * Emergency Break-Glass Grant for the signed-in DOCTOR.
 */
async function listAuthorizedPatientsForDoctor(doctorUserId) {
  const prisma = getPrisma();
  const now = new Date();
  const doctor = await prisma.doctor.findUnique({ where: { userId: doctorUserId } });

  const orFilters = [{ redeemedByUserId: doctorUserId }];
  if (doctor) orFilters.push({ doctorId: doctor.id });

  const [passes, emergencyGrants] = await Promise.all([
    prisma.medicalRecordAccess.findMany({
      where: {
        isActive: true,
        isRevoked: false,
        expiresAt: { gt: now },
        OR: orFilters
      },
      include: {
        patient: {
          select: {
            id: true,
            cityId: true,
            profile: { select: { fullName: true, dateOfBirth: true, gender: true } }
          }
        }
      },
      orderBy: { expiresAt: "desc" }
    }),
    prisma.emergencyAccessGrant.findMany({
      where: {
        requesterId: doctorUserId,
        revokedAt: null,
        expiresAt: { gt: now }
      },
      include: {
        patient: {
          select: {
            id: true,
            cityId: true,
            profile: { select: { fullName: true, dateOfBirth: true, gender: true } }
          }
        }
      },
      orderBy: { expiresAt: "desc" }
    })
  ]);

  const byPatient = new Map();
  for (const p of passes) {
    if (!byPatient.has(p.patientId)) {
      byPatient.set(p.patientId, {
        patientId: p.patientId,
        fullName: p.patient?.profile?.fullName || "Authorized Patient",
        cityId: p.patient?.cityId || "bengaluru",
        accessSource: "CLINICIAN_ACCESS_PASS",
        scope: p.scope,
        expiresAt: p.expiresAt
      });
    }
  }
  for (const g of emergencyGrants) {
    if (!byPatient.has(g.patientId)) {
      byPatient.set(g.patientId, {
        patientId: g.patientId,
        fullName: g.patient?.profile?.fullName || "Emergency Patient",
        cityId: g.patient?.cityId || "bengaluru",
        accessSource: "EMERGENCY_BREAK_GLASS",
        scope: g.scope,
        expiresAt: g.expiresAt
      });
    }
  }

  return Array.from(byPatient.values());
}

/**
 * Generates Doctor Clinical Decision-Support Predictor view.
 * Explicitly separates:
 *   1. RECORDED_CLINICAL_FACT (from authorized patient Health Vault)
 *   2. PUBLIC_DATA / FORECAST (seasonal & geographical disease intelligence)
 *   3. DECISION_SUPPORT_ONLY (preventive & follow-up clinical prompts)
 * Never generates automated diagnoses or prescriptions.
 */
async function generateDoctorPatientPredictor({
  doctorUserId,
  patientId = null,
  accessPassCode = null,
  cityIdOverride = null
}) {
  const prisma = getPrisma();
  const effectiveCity = String(cityIdOverride || "bengaluru").trim().toLowerCase();

  // If a pass code was submitted, verify/redeem via existing CareSphere access-pass logic
  let resolvedPatientId = patientId ? String(patientId).trim() : null;
  if (accessPassCode && String(accessPassCode).trim()) {
    const redeemed = await medicalRecordRepository.verifyAndRedeemAccessPass({
      passCode: String(accessPassCode).trim(),
      doctorUserId
    });
    if (!redeemed || !redeemed.patient?.id) {
      throw new AppError("Invalid or expired clinician access pass.", 403);
    }
    resolvedPatientId = redeemed.patient.id;
  }

  // Always compute seasonal/regional context (available even before selecting an individual patient)
  const [outlook, regionalReport, authorizedPatients] = await Promise.all([
    getEnvironmentalOutlook(effectiveCity),
    getDiseasePredictorReport({ cityId: effectiveCity, limit: 12 }),
    listAuthorizedPatientsForDoctor(doctorUserId)
  ]);

  if (!resolvedPatientId) {
    return {
      mode: "REGIONAL_CLINICAL_BRIEFING",
      patientSelected: false,
      authorizedPatients,
      populationAndEnvironmentalIntelligence: {
        dataTag: "PUBLIC_DATA",
        city: outlook.city,
        season: outlook.season,
        weatherSummary: outlook.weatherSummary,
        regionalDiseases: regionalReport.trends
      },
      clinicalGovernanceNote: "Select an authorized patient (or enter an active 6-digit patient Access Pass) to view patient-specific clinical facts alongside regional disease intelligence."
    };
  }

  // Strictly enforce authorization on the requested patientId
  const now = new Date();
  const doctor = await prisma.doctor.findUnique({ where: { userId: doctorUserId } });
  const orFilters = [{ redeemedByUserId: doctorUserId }];
  if (doctor) orFilters.push({ doctorId: doctor.id });

  const [activePass, activeEmergency] = await Promise.all([
    prisma.medicalRecordAccess.findFirst({
      where: {
        patientId: resolvedPatientId,
        isActive: true,
        isRevoked: false,
        expiresAt: { gt: now },
        OR: orFilters
      }
    }),
    prisma.emergencyAccessGrant.findFirst({
      where: {
        patientId: resolvedPatientId,
        requesterId: doctorUserId,
        revokedAt: null,
        expiresAt: { gt: now }
      }
    })
  ]);

  if (!activePass && !activeEmergency) {
    throw new AppError(
      "Access denied. Patient authorization (active 6-digit Access Pass) or an active Emergency Break-Glass Grant is required.",
      403
    );
  }

  const accessScope = activePass ? activePass.scope : activeEmergency.scope;
  const isEmergencyMinimumOnly = !activePass && accessScope === "EMERGENCY_MINIMUM";

  const patient = await prisma.user.findUnique({
    where: { id: resolvedPatientId },
    include: {
      profile: true,
      medicalProfile: true,
      clinicalContext: !isEmergencyMinimumOnly,
      medicalRecords: isEmergencyMinimumOnly ? false : { orderBy: { recordDate: "desc" }, take: 15 },
      prescriptions: isEmergencyMinimumOnly ? false : { orderBy: { prescribedDate: "desc" }, take: 15 },
      symptomCheckIns: isEmergencyMinimumOnly ? false : { orderBy: { checkedAt: "desc" }, take: 3 }
    }
  });

  if (!patient) throw new AppError("Patient record not found.", 404);

  const patientCity = patient.cityId || effectiveCity;
  const [patientOutlook, patientDiseaseReport] = patientCity === effectiveCity
    ? [outlook, regionalReport]
    : await Promise.all([
      getEnvironmentalOutlook(patientCity),
      getDiseasePredictorReport({ cityId: patientCity, limit: 12 })
    ]);

  const age = computeAgeMetrics(patient.profile?.dateOfBirth);
  const medProfile = patient.medicalProfile || {};
  const clinicalCtx = !isEmergencyMinimumOnly ? (patient.clinicalContext || null) : null;
  const records = Array.isArray(patient.medicalRecords) ? patient.medicalRecords : [];
  const prescriptions = Array.isArray(patient.prescriptions) ? patient.prescriptions : [];
  const checkIns = Array.isArray(patient.symptomCheckIns) ? patient.symptomCheckIns : [];
  const latestCheckIn = checkIns[0] || null;

  let latestSymptoms = [];
  if (latestCheckIn?.symptomsJson) {
    try { latestSymptoms = JSON.parse(latestCheckIn.symptomsJson); } catch { latestSymptoms = []; }
  }

  const recordText = records.map(r => `${r.title} ${r.summary || ""}`).join(" ");
  const clinicalEval = evaluateAdultClinicalEscalation({
    ageYears: age.ageYears,
    chronicConditions: `${medProfile.chronicConditions || ""} ${clinicalCtx?.cancerHistoryDetails || ""} ${recordText}`,
    clinicalContext: clinicalCtx,
    feverCelsius: latestCheckIn?.feverCelsius ?? null,
    symptoms: latestSymptoms
  });

  const recordedClinicalFacts = {
    dataTag: "RECORDED_CLINICAL_FACT",
    patientSummary: {
      patientId: patient.id,
      fullName: patient.profile?.fullName || "Patient",
      cityId: patientCity,
      ageYears: age.known ? Math.floor(age.ageYears) : null,
      ageGroup: age.ageGroup?.label || "Age unspecified",
      gender: patient.profile?.gender || "Unspecified"
    },
    accessScope,
    bloodGroup: medProfile.bloodGroup || "Unknown",
    allergies: medProfile.allergies || "None documented",
    chronicConditions: medProfile.chronicConditions || "None documented",
    oncologyAndImmuneContext: isEmergencyMinimumOnly ? null : {
      hasPriorCancerHistory: clinicalEval.hasPriorCancerHistory,
      inActiveCancerTreatment: Boolean(clinicalCtx?.inActiveCancerTreatment),
      documentedImmunosuppression: Boolean(clinicalCtx?.documentedImmunosuppression),
      immuneStatusNotes: clinicalCtx?.immuneStatusNotes || null,
      cancerHistoryDetails: clinicalCtx?.cancerHistoryDetails || null,
      isPregnant: Boolean(clinicalCtx?.isPregnant)
    },
    diagnosesAndClinicalRecords: isEmergencyMinimumOnly ? [] : records.map(r => ({
      id: r.id,
      title: r.title,
      recordType: r.recordType,
      facilityName: r.facilityName,
      doctorName: r.doctorName,
      recordDate: r.recordDate.toISOString().slice(0, 10),
      summary: r.summary || null
    })),
    labReports: isEmergencyMinimumOnly ? [] : records
      .filter(r => String(r.recordType || "").toUpperCase() === "LAB_REPORT")
      .map(r => ({
        id: r.id,
        title: r.title,
        facilityName: r.facilityName,
        recordDate: r.recordDate.toISOString().slice(0, 10),
        summary: r.summary || null
      })),
    hospitalisations: isEmergencyMinimumOnly ? [] : records
      .filter(r => String(r.recordType || "").toUpperCase() === "DISCHARGE_SUMMARY")
      .map(r => ({
        id: r.id,
        title: r.title,
        facilityName: r.facilityName,
        recordDate: r.recordDate.toISOString().slice(0, 10),
        summary: r.summary || null
      })),
    activeAndRecentPrescriptions: isEmergencyMinimumOnly ? [] : prescriptions.map(rx => ({
      id: rx.id,
      medicationName: rx.medicationName,
      strength: rx.strength,
      dosage: rx.dosage,
      status: rx.status,
      prescribedDate: rx.prescribedDate.toISOString().slice(0, 10)
    })),
    latestSymptomCheckIn: latestCheckIn ? {
      checkedAt: latestCheckIn.checkedAt,
      feverCelsius: latestCheckIn.feverCelsius,
      symptoms: latestSymptoms
    } : null
  };

  // Clinical decision-support considerations (distinct from facts and forecasts)
  const considerations = [];
  if (clinicalEval.hasPriorCancerHistory && !clinicalEval.activeImmunosuppressed) {
    considerations.push({
      priority: "MODERATE",
      title: "Prior Cancer History Without Active Immunosuppression Documented",
      rationale: "Patient records mention past cancer history without documented active chemotherapy or immunosuppression. Do not automatically assume immunocompromised status; verify recent CBC/ANC or ongoing oral therapy during review.",
      suggestedFollowUp: "Confirm current remission/therapy status and evaluate seasonal febrile differential."
    });
  } else if (clinicalEval.activeImmunosuppressed) {
    considerations.push({
      priority: "HIGH",
      title: "Documented Active Oncology Therapy / Immunosuppression",
      rationale: "Heightened vulnerability to opportunistic or seasonal febrile infections in local circulation.",
      suggestedFollowUp: "Review urgent febrile neutropenia protocols, recent WBC/ANC labs, and infectious workup promptly if fever is present."
    });
  }
  if (age.known && age.ageYears < 18) {
    considerations.push({
      priority: "MODERATE",
      title: `Paediatric Patient Context (${age.ageGroup?.label || "Minor"})`,
      rationale: "Apply age-specific paediatric thresholds, weight-based clinical review, and UIP immunization verification rather than adult norms.",
      suggestedFollowUp: "Review immunization records and age-appropriate IMCI danger signs."
    });
  } else if (age.known && age.ageYears >= 60) {
    considerations.push({
      priority: "MODERATE",
      title: "Geriatric / Older Adult (60+) Risk Consideration",
      rationale: "Older adults may show blunted fever response alongside faster dehydration or cardiorespiratory decompensation during seasonal peaks.",
      suggestedFollowUp: "Assess hydration, renal function prior to antipyretics, and vaccination status."
    });
  }

  considerations.push({
    priority: "ROUTINE",
    title: `Regional Seasonal Context (${patientOutlook.season.label} in ${patientOutlook.city.name})`,
    rationale: `Population-level data highlights regional conditions such as ${patientDiseaseReport.trends.slice(0, 3).map(t => t.diseaseName).join(", ") || "seasonal conditions"}. Population prevalence does not equate to an individual diagnosis.`,
    suggestedFollowUp: "Correlate symptoms and documented lab investigations before initiating targeted management."
  });

  return {
    mode: "PATIENT_CLINICAL_DECISION_SUPPORT",
    patientSelected: true,
    authorizedPatients,
    recordedClinicalFacts,
    populationAndEnvironmentalIntelligence: {
      dataTag: "PUBLIC_DATA",
      city: patientOutlook.city,
      season: patientOutlook.season,
      weatherSummary: patientOutlook.weatherSummary,
      regionalDiseases: patientDiseaseReport.trends
    },
    clinicalDecisionSupportConsiderations: {
      dataTag: "DECISION_SUPPORT_ONLY",
      escalationAlerts: clinicalEval.alerts,
      considerations,
      clinicalSafetyPolicy: "Clinical facts (patient Vault) and model/population forecasts are separated intentionally. CareSphere does not automatically diagnose patients or prescribe medication."
    }
  };
}

module.exports = {
  listAuthorizedPatientsForDoctor,
  generateDoctorPatientPredictor
};

