"use strict";

const { initializeTestDatabaseEnvironment } = require("./helpers/testDbConfig");

const isolatedTestTarget = initializeTestDatabaseEnvironment();
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = "caresphere-perf-test-explicit-secret-32chars-2026";
}
if (!process.env.DOCUMENT_ENCRYPTION_KEY) {
  process.env.DOCUMENT_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
}

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const { performance } = require("node:perf_hooks");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");

const app = require("../src/app");
const { prisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const { getJwtSecret } = require("../src/config/jwt");
const medicalRecordRoutes = require("../src/routes/medicalRecordRoutes");

let server;
let baseUrl;
const createdUserIds = [];

test.before(async () => {
  const connected = await connectDatabase();
  assert.equal(connected, true, "PostgreSQL test DB must be reachable");

  const activeDbRows = await prisma.$queryRawUnsafe("SELECT current_database() AS db");
  assert.equal(activeDbRows[0]?.db, isolatedTestTarget.database);
  assert.notEqual(activeDbRows[0]?.db, "caresphere_dev_db", "Performance tests must never touch caresphere_dev_db");

  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

test.beforeEach(() => {
  medicalRecordRoutes.rateLimiters?.generateAccessPassRateLimiter?.reset?.();
  medicalRecordRoutes.rateLimiters?.verifyAccessPassRateLimiter?.reset?.();
});

test.after(async () => {
  try {
    if (createdUserIds.length > 0) {
      await prisma.appointmentRequest.deleteMany({
        where: { patientId: { in: createdUserIds } }
      });
      await prisma.prescription.deleteMany({
        where: { patientId: { in: createdUserIds } }
      });
      await prisma.medicalDocument.deleteMany({
        where: { patientId: { in: createdUserIds } }
      });
      await prisma.medicalRecord.deleteMany({
        where: { patientId: { in: createdUserIds } }
      });
      await prisma.medicalRecordAccess.deleteMany({
        where: { patientId: { in: createdUserIds } }
      });
      await prisma.auditLog.deleteMany({
        where: { userId: { in: createdUserIds } }
      });
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } }
      });
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDatabase();
  }
});

