"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");

const {
  PREPARATION_PHASE_LOCK,
  REQUIRED_TARGET_DB,
  REQUIRED_CONFIRM_TOKEN,
  SYNTHETIC_INSERT_ORDER,
  ExecutionBlockedError,
  parseDatabaseTarget,
  parseCliArgs,
  validateExecutionGuards
} = require("../scripts/synthetic-import/lib/config");
const {
  readZipArchive,
  readXlsxBuffer
} = require("../scripts/synthetic-import/lib/zipXlsxReader");
const {
  SyntheticPasswordError,
  getSyntheticPasswordConfig,
  generateSyntheticPasswordHash,
  verifySyntheticPasswordHash
} = require("../scripts/synthetic-import/lib/passwordHelper");
const { createEmptySnapshot } = require("../scripts/synthetic-import/lib/dbSnapshot");
const { inspectDataset } = require("../scripts/synthetic-import/inspect-dataset");
const { validateDataset } = require("../scripts/synthetic-import/validate-dataset");
const {
  transformDataset,
  normalizeBloodGroup
} = require("../scripts/synthetic-import/transform-dataset");
const {
  runSyntheticImport,
  BatchInsertMismatchError
} = require("../scripts/synthetic-import/import-synthetic-data");
const { buildScopedRollbackPlan } = require("../scripts/synthetic-import/verify-import");
const {
  TestDatabaseIsolationError,
  resolveTestDatabaseUrl,
  assertIsolatedTestDatabase,
  initializeTestDatabaseEnvironment
} = require("./helpers/testDbConfig");
const { getPrisma } = require("../src/config/database");
const medicalRecordRepository = require("../src/repositories/medicalRecordRepository");
const medicalRecordController = require("../src/controllers/medicalRecordController");

function createStoredZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const { name, data, deflate = false } of entries) {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    const body = deflate ? zlib.deflateRawSync(raw) : raw;
    const method = deflate ? 8 : 0;
    const nameBuf = Buffer.from(name, "utf8");

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    localParts.push(local, body);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    cdParts.push(cd);

    offset += local.length + body.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildMinimalFixtureDataset() {
  const workbooks = {
    "cities.xlsx": {
      headers: ["id", "name", "state", "district", "status"],
      rows: [{ id: "bengaluru", name: "Bengaluru", state: "Karnataka", district: "Bengaluru Urban", status: "active" }]
    },
    "bed_categories.xlsx": {
      headers: ["id", "code", "name"],
      rows: [{ id: "excel-bc-general", code: "GENERAL", name: "General Ward" }]
    },
    "specializations.xlsx": {
      headers: ["id", "name"],
      rows: [{ id: "excel-spec-cardio", name: "Cardiology" }]
    },
    "medicines.xlsx": {
      headers: ["id", "name", "strength", "dosageForm"],
      rows: [{ id: "paracetamol", name: "Paracetamol", strength: "500 mg", dosageForm: "Tablet" }]
    },
    "hospitals.xlsx": {
      headers: ["id", "cityId", "name", "hospitalType", "address", "locationArea", "phone"],
      rows: [{
        id: "district-general",
        cityId: "bengaluru",
        name: "District General Hospital",
        hospitalType: "Government hospital",
        address: "Fort Road",
        locationArea: "Central Bengaluru",
        phone: "+91 80 2200 1000"
      }]
    },
    "hospital_facilities.xlsx": { headers: ["id", "hospitalId", "name"], rows: [] },
    "hospital_staff.xlsx": { headers: ["id", "hospitalId", "userId", "employeeId", "designation", "department", "createdAt"], rows: [] },
    "bed_availabilities.xlsx": {
      headers: ["id", "hospitalId", "categoryId", "availableBeds", "totalCapacity", "occupiedBeds", "updatedByUserId", "updatedAt"],
      rows: [{
        id: "ba-1",
        hospitalId: "district-general",
        categoryId: "excel-bc-general",
        availableBeds: "10",
        totalCapacity: "20",
        occupiedBeds: "10",
        updatedByUserId: "missing-deleted-admin-id",
        updatedAt: "2026-12-01T00:00:00Z"
      }]
    },
    "bed_availability_histories.xlsx": { headers: ["id", "hospitalId", "categoryId", "availableBeds", "totalCapacity", "occupiedBeds", "changedByUserId", "timestamp"], rows: [] },
    "blood_banks.xlsx": { headers: ["id", "hospitalId", "cityId", "name", "locationArea", "address", "phone"], rows: [] },
    "blood_inventories.xlsx": { headers: ["id", "bloodBankId", "bloodGroup", "availableUnits", "status"], rows: [] },
    "blood_inventory_histories.xlsx": { headers: ["id", "bloodBankId", "bloodGroup", "units", "action", "changedByUserId", "timestamp"], rows: [] },
    "medicine_inventories.xlsx": { headers: ["id", "medicineId", "cityId", "providerName", "providerType", "locationArea", "stockStatus", "quantityDescription"], rows: [] },
    "medicine_inventory_histories.xlsx": { headers: ["id", "inventoryId", "stockStatus", "quantityDescription", "changedByUserId", "timestamp"], rows: [] },
    "ambulance_providers.xlsx": { headers: ["id", "cityId", "name", "phone", "baseLocation", "createdAt"], rows: [] },
    "ambulances.xlsx": { headers: ["id", "providerId", "cityId", "type", "status", "distanceKm", "etaMinutes"], rows: [] },
    "ambulance_requests.xlsx": { headers: ["id", "patientId", "ambulanceId", "destinationHospitalId", "pickupAddress", "emergencyType", "contactPhone", "patientName", "notes", "status", "requestedAt", "completedAt"], rows: [] },
    "doctors.xlsx": {
      headers: ["id", "userId", "hospitalId", "specializationId", "name", "qualification", "department", "workingHours"],
      rows: [{
        id: "dr-priya",
        userId: "",
        hospitalId: "district-general",
        specializationId: "excel-spec-cardio",
        name: "Dr. Priya Sharma",
        qualification: "MBBS, MD",
        department: "Cardiology",
        workingHours: "09:00-13:00"
      }]
    },
    "doctor_schedules.xlsx": { headers: ["id", "doctorId", "dayOfWeek", "startTime", "endTime", "slotDurationMinutes", "maxAppointments"], rows: [] },
    "users.xlsx": {
      headers: ["id", "email", "mobile", "passwordHash", "role", "cityId", "isVerified", "createdAt", "updatedAt"],
      rows: [
        {
          id: "usr-baseline-1",
          email: "patient@caresphere.gov.in",
          mobile: "+91 98450 12345",
          passwordHash: "$2b$10$examplehash",
          role: "PATIENT",
          cityId: "bengaluru",
          isVerified: "1",
          createdAt: "2026-12-01T00:00:00Z",
          updatedAt: "2026-12-01T00:00:00Z"
        },
        {
          id: "synthetic-patient-00001",
          email: "synthetic.patient.00001@example.test",
          mobile: "+91-90001-00001",
          passwordHash: "synthetic-placeholder-26ch",
          role: "PATIENT",
          cityId: "bengaluru",
          isVerified: "0",
          createdAt: "2026-12-02T00:00:00Z",
          updatedAt: "2026-12-02T00:00:00Z"
        },
        {
          id: "synthetic-patient-00002",
          email: "existing.conflict@example.test",
          mobile: "+91-90001-00002",
          passwordHash: "synthetic-placeholder-26ch",
          role: "PATIENT",
          cityId: "bengaluru",
          isVerified: "0",
          createdAt: "2026-12-02T00:00:00Z",
          updatedAt: "2026-12-02T00:00:00Z"
        },
        {
          id: "synthetic-patient-00003",
          email: "synthetic.patient.00003@example.test",
          mobile: "+91-90001-00003",
          passwordHash: "synthetic-placeholder-26ch",
          role: "PATIENT",
          cityId: "bengaluru",
          isVerified: "0",
          createdAt: "2026-12-02T00:00:00Z",
          updatedAt: "2026-12-02T00:00:00Z"
        }
      ]
    },
    "user_profiles.xlsx": {
      headers: ["id", "userId", "fullName", "dateOfBirth", "gender", "address", "pinCode", "profilePhotoUrl", "preferredLanguage", "createdAt", "updatedAt"],
      rows: [
        { id: "up-base", userId: "usr-baseline-1", fullName: "Baseline User", dateOfBirth: "", gender: "Male", address: "Addr 0", pinCode: "560001", profilePhotoUrl: "", preferredLanguage: "en", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" },
        { id: "up-1", userId: "synthetic-patient-00001", fullName: "Synth One", dateOfBirth: "1990-01-01", gender: "Female", address: "Addr 1", pinCode: "560001", profilePhotoUrl: "", preferredLanguage: "kn", createdAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z" },
        { id: "up-2", userId: "synthetic-patient-00002", fullName: "Synth Conflict", dateOfBirth: "1991-02-02", gender: "Male", address: "Addr 2", pinCode: "560002", profilePhotoUrl: "", preferredLanguage: "en", createdAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z" },
        { id: "up-3", userId: "synthetic-patient-00003", fullName: "Synth Idempotent", dateOfBirth: "1992-03-03", gender: "Male", address: "Addr 3", pinCode: "560003", profilePhotoUrl: "", preferredLanguage: "hi", createdAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z" }
      ]
    },
    "patient_medical_profiles.xlsx": {
      headers: [
        "id",
        "userId",
        "bloodGroup",
        "allergies",
        "chronicConditions",
        "emergencyContactName",
        "emergencyContactPhone",
        "emergencyContactRelation",
        "currentMedications",
        "previousSurgeries",
        "assistanceRequirements",
        "medicalNotes",
        "updatedAt"
      ],
      rows: [
        {
          id: "pmp-base",
          userId: "usr-baseline-1",
          bloodGroup: "O\u2212",
          allergies: "",
          chronicConditions: "",
          emergencyContactName: "Contact 0",
          emergencyContactPhone: "+91 98000 00000",
          emergencyContactRelation: "Spouse",
          currentMedications: "Baseline note",
          previousSurgeries: "",
          assistanceRequirements: "",
          medicalNotes: "Secret note",
          updatedAt: "2026-12-01T00:00:00Z"
        },
        {
          id: "pmp-1",
          userId: "synthetic-patient-00001",
          bloodGroup: "O\u2212",
          allergies: "None",
          chronicConditions: "Asthma",
          emergencyContactName: "Emergency One",
          emergencyContactPhone: "+91-90002-00001",
          emergencyContactRelation: "Sibling",
          currentMedications: "Albuterol",
          previousSurgeries: "",
          assistanceRequirements: "",
          medicalNotes: "",
          updatedAt: "2026-12-02T00:00:00Z"
        },
        {
          id: "pmp-2",
          userId: "synthetic-patient-00002",
          bloodGroup: "A+",
          allergies: "",
          chronicConditions: "",
          emergencyContactName: "Emergency Two",
          emergencyContactPhone: "+91-90002-00002",
          emergencyContactRelation: "Parent",
          currentMedications: "",
          previousSurgeries: "",
          assistanceRequirements: "",
          medicalNotes: "",
          updatedAt: "2026-12-02T00:00:00Z"
        }
      ]
    },
    "medical_records.xlsx": {
      headers: ["id", "patientId", "title", "recordType", "facilityName", "doctorName", "recordDate", "summary", "detailsJson", "createdAt", "updatedAt"],
      rows: [
        { id: "mr-1", patientId: "synthetic-patient-00001", title: "Annual Checkup", recordType: "CONSULTATION", facilityName: "District General Hospital", doctorName: "Dr. Priya Sharma", recordDate: "2026-12-02T00:00:00Z", summary: "Normal", detailsJson: "{\"synthetic\":true}", createdAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z" },
        { id: "mr-2", patientId: "synthetic-patient-00002", title: "Conflict Record", recordType: "DIAGNOSIS", facilityName: "District General Hospital", doctorName: "Dr. Priya Sharma", recordDate: "2026-12-02T00:00:00Z", summary: "Should cascade skip", detailsJson: "{}", createdAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z" }
      ]
    },
    "prescriptions.xlsx": {
      headers: ["id", "recordId", "patientId", "doctorId", "medicationName", "strength", "form", "dosage", "instructions", "status", "prescribedDate"],
      rows: [
        { id: "rx-1", recordId: "mr-1", patientId: "synthetic-patient-00001", doctorId: "dr-priya", medicationName: "Paracetamol", strength: "500 mg", form: "Tablet", dosage: "1-0-1", instructions: "After meals", status: "Active", prescribedDate: "2026-12-02T00:00:00Z" },
        { id: "rx-2", recordId: "mr-2", patientId: "synthetic-patient-00002", doctorId: "dr-priya", medicationName: "Paracetamol", strength: "500 mg", form: "Tablet", dosage: "1-0-0", instructions: "", status: "Active", prescribedDate: "2026-12-02T00:00:00Z" }
      ]
    },
    "medical_documents.xlsx": {
      headers: ["id", "patientId", "title", "category", "storagePath", "fileSize", "mimeType", "accessLevel", "uploadedAt"],
      rows: [
        { id: "md-1", patientId: "synthetic-patient-00001", title: "Lab Summary.pdf", category: "Lab Report", storagePath: "synthetic/fake/path/md-1.pdf", fileSize: "120 KB", mimeType: "application/pdf", accessLevel: "PROTECTED", uploadedAt: "2026-12-02T00:00:00Z" },
        { id: "md-2", patientId: "synthetic-patient-00002", title: "Conflict Doc.pdf", category: "Lab Report", storagePath: "synthetic/fake/path/md-2.pdf", fileSize: "90 KB", mimeType: "application/pdf", accessLevel: "PROTECTED", uploadedAt: "2026-12-02T00:00:00Z" }
      ]
    },
    "appointment_requests.xlsx": {
      headers: ["id", "patientId", "doctorId", "hospitalId", "appointmentDate", "timeSlot", "reason", "status", "createdAt", "updatedAt"],
      rows: [
        { id: "ap-1", patientId: "synthetic-patient-00001", doctorId: "dr-priya", hospitalId: "district-general", appointmentDate: "2026-12-20T09:00:00Z", timeSlot: "09:30 AM", reason: "Checkup", status: "PENDING", createdAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z" },
        { id: "ap-2", patientId: "synthetic-patient-00002", doctorId: "dr-priya", hospitalId: "district-general", appointmentDate: "2026-12-20T10:00:00Z", timeSlot: "10:00 AM", reason: "Conflict", status: "CONFIRMED", createdAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z" }
      ]
    },
    "medical_record_accesses.xlsx": {
      headers: ["id", "patientId", "doctorId", "accessPassCode", "expiresAt", "isActive", "isRevoked", "grantedAt", "revokedAt"],
      rows: [{ id: "mra-1", patientId: "usr-baseline-1", doctorId: "", accessPassCode: "CS-123456", expiresAt: "2026-12-02T00:15:00Z", isActive: "0", isRevoked: "0", grantedAt: "2026-12-02T00:00:00Z", revokedAt: "" }]
    },
    "audit_logs.xlsx": {
      headers: ["id", "userId", "action", "resourceType", "resourceId", "ipAddress", "userAgent", "details", "timestamp"],
      rows: [{ id: "al-1", userId: "usr-baseline-1", action: "USER_LOGIN", resourceType: "USER", resourceId: "usr-baseline-1", ipAddress: "127.0.0.1", userAgent: "Test", details: "{\"passCode\":\"CS-999999\"}", timestamp: "2026-12-02T00:00:00Z" }]
    }
  };

  for (const [k, wb] of Object.entries(workbooks)) {
    wb.fileName = k;
    wb.sheetName = k.replace(".xlsx", "");
    wb.sheetCount = 1;
  }

  return {
    zipPath: "in-memory-fixture.zip",
    archiveSizeBytes: 1024,
    workbookFiles: Object.keys(workbooks).sort(),
    workbooks
  };
}

test("Phase 2 Preparation Lock is active and refuses --execute unconditionally", () => {
  assert.equal(PREPARATION_PHASE_LOCK, true);

  const args = parseCliArgs([
    "--execute",
    `--target-db=${REQUIRED_TARGET_DB}`,
    `--confirm-token=${REQUIRED_CONFIRM_TOKEN}`,
    "--run-id=prep-test-001",
    "--backup-verified=/tmp/fake-backup.dump"
  ]);
  assert.equal(args.mode, "execute");

  const fakeFs = { statSync: () => ({ isFile: () => true, size: 4096 }) };
  const env = {
    DATABASE_URL: `postgresql://postgres:secret@localhost:5432/${REQUIRED_TARGET_DB}?schema=public`,
    SYNTHETIC_TEST_PASSWORD: "TestSyntheticPassword#2026"
  };

  assert.throws(
    () => validateExecutionGuards(args, env, { fsModule: fakeFs }),
    (err) => err instanceof ExecutionBlockedError && err.message.includes("PREPARATION_PHASE_LOCK")
  );
});

test("CLI defaults to dry-run, rejects conflicting flags, and checks individual guards cleanly", () => {
  const defaultOpts = parseCliArgs([]);
  assert.equal(defaultOpts.mode, "dry-run");

  assert.throws(() => parseCliArgs(["--dry-run", "--execute"]), /Conflicting flags/);

  const safeTarget = parseDatabaseTarget("postgresql://user:supersecret@localhost:5432/caresphere_dev_db?schema=public");
  assert.equal(safeTarget.database, "caresphere_dev_db");
  assert.equal(JSON.stringify(safeTarget).includes("supersecret"), false);

  const unlockedCheckOpts = parseCliArgs([
    "--execute",
    "--target-db=wrong_db",
    "--confirm-token=WRONG",
    "--run-id=x",
    "--backup-verified=missing.dump"
  ]);
  const missingFs = { statSync: () => { throw new Error("ENOENT"); } };

  assert.throws(
    () =>
      validateExecutionGuards(
        unlockedCheckOpts,
        { DATABASE_URL: "postgresql://u:p@localhost:5432/other_db" },
        { fsModule: missingFs, preparationPhaseLock: false }
      ),
    (err) =>
      err instanceof ExecutionBlockedError &&
      err.message.includes("Target database verification failed") &&
      err.message.includes("confirm-token") &&
      err.message.includes("--run-id") &&
      err.message.includes("--backup-verified") &&
      err.message.includes("SYNTHETIC_TEST_PASSWORD")
  );
});

test("Pure-Node PKZIP and XLSX reader decodes compressed sheets, sharedStrings, and XML entities", () => {
  const innerZip = createStoredZip([
    {
      name: "xl/workbook.xml",
      data: `<?xml version="1.0"?><workbook><sheets><sheet name="PatientMedicalProfile" sheetId="1" r:id="rId1"/></sheets></workbook>`
    },
    {
      name: "xl/sharedStrings.xml",
      data: `<?xml version="1.0"?><sst><si><t>id</t></si><si><t>bloodGroup</t></si><si><t>O&#x2212; &amp; Check</t></si></sst>`,
      deflate: true
    },
    {
      name: "xl/worksheets/sheet1.xml",
      data: `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>pmp-1</t></is></c><c r="B2" t="s"><v>2</v></c></row></sheetData></worksheet>`,
      deflate: true
    }
  ]);

  const outerZip = createStoredZip([{ name: "excel/test.xlsx", data: innerZip, deflate: true }]);
  const parsedOuter = readZipArchive(outerZip);
  assert.deepEqual(parsedOuter.listEntries(), ["excel/test.xlsx"]);

  const parsedSheet = readXlsxBuffer(parsedOuter.getBuffer("excel/test.xlsx"));
  assert.equal(parsedSheet.sheetName, "PatientMedicalProfile");
  assert.deepEqual(parsedSheet.headers, ["id", "bloodGroup"]);
  assert.equal(parsedSheet.rows.length, 1);
  assert.equal(parsedSheet.rows[0].id, "pmp-1");
  assert.equal(parsedSheet.rows[0].bloodGroup, "O\u2212 & Check");
});

test("Password helper validates env var without exposing secrets and generates compatible bcryptjs hashes", async () => {
  assert.throws(() => getSyntheticPasswordConfig({}), SyntheticPasswordError);
  assert.throws(() => getSyntheticPasswordConfig({ SYNTHETIC_TEST_PASSWORD: "short" }), SyntheticPasswordError);
  assert.throws(
    () => getSyntheticPasswordConfig({ SYNTHETIC_TEST_PASSWORD: "ValidPassword123!", SYNTHETIC_BCRYPT_ROUNDS: "4" }),
    SyntheticPasswordError
  );

  const hash = await generateSyntheticPasswordHash({
    SYNTHETIC_TEST_PASSWORD: "ValidSyntheticPassword#2026",
    SYNTHETIC_BCRYPT_ROUNDS: "10"
  });
  assert.match(hash, /^\$2[aby]\$10\$/);
  assert.equal(await verifySyntheticPasswordHash("ValidSyntheticPassword#2026", hash), true);
  assert.equal(await verifySyntheticPasswordHash("WrongPassword", hash), false);
});

test("Validation & transformation filter synthetic users, cascade conflicts, normalize fields, remap catalogs, and mark documents METADATA_ONLY", () => {
  const dataset = buildMinimalFixtureDataset();
  const snapshot = createEmptySnapshot(REQUIRED_TARGET_DB);
  snapshot.bedCategoryByCode.set("GENERAL", "db-bc-general-uuid");
  snapshot.specializationByName.set("Cardiology", "db-spec-cardio-uuid");
  snapshot.doctorIds.add("dr-priya");
  snapshot.hospitalIds.add("district-general");
  snapshot.cityIds.add("bengaluru");

  // Pre-seed conflict for synthetic-patient-00002's email and idempotent match for synthetic-patient-00003
  snapshot.userIds.add("other-real-user");
  snapshot.userEmails.add("existing.conflict@example.test");
  snapshot.userEmailToId.set("existing.conflict@example.test", "other-real-user");

  snapshot.userIds.add("synthetic-patient-00003");
  snapshot.userEmails.add("synthetic.patient.00003@example.test");
  snapshot.userEmailToId.set("synthetic.patient.00003@example.test", "synthetic-patient-00003");
  snapshot.userMobiles.add("+919000100003");
  snapshot.userMobileToId.set("+919000100003", "synthetic-patient-00003");

  const inspection = inspectDataset(dataset);
  assert.equal(inspection.userBreakdown.syntheticIncluded, 3);
  assert.equal(inspection.userBreakdown.baselineExcluded, 1);

  const validation = validateDataset(dataset, snapshot);
  assert.equal(validation.valid, true);
  assert.equal(validation.summary.eligibleSyntheticUsers, 2); // 00001 (new) + 00003 (idempotent existing)
  assert.equal(validation.summary.skippedConflictSyntheticUsers, 1); // 00002 email conflict
  assert.equal(validation.summary.excludedBaselineUsers, 1);
  assert.equal(validation.conflicts.orphanReferences.bedAvailabilityUpdatedBy, 1);

  const transformed = transformDataset(dataset, snapshot);

  // Catalog remapping preserves target UUIDs
  assert.equal(transformed.idMappings.BedCategory["excel-bc-general"], "db-bc-general-uuid");
  assert.equal(transformed.idMappings.Specialization["excel-spec-cardio"], "db-spec-cardio-uuid");

  // Only synthetic-patient-00001 inserted into User (00002 conflict skipped, 00003 idempotent skipped, baseline excluded)
  assert.equal(transformed.records.User.length, 1);
  assert.equal(transformed.records.User[0].id, "synthetic-patient-00001");
  assert.equal(transformed.records.User[0].mobile, "+919000100001");
  assert.equal(transformed.records.User[0].passwordHash, null);

  // UserProfile: 00001 + 00003 inserted, 00002 cascade-skipped, baseline excluded
  assert.equal(transformed.records.UserProfile.length, 2);
  assert.equal(transformed.skipReasons.UserProfile.CASCADE_SKIP_USER_CONFLICT, 1);
  assert.equal(transformed.skipReasons.UserProfile.EXCLUDED_NON_SYNTHETIC_BASELINE, 1);

  // PatientMedicalProfile: Unicode minus normalized, unsupported columns stripped cleanly
  assert.equal(transformed.records.PatientMedicalProfile.length, 1);
  assert.equal(transformed.records.PatientMedicalProfile[0].bloodGroup, "O-");
  assert.equal(transformed.records.PatientMedicalProfile[0].emergencyContactPhone, "+919000200001");
  assert.equal(transformed.records.PatientMedicalProfile[0].currentMedications, undefined);
  assert.equal(transformed.sanitization.bloodGroupsNormalizedCount, 1);
  assert.equal(transformed.sanitization.droppedUnsupportedFieldsReport.currentMedications.syntheticNonEmptyDropped, 1);
  assert.equal(normalizeBloodGroup("O\u2212"), "O-");

  // MedicalDocument: marked METADATA_ONLY with null encryption fields & non-disk storage prefix
  assert.equal(transformed.records.MedicalDocument.length, 1);
  assert.equal(transformed.records.MedicalDocument[0].accessLevel, "METADATA_ONLY");
  assert.equal(transformed.records.MedicalDocument[0].storagePath, "metadata-only/synthetic/md-1.pdf");
  assert.equal(transformed.records.MedicalDocument[0].encryptionAlgorithm, null);
  assert.equal(transformed.records.MedicalDocument[0].wrappedDek, null);

  // Cascade conflict removed mr-2, rx-2, md-2, ap-2
  assert.equal(transformed.records.MedicalRecord.length, 1);
  assert.equal(transformed.records.Prescription.length, 1);
  assert.equal(transformed.records.AppointmentRequest.length, 1);
  assert.equal(transformed.skipReasons.AuditLog.PRESERVED_EXISTING_BASELINE_NO_OVERWRITE, 1);
  assert.equal(transformed.skipReasons.MedicalRecordAccess.PRESERVED_EXISTING_BASELINE_NO_OVERWRITE, 1);
});

test("runSyntheticImport executes dry-run with zero writes and refuses --execute in Phase 2", async () => {
  const dataset = buildMinimalFixtureDataset();
  const report = await runSyntheticImport(
    {
      mode: "dry-run",
      noDb: true,
      targetDb: REQUIRED_TARGET_DB,
      batchSize: 500
    },
    { dataset, env: {} }
  );

  assert.equal(report.status, "DRY_RUN_COMPLETE");
  assert.equal(report.preparationPhaseLock, true);
  assert.equal(report.passwordReadiness.configured, false);
  assert.equal(report.plannedInserts.User, 3);
  assert.equal(report.sanitization.metadataOnlyDocumentsCount, 2);

  await assert.rejects(
    () =>
      runSyntheticImport(
        {
          mode: "execute",
          noDb: true,
          targetDb: REQUIRED_TARGET_DB,
          confirmToken: REQUIRED_CONFIRM_TOKEN,
          runId: "test-run-01",
          backupVerified: "fake.dump",
          batchSize: 500
        },
        {
          dataset,
          env: {
            DATABASE_URL: `postgresql://u:p@localhost:5432/${REQUIRED_TARGET_DB}`,
            SYNTHETIC_TEST_PASSWORD: "ValidSyntheticPassword#2026"
          },
          fsModule: { statSync: () => ({ isFile: () => true, size: 1024 }) }
        }
      ),
    (err) => err instanceof ExecutionBlockedError
  );
});

test("Unlocked batch writer mock respects dependency order, strict createMany without skipDuplicates, and rollback scoping", async () => {
  const dataset = buildMinimalFixtureDataset();
  const snapshot = createEmptySnapshot(REQUIRED_TARGET_DB);
  snapshot.source = "postgresql-readonly";
  snapshot.doctorIds.add("dr-priya");
  snapshot.hospitalIds.add("district-general");
  snapshot.cityIds.add("bengaluru");

  const callOrder = [];
  const fakeDelegate = (model) => ({
    createMany: async (params) => {
      callOrder.push({ model, count: params.data.length, hasSkipDuplicates: Object.hasOwn(params, "skipDuplicates") });
      if (model === "User") {
        for (const row of params.data) {
          assert.match(row.passwordHash, /^\$2[aby]\$10\$/);
        }
      }
      return { count: params.data.length };
    }
  });

  const fakePrisma = {
    $transaction: async (fn) =>
      fn({
        user: fakeDelegate("User"),
        userProfile: fakeDelegate("UserProfile"),
        patientMedicalProfile: fakeDelegate("PatientMedicalProfile"),
        medicalRecord: fakeDelegate("MedicalRecord"),
        medicalDocument: fakeDelegate("MedicalDocument"),
        prescription: fakeDelegate("Prescription"),
        appointmentRequest: fakeDelegate("AppointmentRequest")
      })
  };

  const result = await runSyntheticImport(
    {
      mode: "execute",
      explicitTargetDb: true,
      targetDb: REQUIRED_TARGET_DB,
      confirmToken: REQUIRED_CONFIRM_TOKEN,
      runId: "unit-mock-run-01",
      backupVerified: "mock.dump",
      batchSize: 2
    },
    {
      dataset,
      dbSnapshot: snapshot,
      prisma: fakePrisma,
      preparationPhaseLock: false,
      env: {
        DATABASE_URL: `postgresql://u:p@localhost:5432/${REQUIRED_TARGET_DB}`,
        SYNTHETIC_TEST_PASSWORD: "ValidSyntheticPassword#2026"
      },
      fsModule: { statSync: () => ({ isFile: () => true, size: 2048 }), writeFileSync: () => {} }
    }
  );

  assert.equal(result.status, "EXECUTE_COMPLETE");
  assert.equal(result.transactionSemantics, "PER_BATCH_ATOMIC_NOT_GLOBALLY_ATOMIC");
  assert.equal(JSON.stringify(result).includes("ValidSyntheticPassword#2026"), false);

  const insertedModels = callOrder.map((c) => c.model);
  // First User batch has 2, second has 1 (batchSize = 2)
  assert.equal(insertedModels[0], "User");
  assert.equal(insertedModels[1], "User");
  const distinctOrder = Array.from(new Set(insertedModels));
  assert.deepEqual(distinctOrder, SYNTHETIC_INSERT_ORDER);
  assert.equal(callOrder.every((c) => c.hasSkipDuplicates === false), true);

  const rollback = buildScopedRollbackPlan();
  assert.equal(rollback.readOnly, true);
  assert.equal(rollback.reverseDependencyOrder[0], "AmbulanceRequest");
  assert.equal(rollback.reverseDependencyOrder[1], "AppointmentRequest");
  assert.equal(rollback.reverseDependencyOrder[rollback.reverseDependencyOrder.length - 1], "User");
  assert.ok(rollback.sqlStatements.some((s) => s.includes("DELETE FROM ambulance_requests WHERE \"patientId\" LIKE 'synthetic-patient-%';")));
  assert.ok(rollback.sqlStatements.some((s) => s.includes("AND \"email\" LIKE '%@example.test' AND \"role\" = 'PATIENT'")));
});

test("Health Vault marks METADATA_ONLY documents unavailable and blocks downloads with 409 after authorization", async () => {
  const formattedMeta = medicalRecordRepository.formatDocumentRow({
    id: "md-meta-1",
    title: "Synthetic Lab Summary",
    category: "Lab Report",
    uploadedAt: new Date("2026-12-02T00:00:00Z"),
    fileSize: "120 KB",
    mimeType: "application/pdf",
    accessLevel: "METADATA_ONLY",
    storagePath: "metadata-only/synthetic/md-meta-1.pdf",
    encryptionAlgorithm: null
  });
  assert.equal(formattedMeta.access, "Metadata Only");
  assert.equal(formattedMeta.encrypted, false);
  assert.equal(formattedMeta.fileAvailable, false);
  assert.equal(formattedMeta.availabilityReason, "METADATA_ONLY_NO_FILE");

  const formattedProtected = medicalRecordRepository.formatDocumentRow({
    id: "md-prot-1",
    title: "Uploaded ECG",
    category: "Lab Report",
    uploadedAt: new Date("2026-12-02T00:00:00Z"),
    fileSize: "40 KB",
    mimeType: "application/pdf",
    accessLevel: "PROTECTED",
    storagePath: "11111111-1111-1111-1111-111111111111.pdf",
    encryptionAlgorithm: "aes-256-gcm"
  });
  assert.equal(formattedProtected.access, "Protected");
  assert.equal(formattedProtected.encrypted, true);
  assert.equal(formattedProtected.fileAvailable, true);

  // Test downloadDocument refuses authorized owner cleanly with 409 and rejects unauthorized with 403
  const prisma = getPrisma();
  const origDocFind = prisma.medicalDocument.findUnique;
  const origAuditCreate = prisma.auditLog.create;
  try {
    prisma.medicalDocument.findUnique = async () => ({
      id: "md-meta-1",
      patientId: "synthetic-patient-00001",
      title: "Synthetic Lab Summary",
      category: "Lab Report",
      storagePath: "metadata-only/synthetic/md-meta-1.pdf",
      mimeType: "application/pdf",
      accessLevel: "METADATA_ONLY"
    });
    prisma.auditLog.create = async () => ({ id: "audit-stub" });

    const makeRes = () => {
      const out = { statusCode: 200, body: null };
      out.status = (code) => {
        out.statusCode = code;
        return out;
      };
      out.json = (payload) => {
        out.body = payload;
        return out;
      };
      return out;
    };

    const unauthRes = makeRes();
    await medicalRecordController.downloadDocument(
      { params: { id: "md-meta-1" }, user: { id: "other-patient", role: "PATIENT" }, headers: {} },
      unauthRes,
      (err) => { throw err; }
    );
    assert.equal(unauthRes.statusCode, 403);

    const ownerRes = makeRes();
    await medicalRecordController.downloadDocument(
      { params: { id: "md-meta-1" }, user: { id: "synthetic-patient-00001", role: "PATIENT" }, headers: {} },
      ownerRes,
      (err) => { throw err; }
    );
    assert.equal(ownerRes.statusCode, 409);
    assert.equal(ownerRes.body.success, false);
    assert.match(ownerRes.body.message, /metadata-only/i);
  } finally {
    prisma.medicalDocument.findUnique = origDocFind;
    prisma.auditLog.create = origAuditCreate;
  }
});

test("Validation rejects missing live DB FKs even when present in Excel catalog, while allowing --no-db offline mode", () => {
  const dataset = buildMinimalFixtureDataset();

  // Live DB snapshot is missing 'dr-priya' and 'district-general' even though Excel sheets contain them
  const liveSnapshot = createEmptySnapshot(REQUIRED_TARGET_DB);
  liveSnapshot.source = "postgresql-readonly";
  liveSnapshot.cityIds.add("bengaluru");

  const liveRes = validateDataset(dataset, liveSnapshot);
  assert.equal(liveRes.validationMode, "live-db-strict");
  assert.equal(liveRes.valid, false);
  assert.equal(liveRes.conflicts.orphanReferences.syntheticMissingDoctor > 0, true);
  assert.equal(liveRes.conflicts.orphanReferences.syntheticMissingHospital > 0, true);

  // Offline --no-db mode resolves catalog FKs from source sheets cleanly
  const offlineSnapshot = createEmptySnapshot(REQUIRED_TARGET_DB);
  const offlineRes = validateDataset(dataset, offlineSnapshot);
  assert.equal(offlineRes.validationMode, "offline-no-db");
  assert.equal(offlineRes.valid, true);
});

test("Validation catches duplicate child IDs, duplicate userIds, DB child uniqueness collisions, VARCHAR bounds, invalid JSON, and bad dates", () => {
  const dataset = buildMinimalFixtureDataset();
  const snapshot = createEmptySnapshot(REQUIRED_TARGET_DB);

  // Inject duplicate UserProfile.id & duplicate UserProfile.userId + overlong pinCode + bad DOB
  dataset.workbooks["user_profiles.xlsx"].rows.push({
    id: "up-1",
    userId: "synthetic-patient-00001",
    fullName: "Duplicate Profile",
    dateOfBirth: "not-a-date",
    gender: "Female",
    address: "Addr",
    pinCode: "1234567890123", // > VarChar(10)
    profilePhotoUrl: "",
    preferredLanguage: "en",
    createdAt: "2026-12-02T00:00:00Z",
    updatedAt: "2026-12-02T00:00:00Z"
  });

  // Inject invalid JSON detailsJson & invalid prescribedDate
  dataset.workbooks["medical_records.xlsx"].rows[0].detailsJson = "{not-valid-json";
  dataset.workbooks["prescriptions.xlsx"].rows[0].prescribedDate = "invalid-date-str";

  // Inject DB PK collision on PatientMedicalProfile for a brand new user
  snapshot.patientMedicalProfileIds.add("pmp-1");
  snapshot.patientMedicalProfileUserIds.add("some-other-user");
  snapshot.patientMedicalProfileIdByUserId.set("some-other-user", "pmp-1");

  const res = validateDataset(dataset, snapshot);
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.includes("Duplicate UserProfile.id")));
  assert.ok(res.errors.some((e) => e.includes("Duplicate UserProfile.userId")));
  assert.ok(res.errors.some((e) => e.includes("PatientMedicalProfile.id 'pmp-1'")));
  assert.ok(res.errors.some((e) => e.includes("VarChar(10)")));
  assert.ok(res.errors.some((e) => e.includes("invalid detailsJson")));
  assert.ok(res.errors.some((e) => e.includes("unparseable date")));
});

test("Strict batch writer fails immediately on batch count mismatch and writes accurate recovery manifest without marking failed IDs", async () => {
  const dataset = buildMinimalFixtureDataset();
  const snapshot = createEmptySnapshot(REQUIRED_TARGET_DB);
  snapshot.source = "postgresql-readonly";
  snapshot.cityIds.add("bengaluru");
  snapshot.hospitalIds.add("district-general");
  snapshot.doctorIds.add("dr-priya");

  let userBatchAttempt = 0;
  let profileCalled = false;
  let writtenManifest = null;

  const fakePrisma = {
    $transaction: async (fn) =>
      fn({
        user: {
          createMany: async ({ data }) => {
            userBatchAttempt++;
            // Batch 1 (size 2) succeeds cleanly; Batch 2 (size 1) returns mismatched count 0
            return { count: userBatchAttempt === 1 ? data.length : 0 };
          }
        },
        userProfile: {
          createMany: async () => {
            profileCalled = true;
            return { count: 0 };
          }
        }
      })
  };

  await assert.rejects(
    () =>
      runSyntheticImport(
        {
          mode: "execute",
          explicitTargetDb: true,
          targetDb: REQUIRED_TARGET_DB,
          confirmToken: REQUIRED_CONFIRM_TOKEN,
          runId: "mismatch-recovery-test",
          backupVerified: "mock.dump",
          batchSize: 2,
          manifestOut: "mock-manifest.json"
        },
        {
          dataset,
          dbSnapshot: snapshot,
          prisma: fakePrisma,
          preparationPhaseLock: false,
          env: {
            DATABASE_URL: `postgresql://u:p@localhost:5432/${REQUIRED_TARGET_DB}`,
            SYNTHETIC_TEST_PASSWORD: "ValidSyntheticPassword#2026"
          },
          fsModule: {
            statSync: () => ({ isFile: () => true, size: 2048 }),
            writeFileSync: (_path, content) => {
              writtenManifest = JSON.parse(content);
            }
          }
        }
      ),
    (err) => err instanceof BatchInsertMismatchError && err.recoveryState.completedBatches.length === 1
  );

  assert.equal(profileCalled, false, "Must abort before dependent child models when parent batch mismatches");
  assert.ok(writtenManifest);
  assert.equal(writtenManifest.status, "FAILED_MID_RUN");
  assert.equal(writtenManifest.transactionSemantics, "PER_BATCH_ATOMIC_NOT_GLOBALLY_ATOMIC");
  assert.equal(writtenManifest.insertedCounts.User, 2);
  assert.deepEqual(writtenManifest.manifestIds.User, ["synthetic-patient-00001", "synthetic-patient-00002"]);
  assert.equal(writtenManifest.failedBatch.model, "User");
  assert.equal(writtenManifest.failedBatch.batchIndex, 2);
});

test("Execution config enforces explicit --target-db, rejects --resume-idempotent, handles URI/trailing-slash DB URLs, and hides password length", () => {
  // Missing --target-db on --execute CLI is refused cleanly
  const noTargetArgs = parseCliArgs([
    "--execute",
    `--confirm-token=${REQUIRED_CONFIRM_TOKEN}`,
    "--run-id=no-target-01",
    "--backup-verified=backup.dump"
  ]);
  assert.equal(noTargetArgs.explicitTargetDb, false);
  assert.throws(
    () =>
      validateExecutionGuards(
        noTargetArgs,
        {
          DATABASE_URL: `postgresql://u:p@localhost:5432/${REQUIRED_TARGET_DB}`,
          SYNTHETIC_TEST_PASSWORD: "ValidSyntheticPassword#2026"
        },
        {
          fsModule: { statSync: () => ({ isFile: () => true, size: 1024 }) },
          preparationPhaseLock: false
        }
      ),
    (err) => err instanceof ExecutionBlockedError && err.message.includes("--target-db=caresphere_dev_db must be explicitly supplied")
  );

  // --resume-idempotent is strictly disabled
  assert.throws(() => parseCliArgs(["--execute", "--resume-idempotent"]), /--resume-idempotent is disabled/);

  // URI-encoded DB name & trailing slashes resolve cleanly; invalid protocols & multi-paths fail
  const trailing = parseDatabaseTarget("postgresql://u:sec@localhost:5432/caresphere_dev_db/?schema=public");
  assert.equal(trailing.valid, true);
  assert.equal(trailing.database, "caresphere_dev_db");

  const encoded = parseDatabaseTarget("postgres://u:sec@localhost:5432/caresphere%5Fdev%5Fdb");
  assert.equal(encoded.valid, true);
  assert.equal(encoded.database, "caresphere_dev_db");

  assert.equal(parseDatabaseTarget("mysql://u:sec@localhost:3306/caresphere_dev_db").valid, false);
  assert.equal(parseDatabaseTarget("postgresql://u:sec@localhost:5432/a/b").valid, false);

  // Password config omits length and keeps _secret non-enumerable
  const pwCfg = getSyntheticPasswordConfig({ SYNTHETIC_TEST_PASSWORD: "ValidSyntheticPassword#2026" });
  const serialized = JSON.stringify(pwCfg);
  assert.equal(pwCfg.configured, true);
  assert.equal(pwCfg.meetsMinLength, true);
  assert.equal("length" in pwCfg, false);
  assert.equal(serialized.includes("ValidSyntheticPassword#2026"), false);
});

test("Test database isolation helper refuses caresphere_dev_db and enforces isolated TEST_DATABASE_URL", () => {
  assert.throws(
    () => assertIsolatedTestDatabase({ DATABASE_URL: "postgresql://postgres:pw@localhost:5432/caresphere_dev_db" }),
    (err) => err instanceof TestDatabaseIsolationError && err.message.includes("caresphere_dev_db")
  );

  assert.throws(
    () => assertIsolatedTestDatabase({ TEST_DATABASE_URL: "postgresql://postgres:pw@localhost:5432/prod_db" }),
    (err) => err instanceof TestDatabaseIsolationError && err.message.includes("must include 'test'")
  );

  const ok = assertIsolatedTestDatabase({
    DATABASE_URL: "postgresql://postgres:pw@localhost:5432/caresphere_dev_db",
    TEST_DATABASE_URL: "postgresql://postgres:pw@localhost:5432/caresphere_test_db?schema=public"
  });
  assert.equal(ok.target.database, "caresphere_test_db");
  assert.equal(resolveTestDatabaseUrl({ TEST_DATABASE_URL: "postgres://u:p@localhost/caresphere_test_db/" }).target.database, "caresphere_test_db");

  // initializeTestDatabaseEnvironment loads .env.test safely and overrides dev DATABASE_URL in memory
  const mockEnv = {
    DATABASE_URL: "postgresql://postgres:pw@localhost:5432/caresphere_dev_db?schema=public"
  };
  const fakeFs = {
    existsSync: () => true,
    readFileSync: () => 'TEST_DATABASE_URL="postgresql://postgres:pw@localhost:5432/caresphere_test_db?schema=public"\n'
  };
  const resolvedInfo = initializeTestDatabaseEnvironment({
    env: mockEnv,
    envTestPath: "mock/.env.test",
    fsModule: fakeFs
  });
  assert.equal(resolvedInfo.database, "caresphere_test_db");
  assert.equal(mockEnv.NODE_ENV, "test");
  assert.equal(mockEnv.DATABASE_URL.includes("/caresphere_test_db"), true);
});
