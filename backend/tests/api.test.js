const path = require("node:path");
const { initializeTestDatabaseEnvironment } = require("./helpers/testDbConfig");

const isolatedTestTarget = initializeTestDatabaseEnvironment();
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = "caresphere-test-suite-explicit-secret-32chars-2026";
}
if (!process.env.DOCUMENT_ENCRYPTION_KEY) {
  process.env.DOCUMENT_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
}
process.env.JWT_EXPIRES_IN = "1h";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const app = require("../src/app");
const { prisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const { closeSharedRedisClient } = require("../src/config/redisClient");
const { validateJwtConfig, getJwtSecret, getJwtExpiresIn } = require("../src/config/jwt");
const documentStorage = require("../src/services/documentStorage");
const authRoutes = require("../src/routes/authRoutes");
const userRoutes = require("../src/routes/userRoutes");
const medicalRecordRoutes = require("../src/routes/medicalRecordRoutes");
const { installEmailOtpHarness } = require("./helpers/emailOtpTestHarness");

const emailOtpHarness = installEmailOtpHarness(app);

function buildSamplePdfBuffer(label = "CareSphere") {
  return Buffer.from(`%PDF-1.4\n%${label}\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n`, "utf8");
}

function buildSamplePngBuffer() {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
}

function runNodeSubprocess(args, options) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, options);
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", chunk => { stdout += chunk; });
    child.stderr?.on("data", chunk => { stderr += chunk; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

let server;
let baseUrl;
const createdUserIds = [];
const createdDispatchIds = [];

test.before(async () => {
  const connected = await connectDatabase();
  assert.equal(connected, true, "PostgreSQL database must be reachable for backend persistence tests");

  const activeDbRows = await prisma.$queryRawUnsafe("SELECT current_database() AS db");
  assert.equal(
    activeDbRows[0]?.db,
    isolatedTestTarget.database,
    `Tests must execute strictly on isolated database '${isolatedTestTarget.database}'`
  );
  assert.notEqual(activeDbRows[0]?.db, "caresphere_dev_db", "Tests must never write to caresphere_dev_db");

  return new Promise((resolve) => {
    server = http.createServer(app);
    server.keepAliveTimeout = 60000;
    server.listen(0, () => {
      const port = server.address().port;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

test.beforeEach(async () => {
  emailOtpHarness.reset();
  await Promise.all([
    authRoutes.rateLimiters?.loginRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.registerRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.otpRequestRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.otpVerifyRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.otpResendRateLimiter?.reset?.(),
    userRoutes.rateLimiters?.passwordChangeRateLimiter?.reset?.(),
    medicalRecordRoutes.rateLimiters?.generateAccessPassRateLimiter?.reset?.(),
    medicalRecordRoutes.rateLimiters?.verifyAccessPassRateLimiter?.reset?.(),
    medicalRecordRoutes.rateLimiters?.emergencyAccessRateLimiter?.reset?.()
  ].filter(Boolean));
});

test.after(async () => {
  // Clean up only synthetic test fixtures created during this suite (never touch seeded baseline rows)
  try {
    if (createdDispatchIds.length > 0) {
      await prisma.ambulanceRequest.deleteMany({
        where: { id: { in: createdDispatchIds } }
      });
    }
    if (createdUserIds.length > 0) {
      await prisma.emergencyAccessGrant.deleteMany({
        where: {
          OR: [
            { patientId: { in: createdUserIds } },
            { requesterId: { in: createdUserIds } }
          ]
        }
      }).catch(() => {});
      const docsToClean = await prisma.medicalDocument.findMany({
        where: { patientId: { in: createdUserIds } },
        select: { storagePath: true }
      });
      for (const d of docsToClean) {
        await documentStorage.deletePrivateDocument(d.storagePath).catch(() => {});
      }
      await prisma.auditLog.deleteMany({
        where: { userId: { in: createdUserIds } }
      });
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } }
      });
    }

    // Restore seeded bed counts on district-general
    const cats = await prisma.bedCategory.findMany({ where: { code: { in: ["GENERAL", "ICU"] } } });
    const genCat = cats.find(c => c.code === "GENERAL");
    const icuCat = cats.find(c => c.code === "ICU");
    if (genCat) {
      await prisma.bedAvailability.updateMany({
        where: { hospitalId: "district-general", categoryId: genCat.id },
        data: { availableBeds: 18, totalCapacity: 50, occupiedBeds: 32 }
      });
    }
    if (icuCat) {
      await prisma.bedAvailability.updateMany({
        where: { hospitalId: "district-general", categoryId: icuCat.id },
        data: { availableBeds: 3, totalCapacity: 12, occupiedBeds: 9 }
      });
    }

    await prisma.medicalRecordAccess.updateMany({
      where: { patientId: "usr-patient-1" },
      data: { isActive: false, isRevoked: true, revokedAt: new Date() }
    });
  } finally {
    await Promise.all([
      authRoutes.rateLimiters?.loginRateLimiter?.reset?.(),
      authRoutes.rateLimiters?.registerRateLimiter?.reset?.(),
      authRoutes.rateLimiters?.otpRequestRateLimiter?.reset?.(),
      authRoutes.rateLimiters?.otpVerifyRateLimiter?.reset?.(),
      authRoutes.rateLimiters?.otpResendRateLimiter?.reset?.(),
      userRoutes.rateLimiters?.passwordChangeRateLimiter?.reset?.(),
      medicalRecordRoutes.rateLimiters?.generateAccessPassRateLimiter?.reset?.(),
      medicalRecordRoutes.rateLimiters?.verifyAccessPassRateLimiter?.reset?.(),
      medicalRecordRoutes.rateLimiters?.emergencyAccessRateLimiter?.reset?.()
    ].filter(Boolean));
    emailOtpHarness.restore();
    await closeSharedRedisClient().catch(() => {});
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDatabase();
  }
});

test("GET /api/health returns 200 and connected database status", async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.status, "healthy");
  assert.equal(json.activeNode, "bengaluru");
  assert.equal(json.database, "connected");
});

test("GET /api/cities lists registered cities including Bengaluru", async () => {
  const res = await fetch(`${baseUrl}/api/cities`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
  assert.ok(Array.isArray(json.data));
  const blr = json.data.find(c => c.id === "bengaluru");
  assert.ok(blr, "Bengaluru must be present in cities list");
  assert.equal(blr.status, "active");
});

test("GET /api/hospitals filters correctly by city", async () => {
  const res = await fetch(`${baseUrl}/api/hospitals?city=bengaluru`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
  assert.ok(json.data.length >= 3);
  assert.equal(json.data[0].cityId, "bengaluru");
});

test("GET /api/beds/availability returns categorized bed metrics", async () => {
  const res = await fetch(`${baseUrl}/api/beds?city=bengaluru&type=ICU`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
  assert.ok(json.data.length >= 1);
  assert.equal(json.data[0].category, "ICU");
  assert.ok(typeof json.data[0].available === "number");
});

test("GET /api/doctors returns specialists for city", async () => {
  const res = await fetch(`${baseUrl}/api/doctors?city=bengaluru&specialty=Cardiology`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
  assert.ok(json.data.length >= 1);
  assert.equal(json.data[0].specialty, "Cardiology");
});

test("GET /api/blood-inventory filters by blood group", async () => {
  const res = await fetch(`${baseUrl}/api/blood-inventory?city=bengaluru&group=O+`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
  assert.ok(json.data.length >= 1);
  assert.equal(json.data[0].group, "O+");
});

test("GET /api/medicines searches medicines by name", async () => {
  const res = await fetch(`${baseUrl}/api/medicines?city=bengaluru&query=Paracetamol`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
  assert.ok(json.data.length >= 1);
  assert.match(json.data[0].name, /Paracetamol/i);
});

test("GET /api/ambulances lists emergency response units", async () => {
  const res = await fetch(`${baseUrl}/api/ambulances?city=bengaluru`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.success, true);
  assert.ok(json.data.length >= 1);
});

test("AUTH: Rejects registration when required fields are missing", async () => {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fullName: "Incomplete User" })
  });
  assert.equal(res.status, 400);
  const json = await res.json();
  assert.equal(json.success, false);
});

test("AUTH: Password-only login works for accounts without email", async () => {
  const mobile = `+9198${String(Date.now()).slice(-8)}`;
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "No Email Patient",
      mobile,
      password: "SecurePassword123!",
      address: "12, Koramangala 4th Block, Bengaluru",
      pinCode: "560034",
      cityId: "bengaluru",
      role: "PATIENT"
    })
  });
  assert.equal(regRes.status, 201);
  const regJson = await regRes.json();
  createdUserIds.push(regJson.data.user.id);
  assert.equal(regJson.data.user.email, null);

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: mobile, password: "SecurePassword123!" })
  });
  assert.equal(loginRes.status, 200);
  const loginJson = await loginRes.json();
  assert.equal(loginJson.success, true);
  assert.ok(loginJson.data.token);
  assert.equal(loginJson.data.requiresOtp, undefined);
  assert.equal(loginJson.data.user.email, null);
});

test("AUTH & PRIVATE VAULT: Full patient registration, authentication, and vault security flow", async () => {
  // 1. Register new patient
  const mobile = `+91 99999 ${Math.floor(10000 + Math.random() * 90000)}`;
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "Pooja Verma",
      mobile,
      password: "SecurePassword123!",
      address: "12, Koramangala 4th Block, Bengaluru",
      pinCode: "560034",
      cityId: "bengaluru",
      role: "PATIENT"
    })
  });
  assert.equal(regRes.status, 201);
  const regJson = await regRes.json();
  createdUserIds.push(regJson.data.user.id);
  const token = regJson.data.token;
  assert.ok(token);

  // 2. Unauthenticated access to medical records is blocked (401)
  const unauthRes = await fetch(`${baseUrl}/api/medical-records/me`);
  assert.equal(unauthRes.status, 401);

  // 3. Authenticated access to own medical records succeeds (200)
  const vaultRes = await fetch(`${baseUrl}/api/medical-records/me`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(vaultRes.status, 200);
  const vaultJson = await vaultRes.json();
  assert.equal(vaultJson.success, true);

  // 4. Generate 6-digit Clinician Access Pass
  const passRes = await fetch(`${baseUrl}/api/medical-records/access-pass/generate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(passRes.status, 200);
  const passJson = await passRes.json();
  const passCode = passJson.data.passCode;
  assert.match(passCode, /^CS-\d{6}$/);

  // 5. Patient cannot update hospital beds (RBAC 403 Forbidden)
  const bedRes = await fetch(`${baseUrl}/api/beds/update`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ hospitalId: "district-general", beds: { General: [10, 50] } })
  });
  assert.equal(bedRes.status, 403, "Patient role must be forbidden from updating bed inventory");
});

test("EMERGENCY DISPATCH: Submits ambulance dispatch request", async () => {
  const res = await fetch(`${baseUrl}/api/ambulance-requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      pickup: "MG Road Metro Station, Bengaluru",
      emergencyType: "Cardiac emergency",
      contact: "+91 98450 11223",
      patientName: "Emergency Test Citizen",
      destination: "District General Hospital"
    })
  });
  assert.equal(res.status, 201);
  const json = await res.json();
  createdDispatchIds.push(json.data.id);
  assert.equal(json.success, true);
  assert.ok(json.data.id);
  assert.equal(json.data.status, "DISPATCHED");
  assert.ok(json.data.ambulance);
});

