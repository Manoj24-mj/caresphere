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
  ALLOWED_PRISMA_ENUMS,
  MODEL_VARCHAR_LIMITS,
  WORKBOOK_TO_PRISMA_MAP,
  parseCliArgs
} = require("./lib/config");
const { loadDatasetFromZip } = require("./lib/zipXlsxReader");
const { createEmptySnapshot, loadDatabaseSnapshot } = require("./lib/dbSnapshot");

const REQUIRED_WORKBOOK_HEADERS = Object.freeze({
  "cities.xlsx": ["id", "name", "state", "district", "status"],
  "bed_categories.xlsx": ["id", "code", "name"],
  "specializations.xlsx": ["id", "name"],
  "medicines.xlsx": ["id", "name", "strength", "dosageForm"],
  "users.xlsx": ["id", "email", "mobile", "passwordHash", "role", "cityId", "isVerified"],
  "user_profiles.xlsx": ["id", "userId", "fullName", "address", "pinCode", "preferredLanguage"],
  "hospitals.xlsx": ["id", "cityId", "name", "hospitalType", "address", "locationArea", "phone"],
  "doctors.xlsx": ["id", "hospitalId", "specializationId", "name", "qualification", "department", "workingHours"],
  "patient_medical_profiles.xlsx": ["id", "userId", "bloodGroup"],
  "medical_records.xlsx": ["id", "patientId", "title", "recordType", "facilityName", "recordDate"],
  "prescriptions.xlsx": ["id", "recordId", "patientId", "doctorId", "medicationName", "strength", "form", "dosage", "status"],
  "medical_documents.xlsx": ["id", "patientId", "title", "category", "storagePath", "fileSize", "mimeType", "accessLevel"],
  "appointment_requests.xlsx": ["id", "patientId", "doctorId", "hospitalId", "appointmentDate", "timeSlot", "status"]
});

const REQUIRED_NON_EMPTY_FIELDS = Object.freeze({
  User: ["id", "mobile", "role", "isVerified", "createdAt", "updatedAt"],
  UserProfile: ["id", "userId", "fullName", "address", "pinCode", "preferredLanguage", "createdAt", "updatedAt"],
  PatientMedicalProfile: ["id", "userId", "updatedAt"],
  MedicalRecord: ["id", "patientId", "title", "recordType", "facilityName", "recordDate", "createdAt", "updatedAt"],
  MedicalDocument: ["id", "patientId", "title", "category", "fileSize", "mimeType", "uploadedAt"],
  Prescription: ["id", "patientId", "medicationName", "strength", "form", "dosage", "status", "prescribedDate"],
  AppointmentRequest: ["id", "patientId", "doctorId", "hospitalId", "appointmentDate", "timeSlot", "status", "createdAt", "updatedAt"]
});

function validateRowVarChar(modelName, row, limits) {
  if (!limits) return [];
  const violations = [];
  for (const [field, maxLen] of Object.entries(limits)) {
    const val = row[field];
    if (val !== undefined && val !== null && String(val).length > maxLen) {
      violations.push(`${modelName}.${field} exceeds VarChar(${maxLen}) [actual=${String(val).length}]`);
    }
  }
  return violations;
}

function validateRequiredFieldsForRow(modelName, row) {
  const fields = REQUIRED_NON_EMPTY_FIELDS[modelName] || [];
  const missing = [];
  for (const f of fields) {
    const v = row[f];
    if (v === undefined || v === null || String(v).trim() === "") {
      missing.push(f);
    }
  }
  return missing;
}

function isValidDateString(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return false;
  return !Number.isNaN(Date.parse(String(raw).trim()));
}

/**
 * Validates Excel workbooks structurally and against target DB snapshot (read-only).
 * - In live PostgreSQL mode (`source === "postgresql-readonly"`), validates all catalog FKs
 *   (`City`, `Hospital`, `Doctor`) strictly against `dbSnapshot` only.
 * - Never emits PII or secrets in errors/warnings/conflict summaries.
 */
