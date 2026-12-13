"use strict";

const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const { normalizeMobileNumber } = require("../../src/services/otpService");
const { getPrisma, disconnectDatabase } = require("../../src/config/database");
const {
  DEFAULT_ZIP_PATH,
  REQUIRED_TARGET_DB,
  SYNTHETIC_USER_ID_REGEX,
  SYNTHETIC_EMAIL_REGEX,
  METADATA_ONLY_ACCESS_LEVEL,
  METADATA_ONLY_STORAGE_PREFIX,
  UNSUPPORTED_PATIENT_MEDICAL_PROFILE_COLUMNS,
  parseCliArgs
} = require("./lib/config");
const { loadDatasetFromZip } = require("./lib/zipXlsxReader");
const { createEmptySnapshot, loadDatabaseSnapshot } = require("./lib/dbSnapshot");

function normalizeBoolean(raw) {
  if (typeof raw === "boolean") return raw;
  const s = String(raw || "").trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes";
}

function normalizeNullableDate(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const d = new Date(String(raw).trim());
  return Number.isNaN(d.getTime()) ? null : d;
}

function normalizeRequiredDate(raw, fallbackDate = new Date()) {
  const d = normalizeNullableDate(raw);
  return d || fallbackDate;
}

function normalizeBloodGroup(raw) {
  if (raw === undefined || raw === null) return null;
  const cleaned = String(raw).trim().replace(/\u2212/g, "-");
  return cleaned === "" ? null : cleaned;
}

function normalizeSyntheticPhone(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  const norm = normalizeMobileNumber(trimmed);
  return norm.valid ? norm.canonical : trimmed;
}

/**
 * Deterministically transforms and sanitizes excel.zip rows for additive import into caresphere_dev_db.
 * - Strictly preserves existing records (never schedules updates/overwrites).
 * - Filters exclusively to synthetic-patient-* + @example.test accounts.
 * - Cascades skips cleanly from conflicting users to dependent child rows.
 * - Leaves User.passwordHash unset (null placeholder) until runtime hashing at gated execution time.
 */