test("STAFF RBAC & INVENTORY: Trusted seeded hospital staff can sign in and update bed availability", async () => {
  const loginRes = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: "staff@dgh.caresphere.gov.in",
    password: "CareSphere@2026"
  });
  assert.equal(loginRes.status, 200);
  const loginJson = loginRes.json;
  assert.equal(loginJson.data.user.role, "HOSPITAL_STAFF");
  const staffToken = loginJson.data.token;

  const updateRes = await fetch(`${baseUrl}/api/beds/update`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${staffToken}`
    },
    body: JSON.stringify({
      hospitalId: "district-general",
      beds: { General: [25, 50], ICU: [5, 12] }
    })
  });
  assert.equal(updateRes.status, 200);
  const updateJson = await updateRes.json();
  assert.equal(updateJson.success, true);
  assert.equal(updateJson.data.beds.General[0], 25);
});

test("SECURITY REGRESSION - AUTH: Normal patient login works via identifier and mobile payloads", async () => {
  const resByIdentifier = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: "patient@caresphere.gov.in",
    password: "CareSphere@2026"
  });
  assert.equal(resByIdentifier.status, 200);
  const idJson = resByIdentifier.json;
  assert.equal(idJson.success, true);
  assert.equal(idJson.data.user.role, "PATIENT");
  assert.ok(idJson.data.token);

  const resByMobile = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    mobile: "+91 98450 12345",
    password: "CareSphere@2026"
  });
  assert.equal(resByMobile.status, 200);
  const mobileJson = resByMobile.json;
  assert.equal(mobileJson.data.user.role, "PATIENT");
  const decoded = jwt.verify(mobileJson.data.token, getJwtSecret());
  assert.equal(decoded.role, "PATIENT");
});

test("SECURITY REGRESSION - RBAC: Public registration ignores privileged role claims and enforces PATIENT", async () => {
  const attemptedRoles = ["ADMINISTRATOR", "HOSPITAL_ADMIN", "DOCTOR", "HOSPITAL_STAFF"];

  for (const attemptedRole of attemptedRoles) {
    const mobile = `+91 97777 ${Math.floor(10000 + Math.random() * 90000)}`;
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: `Escalation Test ${attemptedRole}`,
        mobile,
        password: "StrongPassword123!",
        address: "Bengaluru Test Address",
        cityId: "bengaluru",
        role: attemptedRole
      })
    });

    assert.equal(regRes.status, 201, `Registration with supplied ${attemptedRole} should safely create PATIENT`);
    const regJson = await regRes.json();
    createdUserIds.push(regJson.data.user.id);
    assert.equal(regJson.data.user.role, "PATIENT", `User object role must be PATIENT, never ${attemptedRole}`);

    // Verify JWT payload itself is signed with PATIENT role
    const decoded = jwt.verify(regJson.data.token, getJwtSecret());
    assert.equal(decoded.role, "PATIENT", `JWT role claim must be PATIENT, never ${attemptedRole}`);

    // Verify stored user record in PostgreSQL has PATIENT role
    const storedUser = await prisma.user.findUnique({ where: { id: regJson.data.user.id } });
    assert.ok(storedUser);
    assert.equal(storedUser.role, "PATIENT");

    // Verify account is blocked from privileged hospital bed updates (403)
    const bedRes = await fetch(`${baseUrl}/api/beds/update`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regJson.data.token}`
      },
      body: JSON.stringify({ hospitalId: "district-general", beds: { General: [1, 50] } })
    });
    assert.equal(bedRes.status, 403, `Account created with ${attemptedRole} payload must receive 403 on bed updates`);

    // Verify account is blocked from clinician pass verification (403)
    const verifyRes = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regJson.data.token}`
      },
      body: JSON.stringify({ passCode: "CS-123456" })
    });
    assert.equal(verifyRes.status, 403, `Account created with ${attemptedRole} payload must receive 403 on clinician verify`);
  }
});

test("SECURITY REGRESSION - JWT: Production startup fails safely when JWT_SECRET is missing or weak", async () => {
  // 1. Unit validation checks
  assert.throws(
    () => validateJwtConfig({ NODE_ENV: "production" }),
    /required/i
  );
  assert.throws(
    () => validateJwtConfig({ NODE_ENV: "production", JWT_SECRET: "too-short-secret" }),
    /at least 32 characters/i
  );
  assert.throws(
    () => validateJwtConfig({ NODE_ENV: "production", JWT_SECRET: "caresphere-dev-secret-key-32chars-min-security-test" }),
    /fallback/i
  );
  assert.throws(
    () => validateJwtConfig({ NODE_ENV: "production", JWT_SECRET: "caresphere-super-secure-jwt-secret-replace-in-production-2026" }),
    /placeholder/i
  );
  assert.throws(
    () => validateJwtConfig({ NODE_ENV: "production", JWT_SECRET: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }),
    /diversity/i
  );

  const validConfig = validateJwtConfig({
    NODE_ENV: "production",
    JWT_SECRET: "9f3c7e1a5b8d204f6e9a1c3b5d7f8a0e2c4b6d8f0a1e3c5b7d9f2a4c6e8b0d1f"
  });
  assert.equal(validConfig.nodeEnv, "production");

  // 2. Real process startup fails safely with exit code != 0 and without leaking any secret
  const backendRoot = path.resolve(__dirname, "..");
  const child = await runNodeSubprocess(
    ["-e", "require('./src/app')"],
    {
      cwd: backendRoot,
      env: { ...process.env, NODE_ENV: "production", JWT_SECRET: "" }
    }
  );
  assert.notEqual(child.status, 0, "Backend app must fail to start in production without JWT_SECRET");
  assert.match(child.stderr, /JWT_SECRET/i);
});

test("SECURITY REGRESSION - JWT: Tokens signed with another secret are rejected with 401", async () => {
  const forgedToken = jwt.sign(
    { id: "usr-admin-1", role: "ADMINISTRATOR", mobile: "+91 80 2200 0001", cityId: "bengaluru" },
    "wrong-signing-secret-that-must-fail-verification-32chars",
    { expiresIn: "1h" }
  );

  const res = await fetch(`${baseUrl}/api/medical-records/me`, {
    headers: { Authorization: `Bearer ${forgedToken}` }
  });
  assert.equal(res.status, 401);
});

test("SECURITY REGRESSION - ACCESS PASS: Valid, invalid, expired, revoked, RBAC, and rate limiting", async () => {
  // Log in patient, doctor, and hospital staff via Email OTP
  const patLogin = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: "patient@caresphere.gov.in",
    password: "CareSphere@2026"
  });
  const patientToken = patLogin.json.data.token;

  const docLogin = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: "dr.priya@dgh.caresphere.gov.in",
    password: "CareSphere@2026"
  });
  const doctorToken = docLogin.json.data.token;

  const staffLogin = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: "staff@dgh.caresphere.gov.in",
    password: "CareSphere@2026"
  });
  const staffToken = staffLogin.json.data.token;

  // Create a temporary second DOCTOR + ADMINISTRATOR for strict RBAC and per-clinician rate limit checks
  const secondDocHash = await bcrypt.hash("CareSphere@2026", 10);
  const secondDocUser = await prisma.user.create({
    data: {
      mobile: `+91 98111 ${Math.floor(10000 + Math.random() * 89999)}`,
      email: `doc2-${Date.now()}@dgh.caresphere.gov.in`,
      passwordHash: secondDocHash,
      role: "DOCTOR",
      cityId: "bengaluru",
      profile: {
        create: { fullName: "Dr. Second Clinician", address: "DGH Clinical Wing, Bengaluru", pinCode: "560001" }
      }
    }
  });
  createdUserIds.push(secondDocUser.id);
  const doc2Login = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: secondDocUser.email,
    password: "CareSphere@2026"
  });
  const doc2Token = doc2Login.json.data.token;

  const adminUser = await prisma.user.create({
    data: {
      mobile: `+91 98222 ${Math.floor(10000 + Math.random() * 89999)}`,
      email: `admin-p15-${Date.now()}@caresphere.gov.in`,
      passwordHash: secondDocHash,
      role: "ADMINISTRATOR",
      cityId: "bengaluru",
      profile: {
        create: { fullName: "Phase 15 SysAdmin", address: "Gov Operations Hub, Bengaluru", pinCode: "560001" }
      }
    }
  });
  createdUserIds.push(adminUser.id);
  const adminLogin = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: adminUser.email,
    password: "CareSphere@2026"
  });
  const adminToken = adminLogin.json.data.token;

  // Capture stdout audit logs to confirm access-pass codes are never logged
  const capturedLogs = [];
  const origLog = console.log;
  console.log = (...args) => {
    capturedLogs.push(args.map(String).join(" "));
  };

  try {
    // A. Patient generates pass
    const genRes = await fetch(`${baseUrl}/api/medical-records/access-pass/generate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${patientToken}` }
    });
    assert.equal(genRes.status, 200);
    const passCode = (await genRes.json()).data.passCode;
    assert.match(passCode, /^CS-\d{6}$/);

    // B. Non-DOCTOR roles (PATIENT, HOSPITAL_STAFF, ADMINISTRATOR) cannot verify access pass (403)
    for (const nonDocToken of [patientToken, staffToken, adminToken]) {
      const blockedVerifyRes = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${nonDocToken}`
        },
        body: JSON.stringify({ passCode })
      });
      assert.equal(blockedVerifyRes.status, 403);
    }

    // C. Valid access-pass verification by DOCTOR succeeds (200)
    const validRes = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${doctorToken}`
      },
      body: JSON.stringify({ passCode })
    });
    assert.equal(validRes.status, 200);
    const validJson = await validRes.json();
    assert.equal(validJson.success, true);
    assert.equal(validJson.data.patient.id, "usr-patient-1");
    assert.equal(validJson.data.records.accessPass.code, undefined, "Pass code must not be echoed in verified payload");

    // D. Invalid access-pass verification returns generic 403
    const invalidRes = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${doctorToken}`
      },
      body: JSON.stringify({ passCode: "CS-000000" })
    });
    assert.equal(invalidRes.status, 403);
    const invalidMsg = (await invalidRes.json()).message;

    // E. Expired access-pass verification returns identical generic 403
    await prisma.medicalRecordAccess.updateMany({
      where: { patientId: "usr-patient-1", isActive: true },
      data: { expiresAt: new Date(Date.now() - 60000) }
    });
    const expiredRes = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${doctorToken}`
      },
      body: JSON.stringify({ passCode })
    });
    assert.equal(expiredRes.status, 403);
    const expiredMsg = (await expiredRes.json()).message;
    assert.equal(expiredMsg, invalidMsg, "Expired error must be identical to invalid error");

    // F. Revoked access-pass verification returns identical generic 403
    const genRes2 = await fetch(`${baseUrl}/api/medical-records/access-pass/generate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${patientToken}` }
    });
    const passCode2 = (await genRes2.json()).data.passCode;

    const revokeRes = await fetch(`${baseUrl}/api/medical-records/access-pass/revoke`, {
      method: "POST",
      headers: { Authorization: `Bearer ${patientToken}` }
    });
    assert.equal(revokeRes.status, 200);

    const revokedRes = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${doctorToken}`
      },
      body: JSON.stringify({ passCode: passCode2 })
    });
    assert.equal(revokedRes.status, 403);
    const revokedMsg = (await revokedRes.json()).message;
    assert.equal(revokedMsg, invalidMsg, "Revoked error must be identical to invalid error");

    // G. Rate limiting triggers 429 for second clinician after max attempts, without blocking first doctor on same IP
    const genRes3 = await fetch(`${baseUrl}/api/medical-records/access-pass/generate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${patientToken}` }
    });
    const passCode3 = (await genRes3.json()).data.passCode;

    for (let i = 0; i < 5; i++) {
      const attempt = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${doc2Token}`
        },
        body: JSON.stringify({ passCode: "CS-111111" })
      });
      assert.equal(attempt.status, 403);
    }

    const rateLimited = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${doc2Token}`
      },
      body: JSON.stringify({ passCode: passCode3 })
    });
    assert.equal(rateLimited.status, 429, "6th verification attempt by same clinician must be rate-limited (429)");
    assert.ok(rateLimited.headers.get("retry-after"));

    // Verify first clinician (usr-doctor-1) from the same localhost IP can still verify valid pass
    const otherClinicianRes = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${doctorToken}`
      },
      body: JSON.stringify({ passCode: passCode3 })
    });
    assert.equal(otherClinicianRes.status, 200, "Shared IP rate limit must not lock out a different legitimate clinician");

    // Verify neither passCode nor passCode2 nor passCode3 was ever logged to stdout
    const joinedLogs = capturedLogs.join("\n");
    assert.equal(joinedLogs.includes(passCode), false, "Access pass code must never appear in logs");
    assert.equal(joinedLogs.includes(passCode2), false, "Revoked access pass code must never appear in logs");
    assert.equal(joinedLogs.includes(passCode3), false, "Active access pass code must never appear in logs");
  } finally {
    console.log = origLog;
  }
});

test("PHASE 10 PERSISTENCE: Patient ownership isolation prevents cross-patient record access", async () => {
  const randA = crypto.randomInt(10000, 99999);
  const randB = crypto.randomInt(10000, 99999);

  const regA = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "Patient Alpha",
      mobile: `+91 96111 ${randA}`,
      password: "PasswordAlpha123!",
      address: "Alpha Block, Bengaluru",
      cityId: "bengaluru"
    })
  });
  const dataA = (await regA.json()).data;
  createdUserIds.push(dataA.user.id);

  const regB = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "Patient Beta",
      mobile: `+91 96222 ${randB}`,
      password: "PasswordBeta123!",
      address: "Beta Block, Bengaluru",
      cityId: "bengaluru"
    })
  });
  const dataB = (await regB.json()).data;
  createdUserIds.push(dataB.user.id);

  const formA = new FormData();
  formA.append("file", new Blob([buildSamplePdfBuffer(`Alpha-${randA}`)], { type: "application/pdf" }), `Private-Alpha-${randA}.pdf`);
  formA.append("title", `Private-Alpha-Report-${randA}.pdf`);
  formA.append("category", "Lab Report");

  const docRes = await fetch(`${baseUrl}/api/medical-records/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${dataA.token}` },
    body: formA
  });
  assert.equal(docRes.status, 201);

  // Patient B fetches own vault and must see zero records belonging to Patient A
  const vaultBRes = await fetch(`${baseUrl}/api/medical-records/me`, {
    headers: { Authorization: `Bearer ${dataB.token}` }
  });
  assert.equal(vaultBRes.status, 200);
  const vaultB = (await vaultBRes.json()).data;
  assert.equal(vaultB.documents.some(d => d.name.includes(String(randA))), false);

  // Patient A fetches own vault and sees their own document
  const vaultARes = await fetch(`${baseUrl}/api/medical-records/me`, {
    headers: { Authorization: `Bearer ${dataA.token}` }
  });
  assert.equal(vaultARes.status, 200);
  const vaultA = (await vaultARes.json()).data;
  assert.equal(vaultA.documents.some(d => d.name.includes(String(randA))), true);
});

test("PHASE 10 PERSISTENCE: Registrations, inventory, dispatches, and records persist across server restart", async () => {
  const rand = crypto.randomInt(10000, 99999);
  const testMobile = `+91 96333 ${rand}`;

  // 1. Register user + upload document + generate pass + request ambulance + update beds
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "Restart Persistence Patient",
      email: `restart-${rand}@caresphere.test`,
      mobile: testMobile,
      password: "RestartPass123!",
      address: "Jayanagar 4th Block, Bengaluru",
      cityId: "bengaluru"
    })
  });
  assert.equal(regRes.status, 201);
  const regData = (await regRes.json()).data;
  createdUserIds.push(regData.user.id);

  const passRes = await fetch(`${baseUrl}/api/medical-records/access-pass/generate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${regData.token}` }
  });
  assert.equal(passRes.status, 200);
  const passCode = (await passRes.json()).data.passCode;

  const formRestart = new FormData();
  const restartPdf = buildSamplePdfBuffer(`Restart-${rand}`);
  formRestart.append("file", new Blob([restartPdf], { type: "application/pdf" }), `Restart-Doc-${rand}.pdf`);
  formRestart.append("title", `Restart-Doc-${rand}.pdf`);
  formRestart.append("category", "Lab Report");

  const docRes = await fetch(`${baseUrl}/api/medical-records/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${regData.token}` },
    body: formRestart
  });
  assert.equal(docRes.status, 201);
  const uploadedDocId = (await docRes.json()).data.id;

  const dispRes = await fetch(`${baseUrl}/api/ambulance-requests`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${regData.token}`
    },
    body: JSON.stringify({
      pickup: "Jayanagar 4th Block",
      contact: testMobile,
      emergencyType: "Trauma"
    })
  });
  assert.equal(dispRes.status, 201);
  const dispId = (await dispRes.json()).data.id;
  createdDispatchIds.push(dispId);

  const staffLogin = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: "staff@dgh.caresphere.gov.in",
    password: "CareSphere@2026"
  });
  const staffToken = staffLogin.json.data.token;

  const bedPatch = await fetch(`${baseUrl}/api/beds/update`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${staffToken}`
    },
    body: JSON.stringify({ hospitalId: "district-general", beds: { General: [21, 50] } })
  });
  assert.equal(bedPatch.status, 200);

  // 2. Spawn an independent Node process (new Express server + new PrismaClient) simulating backend restart
  const backendRoot = path.resolve(__dirname, "..");
  const script = `
    const http = require("node:http");
    const assert = require("node:assert/strict");
    const app = require("./src/app");
    const { disconnectDatabase } = require("./src/config/database");
    const { installEmailOtpHarness } = require("./tests/helpers/emailOtpTestHarness");
    (async () => {
      const subHarness = installEmailOtpHarness(app);
      const s = http.createServer(app);
      await new Promise(r => s.listen(0, r));
      const url = "http://127.0.0.1:" + s.address().port;
      try {
        const loginRes = await subHarness.loginWithEmailOtp(url, {
          identifier: ${JSON.stringify(testMobile)},
          password: "RestartPass123!"
        });
        assert.equal(loginRes.status, 200);
        const token = loginRes.json.data.token;

        const vaultRes = await fetch(url + "/api/medical-records/me", {
          headers: { Authorization: "Bearer " + token }
        });
        assert.equal(vaultRes.status, 200);
        const vault = (await vaultRes.json()).data;
        assert.equal(vault.documents.some(d => d.name === ${JSON.stringify(`Restart-Doc-${rand}.pdf`)}), true);
        assert.equal(vault.accessPass.code, ${JSON.stringify(passCode)});

        const dlRes = await fetch(url + "/api/medical-records/documents/" + ${JSON.stringify(uploadedDocId)} + "/download", {
          headers: { Authorization: "Bearer " + token }
        });
        assert.equal(dlRes.status, 200);
        const dlBytes = Buffer.from(await dlRes.arrayBuffer());
        assert.equal(dlBytes.toString("utf8").includes(${JSON.stringify(`Restart-${rand}`)}), true);

        const trackRes = await fetch(url + "/api/ambulance-requests/" + ${JSON.stringify(dispId)} + "/tracking");
        assert.equal(trackRes.status, 200);
        assert.equal((await trackRes.json()).data.status, "DISPATCHED");

        const bedRes = await fetch(url + "/api/beds?city=bengaluru&type=General");
        assert.equal(bedRes.status, 200);
        const dgh = (await bedRes.json()).data.find(b => b.hospitalId === "district-general");
        assert.equal(dgh.available, 21);
      } finally {
        await new Promise(r => s.close(r));
        await disconnectDatabase();
      }
    })();
  `;

  const child = await runNodeSubprocess(["-e", script], {
    cwd: backendRoot,
    env: process.env
  });
  assert.equal(child.status, 0, `Restart persistence verification failed: ${child.stderr}`);
});

test("PHASE 10 RESILIENCE: Database connection failure returns safe 503 without fallback or credential leak", async () => {
  const originalFindMany = prisma.hospital.findMany;
  prisma.hospital.findMany = async () => {
    const err = new Error("Can't reach database server at postgresql://user:secret@localhost:5432/caresphere_dev_db");
    err.code = "P1001";
    throw err;
  };

  try {
    const res = await fetch(`${baseUrl}/api/hospitals?city=bengaluru`);
    assert.equal(res.status, 503);
    const json = await res.json();
    assert.equal(json.success, false);
    assert.match(json.message, /temporarily unavailable/i);
    assert.equal(json.message.includes("postgresql://"), false);
    assert.equal(json.message.includes("secret"), false);
  } finally {
    prisma.hospital.findMany = originalFindMany;
  }
});

test("PHASE 11 DOCUMENT STORAGE: Secure binary upload, signature validation, ownership, role download, rollback, and deletion", async () => {
  const randA = crypto.randomInt(10000, 99999);
  const randB = crypto.randomInt(10000, 99999);

  // Register Patient A & Patient B
  const patA = (await (await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "Doc Owner Alpha",
      mobile: `+91 96444 ${randA}`,
      password: "DocPassword123!",
      address: "Indiranagar, Bengaluru"
    })
  })).json()).data;
  createdUserIds.push(patA.user.id);

  const patB = (await (await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "Doc Other Beta",
      mobile: `+91 96555 ${randB}`,
      password: "DocPassword123!",
      address: "Koramangala, Bengaluru"
    })
  })).json()).data;
  createdUserIds.push(patB.user.id);

  const docToken = (await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: "dr.priya@dgh.caresphere.gov.in",
    password: "CareSphere@2026"
  })).json.data.token;

  const staffToken = (await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: "staff@dgh.caresphere.gov.in",
    password: "CareSphere@2026"
  })).json.data.token;

  // 1. Reject metadata-only JSON requests (must upload real file bytes)
  const jsonReject = await fetch(`${baseUrl}/api/medical-records/documents`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patA.token}` },
    body: JSON.stringify({ title: "Fake.pdf" })
  });
  assert.equal(jsonReject.status, 400);

  // 2. Reject unsupported MIME type (.html script)
  const htmlForm = new FormData();
  htmlForm.append("file", new Blob(["<script>alert(1)</script>"], { type: "text/html" }), "evil.html");
  htmlForm.append("title", "HTML payload");
  const htmlRes = await fetch(`${baseUrl}/api/medical-records/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${patA.token}` },
    body: htmlForm
  });
  assert.equal(htmlRes.status, 415);

  // 3. Reject mismatched magic-byte signature (ELF/text posing as application/pdf)
  const spoofForm = new FormData();
  spoofForm.append("file", new Blob(["NOT_A_REAL_PDF_FILE"], { type: "application/pdf" }), "spoof.pdf");
  spoofForm.append("title", "Spoofed PDF");
  const spoofRes = await fetch(`${baseUrl}/api/medical-records/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${patA.token}` },
    body: spoofForm
  });
  assert.equal(spoofRes.status, 400);

  // 4. Reject oversized file (> 5 MB)
  const bigForm = new FormData();
  const oversized = Buffer.alloc(5 * 1024 * 1024 + 1024, 0x20);
  Buffer.from("%PDF-1.4\n").copy(oversized, 0);
  bigForm.append("file", new Blob([oversized], { type: "application/pdf" }), "huge.pdf");
  bigForm.append("title", "Oversized PDF");
  const bigRes = await fetch(`${baseUrl}/api/medical-records/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${patA.token}` },
    body: bigForm
  });
  assert.equal(bigRes.status, 413);

  // 5. Path traversal filename is neutralized via UUID storageKey outside public web root
  const pngBytes = buildSamplePngBuffer();
  const validForm = new FormData();
  validForm.append("file", new Blob([pngBytes], { type: "image/png" }), "../../../etc/passwd.png");
  validForm.append("title", "Cardiology ECG Scan");
  validForm.append("category", "Lab Report");

  const uploadRes = await fetch(`${baseUrl}/api/medical-records/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${patA.token}` },
    body: validForm
  });
  assert.equal(uploadRes.status, 201);
  const uploaded = (await uploadRes.json()).data;

  const dbDoc = await prisma.medicalDocument.findUnique({ where: { id: uploaded.id } });
  assert.ok(dbDoc);
  assert.match(dbDoc.storagePath, /^[a-f0-9-]{36}\.png$/);
  const resolvedDiskPath = documentStorage.resolveSafePath(dbDoc.storagePath);
  assert.equal(fs.existsSync(resolvedDiskPath), true);
  assert.equal(resolvedDiskPath.includes("public"), false);

  // 6. Access control on download:
  // Patient A (owner) -> 200 & exact bytes
  const ownerDl = await fetch(`${baseUrl}/api/medical-records/documents/${uploaded.id}/download`, {
    headers: { Authorization: `Bearer ${patA.token}` }
  });
  assert.equal(ownerDl.status, 200);
  assert.equal(ownerDl.headers.get("x-content-type-options"), "nosniff");
  assert.equal(Buffer.from(await ownerDl.arrayBuffer()).equals(pngBytes), true);

  // Patient B (different patient) -> 403
  const otherPatDl = await fetch(`${baseUrl}/api/medical-records/documents/${uploaded.id}/download`, {
    headers: { Authorization: `Bearer ${patB.token}` }
  });
  assert.equal(otherPatDl.status, 403);

  // HOSPITAL_STAFF -> 403
  const staffDl = await fetch(`${baseUrl}/api/medical-records/documents/${uploaded.id}/download`, {
    headers: { Authorization: `Bearer ${staffToken}` }
  });
  assert.equal(staffDl.status, 403);

  // DOCTOR without active access pass -> 403
  const docNoPassDl = await fetch(`${baseUrl}/api/medical-records/documents/${uploaded.id}/download`, {
    headers: { Authorization: `Bearer ${docToken}` }
  });
  assert.equal(docNoPassDl.status, 403);

  // Grant access pass & verify via Doctor -> Doctor can now download (200)
  await medicalRecordRoutes.rateLimiters.verifyAccessPassRateLimiter.reset();
  const passGen = await fetch(`${baseUrl}/api/medical-records/access-pass/generate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${patA.token}` }
  });
  const passCode = (await passGen.json()).data.passCode;
  const passVerify = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${docToken}` },
    body: JSON.stringify({ passCode })
  });
  assert.equal(passVerify.status, 200);

  const docWithPassDl = await fetch(`${baseUrl}/api/medical-records/documents/${uploaded.id}/download`, {
    headers: { Authorization: `Bearer ${docToken}` }
  });
  assert.equal(docWithPassDl.status, 200);
  assert.equal(Buffer.from(await docWithPassDl.arrayBuffer()).equals(pngBytes), true);

  // 7. DB failure during upload rolls back disk storage file so no orphan file remains
  const storageRoot = documentStorage.getStorageRoot();
  const filesBeforeFail = fs.existsSync(storageRoot) ? fs.readdirSync(storageRoot).length : 0;
  const originalDocCreate = prisma.medicalDocument.create;
  prisma.medicalDocument.create = async () => {
    const err = new Error("Simulated DB insert failure");
    err.code = "P1001";
    throw err;
  };
  try {
    const failForm = new FormData();
    failForm.append("file", new Blob([buildSamplePdfBuffer("Rollback")], { type: "application/pdf" }), "rollback.pdf");
    failForm.append("title", "Rollback Test");
    const failRes = await fetch(`${baseUrl}/api/medical-records/documents`, {
      method: "POST",
      headers: { Authorization: `Bearer ${patA.token}` },
      body: failForm
    });
    assert.equal(failRes.status, 503);
    const filesAfterFail = fs.existsSync(storageRoot) ? fs.readdirSync(storageRoot).length : 0;
    assert.equal(filesAfterFail, filesBeforeFail, "Failed DB write must clean up temporary stored file");
  } finally {
    prisma.medicalDocument.create = originalDocCreate;
  }

  // 8. Missing file on disk returns safe 404 without leaking path
  await fs.promises.unlink(resolvedDiskPath);
  const missingDl = await fetch(`${baseUrl}/api/medical-records/documents/${uploaded.id}/download`, {
    headers: { Authorization: `Bearer ${patA.token}` }
  });
  assert.equal(missingDl.status, 404);
  const missingMsg = (await missingDl.json()).message;
  assert.equal(missingMsg.includes("storage"), true);
  assert.equal(missingMsg.includes(dbDoc.storagePath), false);

  // 9. Document deletion by non-owner (Patient B) rejected 403; owner deletes cleanly (200)
  const nonOwnerDel = await fetch(`${baseUrl}/api/medical-records/documents/${uploaded.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${patB.token}` }
  });
  assert.equal(nonOwnerDel.status, 403);

  const ownerDel = await fetch(`${baseUrl}/api/medical-records/documents/${uploaded.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${patA.token}` }
  });
  assert.equal(ownerDel.status, 200);
  const afterDelRow = await prisma.medicalDocument.findUnique({ where: { id: uploaded.id } });
  assert.equal(afterDelRow, null);
});

test("PHASE 13 PROFILE & SETTINGS: Authenticated profile management, validation, preferences, and password change", async () => {
  const randA = crypto.randomInt(10000, 99999);
  const randB = crypto.randomInt(10000, 99999);
  const mobileA = `+91 96333 ${randA}`;
  const emailA = `phase13.a.${randA}@caresphere.test`;
  const mobileB = `+91 96444 ${randB}`;
  const emailB = `phase13.b.${randB}@caresphere.test`;
  const initialPassword = "InitialPass123!";
  const updatedPassword = "UpdatedPass456!";

  // 1. Unauthenticated requests to profile & password endpoints return 401
  const unauthGet = await fetch(`${baseUrl}/api/users/me`);
  assert.equal(unauthGet.status, 401);

  const unauthPatch = await fetch(`${baseUrl}/api/users/me`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fullName: "Unauthorized User" })
  });
  assert.equal(unauthPatch.status, 401);

  const unauthPass = await fetch(`${baseUrl}/api/users/me/password`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ currentPassword: "x", newPassword: updatedPassword })
  });
  assert.equal(unauthPass.status, 401);

  // 2. Register two independent patient accounts
  const regA = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "Patient Thirteen Alpha",
      mobile: mobileA,
      email: emailA,
      password: initialPassword,
      address: "100 Feet Road, Indiranagar",
      pinCode: "560038",
      cityId: "bengaluru"
    })
  });
  assert.equal(regA.status, 201);
  const patA = (await regA.json()).data;
  createdUserIds.push(patA.user.id);

  const regB = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "Patient Thirteen Beta",
      mobile: mobileB,
      email: emailB,
      password: initialPassword,
      address: "MG Road, Bengaluru",
      pinCode: "560001",
      cityId: "bengaluru"
    })
  });
  assert.equal(regB.status, 201);
  const patB = (await regB.json()).data;
  createdUserIds.push(patB.user.id);

  // 3. GET /api/users/me returns real PostgreSQL fields without passwordHash
  const meRes = await fetch(`${baseUrl}/api/users/me`, {
    headers: { Authorization: `Bearer ${patA.token}` }
  });
  assert.equal(meRes.status, 200);
  const mePayload = (await meRes.json()).data;
  assert.equal(mePayload.id, patA.user.id);
  assert.equal(mePayload.email, emailA);
  // Mobile is normalized to E.164 (+91XXXXXXXXXX) on registration.
  assert.equal(mePayload.mobile, `+9196333${randA}`);
  assert.equal(mePayload.role, "PATIENT");
  assert.ok(mePayload.createdAt);
  assert.equal(mePayload.passwordHash, undefined);
  assert.equal(mePayload.profile.fullName, "Patient Thirteen Alpha");
  assert.equal(mePayload.profile.preferredLanguage, "en");

  // 4. PATCH /api/users/me updates supported fields and rejects cross-user / role tamper
  const newEmailA = `phase13.a.updated.${randA}@caresphere.test`;
  const updateRes = await fetch(`${baseUrl}/api/users/me`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${patA.token}`
    },
    body: JSON.stringify({
      fullName: "Patient Thirteen Alpha Updated",
      email: newEmailA,
      dateOfBirth: "1994-06-15",
      gender: "Female",
      address: "221B Koramangala 4th Block",
      pinCode: "560034",
      preferredLanguage: "kn",
      role: "ADMINISTRATOR",
      id: patB.user.id,
      userId: patB.user.id,
      isVerified: false
    })
  });
  assert.equal(updateRes.status, 200);
  const updatedA = (await updateRes.json()).data;
  assert.equal(updatedA.id, patA.user.id);
  assert.equal(updatedA.role, "PATIENT", "Role escalation via profile update must be blocked");
  assert.equal(updatedA.isVerified, true);
  assert.equal(updatedA.passwordHash, undefined);
  assert.equal(updatedA.email, newEmailA);
  assert.equal(updatedA.profile.fullName, "Patient Thirteen Alpha Updated");
  assert.equal(updatedA.profile.dateOfBirth, "1994-06-15");
  assert.equal(updatedA.profile.gender, "Female");
  assert.equal(updatedA.profile.address, "221B Koramangala 4th Block");
  assert.equal(updatedA.profile.pinCode, "560034");
  assert.equal(updatedA.profile.preferredLanguage, "kn");

  // Confirm Patient B profile was NOT modified by patA's tamper payload
  const patBMe = await fetch(`${baseUrl}/api/users/me`, {
    headers: { Authorization: `Bearer ${patB.token}` }
  });
  const patBData = (await patBMe.json()).data;
  assert.equal(patBData.profile.fullName, "Patient Thirteen Beta");
  assert.equal(patBData.email, emailB);

  // 5. Validation failures return 400 and duplicate email returns 409
  const badEmailRes = await fetch(`${baseUrl}/api/users/me`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patA.token}` },
    body: JSON.stringify({ email: "invalid-email" })
  });
  assert.equal(badEmailRes.status, 400);

  const badDobRes = await fetch(`${baseUrl}/api/users/me`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patA.token}` },
    body: JSON.stringify({ dateOfBirth: "2999-01-01" })
  });
  assert.equal(badDobRes.status, 400);

  const badPinRes = await fetch(`${baseUrl}/api/users/me`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patA.token}` },
    body: JSON.stringify({ pinCode: "123" })
  });
  assert.equal(badPinRes.status, 400);

  const badLangRes = await fetch(`${baseUrl}/api/users/me`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patA.token}` },
    body: JSON.stringify({ preferredLanguage: "fr" })
  });
  assert.equal(badLangRes.status, 400);

  const dupEmailRes = await fetch(`${baseUrl}/api/users/me`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patA.token}` },
    body: JSON.stringify({ email: emailB })
  });
  assert.equal(dupEmailRes.status, 409);

  // 6. Password change validation and login persistence
  const wrongCurPassRes = await fetch(`${baseUrl}/api/users/me/password`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patA.token}` },
    body: JSON.stringify({ currentPassword: "WrongPassword99!", newPassword: updatedPassword })
  });
  assert.equal(wrongCurPassRes.status, 400);

  const weakNewPassRes = await fetch(`${baseUrl}/api/users/me/password`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patA.token}` },
    body: JSON.stringify({ currentPassword: initialPassword, newPassword: "abc" })
  });
  assert.equal(weakNewPassRes.status, 400);

  const changePassRes = await fetch(`${baseUrl}/api/users/me/password`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patA.token}` },
    body: JSON.stringify({ currentPassword: initialPassword, newPassword: updatedPassword })
  });
  assert.equal(changePassRes.status, 200);
  const changePassJson = await changePassRes.json();
  assert.equal(changePassJson.data.passwordUpdated, true);
  assert.equal(changePassJson.data.passwordHash, undefined);

  // Old password rejected, new password succeeds and retains persisted language & profile
  const oldLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: newEmailA, password: initialPassword })
  });
  assert.equal(oldLoginRes.status, 401);

  const newLoginRes = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: newEmailA,
    password: updatedPassword
  });
  assert.equal(newLoginRes.status, 200);
  const newLoginUser = newLoginRes.json.data.user;
  assert.equal(newLoginUser.profile.fullName, "Patient Thirteen Alpha Updated");
  assert.equal(newLoginUser.profile.preferredLanguage, "kn");
});

