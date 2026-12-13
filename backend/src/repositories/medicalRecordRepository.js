const crypto = require("node:crypto");
const { getPrisma } = require("../config/database");
const { AppError, withDb } = require("../utils/errors");
const { parsePaginationOptions } = require("../utils/pagination");

const EMERGENCY_ACCESS_DURATION_MS = 30 * 60 * 1000; // 30 minutes strict maximum

const PATIENT_HISTORY_ACTIONS = [
  "VIEW_OWN_MEDICAL_RECORDS",
  "UPLOAD_MEDICAL_DOCUMENT",
  "DOWNLOAD_MEDICAL_DOCUMENT",
  "DELETE_MEDICAL_DOCUMENT",
  "GENERATE_DOCTOR_ACCESS_PASS",
  "REVOKE_DOCTOR_ACCESS_PASS",
  "DOCTOR_REDEEM_ACCESS_PASS",
  "EMERGENCY_BREAK_GLASS_ACCESS",
  "DENIED_DOCUMENT_DOWNLOAD",
  "DENIED_DOCUMENT_DELETE"
];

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

function isMetadataOnlyDocument(doc) {
  const accessLevel = String(doc?.accessLevel || "").toUpperCase();
  const storagePath = String(doc?.storagePath || "");
  return accessLevel === "METADATA_ONLY" || storagePath.startsWith("metadata-only/");
}

