"use strict";

const { initializeTestDatabaseEnvironment } = require("./helpers/testDbConfig");

const isolatedTestTarget = initializeTestDatabaseEnvironment();
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = "caresphere-predictai-assessment-test-secret-012345";
}
if (!process.env.DOCUMENT_ENCRYPTION_KEY) {
  process.env.DOCUMENT_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
}

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const app = require("../src/app");
const predictaiRoutes = require("../src/routes/predictaiRoutes");
const { getJwtSecret } = require("../src/config/jwt");
const { prisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const {
  assessIndividualDiseaseRisk,
  validateAndNormalizeAssessmentInput
} = require("../src/predictai/modules/individualDiseaseRiskEngine");

const createdUserIds = [];
const createdDependentIds = [];
let server = null;
let baseUrl = "";

test.before(async () => {
  await connectDatabase();
  const dbCheck = await prisma.$queryRawUnsafe("SELECT current_database() AS db");
  assert.equal(dbCheck[0]?.db, isolatedTestTarget.database);
  assert.notEqual(dbCheck[0]?.db, "caresphere_dev_db");

  await predictaiRoutes.rateLimiters?.predictaiMutationLimiter?.reset?.();
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await predictaiRoutes.rateLimiters?.predictaiMutationLimiter?.reset?.();
  if (createdDependentIds.length > 0) {
    await prisma.guardianLink.deleteMany({ where: { dependentId: { in: createdDependentIds } } }).catch(() => {});
    await prisma.dependentProfile.deleteMany({ where: { id: { in: createdDependentIds } } }).catch(() => {});
  }
  if (createdUserIds.length > 0) {
    await prisma.auditLog.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
    await prisma.predictAIConsent.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
    await prisma.patientMedicalProfile.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
  }
  if (server) {
    await new Promise(resolve => server.close(resolve));
  }
  await disconnectDatabase();
});

test("UNIT DISEASE RISK ENGINE: validates inputs, supports infant/child/adult/elderly & asymptomatic mode, and refuses fake ML probabilities", () => {
  const invalid = validateAndNormalizeAssessmentInput({
    ageYears: -5,
    severity: "extreme",
    durationDays: 999,
    symptoms: "not-an-array"
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.length >= 4);

  // Infant <3m with fever >= 38.0 triggers IMCI urgent escalation & omits probability
  const infantRes = assessIndividualDiseaseRisk({
    input: {
      populationGroup: "infant",
      ageMonths: 2,
      feverCelsius: 38.4,
      symptoms: ["FEVER"],
      durationDays: 1,
      severity: "moderate"
    },
    environmentalOutlook: {
      city: { name: "Bengaluru", state: "Karnataka" },
      season: { id: "monsoon", label: "Southwest Monsoon", summary: "Mosquito breeding elevated" },
      weatherSummary: { upcoming14Day: [{ precipMm: 18, tempMaxC: 28 }] },
      dataCompletenessNote: "Annual records only"
    },
    diseaseTrends: [
      { diseaseName: "Dengue", category: "VECTOR_BORNE", latestPeriod: "2025-01-01", latestObservedCases: 420, dataTag: "PUBLIC_DATA" }
    ]
  });
  assert.equal(infantRes.ok, true);
  assert.equal(infantRes.assessment.overallRiskCategory, "URGENT_EMERGENCY");
  assert.equal(infantRes.assessment.urgentEscalations.hasImmediateEmergency, true);
  assert.equal(infantRes.assessment.populationGroup.code, "INFANT_BABY");
  assert.equal(infantRes.assessment.modelTransparency.isTrainedMlClassifier, false);
  assert.equal(infantRes.assessment.modelTransparency.probabilitySupported, false);
  assert.equal(infantRes.assessment.possibleDiseaseRisks[0].estimatedProbability, null);

  // Asymptomatic elderly guidance
  const asymElderly = assessIndividualDiseaseRisk({
    input: {
      populationGroup: "elderly",
      ageYears: 68,
      gender: "female",
      symptoms: [],
      medicalHistory: ["DIABETES"],
      riskFactors: ["HEAT_EXPOSURE"]
    },
    environmentalOutlook: {
      city: { name: "Bengaluru", state: "Karnataka" },
      season: { id: "summer_pre_monsoon", label: "Summer / Pre-Monsoon", summary: "Heat stress vigilance" },
      weatherSummary: { upcoming14Day: [{ precipMm: 0, tempMaxC: 35 }] }
    },
    diseaseTrends: []
  });
  assert.equal(asymElderly.ok, true);
  assert.equal(asymElderly.assessment.asymptomaticMode, true);
  assert.equal(asymElderly.assessment.populationGroup.code, "ELDERLY");
  assert.ok(asymElderly.assessment.possibleDiseaseRisks.length >= 1);
  assert.ok(asymElderly.assessment.contributingFactorsSummary.some(x => x.includes("68")));
});

test("API DISEASE ASSESSMENT: enforces PATIENT RBAC, validates payloads, checks guardian links, and honors Health Vault consent", async () => {
  const tag = Date.now().toString(36);
  const pwHash = await bcrypt.hash("PredictRisk#2026", 10);

  const patient = await prisma.user.create({
    data: {
      email: `assess-pat-${tag}@caresphere.test`,
      mobile: `+9191${String(Date.now()).slice(-8)}`,
      passwordHash: pwHash,
      role: "PATIENT",
      cityId: "bengaluru",
      isVerified: true,
      profile: { create: { fullName: "Patient Risk Assessment", gender: "female", address: "Bengaluru", pinCode: "560001" } },
      medicalProfile: {
        create: { bloodGroup: "O+", chronicConditions: "Type 2 Diabetes" }
      }
    }
  });
  createdUserIds.push(patient.id);

  const otherGuardian = await prisma.user.create({
    data: {
      email: `assess-other-${tag}@caresphere.test`,
      mobile: `+9197${String(Date.now()).slice(-8)}`,
      passwordHash: pwHash,
      role: "PATIENT",
      cityId: "bengaluru",
      isVerified: true,
      profile: { create: { fullName: "Other Guardian", address: "Bengaluru", pinCode: "560001" } }
    }
  });
  createdUserIds.push(otherGuardian.id);

  const doctor = await prisma.user.create({
    data: {
      email: `assess-doc-${tag}@caresphere.test`,
      mobile: `+9196${String(Date.now()).slice(-8)}`,
      passwordHash: pwHash,
      role: "DOCTOR",
      cityId: "bengaluru",
      isVerified: true,
      profile: { create: { fullName: "Doctor RBAC Check", address: "Bengaluru", pinCode: "560001" } }
    }
  });
  createdUserIds.push(doctor.id);

  const otherChild = await prisma.dependentProfile.create({
    data: {
      displayName: "Unlinked Child",
      dateOfBirth: new Date("2025-06-01T00:00:00Z"),
      gender: "male",
      cityId: "bengaluru"
    }
  });
  createdDependentIds.push(otherChild.id);

  const patJwt = jwt.sign({ id: patient.id, role: "PATIENT", tv: 0 }, getJwtSecret(), { expiresIn: "1h" });
  const docJwt = jwt.sign({ id: doctor.id, role: "DOCTOR", tv: 0 }, getJwtSecret(), { expiresIn: "1h" });

  // Unauthenticated -> 401
  const unauthRes = await fetch(`${baseUrl}/api/predictai/me/disease-assessment`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symptoms: ["FEVER"] })
  });
  assert.equal(unauthRes.status, 401);

  // Doctor role -> 403 PATIENT only
  const docRes = await fetch(`${baseUrl}/api/predictai/me/disease-assessment`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${docJwt}` },
    body: JSON.stringify({ symptoms: ["FEVER"] })
  });
  assert.equal(docRes.status, 403);

  // Unauthorized dependentId -> 403
  const wrongChildRes = await fetch(`${baseUrl}/api/predictai/me/disease-assessment`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patJwt}` },
    body: JSON.stringify({ dependentId: otherChild.id, symptoms: ["FEVER"] })
  });
  assert.equal(wrongChildRes.status, 403);

  // Invalid age -> 400
  const badAgeRes = await fetch(`${baseUrl}/api/predictai/me/disease-assessment`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patJwt}` },
    body: JSON.stringify({ ageYears: 200 })
  });
  assert.equal(badAgeRes.status, 400);

  // Valid assessment WITHOUT Vault consent -> must NOT inject Health Vault diabetes automatically
  const noConsentRes = await fetch(`${baseUrl}/api/predictai/me/disease-assessment`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patJwt}` },
    body: JSON.stringify({
      ageYears: 32,
      gender: "female",
      symptoms: ["FEVER", "BODY_ACHE_JOINT", "RETRO_ORBITAL_HEADACHE"],
      durationDays: 3,
      severity: "moderate",
      riskFactors: ["MOSQUITO_EXPOSURE"]
    })
  });
  assert.equal(noConsentRes.status, 200);
  const noConsentJson = await noConsentRes.json();
  const a1 = noConsentJson.data.assessment;
  assert.ok(a1.possibleDiseaseRisks.some(r => r.id === "vector-borne-febrile"));
  assert.equal(a1.modelTransparency.probabilitySupported, false);
  assert.ok(!a1.contributingFactorsSummary.some(line => line.includes("Diabetes")));

  // Grant Vault consent -> Health Vault diabetes now participates transparently
  await prisma.predictAIConsent.create({
    data: {
      userId: patient.id,
      scope: "VAULT_PERSONALISATION",
      granted: true,
      consentVersion: "2026-12-14-predictai-v1",
      purposeSummary: "Test consent"
    }
  });
  const withConsentRes = await fetch(`${baseUrl}/api/predictai/me/disease-assessment`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patJwt}` },
    body: JSON.stringify({
      ageYears: 32,
      gender: "female",
      symptoms: ["FEVER", "BODY_ACHE_JOINT"],
      durationDays: 3,
      severity: "moderate",
      riskFactors: ["MOSQUITO_EXPOSURE"]
    })
  });
  assert.equal(withConsentRes.status, 200);
  const withConsentJson = await withConsentRes.json();
  assert.ok(withConsentJson.data.assessment.contributingFactorsSummary.some(line => line.includes("Diabetes")));
});