test("APPLICATION SETTINGS: Persists theme, accessibility, and notification preferences with stale-timestamp guard", async () => {
  const rand = crypto.randomInt(10000, 99999);
  const mobile = `+91 96555 ${rand}`;
  const password = "AppSettings123!";

  const reg = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "Settings Test Patient",
      mobile,
      email: `settings.${rand}@caresphere.test`,
      password,
      address: "Jayanagar, Bengaluru",
      pinCode: "560011",
      cityId: "bengaluru"
    })
  });
  assert.equal(reg.status, 201);
  const { token, user } = (await reg.json()).data;
  createdUserIds.push(user.id);

  // Reject invalid preference enums or types with 400
  const invalidThemeRes = await fetch(`${baseUrl}/api/users/me`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ appPreferences: { theme: "neon-pink" } })
  });
  assert.equal(invalidThemeRes.status, 400);

  const invalidBoolRes = await fetch(`${baseUrl}/api/users/me`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ appPreferences: { highContrast: "yes" } })
  });
  assert.equal(invalidBoolRes.status, 400);

  // Persist valid full appPreferences payload
  const newerTs = Date.now() + 10000;
  const saveRes = await fetch(`${baseUrl}/api/users/me`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      preferredLanguage: "hi",
      appPreferences: {
        theme: "dark",
        fontSize: "large",
        highContrast: true,
        reducedMotion: true,
        layoutDensity: "compact",
        notificationPreferences: {
          appointmentReminders: false,
          medicalRecordUpdates: true,
          accountSecurityAlerts: true
        },
        updatedAt: newerTs
      }
    })
  });
  assert.equal(saveRes.status, 200);
  const savedProfile = (await saveRes.json()).data.profile;
  assert.equal(savedProfile.preferredLanguage, "hi");
  assert.equal(savedProfile.appPreferences.theme, "dark");
  assert.equal(savedProfile.appPreferences.fontSize, "large");
  assert.equal(savedProfile.appPreferences.highContrast, true);
  assert.equal(savedProfile.appPreferences.reducedMotion, true);
  assert.equal(savedProfile.appPreferences.layoutDensity, "compact");
  assert.equal(savedProfile.appPreferences.notificationPreferences.appointmentReminders, false);

  // Stale timestamp payload must NOT overwrite newer saved preferences
  const staleRes = await fetch(`${baseUrl}/api/users/me`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      appPreferences: {
        theme: "light",
        fontSize: "small",
        updatedAt: newerTs - 5000
      }
    })
  });
  assert.equal(staleRes.status, 200);
  const afterStale = (await staleRes.json()).data.profile;
  assert.equal(afterStale.appPreferences.theme, "dark", "Stale update must not overwrite newer saved theme");
  assert.equal(afterStale.appPreferences.fontSize, "large");

  // Preferences persist cleanly across fresh login
  const loginRes = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: mobile,
    password
  });
  assert.equal(loginRes.status, 200);
  const loginUser = loginRes.json.data.user;
  assert.equal(loginUser.profile.preferredLanguage, "hi");
  assert.equal(loginUser.profile.appPreferences.theme, "dark");
  assert.equal(loginUser.profile.appPreferences.layoutDensity, "compact");
});