test("PHASE B PERFORMANCE & SECURITY: Selective access-pass lookup, paginated vault retrieval, tie-break stability, invalid params, and strict isolation", async () => {
  const suffix = `${Date.now()}`.slice(-7);
  const pwHash = await bcrypt.hash("PerfTest#2026!", 10);

  const [patientA, patientB, emptyPatient, doctor, admin] = await Promise.all([
    prisma.user.create({
      data: {
        email: `perf-pat-a-${suffix}@caresphere.test`,
        mobile: `+91971${suffix}`,
        passwordHash: pwHash,
        role: "PATIENT",
        isVerified: true,
        cityId: "bengaluru",
        profile: { create: { fullName: "Perf Patient A", address: "BLR", pinCode: "560001" } },
        medicalProfile: { create: { bloodGroup: "A+", allergies: "None", chronicConditions: "None" } }
      }
    }),
    prisma.user.create({
      data: {
        email: `perf-pat-b-${suffix}@caresphere.test`,
        mobile: `+91972${suffix}`,
        passwordHash: pwHash,
        role: "PATIENT",
        isVerified: true,
        cityId: "bengaluru",
        profile: { create: { fullName: "Perf Patient B", address: "BLR", pinCode: "560002" } },
        medicalProfile: { create: { bloodGroup: "B+", allergies: "Dust", chronicConditions: "None" } }
      }
    }),
    prisma.user.create({
      data: {
        email: `perf-pat-empty-${suffix}@caresphere.test`,
        mobile: `+91973${suffix}`,
        passwordHash: pwHash,
        role: "PATIENT",
        isVerified: true,
        cityId: "bengaluru",
        profile: { create: { fullName: "Perf Empty Patient", address: "BLR", pinCode: "560003" } }
      }
    }),
    prisma.user.findUnique({ where: { id: "usr-doctor-1" } }),
    prisma.user.findUnique({ where: { id: "usr-admin-1" } })
  ]);

  assert.ok(doctor && admin, "Seeded doctor & admin fixtures required on caresphere_test_db");
  createdUserIds.push(patientA.id, patientB.id, emptyPatient.id);

  const sign = (u) => jwt.sign({ id: u.id, role: u.role, tv: u.tokenVersion || 0 }, getJwtSecret(), { expiresIn: "1h" });
  const tokA = sign(patientA);
  const tokB = sign(patientB);
  const tokEmpty = sign(emptyPatient);
  const tokDoc = sign(doctor);
  const tokAdm = sign(admin);

  const seedDoc = await prisma.doctor.findFirst();
  const seedHosp = await prisma.hospital.findFirst();
  assert.ok(seedDoc && seedHosp, "Seeded doctor/hospital required for prescriptions & appointments");

  // Seed 65 MedicalRecords (including identical timestamps to test stable { id: "asc" } tie-breaking)
  // plus 55 Prescriptions, 55 Metadata-Only MedicalDocuments, and 55 Appointments for Patient A
  const sharedDate = new Date("2026-12-01T10:00:00.000Z");
  const recordRows = [];
  for (let i = 1; i <= 65; i += 1) {
    recordRows.push({
      id: `perf-rec-${suffix}-${String(i).padStart(3, "0")}`,
      patientId: patientA.id,
      title: `Condition ${String(i).padStart(3, "0")}`,
      recordType: "DIAGNOSIS",
      facilityName: "District General Hospital",
      doctorName: "Dr. Priya",
      recordDate: i <= 30 ? sharedDate : new Date(sharedDate.getTime() - i * 3600 * 1000),
      summary: `Summary ${i}`,
      detailsJson: JSON.stringify({ severity: "Monitored" })
    });
  }
  const rxRows = [];
  const docRows = [];
  const apptRows = [];
  for (let i = 1; i <= 55; i += 1) {
    const seq = String(i).padStart(3, "0");
    rxRows.push({
      id: `perf-rx-${suffix}-${seq}`,
      patientId: patientA.id,
      doctorId: seedDoc.id,
      medicationName: `Med-${seq}`,
      strength: "500 mg",
      form: "Tablet",
      dosage: "1 daily",
      status: "Active",
      prescribedDate: i <= 20 ? sharedDate : new Date(sharedDate.getTime() - i * 3600 * 1000)
    });
    docRows.push({
      id: `perf-doc-${suffix}-${seq}`,
      patientId: patientA.id,
      title: `Lab Report ${seq}`,
      category: "Lab Report",
      storagePath: `metadata-only/perf-${suffix}/${seq}.pdf`,
      fileSize: "100 KB",
      mimeType: "application/pdf",
      accessLevel: "METADATA_ONLY",
      uploadedAt: i <= 20 ? sharedDate : new Date(sharedDate.getTime() - i * 3600 * 1000)
    });
    apptRows.push({
      id: `perf-apt-${suffix}-${seq}`,
      patientId: patientA.id,
      doctorId: seedDoc.id,
      hospitalId: seedHosp.id,
      appointmentDate: new Date("2026-12-20T00:00:00.000Z"),
      timeSlot: `Slot ${seq}`,
      reason: `Reason ${seq}`,
      status: "CONFIRMED",
      createdAt: i <= 20 ? sharedDate : new Date(sharedDate.getTime() - i * 3600 * 1000)
    });
  }

  // Seed 3 records/docs for Patient B for cross-patient isolation verification
  await Promise.all([
    prisma.medicalRecord.createMany({ data: recordRows }),
    prisma.prescription.createMany({ data: rxRows }),
    prisma.medicalDocument.createMany({ data: docRows }),
    prisma.appointmentRequest.createMany({ data: apptRows }),
    prisma.medicalRecord.create({
      data: {
        id: `perf-rec-b-${suffix}-1`,
        patientId: patientB.id,
        title: "Patient B Private Condition",
        recordType: "DIAGNOSIS",
        facilityName: "District General Hospital",
        recordDate: sharedDate
      }
    }),
    prisma.medicalDocument.create({
      data: {
        id: `perf-doc-b-${suffix}-1`,
        patientId: patientB.id,
        title: "Patient B Private Document",
        category: "Lab Report",
        storagePath: `metadata-only/perf-${suffix}/pat-b.pdf`,
        fileSize: "50 KB",
        mimeType: "application/pdf",
        accessLevel: "METADATA_ONLY"
      }
    })
  ]);

  // 1. Default Vault retrieval bounds records cleanly (50/65) WITHOUT silent omission (explicit totals & hasMore)
  const t0Vault = performance.now();
  const defaultVaultRes = await fetch(`${baseUrl}/api/medical-records/me`, {
    headers: { Authorization: `Bearer ${tokA}` }
  });
  const vaultLatencyMs = performance.now() - t0Vault;
  assert.equal(defaultVaultRes.status, 200);
  const defaultVault = (await defaultVaultRes.json()).data;
  assert.equal(defaultVault.diagnoses.length, 50);
  assert.equal(defaultVault.prescriptions.length, 50);
  assert.equal(defaultVault.documents.length, 50);
  assert.deepEqual(defaultVault.pagination.totals, { records: 65, prescriptions: 55, documents: 55 });
  assert.deepEqual(defaultVault.pagination.hasMore, { records: true, prescriptions: true, documents: true });
  assert.ok(vaultLatencyMs < 5000, `Vault fetch took unexpectedly long (${vaultLatencyMs.toFixed(1)}ms)`);

  // 2. Paginated Vault traversal verifies deterministic non-overlapping ordering across tied timestamps (15*4 + 5 = 65)
  const seenDiagnosisIds = [];
  const expectedCounts = [15, 15, 15, 15, 5];
  for (let p = 1; p <= 5; p += 1) {
    const pRes = await fetch(`${baseUrl}/api/medical-records/me?page=${p}&limit=15`, {
      headers: { Authorization: `Bearer ${tokA}` }
    });
    assert.equal(pRes.status, 200);
    const pData = (await pRes.json()).data;
    assert.equal(pData.diagnoses.length, expectedCounts[p - 1]);
    assert.equal(pData.pagination.hasMore.records, p < 5);
    for (const d of pData.diagnoses) seenDiagnosisIds.push(d.id);
  }
  assert.equal(seenDiagnosisIds.length, 65);
  assert.equal(new Set(seenDiagnosisIds).size, 65, "Pagination must never duplicate or skip records on tied dates");

  // Re-fetch page 1 & page 2 and confirm identical order
  const page1Again = (await (await fetch(`${baseUrl}/api/medical-records/me?page=1&limit=15`, {
    headers: { Authorization: `Bearer ${tokA}` }
  })).json()).data.diagnoses.map((d) => d.id);
  assert.deepEqual(page1Again, seenDiagnosisIds.slice(0, 15));

  // 3. List endpoints (documents, prescriptions, appointments) paginate cleanly, keep array data, and emit totals headers
  for (const [ep, total] of [
    ["/api/medical-records/documents?page=2&limit=20", 55],
    ["/api/prescriptions/my?page=2&limit=20", 55],
    ["/api/appointments/my?page=2&limit=20", 55]
  ]) {
    const res = await fetch(`${baseUrl}${ep}`, { headers: { Authorization: `Bearer ${tokA}` } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-page"), "2");
    assert.equal(res.headers.get("x-limit"), "20");
    assert.equal(res.headers.get("x-total-count"), String(total));
    assert.equal(res.headers.get("x-has-more"), "true");
    const json = await res.json();
    assert.equal(Array.isArray(json.data), true);
    assert.equal(json.data.length, 20);
  }

  // 4. Empty result sets & beyond-last-page behave safely
  const emptyRes = await fetch(`${baseUrl}/api/medical-records/me?page=1&limit=10`, {
    headers: { Authorization: `Bearer ${tokEmpty}` }
  });
  assert.equal(emptyRes.status, 200);
  const emptyData = (await emptyRes.json()).data;
  assert.deepEqual(emptyData.diagnoses, []);
  assert.deepEqual(emptyData.prescriptions, []);
  assert.deepEqual(emptyData.documents, []);
  assert.deepEqual(emptyData.pagination.totals, { records: 0, prescriptions: 0, documents: 0 });
  assert.deepEqual(emptyData.pagination.hasMore, { records: false, prescriptions: false, documents: false });

  const oobPage = await fetch(`${baseUrl}/api/medical-records/me?page=20&limit=50`, {
    headers: { Authorization: `Bearer ${tokA}` }
  });
  assert.equal(oobPage.status, 200);
  assert.equal((await oobPage.json()).data.diagnoses.length, 0);

  // 5. Invalid page / limit parameters return clean HTTP 400 across paginated routes
  for (const badQs of ["?page=0", "?page=-1", "?page=abc", "?page=", "?limit=0", "?limit=-5", "?limit=101", "?limit=1.5"]) {
    for (const baseEp of ["/api/medical-records/me", "/api/medical-records/documents", "/api/prescriptions/my", "/api/appointments/my"]) {
      const badRes = await fetch(`${baseUrl}${baseEp}${badQs}`, { headers: { Authorization: `Bearer ${tokA}` } });
      assert.equal(badRes.status, 400, `${baseEp}${badQs} must fail with 400`);
    }
  }

  // 6. Unauthorized & cross-patient isolation remain strictly enforced across pagination
  assert.equal((await fetch(`${baseUrl}/api/medical-records/me?page=1&limit=10`)).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/medical-records/me?page=1&limit=10`, { headers: { Authorization: `Bearer ${tokDoc}` } })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/medical-records/me?page=1&limit=10`, { headers: { Authorization: `Bearer ${tokAdm}` } })).status, 403);

  const patBVault = (await (await fetch(`${baseUrl}/api/medical-records/me?page=1&limit=50`, {
    headers: { Authorization: `Bearer ${tokB}` }
  })).json()).data;
  assert.equal(patBVault.pagination.totals.records, 1);
  assert.equal(patBVault.pagination.totals.documents, 1);
  assert.equal(patBVault.diagnoses[0].title || patBVault.diagnoses[0].condition, "Patient B Private Condition");

  // 7. Selective B1 access-pass lookup NEVER calls findMany across active passes; invalid/expired/revoked behave consistently
  await prisma.medicalRecordAccess.createMany({
    data: [
      {
        patientId: patientB.id,
        accessPassCode: `CS-9${suffix.slice(-5)}1`,
        isActive: true,
        isRevoked: false,
        expiresAt: new Date(Date.now() + 600000)
      },
      {
        patientId: emptyPatient.id,
        accessPassCode: `CS-8${suffix.slice(-5)}2`,
        isActive: true,
        isRevoked: false,
        expiresAt: new Date(Date.now() - 60000) // expired
      },
      {
        patientId: emptyPatient.id,
        accessPassCode: `CS-7${suffix.slice(-5)}3`,
        isActive: false,
        isRevoked: true,
        expiresAt: new Date(Date.now() + 600000) // revoked
      }
    ]
  });

  const genPassRes = await fetch(`${baseUrl}/api/medical-records/access-pass/generate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tokA}` }
  });
  const passCode = (await genPassRes.json()).data.passCode;

  const origFindMany = prisma.medicalRecordAccess.findMany;
  const origFindUnique = prisma.medicalRecordAccess.findUnique;
  let findManyCalls = 0;
  let findUniqueCalls = 0;
  prisma.medicalRecordAccess.findMany = async (...args) => {
    findManyCalls += 1;
    return origFindMany.apply(prisma.medicalRecordAccess, args);
  };
  prisma.medicalRecordAccess.findUnique = async (...args) => {
    findUniqueCalls += 1;
    return origFindUnique.apply(prisma.medicalRecordAccess, args);
  };

  try {
    const t0Pass = performance.now();
    const okVerify = await fetch(`${baseUrl}/api/medical-records/access-pass/verify?page=1&limit=10`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokDoc}` },
      body: JSON.stringify({ passCode })
    });
    const passLatencyMs = performance.now() - t0Pass;
    assert.equal(okVerify.status, 200);
    const verifyJson = (await okVerify.json()).data;
    assert.equal(verifyJson.patient.id, patientA.id);
    assert.equal(verifyJson.records.diagnoses.length, 10);
    assert.equal(verifyJson.records.pagination.totals.records, 65);
    assert.equal(findManyCalls, 0, "B1 selective lookup must NEVER scan all active passes via findMany");
    assert.equal(findUniqueCalls, 1, "B1 selective lookup must use selective findUnique on unique accessPassCode");

    // Expired, revoked, and nonexistent codes all return identical 403 error message
    const expiredRes = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokDoc}` },
      body: JSON.stringify({ passCode: `CS-8${suffix.slice(-5)}2` })
    });
    const revokedRes = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokDoc}` },
      body: JSON.stringify({ passCode: `CS-7${suffix.slice(-5)}3` })
    });
    const badRes = await fetch(`${baseUrl}/api/medical-records/access-pass/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokDoc}` },
      body: JSON.stringify({ passCode: "CS-000000" })
    });
    assert.equal(expiredRes.status, 403);
    assert.equal(revokedRes.status, 403);
    assert.equal(badRes.status, 403);
    const msgBad = (await badRes.json()).message;
    assert.equal((await expiredRes.json()).message, msgBad);
    assert.equal((await revokedRes.json()).message, msgBad);
    assert.equal(findManyCalls, 0);

    console.log(
      `[Phase B Benchmark (caresphere_test_db)] vault_default_50_of_65=${vaultLatencyMs.toFixed(1)}ms, access_pass_selective=${passLatencyMs.toFixed(1)}ms`
    );
  } finally {
    prisma.medicalRecordAccess.findMany = origFindMany;
    prisma.medicalRecordAccess.findUnique = origFindUnique;
  }
});