function validateDataset(dataset, dbSnapshot = createEmptySnapshot()) {
  const isLiveDbMode = dbSnapshot.source === "postgresql-readonly";
  const errors = [];
  const warnings = [];
  const conflicts = {
    syntheticIdempotentExisting: [],
    syntheticEmailConflicts: [],
    syntheticMobileConflicts: [],
    childPrimaryKeyConflicts: [],
    childUniqueUserConflicts: [],
    childIdempotentExistingCount: 0,
    baselineEmailOrMobileConflicts: [],
    baselineLookupRemaps: {
      bedCategories: [],
      specializations: []
    },
    orphanReferences: {
      bedAvailabilityUpdatedBy: 0,
      bedAvailabilityHistoryChangedBy: 0,
      syntheticMissingCity: 0,
      syntheticMissingDoctor: 0,
      syntheticMissingHospital: 0,
      syntheticMissingRecord: 0,
      syntheticMissingParentUser: 0
    }
  };

  // 1. Workbook & required header validation
  for (const entry of WORKBOOK_TO_PRISMA_MAP) {
    if (!dataset.workbooks[entry.workbook]) {
      errors.push(`Missing required workbook in archive: ${entry.workbook}`);
    }
  }
  for (const [wbName, reqCols] of Object.entries(REQUIRED_WORKBOOK_HEADERS)) {
    const wb = dataset.workbooks[wbName];
    if (!wb) continue;
    const headerSet = new Set(wb.headers);
    for (const col of reqCols) {
      if (!headerSet.has(col)) {
        errors.push(`Missing required column '${col}' in ${wbName}`);
      }
    }
  }

  // 2. Live DB vs Offline `--no-db` catalog FK target resolution
  // In live DB mode, NEVER combine skipped Excel catalog sheets with DB lookup sets.
  const allCities = new Set(dbSnapshot.cityIds);
  const allHospitals = new Set(dbSnapshot.hospitalIds);
  const allDoctors = new Set(dbSnapshot.doctorIds);

  if (!isLiveDbMode) {
    for (const c of dataset.workbooks["cities.xlsx"]?.rows || []) {
      if (c.id) allCities.add(String(c.id).trim());
    }
    for (const h of dataset.workbooks["hospitals.xlsx"]?.rows || []) {
      if (h.id) allHospitals.add(String(h.id).trim());
    }
    for (const d of dataset.workbooks["doctors.xlsx"]?.rows || []) {
      if (d.id) allDoctors.add(String(d.id).trim());
    }
  }

  for (const bc of dataset.workbooks["bed_categories.xlsx"]?.rows || []) {
    const code = String(bc.code || "").trim();
    const targetId = dbSnapshot.bedCategoryByCode.get(code) || bc.id;
    conflicts.baselineLookupRemaps.bedCategories.push({
      code,
      sourceId: bc.id,
      targetId,
      needsIdRemap: targetId !== bc.id
    });
  }

  for (const sp of dataset.workbooks["specializations.xlsx"]?.rows || []) {
    const name = String(sp.name || "").trim();
    const targetId = dbSnapshot.specializationByName.get(name) || sp.id;
    conflicts.baselineLookupRemaps.specializations.push({
      name,
      sourceId: sp.id,
      targetId,
      needsIdRemap: targetId !== sp.id
    });
  }

  // 3. Validate Users (synthetic vs baseline split + conflict checks without printing raw PII)
  const usersRows = dataset.workbooks["users.xlsx"]?.rows || [];
  const allSourceUserIds = new Set(usersRows.map((u) => String(u.id || "").trim()).filter(Boolean));
  const seenSynIds = new Set();
  const seenSynEmails = new Set();
  const seenSynMobiles = new Set();
  const eligibleSyntheticUserIds = new Set();
  const skippedSyntheticUserIds = new Set();
  const excludedBaselineUserIds = new Set();

  let invalidMobiles = 0;
  let invalidRoles = 0;
  let varCharErrorCount = 0;
  let missingRequiredCount = 0;
  let badDateCount = 0;
  let invalidDetailsJsonCount = 0;

  const trackVarChar = (modelName, row) => {
    const vc = validateRowVarChar(modelName, row, MODEL_VARCHAR_LIMITS[modelName]);
    if (vc.length > 0) {
      if (varCharErrorCount < 10) errors.push(vc[0]);
      varCharErrorCount += vc.length;
    }
  };
  const trackRequired = (modelName, row, id) => {
    const missing = validateRequiredFieldsForRow(modelName, row);
    if (missing.length > 0) {
      if (missingRequiredCount < 10) {
        errors.push(`${modelName} (${id || "unknown"}) missing required fields: ${missing.join(", ")}`);
      }
      missingRequiredCount += missing.length;
    }
  };

  for (const u of usersRows) {
    const id = String(u.id || "").trim();
    const email = String(u.email || "").trim().toLowerCase();
    const rawMobile = String(u.mobile || "").trim();
    const role = String(u.role || "").trim();
    const isSynthetic =
      SYNTHETIC_USER_ID_REGEX.test(id) &&
      SYNTHETIC_EMAIL_REGEX.test(email) &&
      role === "PATIENT";

    if (!isSynthetic) {
      excludedBaselineUserIds.add(id);
      const norm = normalizeMobileNumber(rawMobile);
      const emailTaken = Boolean(email && dbSnapshot.userEmails.has(email));
      const mobTaken = Boolean(
        dbSnapshot.userMobiles.has(rawMobile) ||
          (norm.valid && norm.candidates.some((c) => dbSnapshot.userMobiles.has(c)))
      );
      if (emailTaken || mobTaken) {
        conflicts.baselineEmailOrMobileConflicts.push({
          sourceId: id,
          role,
          emailConflict: emailTaken,
          mobileConflict: mobTaken,
          resolution: "EXCLUDED_NON_SYNTHETIC_BASELINE"
        });
      }
      continue;
    }

    if (!ALLOWED_PRISMA_ENUMS.UserRole.has(role)) invalidRoles++;
    trackRequired("User", u, id);
    if (!isValidDateString(u.createdAt) || !isValidDateString(u.updatedAt)) badDateCount++;

    const norm = normalizeMobileNumber(rawMobile);
    if (!norm.valid) {
      invalidMobiles++;
      skippedSyntheticUserIds.add(id);
      continue;
    }

    trackVarChar("User", { ...u, mobile: norm.canonical });

    if (seenSynIds.has(id)) {
      errors.push(`Duplicate synthetic User.id in source workbook: ${id}`);
      skippedSyntheticUserIds.add(id);
      continue;
    }
    seenSynIds.add(id);

    if (seenSynEmails.has(email)) {
      errors.push(`Duplicate synthetic email detected for sourceId: ${id}`);
      skippedSyntheticUserIds.add(id);
      continue;
    }
    seenSynEmails.add(email);

    if (seenSynMobiles.has(norm.canonical)) {
      errors.push(`Duplicate synthetic canonical mobile detected for sourceId: ${id}`);
      skippedSyntheticUserIds.add(id);
      continue;
    }
    seenSynMobiles.add(norm.canonical);

    const cityId = String(u.cityId || "").trim();
    if (cityId && !allCities.has(cityId)) {
      conflicts.orphanReferences.syntheticMissingCity++;
    }

    const existsSameId = dbSnapshot.userIds.has(id);
    const emailOwnerId = email ? dbSnapshot.userEmailToId.get(email) : null;
    const mobileOwnerId =
      dbSnapshot.userMobileToId.get(norm.canonical) ||
      norm.candidates.map((c) => dbSnapshot.userMobileToId.get(c)).find(Boolean) ||
      null;

    if (existsSameId) {
      if ((emailOwnerId && emailOwnerId !== id) || (mobileOwnerId && mobileOwnerId !== id)) {
        conflicts.syntheticEmailConflicts.push({
          sourceId: id,
          reason: "EXISTING_ID_EMAIL_OR_MOBILE_MISMATCH",
          resolution: "SKIP_CONFLICT"
        });
        skippedSyntheticUserIds.add(id);
      } else {
        conflicts.syntheticIdempotentExisting.push({ sourceId: id, resolution: "SKIP_ALREADY_IMPORTED" });
        eligibleSyntheticUserIds.add(id);
      }
      continue;
    }

    if (emailOwnerId) {
      conflicts.syntheticEmailConflicts.push({
        sourceId: id,
        reason: "EMAIL_ALREADY_EXISTS_IN_TARGET_DB",
        resolution: "SKIP_CONFLICT"
      });
      skippedSyntheticUserIds.add(id);
      continue;
    }

    if (mobileOwnerId) {
      conflicts.syntheticMobileConflicts.push({
        sourceId: id,
        reason: "MOBILE_ALREADY_EXISTS_IN_TARGET_DB",
        resolution: "SKIP_CONFLICT"
      });
      skippedSyntheticUserIds.add(id);
      continue;
    }

    eligibleSyntheticUserIds.add(id);
  }

  // Track skipped synthetic IDs explicitly so orphaned synthetic child rows are detected
  const isSyntheticChildRow = (userId) =>
    eligibleSyntheticUserIds.has(userId) ||
    (!excludedBaselineUserIds.has(userId) && !skippedSyntheticUserIds.has(userId) && SYNTHETIC_USER_ID_REGEX.test(userId));

  // 4A. UserProfile checks (duplicate PK, duplicate userId, DB uniqueness, required fields, VarChar, dates)
  const seenProfileIds = new Set();
  const seenProfileUserIds = new Set();
  for (const row of dataset.workbooks["user_profiles.xlsx"]?.rows || []) {
    const id = String(row.id || "").trim();
    const userId = String(row.userId || "").trim();
    if (excludedBaselineUserIds.has(userId) || skippedSyntheticUserIds.has(userId)) continue;
    if (!eligibleSyntheticUserIds.has(userId)) {
      if (isSyntheticChildRow(userId) || !userId) conflicts.orphanReferences.syntheticMissingParentUser++;
      continue;
    }

    trackRequired("UserProfile", row, id);
    trackVarChar("UserProfile", row);
    if (!isValidDateString(row.createdAt) || !isValidDateString(row.updatedAt)) badDateCount++;
    if (row.dateOfBirth && !isValidDateString(row.dateOfBirth)) badDateCount++;

    if (seenProfileIds.has(id)) errors.push(`Duplicate UserProfile.id in source workbook: ${id}`);
    seenProfileIds.add(id);

    if (seenProfileUserIds.has(userId)) errors.push(`Duplicate UserProfile.userId in source workbook: ${userId}`);
    seenProfileUserIds.add(userId);

    const existingDbProfileId = dbSnapshot.userProfileIdByUserId?.get(userId);
    if (dbSnapshot.userProfileIds?.has(id) && existingDbProfileId !== id) {
      conflicts.childPrimaryKeyConflicts.push({ model: "UserProfile", id, userId });
      errors.push(`UserProfile.id '${id}' already exists in target DB for a different user.`);
    } else if (dbSnapshot.userProfileUserIds?.has(userId) && existingDbProfileId && existingDbProfileId !== id) {
      conflicts.childUniqueUserConflicts.push({ model: "UserProfile", id, userId });
      errors.push(`UserProfile.userId '${userId}' already exists in target DB with a different id.`);
    } else if (dbSnapshot.userProfileUserIds?.has(userId)) {
      conflicts.childIdempotentExistingCount++;
    }
  }

  // 4B. PatientMedicalProfile checks (duplicate PK, duplicate userId, DB uniqueness, required, VarChar, dates)
  const seenMedProfileIds = new Set();
  const seenMedProfileUserIds = new Set();
  for (const row of dataset.workbooks["patient_medical_profiles.xlsx"]?.rows || []) {
    const id = String(row.id || "").trim();
    const userId = String(row.userId || "").trim();
    if (excludedBaselineUserIds.has(userId) || skippedSyntheticUserIds.has(userId)) continue;
    if (!eligibleSyntheticUserIds.has(userId)) {
      if (isSyntheticChildRow(userId) || !userId) conflicts.orphanReferences.syntheticMissingParentUser++;
      continue;
    }

    trackRequired("PatientMedicalProfile", row, id);
    const cleanedBg = row.bloodGroup ? String(row.bloodGroup).trim().replace(/\u2212/g, "-") : "";
    const emNorm = row.emergencyContactPhone ? normalizeMobileNumber(String(row.emergencyContactPhone).trim()) : null;
    trackVarChar("PatientMedicalProfile", {
      ...row,
      bloodGroup: cleanedBg,
      emergencyContactPhone: emNorm?.valid ? emNorm.canonical : row.emergencyContactPhone
    });
    if (!isValidDateString(row.updatedAt)) badDateCount++;

    if (seenMedProfileIds.has(id)) errors.push(`Duplicate PatientMedicalProfile.id in source workbook: ${id}`);
    seenMedProfileIds.add(id);

    if (seenMedProfileUserIds.has(userId)) {
      errors.push(`Duplicate PatientMedicalProfile.userId in source workbook: ${userId}`);
    }
    seenMedProfileUserIds.add(userId);

    const existingDbMedProfId = dbSnapshot.patientMedicalProfileIdByUserId?.get(userId);
    if (dbSnapshot.patientMedicalProfileIds?.has(id) && existingDbMedProfId !== id) {
      conflicts.childPrimaryKeyConflicts.push({ model: "PatientMedicalProfile", id, userId });
      errors.push(`PatientMedicalProfile.id '${id}' already exists in target DB for a different user.`);
    } else if (dbSnapshot.patientMedicalProfileUserIds?.has(userId) && existingDbMedProfId && existingDbMedProfId !== id) {
      conflicts.childUniqueUserConflicts.push({ model: "PatientMedicalProfile", id, userId });
      errors.push(`PatientMedicalProfile.userId '${userId}' already exists in target DB with a different id.`);
    } else if (dbSnapshot.patientMedicalProfileUserIds?.has(userId)) {
      conflicts.childIdempotentExistingCount++;
    }
  }

  // 4C. MedicalRecord checks (duplicate PK, DB PK check, VarChar, dates, enums, detailsJson)
  const seenMedRecIds = new Set();
  const synMrIdSet = new Set();
  for (const r of dataset.workbooks["medical_records.xlsx"]?.rows || []) {
    const id = String(r.id || "").trim();
    const patientId = String(r.patientId || "").trim();
    if (excludedBaselineUserIds.has(patientId) || skippedSyntheticUserIds.has(patientId)) continue;
    if (!eligibleSyntheticUserIds.has(patientId)) {
      if (isSyntheticChildRow(patientId) || !patientId) conflicts.orphanReferences.syntheticMissingParentUser++;
      continue;
    }

    if (seenMedRecIds.has(id)) errors.push(`Duplicate MedicalRecord.id in source workbook: ${id}`);
    seenMedRecIds.add(id);
    synMrIdSet.add(id);

    if (dbSnapshot.medicalRecordIds?.has(id)) {
      if (!dbSnapshot.userIds.has(patientId)) {
        conflicts.childPrimaryKeyConflicts.push({ model: "MedicalRecord", id, patientId });
        errors.push(`MedicalRecord.id '${id}' collides with existing DB record.`);
      } else {
        conflicts.childIdempotentExistingCount++;
      }
    }

    trackRequired("MedicalRecord", r, id);
    trackVarChar("MedicalRecord", r);
    if (!ALLOWED_PRISMA_ENUMS.RecordType.has(String(r.recordType || "").trim())) {
      errors.push(`MedicalRecord (${id}) has invalid RecordType '${r.recordType}'.`);
    }
    if (!isValidDateString(r.recordDate) || !isValidDateString(r.createdAt) || !isValidDateString(r.updatedAt)) {
      badDateCount++;
    }
    if (r.detailsJson && String(r.detailsJson).trim() !== "") {
      try {
        const parsedJson = JSON.parse(String(r.detailsJson));
        if (typeof parsedJson !== "object" || parsedJson === null) {
          invalidDetailsJsonCount++;
        }
      } catch {
        invalidDetailsJsonCount++;
      }
    }
  }

  // 4D. MedicalDocument checks (duplicate PK, DB PK check, required fields, VarChar, dates)
  const seenMedDocIds = new Set();
  for (const d of dataset.workbooks["medical_documents.xlsx"]?.rows || []) {
    const id = String(d.id || "").trim();
    const patientId = String(d.patientId || "").trim();
    if (excludedBaselineUserIds.has(patientId) || skippedSyntheticUserIds.has(patientId)) continue;
    if (!eligibleSyntheticUserIds.has(patientId)) {
      if (isSyntheticChildRow(patientId) || !patientId) conflicts.orphanReferences.syntheticMissingParentUser++;
      continue;
    }

    if (seenMedDocIds.has(id)) errors.push(`Duplicate MedicalDocument.id in source workbook: ${id}`);
    seenMedDocIds.add(id);

    if (dbSnapshot.medicalDocumentIds?.has(id)) {
      if (!dbSnapshot.userIds.has(patientId)) {
        conflicts.childPrimaryKeyConflicts.push({ model: "MedicalDocument", id, patientId });
        errors.push(`MedicalDocument.id '${id}' collides with existing DB record.`);
      } else {
        conflicts.childIdempotentExistingCount++;
      }
    }

    trackRequired("MedicalDocument", d, id);
    trackVarChar("MedicalDocument", {
      ...d,
      storagePath: `${METADATA_ONLY_STORAGE_PREFIX}${id}.pdf`,
      accessLevel: METADATA_ONLY_ACCESS_LEVEL
    });
    if (!isValidDateString(d.uploadedAt)) badDateCount++;
  }

  // 4E. Prescription checks (duplicate PK, DB PK check, required, VarChar, dates, FKs)
  const seenRxIds = new Set();
  for (const rx of dataset.workbooks["prescriptions.xlsx"]?.rows || []) {
    const id = String(rx.id || "").trim();
    const patientId = String(rx.patientId || "").trim();
    if (excludedBaselineUserIds.has(patientId) || skippedSyntheticUserIds.has(patientId)) continue;
    if (!eligibleSyntheticUserIds.has(patientId)) {
      if (isSyntheticChildRow(patientId) || !patientId) conflicts.orphanReferences.syntheticMissingParentUser++;
      continue;
    }

    if (seenRxIds.has(id)) errors.push(`Duplicate Prescription.id in source workbook: ${id}`);
    seenRxIds.add(id);

    if (dbSnapshot.prescriptionIds?.has(id)) {
      if (!dbSnapshot.userIds.has(patientId)) {
        conflicts.childPrimaryKeyConflicts.push({ model: "Prescription", id, patientId });
        errors.push(`Prescription.id '${id}' collides with existing DB record.`);
      } else {
        conflicts.childIdempotentExistingCount++;
      }
    }

    trackRequired("Prescription", rx, id);
    trackVarChar("Prescription", rx);
    if (!isValidDateString(rx.prescribedDate)) badDateCount++;

    if (rx.recordId && !synMrIdSet.has(String(rx.recordId).trim()) && !dbSnapshot.medicalRecordIds.has(String(rx.recordId).trim())) {
      conflicts.orphanReferences.syntheticMissingRecord++;
    }
    if (rx.doctorId && !allDoctors.has(String(rx.doctorId).trim())) {
      conflicts.orphanReferences.syntheticMissingDoctor++;
    }
  }

  // 4F. AppointmentRequest checks (duplicate PK, DB PK check, required, VarChar, dates, enums, FKs)
  const seenApptIds = new Set();
  let badApptEnums = 0;
  for (const ap of dataset.workbooks["appointment_requests.xlsx"]?.rows || []) {
    const id = String(ap.id || "").trim();
    const patientId = String(ap.patientId || "").trim();
    if (excludedBaselineUserIds.has(patientId) || skippedSyntheticUserIds.has(patientId)) continue;
    if (!eligibleSyntheticUserIds.has(patientId)) {
      if (isSyntheticChildRow(patientId) || !patientId) conflicts.orphanReferences.syntheticMissingParentUser++;
      continue;
    }

    if (seenApptIds.has(id)) errors.push(`Duplicate AppointmentRequest.id in source workbook: ${id}`);
    seenApptIds.add(id);

    if (dbSnapshot.appointmentRequestIds?.has(id)) {
      if (!dbSnapshot.userIds.has(patientId)) {
        conflicts.childPrimaryKeyConflicts.push({ model: "AppointmentRequest", id, patientId });
        errors.push(`AppointmentRequest.id '${id}' collides with existing DB record.`);
      } else {
        conflicts.childIdempotentExistingCount++;
      }
    }

    trackRequired("AppointmentRequest", ap, id);
    trackVarChar("AppointmentRequest", ap);
    if (!ALLOWED_PRISMA_ENUMS.AppointmentStatus.has(String(ap.status || "").trim())) badApptEnums++;
    if (!allDoctors.has(String(ap.doctorId || "").trim())) conflicts.orphanReferences.syntheticMissingDoctor++;
    if (!allHospitals.has(String(ap.hospitalId || "").trim())) conflicts.orphanReferences.syntheticMissingHospital++;
    if (!isValidDateString(ap.appointmentDate) || !isValidDateString(ap.createdAt) || !isValidDateString(ap.updatedAt)) {
      badDateCount++;
    }
  }

  if (invalidMobiles > 0) errors.push(`${invalidMobiles} synthetic user(s) have invalid mobile format.`);
  if (invalidRoles > 0) errors.push(`${invalidRoles} synthetic user(s) have invalid UserRole enum.`);
  if (badApptEnums > 0) errors.push(`${badApptEnums} synthetic AppointmentRequest(s) have invalid AppointmentStatus.`);
  if (badDateCount > 0) errors.push(`${badDateCount} synthetic row(s) contain missing or unparseable date strings.`);
  if (invalidDetailsJsonCount > 0) {
    errors.push(`${invalidDetailsJsonCount} synthetic MedicalRecord(s) contain invalid detailsJson structure.`);
  }

  // 5. Audit baseline orphan references safely (informational warnings — excluded from target writes)
  for (const ba of dataset.workbooks["bed_availabilities.xlsx"]?.rows || []) {
    const uid = String(ba.updatedByUserId || "").trim();
    if (uid && !allSourceUserIds.has(uid) && !dbSnapshot.userIds.has(uid)) {
      conflicts.orphanReferences.bedAvailabilityUpdatedBy++;
    }
  }
  for (const bah of dataset.workbooks["bed_availability_histories.xlsx"]?.rows || []) {
    const uid = String(bah.changedByUserId || "").trim();
    if (uid && !allSourceUserIds.has(uid) && !dbSnapshot.userIds.has(uid)) {
      conflicts.orphanReferences.bedAvailabilityHistoryChangedBy++;
    }
  }

  if (conflicts.baselineEmailOrMobileConflicts.length > 0) {
    warnings.push(
      `${conflicts.baselineEmailOrMobileConflicts.length} non-synthetic baseline user(s) conflict with existing DB accounts and are safely excluded.`
    );
  }
  if (conflicts.orphanReferences.bedAvailabilityUpdatedBy > 0 || conflicts.orphanReferences.bedAvailabilityHistoryChangedBy > 0) {
    warnings.push(
      `Orphan baseline user references detected in bed tables (BedAvailability: ${conflicts.orphanReferences.bedAvailabilityUpdatedBy}, History: ${conflicts.orphanReferences.bedAvailabilityHistoryChangedBy}); baseline bed tables are skipped to preserve DB state.`
    );
  }
  if (
    conflicts.orphanReferences.syntheticMissingCity > 0 ||
    conflicts.orphanReferences.syntheticMissingDoctor > 0 ||
    conflicts.orphanReferences.syntheticMissingHospital > 0 ||
    conflicts.orphanReferences.syntheticMissingRecord > 0 ||
    conflicts.orphanReferences.syntheticMissingParentUser > 0
  ) {
    errors.push(`Orphan FK targets found in synthetic subset: ${JSON.stringify(conflicts.orphanReferences)}`);
  }

  return {
    valid: errors.length === 0,
    validationMode: isLiveDbMode ? "live-db-strict" : "offline-no-db",
    errors,
    warnings,
    conflicts,
    summary: {
      totalSourceUsers: usersRows.length,
      eligibleSyntheticUsers: eligibleSyntheticUserIds.size,
      skippedConflictSyntheticUsers: skippedSyntheticUserIds.size,
      excludedBaselineUsers: excludedBaselineUserIds.size,
      idempotentExistingSyntheticUsers: conflicts.syntheticIdempotentExisting.length,
      syntheticEmailConflicts: conflicts.syntheticEmailConflicts.length,
      syntheticMobileConflicts: conflicts.syntheticMobileConflicts.length,
      childPrimaryKeyConflicts: conflicts.childPrimaryKeyConflicts.length,
      childUniqueUserConflicts: conflicts.childUniqueUserConflicts.length,
      baselineEmailOrMobileConflicts: conflicts.baselineEmailOrMobileConflicts.length
    }
  };
}