test("PHASE 15 P0 - CORS & SECURITY HEADERS: Untrusted origin rejected (403) and strict headers present", async () => {
  const untrustedRes = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: "https://untrusted-attacker.example" }
  });
  assert.equal(untrustedRes.status, 403);
  assert.equal(untrustedRes.headers.get("access-control-allow-origin"), null);

  const trustedOrigin = (process.env.CLIENT_URL || "http://127.0.0.1:5500").split(",")[0].trim();
  const trustedRes = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: trustedOrigin }
  });
  assert.equal(trustedRes.status, 200);
  assert.equal(trustedRes.headers.get("access-control-allow-origin"), trustedOrigin);
  assert.ok(trustedRes.headers.get("content-security-policy"), "CSP header must be enabled");
  assert.equal(trustedRes.headers.get("x-frame-options"), "DENY");
});

test("PHASE 15 P0 - AUTH RATE LIMITING: Login, Register, and Password Change enforce 429 without account enumeration", async () => {
  // 1. Login rate limit (10 attempts per identifier/IP) + generic message check
  const missingUserAttempt = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: "no-such-user-p15@example.com", password: "WrongPassword1!" })
  });
  assert.equal(missingUserAttempt.status, 401);
  const missingMsg = (await missingUserAttempt.json()).error;

  let existingMsg = "";
  for (let i = 0; i < 10; i++) {
    const attempt = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: "patient@caresphere.gov.in", password: "WrongPassword1!" })
    });
    assert.equal(attempt.status, 401);
    existingMsg = (await attempt.json()).error;
  }
  assert.equal(existingMsg, missingMsg, "Login failure must return identical generic message");

  const blockedLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: "patient@caresphere.gov.in", password: "WrongPassword1!" })
  });
  assert.equal(blockedLogin.status, 429);
  assert.ok(blockedLogin.headers.get("retry-after"));

  // 2. Register rate limit (10 per hour per IP)
  await authRoutes.rateLimiters.registerRateLimiter.reset();
  for (let i = 0; i < 10; i++) {
    const regAttempt = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fullName: "Bad", mobile: "123", password: "123" })
    });
    assert.equal(regAttempt.status, 400);
  }
  const blockedRegister = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fullName: "Bad", mobile: "123", password: "123" })
  });
  assert.equal(blockedRegister.status, 429);
  assert.ok(blockedRegister.headers.get("retry-after"));
  await authRoutes.rateLimiters.registerRateLimiter.reset();

  // 3. Password change rate limit (5 per 15m per authenticated user)
  const suffix = `${Date.now()}${Math.floor(Math.random() * 90 + 10)}`;
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "Rate Limit Tester",
      mobile: `+91 97111 ${suffix.slice(-5)}`,
      password: "ValidPass@2026",
      address: "12 MG Road, Bengaluru",
      cityId: "bengaluru"
    })
  });
  const regJson = await regRes.json();
  createdUserIds.push(regJson.data.user.id);
  const tok = regJson.data.token;

  for (let i = 0; i < 5; i++) {
    const pwdAttempt = await fetch(`${baseUrl}/api/users/me/password`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` },
      body: JSON.stringify({ currentPassword: "WrongCurrent1!", newPassword: "NewValid@2026" })
    });
    assert.equal(pwdAttempt.status, 400);
  }
  const blockedPwd = await fetch(`${baseUrl}/api/users/me/password`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` },
    body: JSON.stringify({ currentPassword: "ValidPass@2026", newPassword: "NewValid@2026" })
  });
  assert.equal(blockedPwd.status, 429);
  assert.ok(blockedPwd.headers.get("retry-after"));
});

