"use strict";

const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const { getPrisma, disconnectDatabase } = require("../../src/config/database");
const {
  REQUIRED_TARGET_DB,
  METADATA_ONLY_ACCESS_LEVEL,
  METADATA_ONLY_STORAGE_PREFIX,
  parseCliArgs,
  parseDatabaseTarget
} = require("./lib/config");

/**
 * Builds a strictly scoped rollback SQL & Prisma plan targeting ONLY synthetic-patient-*
 * records and metadata-only imported documents so baseline dev records are never deleted.
 * Deletes child rows strictly in reverse FK order before User rows.
 */
function buildScopedRollbackPlan() {
  return {
    targetScope: "id / patientId / userId LIKE 'synthetic-patient-%'",
    readOnly: true,
    reverseDependencyOrder: [
      "AmbulanceRequest",
      "AppointmentRequest",
      "Prescription",
      "MedicalDocument",
      "MedicalRecord",
      "PatientMedicalProfile",
      "UserProfile",
      "User"
    ],
    sqlStatements: [
      "BEGIN;",
      "DELETE FROM ambulance_requests WHERE \"patientId\" LIKE 'synthetic-patient-%';",
      "DELETE FROM appointment_requests WHERE \"patientId\" LIKE 'synthetic-patient-%';",
      "DELETE FROM prescriptions WHERE \"patientId\" LIKE 'synthetic-patient-%';",
      `DELETE FROM medical_documents WHERE "patientId" LIKE 'synthetic-patient-%' AND ("accessLevel" = '${METADATA_ONLY_ACCESS_LEVEL}' OR "storagePath" LIKE '${METADATA_ONLY_STORAGE_PREFIX}%');`,
      "DELETE FROM medical_records WHERE \"patientId\" LIKE 'synthetic-patient-%';",
      "DELETE FROM patient_medical_profiles WHERE \"userId\" LIKE 'synthetic-patient-%';",
      "DELETE FROM user_profiles WHERE \"userId\" LIKE 'synthetic-patient-%';",
      "DELETE FROM users WHERE \"id\" LIKE 'synthetic-patient-%' AND \"email\" LIKE '%@example.test' AND \"role\" = 'PATIENT';",
      "COMMIT;"
    ]
  };
}

/**
 * Strictly READ-ONLY database verification helper for pre-import baseline checks
 * and post-import integrity confirmation.
 */
async function verifyImportState({ prisma, targetDb = REQUIRED_TARGET_DB, env = process.env } = {}) {
  const dbTarget = parseDatabaseTarget(env.DATABASE_URL);
  if (!dbTarget.valid || dbTarget.database !== targetDb) {
    throw new Error(`Target DB mismatch: expected '${targetDb}'.`);
  }

  const [
    totalUsers,
    syntheticUsers,
    nonSyntheticUsers,
    syntheticProfiles,
    syntheticMedicalProfiles,
    syntheticRecords,
    syntheticPrescriptions,
    syntheticDocuments,
    syntheticMetadataOnlyDocs,
    syntheticAppointments,
    syntheticAmbulanceRequests,
    emergencyGrants,
    auditLogs,
    hospitals,
    doctors,
    bedCategories,
    specializations
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { id: { startsWith: "synthetic-patient-" } } }),
    prisma.user.count({ where: { NOT: { id: { startsWith: "synthetic-patient-" } } } }),
    prisma.userProfile.count({ where: { userId: { startsWith: "synthetic-patient-" } } }),
    prisma.patientMedicalProfile.count({ where: { userId: { startsWith: "synthetic-patient-" } } }),
    prisma.medicalRecord.count({ where: { patientId: { startsWith: "synthetic-patient-" } } }),
    prisma.prescription.count({ where: { patientId: { startsWith: "synthetic-patient-" } } }),
    prisma.medicalDocument.count({ where: { patientId: { startsWith: "synthetic-patient-" } } }),
    prisma.medicalDocument.count({
      where: {
        patientId: { startsWith: "synthetic-patient-" },
        accessLevel: METADATA_ONLY_ACCESS_LEVEL,
        storagePath: { startsWith: METADATA_ONLY_STORAGE_PREFIX }
      }
    }),
    prisma.appointmentRequest.count({ where: { patientId: { startsWith: "synthetic-patient-" } } }),
    prisma.ambulanceRequest.count({ where: { patientId: { startsWith: "synthetic-patient-" } } }),
    prisma.emergencyAccessGrant.count(),
    prisma.auditLog.count(),
    prisma.hospital.count(),
    prisma.doctor.count(),
    prisma.bedCategory.count(),
    prisma.specialization.count()
  ]);

  return {
    databaseTarget: dbTarget,
    readOnlyVerified: true,
    syntheticCounts: {
      users: syntheticUsers,
      userProfiles: syntheticProfiles,
      patientMedicalProfiles: syntheticMedicalProfiles,
      medicalRecords: syntheticRecords,
      prescriptions: syntheticPrescriptions,
      medicalDocuments: syntheticDocuments,
      metadataOnlyDocuments: syntheticMetadataOnlyDocs,
      appointmentRequests: syntheticAppointments,
      ambulanceRequests: syntheticAmbulanceRequests
    },
    preservedBaselineCounts: {
      totalUsers,
      nonSyntheticUsers,
      hospitals,
      doctors,
      bedCategories,
      specializations,
      emergencyAccessGrants: emergencyGrants,
      auditLogs
    },
    rollbackPlan: buildScopedRollbackPlan()
  };
}

if (require.main === module) {
  (async () => {
    let prisma = null;
    try {
      const args = parseCliArgs(process.argv.slice(2));
      prisma = getPrisma();
      const report = await verifyImportState({
        prisma,
        targetDb: args.targetDb || REQUIRED_TARGET_DB
      });
      console.log(JSON.stringify(report, null, 2));
    } catch (err) {
      console.error("[verify-import] Error:", err.message);
      process.exitCode = 1;
    } finally {
      if (prisma) await disconnectDatabase().catch(() => {});
    }
  })();
}

module.exports = {
  verifyImportState,
  buildScopedRollbackPlan
};
