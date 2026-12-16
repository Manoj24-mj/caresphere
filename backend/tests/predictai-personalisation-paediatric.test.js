"use strict";

require("./helpers/testDbConfig").initializeTestDatabaseEnvironment();

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "caresphere-predictai-test-jwt-secret-0123456789abcdef";

const app = require("../src/app");
const { getPrisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const { computeAgeMetrics, evaluateChildImmunization } = require("../src/predictai/clinical/uipSchedule");
const { evaluatePediatricGrowth } = require("../src/predictai/clinical/whoGrowthStandards");
const { evaluatePaediatricEscalation } = require("../src/predictai/clinical/imciAndTriageRules");

function requestJson(server, method, urlPath, { token = null, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: "127.0.0.1",
      port: addr.port,
      path: urlPath,
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {})
      }
    }, (res) => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        try {
          resolve({ status: res.statusCode, json: JSON.parse(text) });
        } catch {
          resolve({ status: res.statusCode, text });
        }
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function isoDaysAgo(days) {
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
}

test("PAEDIATRIC CLINICAL RULES: all 6 age cohorts, WHO LMS Z-scores, preterm correction, and <3m >=38C escalation", () => {
  const ref = new Date("2026-12-14T00:00:00Z");
  const cases = [
    [10, "NEWBORN"],
    [180, "INFANT"],
    [700, "TODDLER"],
    [1400, "PRESCHOOL"],
    [3000, "SCHOOL_AGE"],
    [5500, "ADOLESCENT"]
  ];
  for (const [days, expectedGroup] of cases) {
    const dob = new Date(ref.getTime() - days * 86400000);
    const m = computeAgeMetrics(dob, ref);
    assert.equal(m.isMinor, true);
    assert.equal(m.ageGroup.id, expectedGroup);
  }

  // Missing vaccination history honesty
  const immUnknown = evaluateChildImmunization({ dateOfBirth: new Date(ref.getTime() - 180 * 86400000), documentedVaccines: [], hasImmunizationHistory: false, referenceDate: ref });
  assert.match(immUnknown.missingHistoryNotice, /never invents past vaccinations/i);

  // WHO LMS Growth calculation + preterm correction (32w gestational age at 120 chronological days)
  const pretermDob = new Date(ref.getTime() - 120 * 86400000);
  const gr = evaluatePediatricGrowth({
    dateOfBirth: pretermDob,
    gender: "female",
    measuredAt: ref,
    weightKg: 4.9,
    heightCm: 56.5,
    gestationalWeeks: 32
  });
  assert.equal(gr.evaluable, true);
  assert.equal(gr.usedCorrectedAge, true);
  assert.ok(Number.isFinite(gr.results.weightForAge.zScore));
  assert.ok(Number.isFinite(gr.results.lengthHeightForAge.zScore));

  // Missing growth measurements honesty
  const missingGr = evaluatePediatricGrowth({ dateOfBirth: pretermDob, gender: "male", measuredAt: ref });
  assert.equal(missingGr.evaluable, false);
  assert.equal(missingGr.reason, "MISSING_MEASUREMENTS");

  // Baby under 3 months with >= 38.0 C MUST escalate immediately
  const babyEsc = evaluatePaediatricEscalation({ ageDays: 45, feverCelsius: 38.3, dangerSigns: ["UNABLE_TO_DRINK_OR_BREASTFEED"] });
  assert.equal(babyEsc.hasImmediateEmergency, true);
  assert.ok(babyEsc.alerts.some(a => a.code === "YOUNG_INFANT_FEVER_GE_38C"));
  assert.ok(babyEsc.alerts.some(a => a.code === "IMCI_UNABLE_TO_DRINK_OR_BREASTFEED"));
  assert.match(babyEsc.dosePolicyNote, /never calculates or prescribes paediatric medication dosages/i);
});