test("PHASE 15 P0 - AMBULANCE TRACKING PRIVACY: Public endpoints strip PII while token/owner/ambulance staff receive authorized details", async () => {
  const hash = await bcrypt.hash("CareSphere@2026", 10);
  const ts = Date.now();
  const [owner, otherPatient, ambStaff] = await Promise.all([
    prisma.user.create({
      data: {
        mobile: `+91 96111 ${String(ts).slice(-5)}`,
        email: `amb-owner-${ts}@example.com`,
        passwordHash: hash,
        role: "PATIENT",
        cityId: "bengaluru",
        profile: { create: { fullName: "Dispatch Owner", address: "42 Indiranagar, Bengaluru", pinCode: "560038" } }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+91 96222 ${String(ts).slice(-5)}`,
        email: `amb-other-${ts}@example.com`,
        passwordHash: hash,
        role: "PATIENT",
        cityId: "bengaluru",
        profile: { create: { fullName: "Other Citizen", address: "18 Koramangala, Bengaluru", pinCode: "560034" } }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+91 96333 ${String(ts).slice(-5)}`,
        email: `amb-staff-${ts}@caresphere.gov.in`,
        passwordHash: hash,
        role: "AMBULANCE_STAFF",
        cityId: "bengaluru",
        profile: { create: { fullName: "EMRI Dispatcher", address: "EMRI Command Center, Bengaluru", pinCode: "560001" } }
      }
    })
  ]);
  createdUserIds.push(owner.id, otherPatient.id, ambStaff.id);

  const login = async (email) => (await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: email,
    password: "CareSphere@2026"
  })).json.data.token;

  const [ownerToken, otherToken, staffToken] = await Promise.all([
    login(owner.email),
    login(otherPatient.email),
    login(ambStaff.email)
  ]);

  const dispatchRes = await fetch(`${baseUrl}/api/ambulance-requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({
      cityId: "bengaluru",
      ambulanceId: "AMB-01",
      pickup: "Secret Home Address 42, Indiranagar",
      emergencyType: "Cardiac / chest pain",
      destination: "District General Hospital",
      patientName: "Confidential Patient Name",
      contact: "+91 99999 88888",
      notes: "Severe allergic history"
    })
  });
  assert.equal(dispatchRes.status, 201);
  const created = (await dispatchRes.json()).data;
  createdDispatchIds.push(created.id);
  assert.ok(created.trackingToken, "Dispatch must issue scoped tracking token");

  // 1. Public unauthenticated tracking exposes ONLY non-PII operational status
  const publicRes = await fetch(`${baseUrl}/api/ambulance-requests/${created.id}/tracking`);
  assert.equal(publicRes.status, 200);
  const pubData = (await publicRes.json()).data;
  assert.equal(pubData.accessScope, "PUBLIC_MINIMUM");
  assert.equal(pubData.patientName, undefined);
  assert.equal(pubData.contactPhone, undefined);
  assert.equal(pubData.pickupAddress, undefined);
  assert.equal(pubData.notes, undefined);
  assert.ok(pubData.ambulance.id);
  assert.equal(pubData.ambulance.id, created.ambulance.id);

  // 2. Unrelated authenticated patient without tracking token ALSO only receives PUBLIC_MINIMUM
  const otherRes = await fetch(`${baseUrl}/api/ambulance-requests/${created.id}/tracking`, {
    headers: { Authorization: `Bearer ${otherToken}` }
  });
  assert.equal(otherRes.status, 200);
  assert.equal((await otherRes.json()).data.accessScope, "PUBLIC_MINIMUM");

  // 3. Invalid tracking token returns 403
  const badTokRes = await fetch(`${baseUrl}/api/ambulance-requests/${created.id}/tracking`, {
    headers: { "X-Tracking-Token": "invalid-token-value" }
  });
  assert.equal(badTokRes.status, 403);

  // 4. Valid tracking token returns AUTHORIZED full details
  const tokRes = await fetch(`${baseUrl}/api/ambulance-requests/${created.id}/tracking`, {
    headers: { "X-Tracking-Token": created.trackingToken }
  });
  assert.equal(tokRes.status, 200);
  const tokData = (await tokRes.json()).data;
  assert.equal(tokData.accessScope, "AUTHORIZED");
  assert.equal(tokData.patientName, "Confidential Patient Name");

  // 5. Dispatch owner and AMBULANCE_STAFF receive AUTHORIZED via Bearer JWT
  for (const authTok of [ownerToken, staffToken]) {
    const authRes = await fetch(`${baseUrl}/api/ambulance-requests/${created.id}/tracking`, {
      headers: { Authorization: `Bearer ${authTok}` }
    });
    assert.equal(authRes.status, 200);
    assert.equal((await authRes.json()).data.accessScope, "AUTHORIZED");
  }

  // 6. Expired tracking token returns 403
  await prisma.ambulanceRequest.update({
    where: { id: created.id },
    data: { trackingTokenExpiresAt: new Date(Date.now() - 60000) }
  });
  const expTokRes = await fetch(`${baseUrl}/api/ambulance-requests/${created.id}/tracking`, {
    headers: { "X-Tracking-Token": created.trackingToken }
  });
  assert.equal(expTokRes.status, 403);
});

test("PHASE 15 P0 - JWT REVOCATION & EXPIRY: 1h default lifetime, immediate invalidation on logout and password change", async () => {
  const ts = Date.now();
  const mobile = `+91 95111 ${String(ts).slice(-5)}`;
  const regRes = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: "JWT Revocation User",
      email: `jwt-rev-${ts}@caresphere.test`,
      mobile,
      password: "InitialPass@2026",
      address: "100 Feet Road, Bengaluru",
      cityId: "bengaluru"
    })
  });
  const regData = (await regRes.json()).data;
  createdUserIds.push(regData.user.id);
  const token1 = regData.token;

  assert.equal(getJwtExpiresIn({}), "1h");
  const decoded = jwt.decode(token1);
  assert.equal(decoded.exp - decoded.iat, 3600, "Default JWT lifetime must be 1h (3600s)");
  assert.equal(typeof decoded.tv, "number");

  // Logout immediately revokes token1
  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token1}` }
  });
  assert.equal(logoutRes.status, 200);

  const afterLogoutMe = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${token1}` }
  });
  assert.equal(afterLogoutMe.status, 401);

  // Re-login and change password -> old token2 immediately revoked
  const login2 = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: mobile,
    password: "InitialPass@2026"
  });
  const token2 = login2.json.data.token;

  const pwdRes = await fetch(`${baseUrl}/api/users/me/password`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token2}` },
    body: JSON.stringify({ currentPassword: "InitialPass@2026", newPassword: "RotatedPass@2026" })
  });
  assert.equal(pwdRes.status, 200);
  assert.equal((await pwdRes.json()).data.sessionsRevoked, true);

  const afterPwdMe = await fetch(`${baseUrl}/api/users/me`, {
    headers: { Authorization: `Bearer ${token2}` }
  });
  assert.equal(afterPwdMe.status, 401);

  const login3 = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: mobile,
    password: "RotatedPass@2026"
  });
  assert.equal(login3.status, 200);
});

