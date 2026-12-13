"use strict";

const { normalizeMobileNumber } = require("../../../src/services/otpService");
const { parseDatabaseTarget, REQUIRED_TARGET_DB } = require("./config");

function createEmptySnapshot(targetDb = REQUIRED_TARGET_DB) {
  return {
    source: "offline-empty-fixture",
    targetDb,
    userIds: new Set(),
    userMetaById: new Map(),
    userEmails: new Set(),
    userEmailToId: new Map(),
    userMobiles: new Set(),
    userMobileToId: new Map(),
    cityIds: new Set(),
    hospitalIds: new Set(),
    hospitalFacilityKeys: new Set(),
    bedCategoryByCode: new Map(),
    bedAvailabilityKeys: new Set(),
    specializationByName: new Map(),
    doctorIds: new Set(),
    bloodBankIds: new Set(),
    bloodInventoryKeys: new Set(),
    medicineIds: new Set(),
    medicineInventoryIds: new Set(),
    ambulanceProviderIds: new Set(),
    ambulanceIds: new Set(),
    userProfileIds: new Set(),
    userProfileUserIds: new Set(),
    userProfileIdByUserId: new Map(),
    patientMedicalProfileIds: new Set(),
    patientMedicalProfileUserIds: new Set(),
    patientMedicalProfileIdByUserId: new Map(),
    medicalRecordIds: new Set(),
    prescriptionIds: new Set(),
    medicalDocumentIds: new Set(),
    appointmentRequestIds: new Set(),
    tableCounts: {}
  };
}

/**
 * Loads strictly read-only projections (IDs, normalized unique keys, and row counts)
 * from caresphere_dev_db. Never reads password hashes or PHI blobs.
 */