function formatDocumentRow(doc) {
  const metadataOnly = isMetadataOnlyDocument(doc);
  return {
    id: doc.id,
    name: doc.title,
    category: doc.category,
    date: formatDisplayDate(doc.uploadedAt),
    size: doc.fileSize,
    mimeType: doc.mimeType,
    access: metadataOnly ? "Metadata Only" : (doc.accessLevel === "PROTECTED" ? "Protected" : doc.accessLevel),
    encrypted: Boolean(doc.encryptionAlgorithm),
    fileAvailable: !metadataOnly,
    availabilityReason: metadataOnly ? "METADATA_ONLY_NO_FILE" : null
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

async function getOrCreatePatientVault(userId, fallbackPhone = "", options = {}) {
  return withDb(async () => {
    const { page, limit, skip } = parsePaginationOptions(options);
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

    const [
      records,
      totalRecords,
      prescriptions,
      totalPrescriptions,
      documents,
      totalDocuments,
      activePass
    ] = await Promise.all([
      prisma.medicalRecord.findMany({
        where: { patientId: userId },
        orderBy: [{ recordDate: "desc" }, { id: "asc" }],
        skip,
        take: limit
      }),
      prisma.medicalRecord.count({ where: { patientId: userId } }),
      prisma.prescription.findMany({
        where: { patientId: userId },
        include: { doctor: { include: { hospital: true } } },
        orderBy: [{ prescribedDate: "desc" }, { id: "asc" }],
        skip,
        take: limit
      }),
      prisma.prescription.count({ where: { patientId: userId } }),
      prisma.medicalDocument.findMany({
        where: { patientId: userId },
        orderBy: [{ uploadedAt: "desc" }, { id: "asc" }],
        skip,
        take: limit
      }),
      prisma.medicalDocument.count({ where: { patientId: userId } }),
      prisma.medicalRecordAccess.findFirst({
        where: {
          patientId: userId,
          isActive: true,
          isRevoked: false,
          expiresAt: { gt: new Date() }
        },
        orderBy: [{ grantedAt: "desc" }, { id: "asc" }]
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
        : { code: null, expiresAt: null, active: false },
      pagination: {
        page,
        limit,
        totals: {
          records: totalRecords,
          prescriptions: totalPrescriptions,
          documents: totalDocuments
        },
        returned: {
          records: records.length,
          prescriptions: prescriptions.length,
          documents: documents.length
        },
        hasMore: {
          records: skip + records.length < totalRecords,
          prescriptions: skip + prescriptions.length < totalPrescriptions,
          documents: skip + documents.length < totalDocuments
        }
      }
    };
  });
}

async function listPrescriptionsPaginated(userId, options = {}) {
  return withDb(async () => {
    const { page, limit, skip } = parsePaginationOptions(options);
    const prisma = getPrisma();
    const [rows, total] = await Promise.all([
      prisma.prescription.findMany({
        where: { patientId: userId },
        include: { doctor: { include: { hospital: true } } },
        orderBy: [{ prescribedDate: "desc" }, { id: "asc" }],
        skip,
        take: limit
      }),
      prisma.prescription.count({ where: { patientId: userId } })
    ]);
    return {
      items: rows.map(formatPrescriptionRow),
      pagination: {
        page,
        limit,
        total,
        returned: rows.length,
        hasMore: skip + rows.length < total
      }
    };
  });
}

async function listPrescriptionsByPatient(userId, options = {}) {
  const { items } = await listPrescriptionsPaginated(userId, options);
  return items;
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

async function verifyAndRedeemAccessPass({ passCode, doctorUserId = null, page, limit }) {
  return withDb(async () => {
    const prisma = getPrisma();
    const cleanCode = typeof passCode === "string" ? passCode.trim() : "";
    if (!cleanCode) {
      return null;
    }

    const now = new Date();
    // Selective indexed lookup using @unique accessPassCode avoids scanning all active grants
    const matchedPass = await prisma.medicalRecordAccess.findUnique({
      where: { accessPassCode: cleanCode }
    });

    if (
      !matchedPass ||
      !safeCodeMatch(matchedPass.accessPassCode, cleanCode) ||
      !matchedPass.isActive ||
      matchedPass.isRevoked ||
      !(matchedPass.expiresAt > now)
    ) {
      return null;
    }

    if (doctorUserId) {
      const doctor = await prisma.doctor.findUnique({ where: { userId: doctorUserId } });
      const redeemed = await prisma.medicalRecordAccess.updateMany({
        where: {
          id: matchedPass.id,
          isActive: true,
          isRevoked: false,
          expiresAt: { gt: now }
        },
        data: {
          ...(doctor && !matchedPass.doctorId ? { doctorId: doctor.id } : {}),
          redeemedByUserId: doctorUserId
        }
      });
      if (!redeemed || redeemed.count === 0) {
        return null;
      }
    }

    const patientUser = await prisma.user.findUnique({
      where: { id: matchedPass.patientId },
      include: { profile: true }
    });

    const vault = await getOrCreatePatientVault(matchedPass.patientId, patientUser?.mobile || "", {
      page,
      limit
    });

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
  accessLevel = "PROTECTED",
  encryptionAlgorithm = null,
  encryptionKeyId = null,
  encryptionIv = null,
  encryptionAuthTag = null,
  wrappedDek = null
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
        accessLevel,
        encryptionAlgorithm,
        encryptionKeyId,
        encryptionIv,
        encryptionAuthTag,
        wrappedDek
      }
    });
    return {
      row: created,
      formatted: formatDocumentRow(created)
    };
  });
}

async function listMedicalDocumentsPaginated(patientId, options = {}) {
  return withDb(async () => {
    const { page, limit, skip } = parsePaginationOptions(options);
    const prisma = getPrisma();
    const [rows, total] = await Promise.all([
      prisma.medicalDocument.findMany({
        where: { patientId },
        orderBy: [{ uploadedAt: "desc" }, { id: "asc" }],
        skip,
        take: limit
      }),
      prisma.medicalDocument.count({ where: { patientId } })
    ]);
    return {
      items: rows.map(formatDocumentRow),
      pagination: {
        page,
        limit,
        total,
        returned: rows.length,
        hasMore: skip + rows.length < total
      }
    };
  });
}

async function listMedicalDocumentsForPatient(patientId, options = {}) {
  const { items } = await listMedicalDocumentsPaginated(patientId, options);
  return items;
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

  // Least privilege: ADMINISTRATOR, HOSPITAL_STAFF, and AMBULANCE_STAFF never receive blanket document download access
  if (role === "PATIENT") {
    return doc.patientId === user.id;
  }

  if (role === "DOCTOR") {
    return withDb(async () => {
      const prisma = getPrisma();
      const now = new Date();
      const doctor = await prisma.doctor.findUnique({ where: { userId: user.id } });

      const orFilters = [{ redeemedByUserId: user.id }];
      if (doctor) {
        orFilters.push({ doctorId: doctor.id });
      }

      const activeGrant = await prisma.medicalRecordAccess.findFirst({
        where: {
          patientId: doc.patientId,
          isActive: true,
          isRevoked: false,
          expiresAt: { gt: now },
          OR: orFilters
        }
      });
      if (activeGrant) return true;

      const activeEmergencyGrant = await prisma.emergencyAccessGrant.findFirst({
        where: {
          patientId: doc.patientId,
          requesterId: user.id,
          revokedAt: null,
          expiresAt: { gt: now }
        }
      });
      return Boolean(activeEmergencyGrant);
    });
  }

  return false;
}

async function listPatientAccessGrants(patientId) {
  return withDb(async () => {
    const prisma = getPrisma();
    const now = new Date();
    const [passes, emergencyGrants] = await Promise.all([
      prisma.medicalRecordAccess.findMany({
        where: { patientId: String(patientId) },
        orderBy: { grantedAt: "desc" },
        take: 15,
        include: {
          doctor: {
            include: { hospital: true }
          }
        }
      }),
      prisma.emergencyAccessGrant.findMany({
        where: { patientId: String(patientId) },
        orderBy: { grantedAt: "desc" },
        take: 15,
        include: {
          requester: {
            select: {
              id: true,
              role: true,
              profile: { select: { fullName: true } }
            }
          }
        }
      })
    ]);

    return {
      clinicianPasses: passes.map(p => {
        const activeNow = Boolean(p.isActive && !p.isRevoked && p.expiresAt > now);
        return {
          id: p.id,
          scope: p.scope || "READ_VAULT",
          status: p.isRevoked ? "REVOKED" : p.expiresAt <= now ? "EXPIRED" : p.isActive ? "ACTIVE" : "INACTIVE",
          active: activeNow,
          passCode: activeNow ? p.accessPassCode : null,
          doctorName: p.doctor?.name || (p.redeemedByUserId ? "Verified Clinician" : "Pending Redemption"),
          facility: p.doctor?.hospital?.name || null,
          grantedAt: p.grantedAt.toISOString(),
          expiresAt: p.expiresAt.toISOString(),
          revokedAt: p.revokedAt ? p.revokedAt.toISOString() : null
        };
      }),
      emergencyGrants: emergencyGrants.map(e => ({
        id: e.id,
        scope: e.scope,
        caseReference: e.caseReference,
        reason: e.reason,
        requesterRole: e.requester?.role || "CLINICIAN",
        requesterName: e.requester?.profile?.fullName || "Emergency Responder",
        grantedAt: e.grantedAt.toISOString(),
        expiresAt: e.expiresAt.toISOString(),
        active: Boolean(!e.revokedAt && e.expiresAt > now),
        reviewStatus: e.reviewStatus
      }))
    };
  });
}

async function revokeSpecificAccessGrant(patientId, grantId) {
  return withDb(async () => {
    const prisma = getPrisma();
    const grant = await prisma.medicalRecordAccess.findUnique({
      where: { id: String(grantId) }
    });
    if (!grant) return null;
    if (grant.patientId !== String(patientId)) {
      throw new AppError("Access denied. You may only revoke your own access grants.", 403);
    }

    const updated = await prisma.medicalRecordAccess.update({
      where: { id: grant.id },
      data: {
        isActive: false,
        isRevoked: true,
        revokedAt: new Date()
      }
    });
    return updated;
  });
}

async function listPatientAccessHistory(patientId) {
  return withDb(async () => {
    const prisma = getPrisma();
    const pid = String(patientId);
    const logs = await prisma.auditLog.findMany({
      where: {
        action: { in: PATIENT_HISTORY_ACTIONS },
        OR: [
          { resourceId: pid },
          { userId: pid }
        ]
      },
      orderBy: { timestamp: "desc" },
      take: 30,
      include: {
        user: {
          select: {
            role: true,
            profile: { select: { fullName: true } }
          }
        }
      }
    });

    return logs.map(l => ({
      id: l.id,
      action: l.action,
      resourceType: l.resourceType,
      actorRole: l.user?.role || "SYSTEM",
      actorName: l.user?.profile?.fullName || l.user?.role || "System",
      timestamp: l.timestamp.toISOString()
    }));
  });
}

const SYNTHETIC_PATIENT_ID_PREFIX = "synthetic-patient-";
const SYNTHETIC_PATIENT_EMAIL_SUFFIX = "@example.test";

function isSyntheticPatientIdentifier(identifier) {
  const normalized = String(identifier || "").trim().toLowerCase();
  if (!normalized) return false;
  return (
    normalized.startsWith(SYNTHETIC_PATIENT_ID_PREFIX) ||
    normalized.endsWith(SYNTHETIC_PATIENT_EMAIL_SUFFIX)
  );
}

function isSyntheticPatientRecord(user) {
  if (!user || typeof user !== "object") return false;
  return isSyntheticPatientIdentifier(user.id) || isSyntheticPatientIdentifier(user.email);
}

function isSyntheticEmergencyLookupAllowed(env = process.env) {
  const nodeEnv = String(env?.NODE_ENV || "").trim().toLowerCase();
  if (nodeEnv === "production") {
    return false;
  }
  return String(env?.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP || "").trim().toLowerCase() === "true";
}

async function createEmergencyBreakGlassAccess({ patientIdentifier, requesterId, reason, caseReference, env = process.env }) {
  return withDb(async () => {
    const prisma = getPrisma();
    const key = String(patientIdentifier || "").trim();
    if (!key) {
      return null;
    }

    const allowSynthetic = isSyntheticEmergencyLookupAllowed(env);
    if (!allowSynthetic && isSyntheticPatientIdentifier(key)) {
      return null;
    }

    const targetPatient = await prisma.user.findFirst({
      where: {
        role: "PATIENT",
        OR: [{ id: key }, { mobile: key }, { email: key }]
      },
      include: {
        profile: true,
        medicalProfile: true
      }
    });

    if (!targetPatient) {
      return null;
    }

    if (!allowSynthetic && isSyntheticPatientRecord(targetPatient)) {
      return null;
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + EMERGENCY_ACCESS_DURATION_MS);

    const grant = await prisma.emergencyAccessGrant.create({
      data: {
        patientId: targetPatient.id,
        requesterId: String(requesterId),
        reason: String(reason).trim(),
        caseReference: String(caseReference).trim(),
        scope: "EMERGENCY_MINIMUM",
        expiresAt,
        reviewStatus: "PENDING_REVIEW"
      }
    });

    return {
      grant: {
        id: grant.id,
        scope: grant.scope,
        caseReference: grant.caseReference,
        grantedAt: grant.grantedAt.toISOString(),
        expiresAt: grant.expiresAt.toISOString(),
        reviewStatus: grant.reviewStatus
      },
      patient: {
        id: targetPatient.id,
        fullName: targetPatient.profile?.fullName || "Verified Patient",
        gender: targetPatient.profile?.gender || "Not specified",
        dateOfBirth: targetPatient.profile?.dateOfBirth
          ? targetPatient.profile.dateOfBirth.toISOString().slice(0, 10)
          : null
      },
      emergencySummary: {
        bloodGroup: targetPatient.medicalProfile?.bloodGroup || "Unknown",
        allergies: targetPatient.medicalProfile?.allergies || "None reported",
        chronicConditions: targetPatient.medicalProfile?.chronicConditions || "None reported",
        emergencyContactName: targetPatient.medicalProfile?.emergencyContactName || "Not assigned",
        emergencyContactPhone: targetPatient.medicalProfile?.emergencyContactPhone || null
      }
    };
  });
}

async function listEmergencyAccessForReview() {
  return withDb(async () => {
    const prisma = getPrisma();
    const rows = await prisma.emergencyAccessGrant.findMany({
      orderBy: { grantedAt: "desc" },
      take: 50,
      include: {
        requester: {
          select: {
            id: true,
            role: true,
            profile: { select: { fullName: true } }
          }
        }
      }
    });

    return rows.map(r => ({
      id: r.id,
      patientId: r.patientId,
      requesterId: r.requesterId,
      requesterRole: r.requester?.role || "UNKNOWN",
      requesterName: r.requester?.profile?.fullName || "Clinician",
      caseReference: r.caseReference,
      reason: r.reason,
      scope: r.scope,
      grantedAt: r.grantedAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      reviewStatus: r.reviewStatus,
      reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null
    }));
  });
}

async function reviewEmergencyAccessGrant({ grantId, reviewerId, status }) {
  return withDb(async () => {
    const prisma = getPrisma();
    const existing = await prisma.emergencyAccessGrant.findUnique({
      where: { id: String(grantId) }
    });
    if (!existing) return null;

    const updated = await prisma.emergencyAccessGrant.update({
      where: { id: existing.id },
      data: {
        reviewStatus: status,
        reviewedAt: new Date(),
        reviewedByUserId: String(reviewerId)
      }
    });

    return {
      id: updated.id,
      reviewStatus: updated.reviewStatus,
      reviewedAt: updated.reviewedAt.toISOString(),
      reviewedByUserId: updated.reviewedByUserId
    };
  });
}

module.exports = {
  getOrCreatePatientVault,
  listPrescriptionsPaginated,
  listPrescriptionsByPatient,
  createAccessPass,
  revokeActiveAccessPasses,
  verifyAndRedeemAccessPass,
  createMedicalDocumentRecord,
  listMedicalDocumentsPaginated,
  listMedicalDocumentsForPatient,
  findMedicalDocumentById,
  deleteMedicalDocumentById,
  canAccessMedicalDocument,
  formatDocumentRow,
  isMetadataOnlyDocument,
  listPatientAccessGrants,
  revokeSpecificAccessGrant,
  listPatientAccessHistory,
  isSyntheticPatientIdentifier,
  isSyntheticPatientRecord,
  isSyntheticEmergencyLookupAllowed,
  createEmergencyBreakGlassAccess,
  listEmergencyAccessForReview,
  reviewEmergencyAccessGrant
};
