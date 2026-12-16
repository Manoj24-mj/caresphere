"use strict";

require("./helpers/testDbConfig").initializeTestDatabaseEnvironment();

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "caresphere-role-routing-test-secret-0123456789abc";

const app = require("../src/app");
const { USER_ROLES } = require("../src/config/roles");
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

test("FRONTEND ARCHITECTURE AUDIT: Patient dashboard intact while all 8 non-Patient roles have isolated dedicated dashboards & zero hub leakage", () => {
  const html = fs.readFileSync(path.resolve(__dirname, "..", "..", "index.html"), "utf8");

  // 1. Existing Patient dashboard elements & nav preserved intact
  assert.match(html, /patient:\s*\{\s*label:\s*"Patient account"/);
  assert.ok(html.includes("function renderPatientHome()"));
  assert.ok(html.includes("Seven Core Healthcare Services"));
  assert.ok(html.includes("Personal Medical Records"));
  assert.ok(html.includes('data-service-route="disease-predictor"'));

  // 2. Non-Patient roles route cleanly to dedicated dashboards & non-Patient sections (never Patient serviceHub or Appointment modal)
  for (const role of ["doctor", "nurse", "hospital", "ambulance", "blood", "supplier", "government", "admin"]) {
    assert.ok(html.includes(`${role}: { label:`), `roleInfo must include ${role}`);
    assert.ok(html.includes(`currentRole === "${role}"`) || html.includes("return renderAdminDashboard(ctx)"), `renderRoleDashboard must handle ${role}`);
  }
  assert.ok(html.includes("function renderDoctorDashboard("));
  assert.ok(html.includes("function renderNurseDashboard("));
  assert.ok(html.includes("function renderHospitalDashboard("));
  assert.ok(html.includes("function renderAmbulanceDashboard("));
  assert.ok(html.includes("function renderBloodBankDashboard("));
  assert.ok(html.includes("function renderSupplierDashboard("));
  assert.ok(html.includes("function renderGovernmentDashboard("));
  assert.ok(html.includes("function renderAdminDashboard("));
  assert.ok(html.includes("function renderNonPatientSection("));

  // 3. Access-denied & non-Patient route isolation
  assert.ok(html.includes('if (["records", "disease-predictor", "predictai-me", "hub", "search"].includes(serviceState.page))'));
  assert.ok(html.includes('data-action="return-role-home"'));
  assert.ok(html.includes("authState?.pendingRestore"));
});

test("ALL 9 PRISMA ROLES: Backend login, session refresh (/auth/me), RBAC isolation, profile edit immutability & logout/switch parity", async () => {
  const connected = await connectDatabase();
  assert.equal(connected, true);
  const prisma = getPrisma();

  const passwordPlain = "CareRoleTest#2026";
  const passwordHash = await bcrypt.hash(passwordPlain, 8);
  const suffix = Date.now();
  const createdIds = [];

  const server = app.listen(0);
  try {
    const accounts = {};
    for (let i = 0; i < USER_ROLES.length; i += 1) {
      const role = USER_ROLES[i];
      const u = await prisma.user.create({
        data: {
          mobile: `+9197${String(suffix).slice(-6)}${String(i).padStart(2, "0")}`,
          email: `role-routing-${role.toLowerCase()}-${suffix}@example.test`,
          passwordHash,
          role,
          cityId: "bengaluru",
          profile: {
            create: {
              fullName: `Verified ${role}`,
              address: "Bengaluru Test Node",
              pinCode: "560001"
            }
          }
        }
      });
      createdIds.push(u.id);
      accounts[role] = u;
    }

    // 1. Verify every single role in USER_ROLES logs in with its authoritative DB role (never downgraded to PATIENT)
    const otpHarness = installEmailOtpHarness(app);
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const tokens = {};
    try {
      for (const role of USER_ROLES) {
        const loginRes = await otpHarness.loginWithEmailOtp(baseUrl, {
          identifier: accounts[role].email,
          password: passwordPlain
        });
        assert.equal(loginRes.status, 200, `Login failed for ${role}`);
        assert.equal(loginRes.json.data.user.role, role);
        const tok = loginRes.json.data.token;
        const decoded = jwt.decode(tok);
        assert.equal(decoded.role, role);
        tokens[role] = tok;

        // Refresh check (/api/auth/me) preserves exact role
        const meRes = await requestJson(server, "GET", "/api/auth/me", { token: tok });
        assert.equal(meRes.status, 200);
        assert.equal(meRes.json.data.role, role);

        // Profile edit attempt injecting role escalation MUST NOT change DB role
        const patchRes = await requestJson(server, "PATCH", "/api/users/me", {
          token: tok,
          body: { fullName: `Updated ${role}`, role: role === "ADMINISTRATOR" ? "PATIENT" : "ADMINISTRATOR" }
        });
        assert.equal(patchRes.status, 200);
        assert.equal(patchRes.json.data.role, role);
      }
    } finally {
      otpHarness.restore();
    }

    // 2. Enforce strict non-Patient isolation from Patient-only Health Vault & Disease Predictor
    assert.equal((await requestJson(server, "GET", "/api/medical-records/me", { token: tokens.PATIENT })).status, 200);
    assert.equal((await requestJson(server, "GET", "/api/predictai/me/summary", { token: tokens.PATIENT })).status, 200);

    for (const nonPat of USER_ROLES.filter(r => r !== "PATIENT")) {
      const recRes = await requestJson(server, "GET", "/api/medical-records/me", { token: tokens[nonPat] });
      assert.equal(recRes.status, 403, `${nonPat} must be blocked from Patient Health Vault`);
      const patPredRes = await requestJson(server, "GET", "/api/predictai/me/summary", { token: tokens[nonPat] });
      assert.equal(patPredRes.status, 403, `${nonPat} must be blocked from Patient Disease Predictor personal summary`);
    }

    // 3. Enforce role-specific endpoints & reject unauthorized cross-role access
    assert.equal((await requestJson(server, "GET", "/api/predictai/doctor/predictor?cityId=bengaluru", { token: tokens.DOCTOR })).status, 200);
    assert.equal((await requestJson(server, "GET", "/api/predictai/doctor/predictor?cityId=bengaluru", { token: tokens.HOSPITAL_STAFF })).status, 403);

    assert.equal((await requestJson(server, "GET", "/api/predictai/hospital/predictor?cityId=bengaluru", { token: tokens.HOSPITAL_STAFF })).status, 200);
    assert.equal((await requestJson(server, "GET", "/api/predictai/hospital/predictor?cityId=bengaluru", { token: tokens.PATIENT })).status, 403);

    assert.equal((await requestJson(server, "GET", "/api/medical-records/emergency-access/review", { token: tokens.ADMINISTRATOR })).status, 200);
    assert.equal((await requestJson(server, "GET", "/api/medical-records/emergency-access/review", { token: tokens.PATIENT })).status, 403);
    assert.equal((await requestJson(server, "GET", "/api/medical-records/emergency-access/review", { token: tokens.DOCTOR })).status, 403);

    for (const mod of ["disease", "beds", "blood", "medicine", "hospital", "staff"]) {
      assert.equal((await requestJson(server, "GET", `/api/predictai/admin/modules/${mod}?cityId=bengaluru`, { token: tokens.ADMINISTRATOR })).status, 200);
      assert.equal((await requestJson(server, "GET", `/api/predictai/admin/modules/${mod}?cityId=bengaluru`, { token: tokens.PATIENT })).status, 403);
    }

    // Staff-specific operational endpoints
    assert.equal((await requestJson(server, "GET", "/api/predictai/admin/modules/blood?cityId=bengaluru", { token: tokens.BLOOD_BANK_STAFF })).status, 200);
    assert.equal((await requestJson(server, "GET", "/api/predictai/admin/modules/medicine?cityId=bengaluru", { token: tokens.SUPPLIER })).status, 200);
    assert.equal((await requestJson(server, "GET", "/api/predictai/admin/modules/staff?cityId=bengaluru", { token: tokens.NURSE })).status, 200);
    assert.equal((await requestJson(server, "GET", "/api/predictai/admin/monitoring", { token: tokens.GOVERNMENT })).status, 200);

    // 4. Logout invalidates old JWT immediately via tokenVersion increment
    const outRes = await requestJson(server, "POST", "/api/auth/logout", { token: tokens.DOCTOR });
    assert.equal(outRes.status, 200);
    const staleRes = await requestJson(server, "GET", "/api/auth/me", { token: tokens.DOCTOR });
    assert.equal(staleRes.status, 401);
  } finally {
    await prisma.auditLog.deleteMany({ where: { userId: { in: createdIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: createdIds } } }).catch(() => {});
    await new Promise(r => server.close(r));
    await disconnectDatabase();
  }
});
