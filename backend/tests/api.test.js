const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

process.env.NODE_ENV = process.env.NODE_ENV || "test";
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = "caresphere-test-suite-explicit-secret-32chars-2026";
}

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const jwt = require("jsonwebtoken");
const app = require("../src/app");
const { prisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const { validateJwtConfig, getJwtSecret } = require("../src/config/jwt");
const documentStorage = require("../src/services/documentStorage");
const medicalRecordRoutes = require("../src/routes/medicalRecordRoutes");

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

test.after(async () => {
  // Clean up only synthetic test fixtures created during this suite (never touch seeded baseline rows)
  try {
    if (createdDispatchIds.length > 0) {
      await prisma.ambulanceRequest.deleteMany({
        where: { id: { in: createdDispatchIds } }
      });
    }
    if (createdUserIds.length > 0) {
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
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      identifier: "staff@dgh.caresphere.gov.in",
      password: "CareSphere@2026"
    })
  });
  assert.equal(loginRes.status, 200);
  const loginJson = await loginRes.json();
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
  const resByIdentifier = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      identifier: "patient@caresphere.gov.in",
      password: "CareSphere@2026"
    })
  });
  assert.equal(resByIdentifier.status, 200);
  const idJson = await resByIdentifier.json();
  assert.equal(idJson.success, true);
  assert.equal(idJson.data.user.role, "PATIENT");
  assert.ok(idJson.data.token);

  const resByMobile = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mobile: "+91 98450 12345",
      password: "CareSphere@2026"
    })
  });
  assert.equal(resByMobile.status, 200);
  const mobileJson = await resByMobile.json();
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
  // Log in patient, doctor, and hospital staff
  const patLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: "patient@caresphere.gov.in", password: "CareSphere@2026" })
  });
  const patientToken = (await patLogin.json()).data.token;

  const docLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: "dr.priya@dgh.caresphere.gov.in", password: "CareSphere@2026" })
  });
  const doctorToken = (await docLogin.json()).data.token;

  const staffLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: "staff@dgh.caresphere.gov.in", password: "CareSphere@2026" })
  });
  const staffToken = (await staffLogin.json()).data.token;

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

    // B. Unauthorized role (PATIENT) cannot verify access pass (403)
    const patVerifyRes = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${patientToken}`
      },
      body: JSON.stringify({ passCode })
    });
    assert.equal(patVerifyRes.status, 403);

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

    // G. Rate limiting triggers 429 for staff clinician after max attempts, without blocking doctor on same IP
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
          Authorization: `Bearer ${staffToken}`
        },
        body: JSON.stringify({ passCode: "CS-111111" })
      });
      assert.equal(attempt.status, 403);
    }

    const rateLimited = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${staffToken}`
      },
      body: JSON.stringify({ passCode: passCode3 })
    });
    assert.equal(rateLimited.status, 429, "6th verification attempt by same clinician must be rate-limited (429)");
    assert.ok(rateLimited.headers.get("retry-after"));

    // Verify another clinician (usr-doctor-1) from the same localhost IP can still verify valid pass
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

  const staffLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: "staff@dgh.caresphere.gov.in", password: "CareSphere@2026" })
  });
  const staffToken = (await staffLogin.json()).data.token;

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
    (async () => {
      const s = http.createServer(app);
      await new Promise(r => s.listen(0, r));
      const url = "http://127.0.0.1:" + s.address().port;
      try {
        const loginRes = await fetch(url + "/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ identifier: ${JSON.stringify(testMobile)}, password: "RestartPass123!" })
        });
        assert.equal(loginRes.status, 200);
        const token = (await loginRes.json()).data.token;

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

  const docToken = (await (await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: "dr.priya@dgh.caresphere.gov.in", password: "CareSphere@2026" })
  })).json()).data.token;

  const staffToken = (await (await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: "staff@dgh.caresphere.gov.in", password: "CareSphere@2026" })
  })).json()).data.token;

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
  medicalRecordRoutes.rateLimiters.verifyAccessPassRateLimiter.reset();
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
  assert.equal(mePayload.mobile, mobileA);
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

  const newLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: newEmailA, password: updatedPassword })
  });
  assert.equal(newLoginRes.status, 200);
  const newLoginUser = (await newLoginRes.json()).data.user;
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
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: mobile, password })
  });
  assert.equal(loginRes.status, 200);
  const loginUser = (await loginRes.json()).data.user;
  assert.equal(loginUser.profile.preferredLanguage, "hi");
  assert.equal(loginUser.profile.appPreferences.theme, "dark");
  assert.equal(loginUser.profile.appPreferences.layoutDensity, "compact");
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