test("PHASE 15 P1 - STRICT RBAC, CONSENT GRANTS, ACCESS HISTORY, BREAK-GLASS, POLICE DISABLED, PRIVACY POLICY & ENCRYPTION AT REST", async () => {
  const hash = await bcrypt.hash("CareSphere@2026", 10);
  const ts = Date.now();
  const [patient, doctor, admin, staff, ambStaff, govt] = await Promise.all([
    prisma.user.create({
      data: {
        mobile: `+91 94111 ${String(ts).slice(-5)}`,
        email: `p15-pat-${ts}@example.com`,
        passwordHash: hash,
        role: "PATIENT",
        cityId: "bengaluru",
        profile: { create: { fullName: "Phase 15 Patient", address: "55 Jayanagar, Bengaluru", pinCode: "560011" } },
        medicalProfile: {
          create: {
            bloodGroup: "O+",
            allergies: "Sulfa drugs",
            chronicConditions: "Asthma"
          }
        }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+91 94222 ${String(ts).slice(-5)}`,
        email: `p15-doc-${ts}@dgh.caresphere.gov.in`,
        passwordHash: hash,
        role: "DOCTOR",
        cityId: "bengaluru",
        profile: { create: { fullName: "Dr. P15 Clinician", address: "DGH Cardiology, Bengaluru", pinCode: "560001" } }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+91 94333 ${String(ts).slice(-5)}`,
        email: `p15-adm-${ts}@caresphere.gov.in`,
        passwordHash: hash,
        role: "ADMINISTRATOR",
        cityId: "bengaluru",
        profile: { create: { fullName: "P15 Admin", address: "Admin Block, Bengaluru", pinCode: "560001" } }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+91 94444 ${String(ts).slice(-5)}`,
        email: `p15-stf-${ts}@dgh.caresphere.gov.in`,
        passwordHash: hash,
        role: "HOSPITAL_STAFF",
        cityId: "bengaluru",
        profile: { create: { fullName: "P15 Staff", address: "DGH Desk, Bengaluru", pinCode: "560001" } }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+91 94555 ${String(ts).slice(-5)}`,
        email: `p15-amb-${ts}@caresphere.gov.in`,
        passwordHash: hash,
        role: "AMBULANCE_STAFF",
        cityId: "bengaluru",
        profile: { create: { fullName: "P15 Ambulance", address: "EMRI Bay 2, Bengaluru", pinCode: "560001" } }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+91 94666 ${String(ts).slice(-5)}`,
        email: `p15-gov-${ts}@caresphere.gov.in`,
        passwordHash: hash,
        role: "GOVERNMENT",
        cityId: "bengaluru",
        profile: { create: { fullName: "P15 Official", address: "Vikasa Soudha, Bengaluru", pinCode: "560001" } }
      }
    })
  ]);
  createdUserIds.push(patient.id, doctor.id, admin.id, staff.id, ambStaff.id, govt.id);

  const login = async (email) => (await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: email,
    password: "CareSphere@2026"
  })).json.data.token;

  const [patTok, docTok, admTok, stfTok, ambTok, govTok] = await Promise.all([
    login(patient.email),
    login(doctor.email),
    login(admin.email),
    login(staff.email),
    login(ambStaff.email),
    login(govt.email)
  ]);

  // 1. Upload document -> verify AES-256-GCM encryption on disk + plaintext roundtrip download
  const pdfBytes = buildSamplePdfBuffer("Phase15-Confidential-Report");
  const formData = new FormData();
  formData.append("title", "Encrypted Cardio Report");
  formData.append("category", "Lab Report");
  formData.append("file", new Blob([pdfBytes], { type: "application/pdf" }), "cardio.pdf");

  const upRes = await fetch(`${baseUrl}/api/medical-records/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${patTok}` },
    body: formData
  });
  assert.equal(upRes.status, 201);
  const upDoc = (await upRes.json()).data;

  const dbDoc = await prisma.medicalDocument.findUnique({ where: { id: upDoc.id } });
  assert.equal(dbDoc.encryptionAlgorithm, "aes-256-gcm");
  assert.ok(dbDoc.encryptionKeyId && dbDoc.encryptionIv && dbDoc.encryptionAuthTag && dbDoc.wrappedDek);

  const diskPath = documentStorage.resolveSafePath(dbDoc.storagePath);
  const cipherBytes = fs.readFileSync(diskPath);
  assert.equal(cipherBytes.equals(pdfBytes), false, "Disk bytes must be encrypted ciphertext");
  assert.notEqual(cipherBytes.toString("utf8", 0, 5), "%PDF-", "Encrypted file must not expose PDF magic header");

  const dlRes = await fetch(`${baseUrl}/api/medical-records/documents/${upDoc.id}/download`, {
    headers: { Authorization: `Bearer ${patTok}` }
  });
  assert.equal(dlRes.status, 200);
  const dlBuf = Buffer.from(await dlRes.arrayBuffer());
  assert.equal(dlBuf.equals(pdfBytes), true, "Authenticated download must decrypt back to original bytes");

  // Tampered disk ciphertext must fail authentication cleanly
  const backupCipher = Buffer.from(cipherBytes);
  cipherBytes[0] = cipherBytes[0] ^ 0xff;
  fs.writeFileSync(diskPath, cipherBytes);
  const tamperedRes = await fetch(`${baseUrl}/api/medical-records/documents/${upDoc.id}/download`, {
    headers: { Authorization: `Bearer ${patTok}` }
  });
  assert.equal(tamperedRes.status >= 400, true, "Tampered ciphertext must fail GCM authentication");
  fs.writeFileSync(diskPath, backupCipher);

  // Backward-compatible legacy unencrypted document fallback
  const legacyFilename = `${crypto.randomUUID()}.pdf`;
  const legacyDiskPath = documentStorage.resolveSafePath(legacyFilename);
  fs.writeFileSync(legacyDiskPath, pdfBytes);
  const legacyDoc = await prisma.medicalDocument.create({
    data: {
      patientId: patient.id,
      title: "Legacy Pre-Phase15 PDF",
      category: "Lab Report",
      mimeType: "application/pdf",
      fileSize: "1 KB",
      storagePath: legacyFilename,
      accessLevel: "PROTECTED"
    }
  });
  const legacyDl = await fetch(`${baseUrl}/api/medical-records/documents/${legacyDoc.id}/download`, {
    headers: { Authorization: `Bearer ${patTok}` }
  });
  assert.equal(legacyDl.status, 200);
  assert.equal(Buffer.from(await legacyDl.arrayBuffer()).equals(pdfBytes), true);

  // 2. ADMINISTRATOR and HOSPITAL_STAFF must NEVER view/download/delete patient PHI
  for (const deniedTok of [admTok, stfTok]) {
    assert.equal((await fetch(`${baseUrl}/api/medical-records/me`, { headers: { Authorization: `Bearer ${deniedTok}` } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/medical-records/documents`, { headers: { Authorization: `Bearer ${deniedTok}` } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/medical-records/documents/${upDoc.id}/download`, { headers: { Authorization: `Bearer ${deniedTok}` } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/medical-records/documents/${upDoc.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${deniedTok}` } })).status, 403);
  }

  // 3. Police / Law-enforcement access disabled by default (403)
  for (const roleTok of [admTok, govTok]) {
    const polGet = await fetch(`${baseUrl}/api/privacy/police-access`, {
      headers: { Authorization: `Bearer ${roleTok}` }
    });
    assert.equal(polGet.status, 403);
    const polJson = await polGet.json();
    assert.equal(polJson.errors?.code, "POLICE_ACCESS_DISABLED");
  }

  // 4. Consent Grants, Doctor Scoped Download & Grant Revocation, Access History
  const passCode = (await (await fetch(`${baseUrl}/api/medical-records/access-pass/generate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${patTok}` }
  })).json()).data.passCode;

  assert.equal((await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${docTok}` },
    body: JSON.stringify({ passCode })
  })).status, 200);

  // Doctor with active grant can download document; after patient revokes grant, doctor is denied (403)
  assert.equal((await fetch(`${baseUrl}/api/medical-records/documents/${upDoc.id}/download`, {
    headers: { Authorization: `Bearer ${docTok}` }
  })).status, 200);

  const grantsRes = await fetch(`${baseUrl}/api/medical-records/access-grants`, {
    headers: { Authorization: `Bearer ${patTok}` }
  });
  assert.equal(grantsRes.status, 200);
  const grantsData = (await grantsRes.json()).data;
  const grantsList = grantsData.clinicianPasses || [];
  assert.ok(grantsList.length >= 1);
  const activeGrant = grantsList.find(g => g.active && !g.revokedAt);
  assert.ok(activeGrant);

  const revGrantRes = await fetch(`${baseUrl}/api/medical-records/access-grants/${activeGrant.id}/revoke`, {
    method: "POST",
    headers: { Authorization: `Bearer ${patTok}` }
  });
  assert.equal(revGrantRes.status, 200);

  assert.equal((await fetch(`${baseUrl}/api/medical-records/documents/${upDoc.id}/download`, {
    headers: { Authorization: `Bearer ${docTok}` }
  })).status, 403);

  const histRes = await fetch(`${baseUrl}/api/medical-records/access-history`, {
    headers: { Authorization: `Bearer ${patTok}` }
  });
  assert.equal(histRes.status, 200);
  const histJson = await histRes.json();
  assert.ok(Array.isArray(histJson.data) && histJson.data.length >= 1);
  assert.equal(JSON.stringify(histJson).includes(passCode), false);

  // 5. Break-Glass Emergency Access + Admin Metadata-Only Compliance Review
  assert.equal((await fetch(`${baseUrl}/api/medical-records/emergency-access`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${stfTok}` },
    body: JSON.stringify({ patientId: patient.id, reason: "Unconscious patient", caseReference: "INC-900" })
  })).status, 403);

  const bgRes = await fetch(`${baseUrl}/api/medical-records/emergency-access`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ambTok}` },
    body: JSON.stringify({
      patientId: patient.id,
      reason: "Unresponsive cardiac trauma patient arriving via 108",
      caseReference: "EMRI-2026-991"
    })
  });
  assert.equal(bgRes.status, 201);
  const bgJson = (await bgRes.json()).data;
  assert.equal(bgJson.grant.scope, "EMERGENCY_MINIMUM");
  assert.equal(bgJson.emergencySummary.allergies, "Sulfa drugs");

  // Admin review returns metadata ONLY without clinical allergies/chronic conditions/documents
  const admRevRes = await fetch(`${baseUrl}/api/medical-records/emergency-access/review`, {
    headers: { Authorization: `Bearer ${admTok}` }
  });
  assert.equal(admRevRes.status, 200);
  const admRevText = JSON.stringify(await admRevRes.json());
  assert.equal(admRevText.includes("Sulfa drugs"), false, "Admin compliance review must never leak PHI");

  const markRev = await fetch(`${baseUrl}/api/medical-records/emergency-access/${bgJson.grant.id}/review`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${admTok}` },
    body: JSON.stringify({ reviewStatus: "ACKNOWLEDGED" })
  });
  assert.equal(markRev.status, 200);

  // 6. Privacy Policy & Patient Acknowledgement
  const polRes = await fetch(`${baseUrl}/api/privacy/policy`);
  assert.equal(polRes.status, 200);
  const polJson = (await polRes.json()).data;
  assert.equal(polJson.version, "2026-12-05-v1");

  const ackRes = await fetch(`${baseUrl}/api/users/me/privacy-ack`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patTok}` },
    body: JSON.stringify({ version: polJson.version })
  });
  assert.equal(ackRes.status, 200);
  assert.equal((await ackRes.json()).data.privacyPolicyVersion, polJson.version);

  // 7. Production startup refuses to start when DOCUMENT_ENCRYPTION_KEY is missing
  const prodNoKey = await runNodeSubprocess(["-e", "require('./src/app')"], {
    cwd: path.resolve(__dirname, ".."),
    env: {
      ...process.env,
      NODE_ENV: "production",
      JWT_SECRET: "caresphere-production-jwt-secret-long-enough-for-test-1234",
      DOCUMENT_ENCRYPTION_KEY: ""
    }
  });
  assert.notEqual(prodNoKey.status, 0, "Production startup without DOCUMENT_ENCRYPTION_KEY must fail-fast");
});

test("CHATBOT ASSISTANT: POST /api/chat validates input and returns grounded PostgreSQL registry summaries", async () => {
  const emptyRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({})
  });
  assert.equal(emptyRes.status, 400);

  for (const [quickAction, expectedRoute] of [
    ["hospitals", "hospitals"],
    ["beds", "beds"],
    ["doctors", "doctors"],
    ["medicines", "medicines"],
    ["blood", "blood"],
    ["ambulances", "ambulances"]
  ]) {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quickAction, cityId: "bengaluru" })
    });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.success, true);
    assert.equal(json.data.grounded, true);
    assert.equal(json.data.source, "postgresql_registry");
    assert.equal(json.data.suggestedRoute, expectedRoute);
    assert.ok(Array.isArray(json.data.items));
    assert.ok(json.data.reply.length > 20);
  }

  const naturalRes = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Need O+ blood units", cityId: "bengaluru" })
  });
  assert.equal(naturalRes.status, 200);
  const naturalJson = await naturalRes.json();
  assert.equal(naturalJson.data.intent, "blood");
  assert.equal(naturalJson.data.suggestedRoute, "blood");
});

test("FINAL INTEGRATION: health transparency, x-powered-by disabled, patient appointments, and exact blood inventory updates", async () => {
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get("x-powered-by"), null, "X-Powered-By header must be disabled");
  const healthJson = await healthRes.json();
  assert.equal(healthJson.integrations?.postgresqlPersistence, true);
  assert.equal(healthJson.integrations?.realTimeHospitalTelemetry, false);
  assert.equal(healthJson.integrations?.liveEmergency108Dispatch, false);
  assert.equal(healthJson.integrations?.realAadhaarAbdmVerification, false);
  assert.equal(healthJson.integrations?.externalSmsPushGateway, false);

  const ts = Date.now();
  const hash = await bcrypt.hash("CareSphere@2026", 10);
  const [patient, staff] = await Promise.all([
    prisma.user.create({
      data: {
        mobile: `+91 95111 ${String(ts).slice(-5)}`,
        email: `final-pat-${ts}@caresphere.gov.in`,
        passwordHash: hash,
        role: "PATIENT",
        cityId: "bengaluru",
        profile: { create: { fullName: "Final Patient", address: "Bengaluru", pinCode: "560001" } }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+91 95222 ${String(ts).slice(-5)}`,
        email: `final-stf-${ts}@caresphere.gov.in`,
        passwordHash: hash,
        role: "HOSPITAL_STAFF",
        cityId: "bengaluru",
        profile: { create: { fullName: "Final Staff", address: "Bengaluru", pinCode: "560001" } }
      }
    })
  ]);
  createdUserIds.push(patient.id, staff.id);

  const login = async (email) => (await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: email,
    password: "CareSphere@2026"
  })).json.data.token;

  const [patTok, stfTok] = await Promise.all([login(patient.email), login(staff.email)]);

  // Appointments require authenticated PATIENT
  const doctorsJson = (await (await fetch(`${baseUrl}/api/doctors?city=bengaluru`)).json()).data;
  assert.ok(doctorsJson.length > 0);
  const targetDoc = doctorsJson[0];
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().split("T")[0];

  assert.equal((await fetch(`${baseUrl}/api/appointments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ doctorId: targetDoc.id, appointmentDate: tomorrow, timeSlot: "10:00 AM - 10:30 AM" })
  })).status, 401);

  assert.equal((await fetch(`${baseUrl}/api/appointments`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${stfTok}` },
    body: JSON.stringify({ doctorId: targetDoc.id, appointmentDate: tomorrow, timeSlot: "10:00 AM - 10:30 AM" })
  })).status, 403);

  assert.equal((await fetch(`${baseUrl}/api/appointments`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patTok}` },
    body: JSON.stringify({ doctorId: targetDoc.id, appointmentDate: "2020-01-01", timeSlot: "10:00 AM - 10:30 AM" })
  })).status, 400);

  const bookRes = await fetch(`${baseUrl}/api/appointments`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patTok}` },
    body: JSON.stringify({ doctorId: targetDoc.id, appointmentDate: tomorrow, timeSlot: "10:00 AM - 10:30 AM", reason: "Final check" })
  });
  assert.equal(bookRes.status, 201);
  const booked = (await bookRes.json()).data;

  try {
    const dupRes = await fetch(`${baseUrl}/api/appointments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${patTok}` },
      body: JSON.stringify({ doctorId: targetDoc.id, appointmentDate: tomorrow, timeSlot: "10:00 AM - 10:30 AM" })
    });
    assert.equal(dupRes.status, 409);

    const myRes = await fetch(`${baseUrl}/api/appointments/my`, {
      headers: { Authorization: `Bearer ${patTok}` }
    });
    assert.equal(myRes.status, 200);
    const myList = (await myRes.json()).data;
    assert.equal(myList.some(a => a.id === booked.id), true);
  } finally {
    await prisma.appointmentRequest.deleteMany({ where: { id: booked.id } });
  }

  // Exact blood inventory ID update + PATIENT forbidden + upper bound cap
  const bloodRows = (await (await fetch(`${baseUrl}/api/blood-inventory?city=bengaluru`)).json()).data;
  assert.ok(bloodRows.length > 0);
  const sampleBlood = bloodRows[0];
  const originalUnits = sampleBlood.units;

  assert.equal((await fetch(`${baseUrl}/api/blood-inventory/update`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${patTok}` },
    body: JSON.stringify({ id: sampleBlood.id, units: originalUnits + 1 })
  })).status, 403);

  assert.equal((await fetch(`${baseUrl}/api/blood-inventory/update`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${stfTok}` },
    body: JSON.stringify({ id: sampleBlood.id, units: 999 })
  })).status, 400);

  const upBlood = await fetch(`${baseUrl}/api/blood-inventory/update`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${stfTok}` },
    body: JSON.stringify({ id: sampleBlood.id, units: originalUnits + 2 })
  });
  assert.equal(upBlood.status, 200);
  assert.equal((await upBlood.json()).data.id, sampleBlood.id);

  // Restore original units
  await fetch(`${baseUrl}/api/blood-inventory/update`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${stfTok}` },
    body: JSON.stringify({ id: sampleBlood.id, units: originalUnits })
  });
});