async function loadDatabaseSnapshot({ prisma, targetDb = REQUIRED_TARGET_DB, env = process.env } = {}) {
  if (!prisma) {
    throw new Error("Prisma client instance is required to load database snapshot.");
  }

  const target = parseDatabaseTarget(env.DATABASE_URL);
  if (!target.valid || target.database !== targetDb) {
    throw new Error(`Database target check failed: expected '${targetDb}'.`);
  }

  const snap = createEmptySnapshot(target.database);
  snap.source = "postgresql-readonly";

  const [
    users,
    cities,
    hospitals,
    hospitalFacilities,
    bedCategories,
    bedAvailabilities,
    specializations,
    doctors,
    bloodBanks,
    bloodInventories,
    medicines,
    medicineInventories,
    ambulanceProviders,
    ambulances,
    userProfiles,
    patientMedicalProfiles,
    medicalRecords,
    prescriptions,
    medicalDocuments,
    appointmentRequests,
    emergencyGrantCount,
    auditLogCount,
    medicalRecordAccessCount
  ] = await Promise.all([
    prisma.user.findMany({ select: { id: true, email: true, mobile: true, role: true } }),
    prisma.city.findMany({ select: { id: true } }),
    prisma.hospital.findMany({ select: { id: true } }),
    prisma.hospitalFacility.findMany({ select: { hospitalId: true, name: true } }),
    prisma.bedCategory.findMany({ select: { id: true, code: true } }),
    prisma.bedAvailability.findMany({ select: { hospitalId: true, categoryId: true } }),
    prisma.specialization.findMany({ select: { id: true, name: true } }),
    prisma.doctor.findMany({ select: { id: true } }),
    prisma.bloodBank.findMany({ select: { id: true } }),
    prisma.bloodInventory.findMany({ select: { bloodBankId: true, bloodGroup: true } }),
    prisma.medicine.findMany({ select: { id: true } }),
    prisma.medicineInventory.findMany({ select: { id: true } }),
    prisma.ambulanceProvider.findMany({ select: { id: true } }),
    prisma.ambulance.findMany({ select: { id: true } }),
    prisma.userProfile.findMany({ select: { id: true, userId: true } }),
    prisma.patientMedicalProfile.findMany({ select: { id: true, userId: true } }),
    prisma.medicalRecord.findMany({ select: { id: true } }),
    prisma.prescription.findMany({ select: { id: true } }),
    prisma.medicalDocument.findMany({ select: { id: true } }),
    prisma.appointmentRequest.findMany({ select: { id: true } }),
    prisma.emergencyAccessGrant.count(),
    prisma.auditLog.count(),
    prisma.medicalRecordAccess.count()
  ]);

  for (const u of users) {
    snap.userIds.add(u.id);
    snap.userMetaById.set(u.id, { role: u.role });
    if (u.email) {
      const em = u.email.trim().toLowerCase();
      snap.userEmails.add(em);
      snap.userEmailToId.set(em, u.id);
    }
    const rawMob = String(u.mobile || "").trim();
    if (rawMob) {
      snap.userMobiles.add(rawMob);
      snap.userMobileToId.set(rawMob, u.id);
      const norm = normalizeMobileNumber(rawMob);
      if (norm.valid) {
        snap.userMobiles.add(norm.canonical);
        snap.userMobileToId.set(norm.canonical, u.id);
        for (const cand of norm.candidates) {
          snap.userMobiles.add(cand);
          snap.userMobileToId.set(cand, u.id);
        }
      }
    }
  }

  for (const c of cities) snap.cityIds.add(c.id);
  for (const h of hospitals) snap.hospitalIds.add(h.id);
  for (const hf of hospitalFacilities) snap.hospitalFacilityKeys.add(`${hf.hospitalId}|${hf.name}`);
  for (const bc of bedCategories) snap.bedCategoryByCode.set(bc.code, bc.id);
  for (const ba of bedAvailabilities) snap.bedAvailabilityKeys.add(`${ba.hospitalId}|${ba.categoryId}`);
  for (const sp of specializations) snap.specializationByName.set(sp.name, sp.id);
  for (const d of doctors) snap.doctorIds.add(d.id);
  for (const bb of bloodBanks) snap.bloodBankIds.add(bb.id);
  for (const bi of bloodInventories) snap.bloodInventoryKeys.add(`${bi.bloodBankId}|${bi.bloodGroup}`);
  for (const m of medicines) snap.medicineIds.add(m.id);
  for (const mi of medicineInventories) snap.medicineInventoryIds.add(mi.id);
  for (const ap of ambulanceProviders) snap.ambulanceProviderIds.add(ap.id);
  for (const a of ambulances) snap.ambulanceIds.add(a.id);

  for (const up of userProfiles) {
    snap.userProfileIds.add(up.id);
    snap.userProfileUserIds.add(up.userId);
    snap.userProfileIdByUserId.set(up.userId, up.id);
  }
  for (const pmp of patientMedicalProfiles) {
    snap.patientMedicalProfileIds.add(pmp.id);
    snap.patientMedicalProfileUserIds.add(pmp.userId);
    snap.patientMedicalProfileIdByUserId.set(pmp.userId, pmp.id);
  }

  for (const mr of medicalRecords) snap.medicalRecordIds.add(mr.id);
  for (const rx of prescriptions) snap.prescriptionIds.add(rx.id);
  for (const md of medicalDocuments) snap.medicalDocumentIds.add(md.id);
  for (const ar of appointmentRequests) snap.appointmentRequestIds.add(ar.id);

  snap.tableCounts = {
    City: cities.length,
    User: users.length,
    UserProfile: userProfiles.length,
    Hospital: hospitals.length,
    HospitalFacility: hospitalFacilities.length,
    BedCategory: bedCategories.length,
    BedAvailability: bedAvailabilities.length,
    Specialization: specializations.length,
    Doctor: doctors.length,
    BloodBank: bloodBanks.length,
    BloodInventory: bloodInventories.length,
    Medicine: medicines.length,
    MedicineInventory: medicineInventories.length,
    AmbulanceProvider: ambulanceProviders.length,
    Ambulance: ambulances.length,
    PatientMedicalProfile: patientMedicalProfiles.length,
    MedicalRecord: medicalRecords.length,
    Prescription: prescriptions.length,
    MedicalDocument: medicalDocuments.length,
    AppointmentRequest: appointmentRequests.length,
    MedicalRecordAccess: medicalRecordAccessCount,
    EmergencyAccessGrant: emergencyGrantCount,
    AuditLog: auditLogCount
  };

  return snap;
}

module.exports = {
  createEmptySnapshot,
  loadDatabaseSnapshot
};