if (require.main === module) {
  (async () => {
    let prisma = null;
    try {
      const args = parseCliArgs(process.argv.slice(2));
      const dataset = loadDatasetFromZip(args.zipPath || DEFAULT_ZIP_PATH);
      const effectiveDb = args.targetDb || REQUIRED_TARGET_DB;
      let snapshot;
      if (args.noDb) {
        snapshot = createEmptySnapshot(effectiveDb);
      } else {
        prisma = getPrisma();
        snapshot = await loadDatabaseSnapshot({ prisma, targetDb: effectiveDb });
      }
      const result = validateDataset(dataset, snapshot);
      if (args.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(`=== CareSphere Dataset Validation (mode=${result.validationMode}, source=${snapshot.source}) ===`);
        console.log(`Valid: ${result.valid} | Errors: ${result.errors.length} | Warnings: ${result.warnings.length}`);
        console.log("Summary:", JSON.stringify(result.summary));
        if (result.errors.length > 0) console.log("Errors:", result.errors);
        if (result.warnings.length > 0) console.log("Warnings:", result.warnings);
      }
      process.exitCode = result.valid ? 0 : 1;
    } catch (err) {
      console.error("[validate-dataset] Error:", err.message);
      process.exitCode = 1;
    } finally {
      if (prisma) await disconnectDatabase().catch(() => {});
    }
  })();
}

module.exports = {
  validateDataset,
  REQUIRED_WORKBOOK_HEADERS,
  REQUIRED_NON_EMPTY_FIELDS,
  validateRowVarChar,
  validateRequiredFieldsForRow,
  isValidDateString
};
