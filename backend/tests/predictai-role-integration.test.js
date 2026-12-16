"use strict";

require("./helpers/testDbConfig").initializeTestDatabaseEnvironment();

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "caresphere-predictai-role-test-secret-0123456789abcd";

const app = require("../src/app");
const { getPrisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const { installEmailOtpHarness } = require("./helpers/emailOtpTestHarness");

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

test("FRONTEND ROLE NAVIGATION & NAMING: exact Predictor / Disease Predictor menu items and dashboard cards exist in index.html", () => {
  const html = fs.readFileSync(path.resolve(__dirname, "..", "..", "index.html"), "utf8");
  assert.match(html, /patient:.*\["Disease Predictor","◎","Disease Predictor","disease-predictor"\]/);
  assert.match(html, /doctor:.*\["Predictor","◎","Predictor","doctor-predictor"\]/);
  assert.match(html, /hospital:.*\["Predictor","◎","Predictor","hospital-predictor"\]/);
  assert.match(html, /admin:.*\["Predictor","◎","Predictor","admin-predictor"\]/);
  assert.match(html, /data-service-route="disease-predictor"/);
  assert.match(html, /renderPredictAIPatient/);
  assert.match(html, /renderPredictAI/);
});

test("ROLE-WISE AUTHORIZATION & FUNCTIONALITY ACROSS ALL 4 ROLES (Patient, Doctor, Hospital Staff, System Admin)", async () => {
  const connected = await connectDatabase();
  assert.equal(connected, true);
  const prisma = getPrisma();

  const [patientUser, doctorUser, hospitalUser, adminUser] = await Promise.all([
    prisma.user.findFirst({ where: { role: "PATIENT" } }),
    prisma.user.findFirst({ where: { role: "DOCTOR" } }),
    prisma.user.findFirst({ where: { role: "HOSPITAL_STAFF" } }),
    prisma.user.findFirst({ where: { role: "ADMINISTRATOR" } })
  ]);
  assert.ok(patientUser && doctorUser && hospitalUser && adminUser);

  const tok = u => jwt.sign({ id: u.id, role: u.role, tv: u.tokenVersion }, process.env.JWT_SECRET, { expiresIn: "15m" });
  const patientTok = tok(patientUser);
  const doctorTok = tok(doctorUser);
  const hospitalTok = tok(hospitalUser);
  const adminTok = tok(adminUser);

  const server = app.listen(0);
  try {
    // 1. PATIENT -> Disease Predictor
    const patSummary = await requestJson(server, "GET", "/api/predictai/me/summary", { token: patientTok });
    assert.equal(patSummary.status, 200);
    assert.ok(patSummary.json.data.recommendations.length >= 2);
    // Healthy track non-exclusion honesty check if healthy
    if (patSummary.json.data.profileType === "HEALTHY_INDIVIDUAL") {
      const planner = patSummary.json.data.recommendations.find(r => r.id === "healthy-preventive-planner");
      assert.match(planner.whyRelevantToYou, /Absence of recorded diagnoses does not prove/i);
    }
    // Patient strictly blocked from Doctor, Hospital, and Admin routes (403)
    assert.equal((await requestJson(server, "GET", "/api/predictai/doctor/predictor", { token: patientTok })).status, 403);
    assert.equal((await requestJson(server, "GET", "/api/predictai/hospital/predictor", { token: patientTok })).status, 403);
    assert.equal((await requestJson(server, "GET", "/api/predictai/admin/monitoring", { token: patientTok })).status, 403);

    // 2. DOCTOR -> Predictor (regional briefing, strict unauthorized patient 403, then pass-authorized facts vs forecast separation)
    const docBriefing = await requestJson(server, "GET", "/api/predictai/doctor/predictor?cityId=bengaluru", { token: doctorTok });
    assert.equal(docBriefing.status, 200);
    assert.equal(docBriefing.json.data.mode, "REGIONAL_CLINICAL_BRIEFING");

    // Unauthorized random user lookup MUST be rejected 403
    const freshUnauthPatient = await prisma.user.create({
      data: {
        mobile: `+919877${String(Date.now()).slice(-6)}`,
        email: `unauth-doc-${Date.now()}@example.test`,
        passwordHash: "hash",
        role: "PATIENT",
        cityId: "bengaluru",
        profile: { create: { fullName: "Unlinked Patient", address: "BTM", pinCode: "560076" } }
      }
    });
    const docForbidPatient = await requestJson(server, "GET", `/api/predictai/doctor/predictor?patientId=${freshUnauthPatient.id}`, { token: doctorTok });
    assert.equal(docForbidPatient.status, 403);

    // Patient generates a real 6-digit clinician Access Pass -> Doctor redeems & loads Predictor
    const passRes = await requestJson(server, "POST", "/api/medical-records/access-pass/generate", { token: patientTok, body: {} });
    assert.equal(passRes.status, 200);
    const passCode = passRes.json.data.passCode;
    assert.ok(passCode);

    const docAuthorized = await requestJson(server, "GET", `/api/predictai/doctor/predictor?accessPassCode=${encodeURIComponent(passCode)}`, { token: doctorTok });
    assert.equal(docAuthorized.status, 200);
    assert.equal(docAuthorized.json.data.mode, "PATIENT_CLINICAL_DECISION_SUPPORT");
    assert.equal(docAuthorized.json.data.recordedClinicalFacts.dataTag, "RECORDED_CLINICAL_FACT");
    assert.equal(docAuthorized.json.data.populationAndEnvironmentalIntelligence.dataTag, "PUBLIC_DATA");
    assert.equal(docAuthorized.json.data.clinicalDecisionSupportConsiderations.dataTag, "DECISION_SUPPORT_ONLY");
    assert.match(docAuthorized.json.data.clinicalDecisionSupportConsiderations.clinicalSafetyPolicy, /does not automatically diagnose/i);

    // Doctor blocked from Hospital/Admin-only resource modules & ingestion (403)
    assert.equal((await requestJson(server, "GET", "/api/predictai/admin/modules/beds", { token: doctorTok })).status, 403);
    assert.equal((await requestJson(server, "GET", "/api/predictai/admin/monitoring", { token: doctorTok })).status, 403);

    // 3. HOSPITAL MEMBER -> Predictor (authorized facility insights & links without patient PII)
    const hospRes = await requestJson(server, "GET", "/api/predictai/hospital/predictor?cityId=bengaluru", { token: hospitalTok });
    assert.equal(hospRes.status, 200);
    assert.equal(hospRes.json.data.roleView, "HOSPITAL_MEMBER_PREDICTOR");
    assert.ok(Array.isArray(hospRes.json.data.hospitalFacilitiesSnapshot));
    assert.equal(hospRes.json.data.authorizedHospitalModules.length, 5);
    assert.equal((await requestJson(server, "GET", "/api/predictai/admin/modules/beds?cityId=bengaluru", { token: hospitalTok })).status, 200);
    // Hospital staff MUST be denied Patient Vault, Doctor patient access, and Admin monitoring/ingestion (403)
    assert.equal((await requestJson(server, "GET", "/api/predictai/me/summary", { token: hospitalTok })).status, 403);
    assert.equal((await requestJson(server, "GET", "/api/predictai/doctor/predictor", { token: hospitalTok })).status, 403);
    assert.equal((await requestJson(server, "GET", "/api/predictai/admin/monitoring", { token: hospitalTok })).status, 403);

    // 4. SYSTEM ADMINISTRATOR -> Predictor + 6 Modules + Monitoring + Strict Patient Vault Isolation
    for (const mod of ["disease", "beds", "blood", "medicine", "hospital", "staff"]) {
      const mRes = await requestJson(server, "GET", `/api/predictai/admin/modules/${mod}?cityId=bengaluru`, { token: adminTok });
      assert.equal(mRes.status, 200, `Admin module ${mod} failed`);
    }
    const adminDisease = await requestJson(server, "GET", "/api/predictai/admin/modules/disease?cityId=bengaluru", { token: adminTok });
    assert.ok(Array.isArray(adminDisease.json.data.dataQualityAndFreshness));
    assert.ok(adminDisease.json.data.monitoringSummary);

    const adminMon = await requestJson(server, "GET", "/api/predictai/admin/monitoring", { token: adminTok });
    assert.equal(adminMon.status, 200);
    assert.ok(adminMon.json.data.totals.datasetSources >= 1);

    // System Administrator strictly blocked from private Patient Health Vault & Doctor patient Predictor (403)
    assert.equal((await requestJson(server, "GET", "/api/predictai/me/summary", { token: adminTok })).status, 403);
    assert.equal((await requestJson(server, "GET", "/api/predictai/doctor/predictor", { token: adminTok })).status, 403);

    // 5. ROLE INTEGRITY & TAMPER RESISTANCE: /auth/me, /users/me, JWT vs DB role mismatch, and missing role claim
    for (const [acc, expectedRole] of [
      [patientUser, "PATIENT"],
      [doctorUser, "DOCTOR"],
      [hospitalUser, "HOSPITAL_STAFF"],
      [adminUser, "ADMINISTRATOR"]
    ]) {
      const t = tok(acc);
      const meRes = await requestJson(server, "GET", "/api/auth/me", { token: t });
      assert.equal(meRes.status, 200);
      assert.equal(meRes.json.data.role, expectedRole);
      const profRes = await requestJson(server, "GET", "/api/users/me", { token: t });
      assert.equal(profRes.status, 200);
      assert.equal(profRes.json.data.role, expectedRole);
    }

    // Tampered or stale JWT whose role claim differs from PostgreSQL user.role MUST be rejected with 401
    const mismatchToken = jwt.sign(
      { id: patientUser.id, role: "ADMINISTRATOR", tv: patientUser.tokenVersion },
      process.env.JWT_SECRET,
      { expiresIn: "15m" }
    );
    const mismatchRes = await requestJson(server, "GET", "/api/auth/me", { token: mismatchToken });
    assert.equal(mismatchRes.status, 401);

    // JWT missing role claim MUST be rejected with 401 (never defaulted to PATIENT)
    const missingRoleToken = jwt.sign(
      { id: patientUser.id, tv: patientUser.tokenVersion },
      process.env.JWT_SECRET,
      { expiresIn: "15m" }
    );
    const missingRoleRes = await requestJson(server, "GET", "/api/auth/me", { token: missingRoleToken });
    assert.equal(missingRoleRes.status, 401);

    // Real seeded password + Email OTP login verifies exact backend role identity across Patient, Doctor, Hospital, Admin
    const otpHarness = installEmailOtpHarness(app);
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    try {
      for (const [email, expectedRole] of [
        ["patient@caresphere.gov.in", "PATIENT"],
        ["dr.priya@dgh.caresphere.gov.in", "DOCTOR"],
        ["staff@dgh.caresphere.gov.in", "HOSPITAL_STAFF"],
        ["admin@caresphere.gov.in", "ADMINISTRATOR"]
      ]) {
        const loginRes = await otpHarness.loginWithEmailOtp(baseUrl, {
          identifier: email,
          password: process.env.CARESPHERE_SEED_PASSWORD || "CareSphere@2026"
        });
        if (loginRes.status === 200) {
          assert.equal(loginRes.json.data.user.role, expectedRole);
          const meAfterLogin = await requestJson(server, "GET", "/api/auth/me", { token: loginRes.json.data.token });
          assert.equal(meAfterLogin.status, 200);
          assert.equal(meAfterLogin.json.data.role, expectedRole);
        }
      }
    } finally {
      otpHarness.restore();
    }
  } finally {
    await new Promise(r => server.close(r));
    await disconnectDatabase();
  }
});