test("PRODUCTION READINESS: /api/ready probe, MemoryRateLimitStore bounded pruning, and DB config fail-fast", async () => {
  const readyOk = await fetch(`${baseUrl}/api/ready`);
  assert.equal(readyOk.status, 200);
  const readyOkJson = await readyOk.json();
  assert.equal(readyOkJson.status, "ready");
  assert.equal(readyOkJson.database, "connected");

  // Simulate DB connection failure -> /api/ready must return 503
  const originalQueryRaw = prisma.$queryRaw;
  prisma.$queryRaw = async () => {
    throw new Error("Simulated DB outage");
  };
  try {
    const readyDown = await fetch(`${baseUrl}/api/ready`);
    assert.equal(readyDown.status, 503);
    const readyDownJson = await readyDown.json();
    assert.equal(readyDownJson.status, "unavailable");
    assert.equal(readyDownJson.database, "unavailable");
  } finally {
    prisma.$queryRaw = originalQueryRaw;
  }

  // Bounded MemoryRateLimitStore evicts expired and lowest-count entries without dropping active locked-out keys
  const { MemoryRateLimitStore } = require("../src/middleware/rateLimiter");
  const bounded = new MemoryRateLimitStore(3);
  await bounded.increment("locked-high", 60000, 1000);
  await bounded.increment("locked-high", 60000, 1005);
  await bounded.increment("locked-high", 60000, 1010);
  await bounded.increment("expired-old", 10, 1000);
  await bounded.increment("low-1", 60000, 1020);
  await bounded.increment("flood-1", 60000, 1050);
  await bounded.increment("flood-2", 60000, 1060);
  assert.equal(bounded.store.size <= 3, true);
  assert.equal(bounded.store.has("locked-high"), true, "High-count locked-out key must not be evicted by flood");
  assert.equal(bounded.store.has("expired-old"), false, "Expired key must be pruned");

  // validateDatabaseConfig fails fast in production when DATABASE_URL is missing
  const { validateDatabaseConfig } = require("../src/config/database");
  assert.throws(() => validateDatabaseConfig({ NODE_ENV: "production", DATABASE_URL: "" }), /DATABASE_URL/);

  const loadAppWithServeFrontend = (serveFlag) => {
    const prevServe = process.env.SERVE_FRONTEND;
    process.env.SERVE_FRONTEND = serveFlag;
    const appPath = require.resolve("../src/app");
    delete require.cache[appPath];
    let loaded;
    try {
      loaded = require("../src/app");
    } finally {
      delete require.cache[appPath];
      if (prevServe === undefined) delete process.env.SERVE_FRONTEND;
      else process.env.SERVE_FRONTEND = prevServe;
    }
    return loaded;
  };

  const getCspDirective = (cspHeader, name) => {
    const directives = String(cspHeader || "")
      .split(";")
      .map(part => part.trim())
      .filter(Boolean);
    return directives.find(part => part === name || part.startsWith(`${name} `)) || "";
  };

  const extractInlineScripts = (html) => {
    const bodies = [];
    const regex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let match;
    while ((match = regex.exec(String(html || ""))) !== null) {
      if (!/\bsrc\s*=/i.test(match[1] || "") && (match[2] || "").trim().length > 0) {
        bodies.push(match[2]);
      }
    }
    return bodies;
  };

  // Optional SERVE_FRONTEND=true serves safe SPA assets while emitting exact SHA-256 CSP script hashes
  const staticApp = loadAppWithServeFrontend("true");
  const staticServer = staticApp.listen(0);
  try {
    const staticPort = staticServer.address().port;
    const staticBase = `http://127.0.0.1:${staticPort}`;

    for (const htmlPath of ["/index.html", "/onboarding.html", "/features/index.html"]) {
      const htmlRes = await fetch(`${staticBase}${htmlPath}`);
      assert.equal(htmlRes.status, 200, `${htmlPath} should return 200 when SERVE_FRONTEND=true`);
      const cspHeader = htmlRes.headers.get("content-security-policy") || "";
      const scriptSrc = getCspDirective(cspHeader, "script-src");
      const scriptSrcAttr = getCspDirective(cspHeader, "script-src-attr");
      const htmlBody = await htmlRes.text();

      assert.ok(scriptSrc, `${htmlPath} response must include script-src CSP directive`);
      assert.ok(!scriptSrc.includes("'unsafe-inline'"), `${htmlPath} script-src must never enable 'unsafe-inline'`);
      assert.equal(scriptSrcAttr, "script-src-attr 'none'", `${htmlPath} must forbid inline event attributes via script-src-attr 'none'`);

      const inlineScripts = extractInlineScripts(htmlBody);
      assert.ok(inlineScripts.length > 0, `${htmlPath} must contain at least one inline <script> block to verify`);
      for (const scriptBody of inlineScripts) {
        const expectedDigest = crypto.createHash("sha256").update(scriptBody, "utf8").digest("base64");
        const expectedToken = `'sha256-${expectedDigest}'`;
        assert.ok(
          scriptSrc.includes(expectedToken),
          `${htmlPath} script-src must contain computed inline script hash ${expectedToken}`
        );
      }
    }

    for (const [pathname, expectedStatus] of [
      ["/assets/caresphere-api.js", 200],
      ["/assets/caresphere-api.test.js", 404],
      ["/backend/.env", 404],
      ["/backend/src/server.js", 404],
      ["/.git/HEAD", 404],
      ["/assets/%2e%2e/backend/.env", 404],
      ["/api/ready", 200]
    ]) {
      const probeRes = await fetch(`${staticBase}${pathname}`);
      assert.equal(probeRes.status, expectedStatus);
      await probeRes.body?.cancel?.();
    }
  } finally {
    staticServer.closeAllConnections?.();
    await new Promise(resolve => staticServer.close(resolve));
  }

  // API-only mode (SERVE_FRONTEND=false) keeps strict script-src 'self' and style-src without 'unsafe-inline' or hashes
  const apiOnlyApp = loadAppWithServeFrontend("false");
  const apiOnlyServer = apiOnlyApp.listen(0);
  try {
    const apiPort = apiOnlyServer.address().port;
    const apiBase = `http://127.0.0.1:${apiPort}`;
    const apiRes = await fetch(`${apiBase}/api/ready`);
    assert.equal(apiRes.status, 200);
    const cspHeader = apiRes.headers.get("content-security-policy") || "";
    const scriptSrc = getCspDirective(cspHeader, "script-src");
    const styleSrc = getCspDirective(cspHeader, "style-src");
    await apiRes.body?.cancel?.();

    assert.ok(scriptSrc, "API-only response must include script-src CSP directive");
    assert.ok(!scriptSrc.includes("'sha256-"), "SERVE_FRONTEND=false script-src must not include inline script hashes");
    assert.ok(!scriptSrc.includes("'unsafe-inline'"), "SERVE_FRONTEND=false script-src must not allow 'unsafe-inline'");
    assert.ok(styleSrc, "API-only response must include style-src CSP directive");
    assert.ok(!styleSrc.includes("'unsafe-inline'"), "SERVE_FRONTEND=false style-src must not allow 'unsafe-inline'");
  } finally {
    apiOnlyServer.closeAllConnections?.();
    await new Promise(resolve => apiOnlyServer.close(resolve));
  }
});

