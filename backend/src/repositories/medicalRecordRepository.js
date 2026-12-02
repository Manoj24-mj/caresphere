const crypto = require("node:crypto");
const { getPrisma } = require("../config/database");
const { withDb } = require("../utils/errors");

function formatDisplayDate(dateValue) {
  if (!dateValue) return "";
  return new Date(dateValue).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
}

function parseDetailsJson(raw) {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function safeCodeMatch(storedCode, suppliedCode) {
  if (typeof storedCode !== "string" || typeof suppliedCode !== "string") {
    return false;
  }
  const storedBuf = Buffer.from(storedCode, "utf8");
  const suppliedBuf = Buffer.from(suppliedCode, "utf8");
  if (storedBuf.length !== suppliedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(storedBuf, suppliedBuf);
}

function formatDocumentRow(doc) {
  return {
    id: doc.id,
    name: doc.title,
    category: doc.category,
    date: formatDisplayDate(doc.uploadedAt),
    size: doc.fileSize,
    mimeType: doc.mimeType,
    access: doc.accessLevel === "PROTECTED" ? "Protected" : doc.accessLevel
  };
}

function formatPrescriptionRow(rx) {
  const medication = rx.strength && !rx.medicationName.includes(rx.strength)
    ? `${rx.medicationName} ${rx.strength}`
    : rx.medicationName;
  return {
    id: rx.id,
    date: formatDisplayDate(rx.prescribedDate),
    medication,
    form: rx.form,
    dosage: rx.dosage,
    doctor: rx.doctor?.name || "Attending Clinician",
    facility: rx.doctor?.hospital?.name || "District General Hospital",
    status: rx.status
  };
}

async function getOrCreatePatientVault(userId, fallbackPhone = "") {
  return withDb(async () => {
    const prisma = getPrisma();

    let medicalProfile = await prisma.patientMedicalProfile.findUnique({
      where: { userId }
    });

    if (!medicalProfile) {
      medicalProfile = await prisma.patientMedicalProfile.create({
        data: {
          userId,
          bloodGroup: "O+",
          allergies: "None reported",
          chronicConditions: "None reported",
          emergencyContactName: "Not assigned",
          emergencyContactPhone: fallbackPhone || null
        }
      });
    }

    const [records, prescriptions, documents, activePass] = await Promise.all([
      prisma.medicalRecord.findMany({
        where: { patientId: userId },
        orderBy: { recordDate: "desc" }
      }),
      prisma.prescription.findMany({
        where: { patientId: userId },
        include: { doctor: { include: { hospital: true } } },
        orderBy: { prescribedDate: "desc" }
      }),
      prisma.medicalDocument.findMany({
        where: { patientId: userId },
        orderBy: { uploadedAt: "desc" }
      }),
      prisma.medicalRecordAccess.findFirst({
        where: {
          patientId: userId,
          isActive: true,
          isRevoked: false,
          expiresAt: { gt: new Date() }
        },
        orderBy: { grantedAt: "desc" }
      })
    ]);

    const diagnoses = [];
    const labReports = [];
    const consultations = [];

    for (const rec of records) {
      const details = parseDetailsJson(rec.detailsJson);
      if (rec.recordType === "DIAGNOSIS") {
        diagnoses.push({
          id: rec.id,
          condition: rec.title,
          diagnosedDate: details.displayDate || formatDisplayDate(rec.recordDate),
          severity: details.severity || "Monitored",
          doctor: rec.doctorName || "Attending Clinician",
          facility: rec.facilityName
        });
      } else if (rec.recordType === "LAB_REPORT") {
        labReports.push({
          id: rec.id,
          date: formatDisplayDate(rec.recordDate),
          title: rec.title,
          lab: rec.facilityName,
          resultSummary: rec.summary || "",
          badge: details.badge || "Normal",
          metrics: Array.isArray(details.metrics) ? details.metrics : undefined
        });
      } else if (rec.recordType === "CONSULTATION") {
        consultations.push({
          id: rec.id,
          date: formatDisplayDate(rec.recordDate),
          doctor: rec.doctorName || "Attending Clinician",
          facility: rec.facilityName,
          specialty: details.specialty || "General Medicine",
          reason: rec.title,
          outcome: rec.summary || ""
        });
      }
    }

    return {
      profile: {
        bloodGroup: medicalProfile.bloodGroup || "O+",
        allergies: medicalProfile.allergies || "None reported",
        chronicConditions: medicalProfile.chronicConditions || "None reported",
        emergencyContactName: medicalProfile.emergencyContactName || "Not assigned",
        emergencyContactPhone: medicalProfile.emergencyContactPhone || fallbackPhone || ""
      },
      diagnoses,
      prescriptions: prescriptions.map(formatPrescriptionRow),
      labReports,
      consultations,
      documents: documents.map(formatDocumentRow),
      accessPass: activePass
        ? {
            code: activePass.accessPassCode,
            expiresAt: activePass.expiresAt.toISOString(),
            active: true
          }
        : { code: null, expiresAt: null, active: false }
    };
  });
}

async function listPrescriptionsByPatient(userId) {
  return withDb(async () => {
    const prisma = getPrisma();
    const rows = await prisma.prescription.findMany({
      where: { patientId: userId },
      include: { doctor: { include: { hospital: true } } },
      orderBy: { prescribedDate: "desc" }
    });
    return rows.map(formatPrescriptionRow);
  });
}

async function createAccessPass(userId, code, expiresAt) {
  return withDb(async () => {
    const prisma = getPrisma();
    return prisma.$transaction(async tx => {
      await tx.medicalRecordAccess.updateMany({
        where: { patientId: userId, isActive: true },
        data: {
          isActive: false,
          isRevoked: true,
          revokedAt: new Date()
        }
      });

      return tx.medicalRecordAccess.create({
        data: {
          patientId: userId,
          accessPassCode: code,
          expiresAt,
          isActive: true,
          isRevoked: false
        }
      });
    });
  });
}

async function revokeActiveAccessPasses(userId) {
  return withDb(async () => {
    const prisma = getPrisma();
    return prisma.medicalRecordAccess.updateMany({
      where: { patientId: userId, isActive: true },
      data: {
        isActive: false,
        isRevoked: true,
        revokedAt: new Date()
      }
    });
  });
}

async function verifyAndRedeemAccessPass({ passCode, doctorUserId = null }) {
  return withDb(async () => {
    const prisma = getPrisma();
    const now = new Date();

    const activePasses = await prisma.medicalRecordAccess.findMany({
      where: {
        isActive: true,
        isRevoked: false,
        expiresAt: { gt: now }
      }
    });

    let matchedPass = null;
    for (const candidate of activePasses) {
      if (safeCodeMatch(candidate.accessPassCode, passCode)) {
        matchedPass = candidate;
      }
    }

    if (!matchedPass) {
      return null;
    }

    if (doctorUserId && !matchedPass.doctorId) {
      const doctor = await prisma.doctor.findUnique({ where: { userId: doctorUserId } });
      if (doctor) {
        await prisma.medicalRecordAccess.update({
          where: { id: matchedPass.id },
          data: { doctorId: doctor.id }
        });
      }
    }

    const patientUser = await prisma.user.findUnique({
      where: { id: matchedPass.patientId },
      include: { profile: true }
    });

    const vault = await getOrCreatePatientVault(matchedPass.patientId, patientUser?.mobile || "");

    const sanitizedRecords = {
      ...vault,
      accessPass: {
        active: true,
        expiresAt: matchedPass.expiresAt.toISOString()
      }
    };

    return {
      patient: {
        id: matchedPass.patientId,
        name: patientUser?.profile?.fullName || "Verified Patient",
        gender: patientUser?.profile?.gender,
        age: patientUser?.profile?.dateOfBirth
          ? patientUser.profile.dateOfBirth.toISOString().slice(0, 10)
          : undefined
      },
      records: sanitizedRecords
    };
  });
}

async function createMedicalDocumentRecord({
  id,
  patientId,
  title,
  category,
  storagePath,
  fileSize,
  mimeType,
  accessLevel = "PROTECTED"
}) {
  return withDb(async () => {
    const prisma = getPrisma();
    const created = await prisma.medicalDocument.create({
      data: {
        ...(id ? { id } : {}),
        patientId,
        title,
        category,
        storagePath,
        fileSize,
        mimeType,
        accessLevel
      }
    });
    return {
      row: created,
      formatted: formatDocumentRow(created)
    };
  });
}

async function listMedicalDocumentsForPatient(patientId) {
  return withDb(async () => {
    const prisma = getPrisma();
    const rows = await prisma.medicalDocument.findMany({
      where: { patientId },
      orderBy: { uploadedAt: "desc" }
    });
    return rows.map(formatDocumentRow);
  });
}

async function findMedicalDocumentById(docId) {
  return withDb(async () => {
    const prisma = getPrisma();
    return prisma.medicalDocument.findUnique({
      where: { id: String(docId) }
    });
  });
}

async function deleteMedicalDocumentById(docId) {
  return withDb(async () => {
    const prisma = getPrisma();
    return prisma.medicalDocument.delete({
      where: { id: String(docId) }
    });
  });
}

async function canAccessMedicalDocument(doc, user) {
  if (!doc || !user) return false;
  const role = String(user.role || "").toUpperCase();

  if (role === "ADMINISTRATOR") {
    return true;
  }

  if (role === "PATIENT") {
    return doc.patientId === user.id;
  }

  if (role === "DOCTOR") {
    return withDb(async () => {
      const prisma = getPrisma();
      const doctor = await prisma.doctor.findUnique({ where: { userId: user.id } });
      if (!doctor) return false;

      const activeGrant = await prisma.medicalRecordAccess.findFirst({
        where: {
          patientId: doc.patientId,
          doctorId: doctor.id,
          isActive: true,
          isRevoked: false,
          expiresAt: { gt: new Date() }
        }
      });
      return Boolean(activeGrant);
    });
  }

  return false;
}

module.exports = {
  getOrCreatePatientVault,
  listPrescriptionsByPatient,
  createAccessPass,
  revokeActiveAccessPasses,
  verifyAndRedeemAccessPass,
  createMedicalDocumentRecord,
  listMedicalDocumentsForPatient,
  findMedicalDocumentById,
  deleteMedicalDocumentById,
  canAccessMedicalDocument
};