test("PREDICTAI PERSONALISATION, CONSENT, ONCOLOGY DISTINCTION, GUARDIAN ISOLATION & AUDIT", async () => {
  const connected = await connectDatabase();
  assert.equal(connected, true);
  const prisma = getPrisma();

  // Create isolated test users inside caresphere_test_db
  const suffix = Date.now();
  const [healthyUser, chronicUser, guardianUser, intruderUser] = await Promise.all([
    prisma.user.create({
      data: {
        mobile: `+919901${String(suffix).slice(-6)}`,
        email: `healthy-${suffix}@example.test`,
        passwordHash: "hash",
        role: "PATIENT",
        cityId: "bengaluru",
        profile: { create: { fullName: "Healthy Citizen", address: "Indiranagar", pinCode: "560038", dateOfBirth: new Date("1995-05-10T00:00:00Z") } }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+919902${String(suffix).slice(-6)}`,
        email: `chronic-${suffix}@example.test`,
        passwordHash: "hash",
        role: "PATIENT",
        cityId: "bengaluru",
        profile: { create: { fullName: "Elderly Oncology Remission", address: "Jayanagar", pinCode: "560041", dateOfBirth: new Date("1958-01-15T00:00:00Z") } },
        medicalProfile: { create: { chronicConditions: "Type 2 Diabetes, Asthma", bloodGroup: "B_POSITIVE" } },
        medicalRecords: {
          create: [
            {
              title: "HbA1c & CBC Surveillance Panel",
              recordType: "LAB_REPORT",
              facilityName: "CareSphere Diagnostics Bengaluru",
              recordDate: new Date("2026-10-10T00:00:00Z"),
              summary: "Routine annual HbA1c follow-up"
            },
            {
              title: "Community Pneumonia Observation Stay",
              recordType: "DISCHARGE_SUMMARY",
              facilityName: "Victoria Hospital Bengaluru",
              recordDate: new Date("2025-11-20T00:00:00Z"),
              summary: "Completed outpatient recovery follow-up"
            }
          ]
        }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+919903${String(suffix).slice(-6)}`,
        email: `guardian-${suffix}@example.test`,
        passwordHash: "hash",
        role: "PATIENT",
        cityId: "bengaluru",
        profile: { create: { fullName: "Parent Guardian", address: "Malleshwaram", pinCode: "560003" } }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+919904${String(suffix).slice(-6)}`,
        email: `intruder-${suffix}@example.test`,
        passwordHash: "hash",
        role: "PATIENT",
        cityId: "bengaluru",
        profile: { create: { fullName: "Unauthorized Other User", address: "Koramangala", pinCode: "560034" } }
      }
    })
  ]);

  const tokenFor = u => jwt.sign({ id: u.id, role: u.role, tv: u.tokenVersion }, process.env.JWT_SECRET, { expiresIn: "15m" });
  const healthyTok = tokenFor(healthyUser);
  const chronicTok = tokenFor(chronicUser);
  const guardianTok = tokenFor(guardianUser);
  const intruderTok = tokenFor(intruderUser);

  const server = app.listen(0);
  try {
    // 1. Healthy user with ZERO records still receives rich local guidance with 10-point explainability
    const hRes = await requestJson(server, "GET", "/api/predictai/me/summary?lang=kn", { token: healthyTok });
    assert.equal(hRes.status, 200);
    assert.equal(hRes.json.data.profileType, "HEALTHY_INDIVIDUAL");
    assert.ok(hRes.json.data.recommendations.length >= 2);
    const card0 = hRes.json.data.recommendations[0];
    assert.ok(card0.concern && card0.whyRelevantToYou && card0.whenToContactDoctor && card0.dataSource && card0.dataFreshness);

    // 2. Chronic user WITHOUT consent: private medical vault MUST NOT be read
    const noConsentRes = await requestJson(server, "GET", "/api/predictai/me/summary", { token: chronicTok });
    assert.equal(noConsentRes.status, 200);
    assert.equal(noConsentRes.json.data.consent.recordsAccessed, false);
    assert.ok(!noConsentRes.json.data.recommendations.some(r => r.id === "condition-diabetes"));

    // 3. Chronic user grants explicit consent & documents past cancer history (NOT currently immunosuppressed) + logs fever
    const grantRes = await requestJson(server, "PUT", "/api/predictai/me/consent", {
      token: chronicTok,
      body: { scope: "VAULT_PERSONALISATION", granted: true }
    });
    assert.equal(grantRes.status, 200);

    await requestJson(server, "PUT", "/api/predictai/me/clinical-context", {
      token: chronicTok,
      body: { hasPriorCancerHistory: true, inActiveCancerTreatment: false, documentedImmunosuppression: false }
    });
    await requestJson(server, "POST", "/api/predictai/me/symptom-check", {
      token: chronicTok,
      body: { feverCelsius: 38.4, symptoms: ["FEVER"] }
    });

    const remissionRes = await requestJson(server, "GET", "/api/predictai/me/summary", { token: chronicTok });
    assert.equal(remissionRes.status, 200);
    assert.equal(remissionRes.json.data.consent.recordsAccessed, true);
    assert.equal(remissionRes.json.data.urgentEscalations.activeImmunosuppressed, false);
    assert.equal(remissionRes.json.data.urgentEscalations.hasPriorCancerHistory, true);
    assert.ok(remissionRes.json.data.urgentEscalations.alerts.some(a => a.code === "PRIOR_CANCER_HISTORY_FEVER"));
    assert.ok(remissionRes.json.data.recommendations.some(r => r.id === "condition-diabetes"));
    assert.ok(remissionRes.json.data.recommendations.some(r => r.id === "condition-respiratory"));
    assert.ok(remissionRes.json.data.recommendations.some(r => r.id === "lab-and-hospitalisation-context"));
    assert.ok(remissionRes.json.data.recommendations.some(r => r.id === "elderly-preventive-care"));

    // Now switch user to active cancer treatment -> MUST trigger emergency febrile immunosuppression protocol
    await requestJson(server, "PUT", "/api/predictai/me/clinical-context", {
      token: chronicTok,
      body: { hasPriorCancerHistory: true, inActiveCancerTreatment: true, documentedImmunosuppression: true }
    });
    const activeOncRes = await requestJson(server, "GET", "/api/predictai/me/summary", { token: chronicTok });
    assert.equal(activeOncRes.json.data.urgentEscalations.hasImmediateEmergency, true);
    assert.ok(activeOncRes.json.data.urgentEscalations.alerts.some(a => a.code === "FEBRILE_IMMUNOSUPPRESSION_PROTOCOL"));

    // Revoking consent immediately blocks Vault reads again
    await requestJson(server, "PUT", "/api/predictai/me/consent", {
      token: chronicTok,
      body: { scope: "VAULT_PERSONALISATION", granted: false }
    });
    const revokedRes = await requestJson(server, "GET", "/api/predictai/me/summary", { token: chronicTok });
    assert.equal(revokedRes.json.data.consent.recordsAccessed, false);

    // 4. Guardian & Paediatric intelligence flow + DPDP §9 consent check + cross-user isolation
    const noGuardianConsent = await requestJson(server, "POST", "/api/predictai/me/dependents", {
      token: guardianTok,
      body: { displayName: "Baby Aarav", dateOfBirth: isoDaysAgo(40), gender: "male", relationship: "MOTHER", guardianConsentGiven: false }
    });
    assert.equal(noGuardianConsent.status, 400);

    const badWeightRes = await requestJson(server, "POST", "/api/predictai/me/dependents", {
      token: guardianTok,
      body: {
        displayName: "Bad Weight Baby",
        dateOfBirth: isoDaysAgo(40),
        gender: "male",
        relationship: "MOTHER",
        birthWeightGrams: "not-a-number",
        guardianConsentGiven: true
      }
    });
    assert.equal(badWeightRes.status, 400);

    const depRes = await requestJson(server, "POST", "/api/predictai/me/dependents", {
      token: guardianTok,
      body: {
        displayName: "Baby Aarav",
        dateOfBirth: isoDaysAgo(40),
        gender: "male",
        relationship: "MOTHER",
        birthWeightGrams: 3150,
        allergies: "None known",
        chronicConditions: "None",
        neonatalNotes: "Full-term delivery; mild physiological jaundice resolved by day 5.",
        guardianConsentGiven: true
      }
    });
    assert.equal(depRes.status, 201);
    const babyId = depRes.json.data.dependent.id;

    // Unauthorized other patient MUST get 403 accessing Baby Aarav
    const intruderAccess = await requestJson(server, "GET", `/api/predictai/me/summary?dependentId=${babyId}`, { token: intruderTok });
    assert.equal(intruderAccess.status, 403);

    // Guardian logs growth & fever 38.2 C in 40-day-old baby -> immediate emergency triage
    const growthRes = await requestJson(server, "POST", "/api/predictai/me/growth", {
      token: guardianTok,
      body: { dependentId: babyId, weightKg: 4.5, heightCm: 55.2 }
    });
    assert.equal(growthRes.status, 201);
    assert.equal(growthRes.json.data.evaluation.evaluable, true);

    const badGrowthRes = await requestJson(server, "POST", "/api/predictai/me/growth", {
      token: guardianTok,
      body: { dependentId: babyId, weightKg: -3 }
    });
    assert.equal(badGrowthRes.status, 400);

    const badDurationRes = await requestJson(server, "POST", "/api/predictai/me/symptom-check", {
      token: guardianTok,
      body: { dependentId: babyId, feverCelsius: 37.5, durationDays: "abc" }
    });
    assert.equal(badDurationRes.status, 400);

    const symRes = await requestJson(server, "POST", "/api/predictai/me/symptom-check", {
      token: guardianTok,
      body: { dependentId: babyId, feverCelsius: 38.2 }
    });
    assert.equal(symRes.status, 201);
    assert.equal(symRes.json.data.escalation.hasImmediateEmergency, true);
    assert.ok(symRes.json.data.escalation.alerts.some(a => a.code === "YOUNG_INFANT_FEVER_GE_38C"));

    const childSummary = await requestJson(server, "GET", `/api/predictai/me/summary?dependentId=${babyId}`, { token: guardianTok });
    assert.equal(childSummary.status, 200);
    assert.equal(childSummary.json.data.profileType, "PAEDIATRIC_DEPENDENT");
    assert.equal(childSummary.json.data.subject.ageGroup.id, "INFANT");
    assert.equal(childSummary.json.data.subject.birthWeightGrams, 3150);
    assert.match(childSummary.json.data.subject.neonatalNotes || "", /jaundice/i);
    assert.ok(childSummary.json.data.recommendations.some(r => r.id === "paed-medical-and-neonatal-history"));
    assert.ok(childSummary.json.data.developmentalMilestones?.keyChecks?.length >= 2);

    // 5. Verify AuditLog captured consent and paediatric accesses cleanly
    const auditActions = await prisma.auditLog.findMany({
      where: { userId: { in: [chronicUser.id, guardianUser.id] } },
      select: { action: true }
    });
    const actionSet = new Set(auditActions.map(a => a.action));
    assert.ok(actionSet.has("UPDATE_PREDICTAI_CONSENT"));
    assert.ok(actionSet.has("CREATE_PAEDIATRIC_DEPENDENT"));
    assert.ok(actionSet.has("VIEW_PREDICTAI_PERSONAL_SUMMARY"));
  } finally {
    await new Promise(r => server.close(r));
    await disconnectDatabase();
  }
});