test("BREAK-GLASS RBAC & VALIDATION: Clinician/Responder request rules, patient history isolation, and Admin-only review workflow", async () => {
  const hash = await bcrypt.hash("CareSphere@2026", 10);
  const ts = Date.now();
  const [patient, otherPatient, doctor, admin] = await Promise.all([
    prisma.user.create({
      data: {
        mobile: `+91 93111 ${String(ts).slice(-5)}`,
        email: `bg-pat-${ts}@example.com`,
        passwordHash: hash,
        role: "PATIENT",
        cityId: "bengaluru",
        profile: { create: { fullName: "BreakGlass Target", address: "14 Indiranagar, Bengaluru", pinCode: "560038" } },
        medicalProfile: {
          create: {
            bloodGroup: "O+",
            allergies: "Penicillin",
            chronicConditions: "Asthma",
            emergencyContactName: "Meera Nair",
            emergencyContactPhone: "+91 98450 22222"
          }
        }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+91 93222 ${String(ts).slice(-5)}`,
        email: `bg-other-${ts}@example.com`,
        passwordHash: hash,
        role: "PATIENT",
        cityId: "bengaluru",
        profile: { create: { fullName: "Unrelated Patient", address: "22 Whitefield, Bengaluru", pinCode: "560066" } }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+91 93333 ${String(ts).slice(-5)}`,
        email: `bg-doc-${ts}@caresphere.gov.in`,
        passwordHash: hash,
        role: "DOCTOR",
        cityId: "bengaluru",
        profile: { create: { fullName: "Dr. Kiran Rao", address: "District General, Bengaluru", pinCode: "560002" } }
      }
    }),
    prisma.user.create({
      data: {
        mobile: `+91 93444 ${String(ts).slice(-5)}`,
        email: `bg-adm-${ts}@caresphere.gov.in`,
        passwordHash: hash,
        role: "ADMINISTRATOR",
        cityId: "bengaluru",
        profile: { create: { fullName: "Privacy Admin", address: "Command Center, Bengaluru", pinCode: "560001" } }
      }
    })
  ]);
  createdUserIds.push(patient.id, otherPatient.id, doctor.id, admin.id);

  const login = async (email) => (await emailOtpHarness.loginWithEmailOtp(baseUrl, {
    identifier: email,
    password: "CareSphere@2026"
  })).json.data.token;

  const [patTok, otherPatTok, docTok, admTok] = await Promise.all([
    login(patient.email),
    login(otherPatient.email),
    login(doctor.email),
    login(admin.email)
  ]);

  // 1. Unauthenticated and PATIENT / ADMINISTRATOR cannot trigger Break-Glass requests
  assert.equal((await fetch(`${baseUrl}/api/medical-records/emergency-access`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ patientIdentifier: patient.mobile, caseReference: "ER-2026-01", reason: "Emergency triage justification here" })
  })).status, 401);

  for (const forbiddenTok of [patTok, admTok]) {
    assert.equal((await fetch(`${baseUrl}/api/medical-records/emergency-access`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${forbiddenTok}` },
      body: JSON.stringify({ patientIdentifier: patient.mobile, caseReference: "ER-2026-01", reason: "Emergency triage justification here" })
    })).status, 403);
  }

  // 2. DOCTOR validation rules (missing patientIdentifier, short caseReference, short reason, unknown patient)
  assert.equal((await fetch(`${baseUrl}/api/medical-records/emergency-access`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${docTok}` },
    body: JSON.stringify({ caseReference: "ER-101", reason: "Long enough clinical emergency reason" })
  })).status, 400);

  assert.equal((await fetch(`${baseUrl}/api/medical-records/emergency-access`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${docTok}` },
    body: JSON.stringify({ patientIdentifier: patient.mobile, caseReference: "ER", reason: "Long enough clinical emergency reason" })
  })).status, 400);

  assert.equal((await fetch(`${baseUrl}/api/medical-records/emergency-access`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${docTok}` },
    body: JSON.stringify({ patientIdentifier: patient.mobile, caseReference: "ER-2026-01", reason: "Too short" })
  })).status, 400);

  assert.equal((await fetch(`${baseUrl}/api/medical-records/emergency-access`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${docTok}` },
    body: JSON.stringify({ patientIdentifier: "+91 90000 00000", caseReference: "ER-2026-01", reason: "Valid length emergency triage justification" })
  })).status, 404);

  // 3. Valid DOCTOR Break-Glass request succeeds (201) with 30-minute TTL
  const okBgRes = await fetch(`${baseUrl}/api/medical-records/emergency-access`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${docTok}` },
    body: JSON.stringify({
      patientIdentifier: patient.mobile,
      caseReference: "ER-BLR-2026-884",
      reason: "Severe acute anaphylaxis in ER resuscitation bay"
    })
  });
  assert.equal(okBgRes.status, 201);
  const okBgData = (await okBgRes.json()).data;
  assert.equal(okBgData.grant.scope, "EMERGENCY_MINIMUM");
  assert.equal(okBgData.grant.reviewStatus, "PENDING_REVIEW");
  assert.equal(okBgData.emergencySummary.allergies, "Penicillin");
  const ttlMs = Date.parse(okBgData.grant.expiresAt) - Date.parse(okBgData.grant.grantedAt);
  assert.ok(ttlMs >= 29 * 60 * 1000 && ttlMs <= 31 * 60 * 1000, "Break-glass grant must keep 30-minute policy");

  // 4. Owning patient sees Break-Glass event; unrelated patient sees none; non-admin cannot access admin review queue
  const ownGrantsJson = (await (await fetch(`${baseUrl}/api/medical-records/access-grants`, {
    headers: { Authorization: `Bearer ${patTok}` }
  })).json()).data;
  assert.equal(ownGrantsJson.emergencyGrants.some(e => e.id === okBgData.grant.id), true);

  const otherGrantsJson = (await (await fetch(`${baseUrl}/api/medical-records/access-grants`, {
    headers: { Authorization: `Bearer ${otherPatTok}` }
  })).json()).data;
  assert.equal(otherGrantsJson.emergencyGrants.length, 0);

  for (const nonAdminTok of [patTok, docTok]) {
    assert.equal((await fetch(`${baseUrl}/api/medical-records/emergency-access/review`, {
      headers: { Authorization: `Bearer ${nonAdminTok}` }
    })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/medical-records/emergency-access/${okBgData.grant.id}/review`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${nonAdminTok}` },
      body: JSON.stringify({ reviewStatus: "ACKNOWLEDGED" })
    })).status, 403);
  }

  // 5. ADMINISTRATOR invalid status -> 400; FLAGGED -> 200
  assert.equal((await fetch(`${baseUrl}/api/medical-records/emergency-access/${okBgData.grant.id}/review`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${admTok}` },
    body: JSON.stringify({ reviewStatus: "APPROVED" })
  })).status, 400);

  const flaggedRes = await fetch(`${baseUrl}/api/medical-records/emergency-access/${okBgData.grant.id}/review`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${admTok}` },
    body: JSON.stringify({ reviewStatus: "FLAGGED" })
  });
  assert.equal(flaggedRes.status, 200);
  assert.equal((await flaggedRes.json()).data.reviewStatus, "FLAGGED");
});