function transformDataset(dataset, dbSnapshot = createEmptySnapshot()) {
  const idMappings = {
    City: {},
    BedCategory: {},
    Specialization: {},
    Hospital: {},
    Doctor: {},
    BloodBank: {},
    Medicine: {},
    AmbulanceProvider: {},
    Ambulance: {},
    User: {}
  };

  // Resolve baseline catalog IDs (map source -> existing DB ID; never overwrite)
  for (const c of dataset.workbooks["cities.xlsx"]?.rows || []) {
    const id = String(c.id || "").trim();
    idMappings.City[id] = id;
  }
  for (const h of dataset.workbooks["hospitals.xlsx"]?.rows || []) {
    const id = String(h.id || "").trim();
    idMappings.Hospital[id] = id;
  }
  for (const d of dataset.workbooks["doctors.xlsx"]?.rows || []) {
    const id = String(d.id || "").trim();
    idMappings.Doctor[id] = id;
  }
  for (const bb of dataset.workbooks["blood_banks.xlsx"]?.rows || []) {
    const id = String(bb.id || "").trim();
    idMappings.BloodBank[id] = id;
  }
  for (const m of dataset.workbooks["medicines.xlsx"]?.rows || []) {
    const id = String(m.id || "").trim();
    idMappings.Medicine[id] = id;
  }
  for (const ap of dataset.workbooks["ambulance_providers.xlsx"]?.rows || []) {
    const id = String(ap.id || "").trim();
    idMappings.AmbulanceProvider[id] = id;
  }
  for (const a of dataset.workbooks["ambulances.xlsx"]?.rows || []) {
    const id = String(a.id || "").trim();
    idMappings.Ambulance[id] = id;
  }
  for (const bc of dataset.workbooks["bed_categories.xlsx"]?.rows || []) {
    const code = String(bc.code || "").trim();
    idMappings.BedCategory[bc.id] = dbSnapshot.bedCategoryByCode.get(code) || bc.id;
  }
  for (const sp of dataset.workbooks["specializations.xlsx"]?.rows || []) {
    const name = String(sp.name || "").trim();
    idMappings.Specialization[sp.id] = dbSnapshot.specializationByName.get(name) || sp.id;
  }

  const skipReasons = {};
  const skipSamples = {};
  const recordSkip = (model, sourceId, reason) => {
    if (!skipReasons[model]) skipReasons[model] = {};
    skipReasons[model][reason] = (skipReasons[model][reason] || 0) + 1;
    if (!skipSamples[model]) skipSamples[model] = [];
    if (skipSamples[model].length < 25) {
      skipSamples[model].push({ sourceId, reason });
    }
  };

  // 1. Users: filter strictly to synthetic-patient-* & @example.test & PATIENT
  const usersToInsert = [];
  const validSyntheticUserIds = new Set(); // Users eligible to anchor child rows (new or idempotent existing)
  const conflictUserIds = new Set();
  const excludedBaselineUserIds = new Set();

  for (const row of dataset.workbooks["users.xlsx"]?.rows || []) {
    const id = String(row.id || "").trim();
    const email = String(row.email || "").trim().toLowerCase();
    const role = String(row.role || "").trim();
    const isSynthetic =
      SYNTHETIC_USER_ID_REGEX.test(id) &&
      SYNTHETIC_EMAIL_REGEX.test(email) &&
      role === "PATIENT";

    if (!isSynthetic) {
      excludedBaselineUserIds.add(id);
      recordSkip("User", id, "EXCLUDED_NON_SYNTHETIC_BASELINE");
      continue;
    }

    const norm = normalizeMobileNumber(String(row.mobile || "").trim());
    if (!norm.valid) {
      conflictUserIds.add(id);
      recordSkip("User", id, "INVALID_MOBILE_FORMAT");
      continue;
    }

    const emailOwnerId = dbSnapshot.userEmailToId.get(email) || null;
    const mobileOwnerId =
      dbSnapshot.userMobileToId.get(norm.canonical) ||
      norm.candidates.map((c) => dbSnapshot.userMobileToId.get(c)).find(Boolean) ||
      null;

    if (dbSnapshot.userIds.has(id)) {
      if ((emailOwnerId && emailOwnerId !== id) || (mobileOwnerId && mobileOwnerId !== id)) {
        conflictUserIds.add(id);
        recordSkip("User", id, "CONFLICT_EXISTING_ID_KEY_MISMATCH");
      } else {
        idMappings.User[id] = id;
        validSyntheticUserIds.add(id);
        recordSkip("User", id, "SKIP_ALREADY_EXISTS_IDEMPOTENT");
      }
      continue;
    }

    if (emailOwnerId) {
      conflictUserIds.add(id);
      recordSkip("User", id, "CONFLICT_EMAIL_EXISTS_IN_DB");
      continue;
    }

    if (mobileOwnerId) {
      conflictUserIds.add(id);
      recordSkip("User", id, "CONFLICT_MOBILE_EXISTS_IN_DB");
      continue;
    }

    idMappings.User[id] = id;
    validSyntheticUserIds.add(id);

    const cityId = String(row.cityId || "").trim();
    usersToInsert.push({
      id,
      email,
      mobile: norm.canonical,
      // Intentionally omitted here so no credential/hash is embedded in reports;
      // runtime import injects bcryptjs hash from SYNTHETIC_TEST_PASSWORD.
      passwordHash: null,
      role: "PATIENT",
      cityId: cityId ? (idMappings.City[cityId] || cityId) : null,
      isVerified: normalizeBoolean(row.isVerified),
      tokenVersion: 0,
      createdAt: normalizeRequiredDate(row.createdAt),
      updatedAt: normalizeRequiredDate(row.updatedAt)
    });
  }

  // 2. UserProfiles
  const userProfilesToInsert = [];
  for (const row of dataset.workbooks["user_profiles.xlsx"]?.rows || []) {
    const id = String(row.id || "").trim();
    const userId = String(row.userId || "").trim();
    if (excludedBaselineUserIds.has(userId) || !validSyntheticUserIds.has(userId)) {
      recordSkip("UserProfile", id, conflictUserIds.has(userId) ? "CASCADE_SKIP_USER_CONFLICT" : "EXCLUDED_NON_SYNTHETIC_BASELINE");
      continue;
    }
    if (dbSnapshot.userProfileUserIds.has(userId)) {
      recordSkip("UserProfile", id, "SKIP_ALREADY_EXISTS_IDEMPOTENT");
      continue;
    }
    userProfilesToInsert.push({
      id,
      userId,
      fullName: String(row.fullName || "").trim(),
      dateOfBirth: normalizeNullableDate(row.dateOfBirth),
      gender: row.gender ? String(row.gender).trim() : null,
      address: String(row.address || "").trim(),
      pinCode: String(row.pinCode || "").trim(),
      profilePhotoUrl: row.profilePhotoUrl ? String(row.profilePhotoUrl).trim() : null,
      preferredLanguage: String(row.preferredLanguage || "en").trim() || "en",
      createdAt: normalizeRequiredDate(row.createdAt),
      updatedAt: normalizeRequiredDate(row.updatedAt)
    });
  }

  // 3. PatientMedicalProfiles (strip unsupported columns, normalize O− -> O- and emergency phone)
  const patientMedicalProfilesToInsert = [];
  const droppedUnsupportedFieldsReport = {};
  for (const col of UNSUPPORTED_PATIENT_MEDICAL_PROFILE_COLUMNS) {
    droppedUnsupportedFieldsReport[col] = { syntheticNonEmptyDropped: 0, baselineNonEmptyExcluded: 0 };
  }
  let bloodGroupsNormalizedCount = 0;

  for (const row of dataset.workbooks["patient_medical_profiles.xlsx"]?.rows || []) {
    const id = String(row.id || "").trim();
    const userId = String(row.userId || "").trim();
    const isSyn = validSyntheticUserIds.has(userId);

    for (const col of UNSUPPORTED_PATIENT_MEDICAL_PROFILE_COLUMNS) {
      if (row[col] && String(row[col]).trim() !== "") {
        if (isSyn) droppedUnsupportedFieldsReport[col].syntheticNonEmptyDropped++;
        else droppedUnsupportedFieldsReport[col].baselineNonEmptyExcluded++;
      }
    }

    if (excludedBaselineUserIds.has(userId) || !isSyn) {
      recordSkip("PatientMedicalProfile", id, conflictUserIds.has(userId) ? "CASCADE_SKIP_USER_CONFLICT" : "EXCLUDED_NON_SYNTHETIC_BASELINE");
      continue;
    }
    if (dbSnapshot.patientMedicalProfileUserIds.has(userId)) {
      recordSkip("PatientMedicalProfile", id, "SKIP_ALREADY_EXISTS_IDEMPOTENT");
      continue;
    }

    if (String(row.bloodGroup || "") === "O\u2212") {
      bloodGroupsNormalizedCount++;
    }

    const emPhone = row.emergencyContactPhone ? normalizeSyntheticPhone(row.emergencyContactPhone) : null;
    patientMedicalProfilesToInsert.push({
      id,
      userId,
      bloodGroup: normalizeBloodGroup(row.bloodGroup),
      allergies: row.allergies ? String(row.allergies).trim() : null,
      chronicConditions: row.chronicConditions ? String(row.chronicConditions).trim() : null,
      emergencyContactName: row.emergencyContactName ? String(row.emergencyContactName).trim() : null,
      emergencyContactPhone: emPhone || null,
      emergencyContactRelation: row.emergencyContactRelation ? String(row.emergencyContactRelation).trim() : null,
      updatedAt: normalizeRequiredDate(row.updatedAt)
    });
  }

  // 4. MedicalRecords
  const medicalRecordsToInsert = [];
  const validMedicalRecordIds = new Set(dbSnapshot.medicalRecordIds);
  for (const row of dataset.workbooks["medical_records.xlsx"]?.rows || []) {
    const id = String(row.id || "").trim();
    const patientId = String(row.patientId || "").trim();
    if (excludedBaselineUserIds.has(patientId) || !validSyntheticUserIds.has(patientId)) {
      recordSkip("MedicalRecord", id, conflictUserIds.has(patientId) ? "CASCADE_SKIP_USER_CONFLICT" : "EXCLUDED_NON_SYNTHETIC_BASELINE");
      continue;
    }
    validMedicalRecordIds.add(id);
    if (dbSnapshot.medicalRecordIds.has(id)) {
      recordSkip("MedicalRecord", id, "SKIP_ALREADY_EXISTS_IDEMPOTENT");
      continue;
    }
    medicalRecordsToInsert.push({
      id,
      patientId,
      title: String(row.title || "").trim(),
      recordType: String(row.recordType || "").trim(),
      facilityName: String(row.facilityName || "").trim(),
      doctorName: row.doctorName ? String(row.doctorName).trim() : null,
      recordDate: normalizeRequiredDate(row.recordDate),
      summary: row.summary ? String(row.summary).trim() : null,
      detailsJson: row.detailsJson ? String(row.detailsJson) : null,
      createdAt: normalizeRequiredDate(row.createdAt),
      updatedAt: normalizeRequiredDate(row.updatedAt)
    });
  }

  // 5. MedicalDocuments (strictly metadata-only, no fake PDFs, no fabricated encryption metadata)
  const medicalDocumentsToInsert = [];
  for (const row of dataset.workbooks["medical_documents.xlsx"]?.rows || []) {
    const id = String(row.id || "").trim();
    const patientId = String(row.patientId || "").trim();
    if (excludedBaselineUserIds.has(patientId) || !validSyntheticUserIds.has(patientId)) {
      recordSkip("MedicalDocument", id, conflictUserIds.has(patientId) ? "CASCADE_SKIP_USER_CONFLICT" : "EXCLUDED_NON_SYNTHETIC_BASELINE");
      continue;
    }
    if (dbSnapshot.medicalDocumentIds.has(id)) {
      recordSkip("MedicalDocument", id, "SKIP_ALREADY_EXISTS_IDEMPOTENT");
      continue;
    }
    medicalDocumentsToInsert.push({
      id,
      patientId,
      title: String(row.title || "").trim(),
      category: String(row.category || "").trim(),
      storagePath: `${METADATA_ONLY_STORAGE_PREFIX}${id}.pdf`,
      fileSize: String(row.fileSize || "Metadata only").trim(),
      mimeType: String(row.mimeType || "application/pdf").trim(),
      accessLevel: METADATA_ONLY_ACCESS_LEVEL,
      encryptionAlgorithm: null,
      encryptionKeyId: null,
      encryptionIv: null,
      encryptionAuthTag: null,
      wrappedDek: null,
      uploadedAt: normalizeRequiredDate(row.uploadedAt)
    });
  }

  // 6. Prescriptions
  const prescriptionsToInsert = [];
  for (const row of dataset.workbooks["prescriptions.xlsx"]?.rows || []) {
    const id = String(row.id || "").trim();
    const patientId = String(row.patientId || "").trim();
    if (excludedBaselineUserIds.has(patientId) || !validSyntheticUserIds.has(patientId)) {
      recordSkip("Prescription", id, conflictUserIds.has(patientId) ? "CASCADE_SKIP_USER_CONFLICT" : "EXCLUDED_NON_SYNTHETIC_BASELINE");
      continue;
    }
    if (dbSnapshot.prescriptionIds.has(id)) {
      recordSkip("Prescription", id, "SKIP_ALREADY_EXISTS_IDEMPOTENT");
      continue;
    }
    const recordId = row.recordId ? String(row.recordId).trim() : null;
    if (recordId && !validMedicalRecordIds.has(recordId)) {
      recordSkip("Prescription", id, "ORPHAN_RECORD_FK");
      continue;
    }
    const doctorId = row.doctorId ? String(row.doctorId).trim() : null;
    prescriptionsToInsert.push({
      id,
      recordId,
      patientId,
      doctorId: doctorId ? (idMappings.Doctor[doctorId] || doctorId) : null,
      medicationName: String(row.medicationName || "").trim(),
      strength: String(row.strength || "").trim(),
      form: String(row.form || "").trim(),
      dosage: String(row.dosage || "").trim(),
      instructions: row.instructions ? String(row.instructions).trim() : null,
      status: String(row.status || "Active").trim(),
      prescribedDate: normalizeRequiredDate(row.prescribedDate)
    });
  }

  // 7. AppointmentRequests
  const appointmentRequestsToInsert = [];
  for (const row of dataset.workbooks["appointment_requests.xlsx"]?.rows || []) {
    const id = String(row.id || "").trim();
    const patientId = String(row.patientId || "").trim();
    if (excludedBaselineUserIds.has(patientId) || !validSyntheticUserIds.has(patientId)) {
      recordSkip("AppointmentRequest", id, conflictUserIds.has(patientId) ? "CASCADE_SKIP_USER_CONFLICT" : "EXCLUDED_NON_SYNTHETIC_BASELINE");
      continue;
    }
    if (dbSnapshot.appointmentRequestIds.has(id)) {
      recordSkip("AppointmentRequest", id, "SKIP_ALREADY_EXISTS_IDEMPOTENT");
      continue;
    }
    const doctorId = String(row.doctorId || "").trim();
    const hospitalId = String(row.hospitalId || "").trim();
    appointmentRequestsToInsert.push({
      id,
      patientId,
      doctorId: idMappings.Doctor[doctorId] || doctorId,
      hospitalId: idMappings.Hospital[hospitalId] || hospitalId,
      appointmentDate: normalizeRequiredDate(row.appointmentDate),
      timeSlot: String(row.timeSlot || "").trim(),
      reason: row.reason ? String(row.reason).trim() : null,
      status: String(row.status || "PENDING").trim(),
      createdAt: normalizeRequiredDate(row.createdAt),
      updatedAt: normalizeRequiredDate(row.updatedAt)
    });
  }

  // Record explicit skips for all baseline-only / empty workbooks
  for (const [wbName, modelName] of [
    ["cities.xlsx", "City"],
    ["bed_categories.xlsx", "BedCategory"],
    ["specializations.xlsx", "Specialization"],
    ["medicines.xlsx", "Medicine"],
    ["hospitals.xlsx", "Hospital"],
    ["hospital_facilities.xlsx", "HospitalFacility"],
    ["hospital_staff.xlsx", "HospitalStaff"],
    ["bed_availabilities.xlsx", "BedAvailability"],
    ["bed_availability_histories.xlsx", "BedAvailabilityHistory"],
    ["blood_banks.xlsx", "BloodBank"],
    ["blood_inventories.xlsx", "BloodInventory"],
    ["blood_inventory_histories.xlsx", "BloodInventoryHistory"],
    ["medicine_inventories.xlsx", "MedicineInventory"],
    ["medicine_inventory_histories.xlsx", "MedicineInventoryHistory"],
    ["ambulance_providers.xlsx", "AmbulanceProvider"],
    ["ambulances.xlsx", "Ambulance"],
    ["ambulance_requests.xlsx", "AmbulanceRequest"],
    ["doctors.xlsx", "Doctor"],
    ["doctor_schedules.xlsx", "DoctorSchedule"],
    ["medical_record_accesses.xlsx", "MedicalRecordAccess"],
    ["audit_logs.xlsx", "AuditLog"]
  ]) {
    const count = (dataset.workbooks[wbName]?.rows || []).length;
    if (count > 0) {
      skipReasons[modelName] = { PRESERVED_EXISTING_BASELINE_NO_OVERWRITE: count };
    }
  }

  return {
    records: {
      User: usersToInsert,
      UserProfile: userProfilesToInsert,
      PatientMedicalProfile: patientMedicalProfilesToInsert,
      MedicalRecord: medicalRecordsToInsert,
      MedicalDocument: medicalDocumentsToInsert,
      Prescription: prescriptionsToInsert,
      AppointmentRequest: appointmentRequestsToInsert
    },
    idMappings,
    sanitization: {
      bloodGroupsNormalizedCount,
      droppedUnsupportedFieldsReport,
      metadataOnlyDocumentsCount: medicalDocumentsToInsert.length
    },
    skipReasons,
    skipSamples,
    counts: {
      toInsert: {
        User: usersToInsert.length,
        UserProfile: userProfilesToInsert.length,
        PatientMedicalProfile: patientMedicalProfilesToInsert.length,
        MedicalRecord: medicalRecordsToInsert.length,
        MedicalDocument: medicalDocumentsToInsert.length,
        Prescription: prescriptionsToInsert.length,
        AppointmentRequest: appointmentRequestsToInsert.length,
        total:
          usersToInsert.length +
          userProfilesToInsert.length +
          patientMedicalProfilesToInsert.length +
          medicalRecordsToInsert.length +
          medicalDocumentsToInsert.length +
          prescriptionsToInsert.length +
          appointmentRequestsToInsert.length
      }
    }
  };
}

if (require.main === module) {
  (async () => {
    let prisma = null;
    try {
      const args = parseCliArgs(process.argv.slice(2));
      const dataset = loadDatasetFromZip(args.zipPath || DEFAULT_ZIP_PATH);
      let snapshot;
      if (args.noDb) {
        snapshot = createEmptySnapshot(args.targetDb || REQUIRED_TARGET_DB);
      } else {
        prisma = getPrisma();
        snapshot = await loadDatabaseSnapshot({ prisma, targetDb: args.targetDb || REQUIRED_TARGET_DB });
      }
      const transformed = transformDataset(dataset, snapshot);
      const safeSummary = {
        dbSnapshotSource: snapshot.source,
        toInsertCounts: transformed.counts.toInsert,
        sanitization: transformed.sanitization,
        skipReasons: transformed.skipReasons,
        catalogIdMappingsCount: {
          City: Object.keys(transformed.idMappings.City).length,
          BedCategory: Object.keys(transformed.idMappings.BedCategory).length,
          Specialization: Object.keys(transformed.idMappings.Specialization).length,
          Hospital: Object.keys(transformed.idMappings.Hospital).length,
          Doctor: Object.keys(transformed.idMappings.Doctor).length,
          UserSynthetic: Object.keys(transformed.idMappings.User).length
        }
      };
      console.log(JSON.stringify(safeSummary, null, 2));
    } catch (err) {
      console.error("[transform-dataset] Error:", err.message);
      process.exitCode = 1;
    } finally {
      if (prisma) await disconnectDatabase().catch(() => {});
    }
  })();
}

module.exports = {
  transformDataset,
  normalizeBloodGroup,
  normalizeSyntheticPhone,
  normalizeBoolean,
  normalizeNullableDate
};
