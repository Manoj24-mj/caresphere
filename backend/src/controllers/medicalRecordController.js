const crypto = require("node:crypto");
const path = require("node:path");
const { success, error } = require("../utils/response");
const { setPaginationHeaders } = require("../utils/pagination");
const { recordAudit } = require("../middleware/audit");
const medicalRecordRepository = require("../repositories/medicalRecordRepository");
const documentStorage = require("../services/documentStorage");

/**
 * Get Patient Private Medical Vault (Private by default, Patient Owner Only)
 * GET /api/medical-records/me
 */
async function getMyRecords(req, res, next) {
  try {
    const userId = req.user.id;
    const records = await medicalRecordRepository.getOrCreatePatientVault(userId, req.user.mobile || "", {
      page: req.query?.page,
      limit: req.query?.limit
    });

    await recordAudit(userId, "VIEW_OWN_MEDICAL_RECORDS", "MEDICAL_VAULT", userId, req);

    return success(res, records, "Medical records vault retrieved.");
  } catch (err) {
    next(err);
  }
}

/**
 * List Authenticated Patient's Uploaded Documents
 * GET /api/medical-records/documents
 */
async function listDocuments(req, res, next) {
  try {
    const userId = req.user.id;
    const result = await medicalRecordRepository.listMedicalDocumentsPaginated(userId, {
      page: req.query?.page,
      limit: req.query?.limit
    });
    setPaginationHeaders(res, result.pagination);
    return success(res, result.items, `Retrieved ${result.items.length} medical documents.`);
  } catch (err) {
    next(err);
  }
}

/**
 * Upload Encrypted Medical Document + Register PostgreSQL Metadata Atomically
 * POST /api/medical-records/documents
 */
async function uploadDocument(req, res, next) {
  let savedStorage = null;

  try {
    const userId = req.user.id;
    const fields = req.uploadFields || {};
    const uploadedFile = req.uploadedFile;

    if (!uploadedFile || !Buffer.isBuffer(uploadedFile.buffer)) {
      return error(res, "A valid document file (PDF, PNG, or JPEG) is required.", 400);
    }

    const rawTitle = typeof fields.title === "string" && fields.title.trim()
      ? fields.title.trim()
      : path.basename(uploadedFile.originalName || "Medical_Document").trim();

    if (!rawTitle) {
      return error(res, "title is required.", 400);
    }

    const category = typeof fields.category === "string" && fields.category.trim()
      ? fields.category.trim().slice(0, 100)
      : "Lab Report";

    savedStorage = await documentStorage.savePrivateDocument({
      buffer: uploadedFile.buffer,
      mimeType: uploadedFile.mimeType,
      originalName: uploadedFile.originalName
    });

    const { formatted } = await medicalRecordRepository.createMedicalDocumentRecord({
      patientId: userId,
      title: rawTitle.slice(0, 255),
      category,
      storagePath: savedStorage.storageKey,
      fileSize: savedStorage.fileSize,
      mimeType: savedStorage.mimeType,
      accessLevel: "PROTECTED",
      encryptionAlgorithm: savedStorage.encryptionAlgorithm,
      encryptionKeyId: savedStorage.encryptionKeyId,
      encryptionIv: savedStorage.encryptionIv,
      encryptionAuthTag: savedStorage.encryptionAuthTag,
      wrappedDek: savedStorage.wrappedDek
    });

    await recordAudit(userId, "UPLOAD_MEDICAL_DOCUMENT", "DOCUMENT", formatted.id, req, {
      category,
      mimeType: savedStorage.mimeType,
      encrypted: true
    });

    return success(res, formatted, "Medical document encrypted, uploaded, and registered in your health vault.", 201);
  } catch (err) {
    if (savedStorage?.storageKey) {
      await documentStorage.deletePrivateDocument(savedStorage.storageKey).catch(() => {});
    }
    next(err);
  }
}

/**
 * Download Private Medical Document (Patient Owner or Scoped Authorized Doctor Only)
 * GET /api/medical-records/documents/:id/download
 */
async function downloadDocument(req, res, next) {
  try {
    const docId = req.params.id;
    const doc = await medicalRecordRepository.findMedicalDocumentById(docId);

    if (!doc) {
      return error(res, "Requested medical document not found.", 404);
    }

    const authorized = await medicalRecordRepository.canAccessMedicalDocument(doc, req.user);
    if (!authorized) {
      await recordAudit(req.user?.id, "DENIED_DOCUMENT_DOWNLOAD", "DOCUMENT", doc.patientId, req, {
        documentId: doc.id
      });
      return error(res, "Access denied. You are not authorized to download this medical document.", 403);
    }

    if (String(doc.accessLevel || "").toUpperCase() === "METADATA_ONLY" || String(doc.storagePath || "").startsWith("metadata-only/")) {
      await recordAudit(req.user.id, "METADATA_ONLY_DOCUMENT_DOWNLOAD_BLOCKED", "DOCUMENT", doc.patientId, req, {
        documentId: doc.id
      });
      return error(
        res,
        "This Health Vault entry is stored as metadata-only and does not have a downloadable file.",
        409
      );
    }

    const fileBuffer = await documentStorage.readPrivateDocument(doc.storagePath, doc);
    await recordAudit(req.user.id, "DOWNLOAD_MEDICAL_DOCUMENT", "DOCUMENT", doc.patientId, req, {
      documentId: doc.id,
      mimeType: doc.mimeType
    });

    const safeExt = doc.mimeType === "image/png" ? "png" : doc.mimeType === "image/jpeg" ? "jpg" : "pdf";
    const safeDownloadName = `${String(doc.title || "medical-document").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80)}.${safeExt}`;

    res.setHeader("Content-Type", doc.mimeType || "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${safeDownloadName}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store, private");
    return res.status(200).send(fileBuffer);
  } catch (err) {
    next(err);
  }
}

/**
 * Delete Private Medical Document (Strict Patient Owner Only — No Admin Override)
 * DELETE /api/medical-records/documents/:id
 */
async function deleteDocument(req, res, next) {
  try {
    const docId = req.params.id;
    const doc = await medicalRecordRepository.findMedicalDocumentById(docId);

    if (!doc) {
      return error(res, "Requested medical document not found.", 404);
    }

    if (String(req.user?.role || "").toUpperCase() !== "PATIENT" || doc.patientId !== req.user?.id) {
      await recordAudit(req.user?.id, "DENIED_DOCUMENT_DELETE", "DOCUMENT", doc.patientId, req, {
        documentId: doc.id
      });
      return error(res, "Access denied. Only the patient document owner can delete this record.", 403);
    }

    await medicalRecordRepository.deleteMedicalDocumentById(doc.id);
    await documentStorage.deletePrivateDocument(doc.storagePath).catch(() => {});

    await recordAudit(req.user.id, "DELETE_MEDICAL_DOCUMENT", "DOCUMENT", doc.patientId, req, {
      documentId: doc.id,
      category: doc.category
    });

    return success(res, { id: doc.id }, "Medical document deleted from health vault.");
  } catch (err) {
    next(err);
  }
}

/**
 * Generate 6-Digit Temporary Clinician Access Pass
 * POST /api/medical-records/access-pass/generate
 */
async function generateAccessPass(req, res, next) {
  try {
    const userId = req.user.id;
    const code = `CS-${crypto.randomInt(100000, 1000000)}`;
    const expiresAtDate = new Date(Date.now() + 15 * 60 * 1000);
    const expiresAt = expiresAtDate.toISOString();

    await medicalRecordRepository.createAccessPass(userId, code, expiresAtDate);

    await recordAudit(userId, "GENERATE_DOCTOR_ACCESS_PASS", "ACCESS_PASS", userId, req, { expiresAt });

    return success(res, {
      passCode: code,
      expiresAt,
      durationMinutes: 15,
      scope: "READ_VAULT"
    }, "Temporary clinician access pass generated. Share this code with your doctor.");
  } catch (err) {
    next(err);
  }
}

/**
 * Doctor Verifies Access Pass to Access Patient Records (DOCTOR Role Only)
 * POST /api/medical-records/access-pass/verify
 */
async function verifyAccessPass(req, res, next) {
  try {
    const { passCode } = req.body || {};

    if (typeof passCode !== "string" || !passCode.trim()) {
      return error(res, "passCode is required.", 400);
    }

    const result = await medicalRecordRepository.verifyAndRedeemAccessPass({
      passCode: passCode.trim(),
      doctorUserId: req.user?.id || null,
      page: req.query?.page,
      limit: req.query?.limit
    });

    if (!result) {
      await recordAudit(req.user?.id, "DENIED_DOCTOR_ACCESS_PASS", "ACCESS_PASS", req.user?.id || "UNKNOWN", req);
      return error(res, "Invalid or expired clinician access pass.", 403);
    }

    await recordAudit(req.user?.id, "DOCTOR_REDEEM_ACCESS_PASS", "MEDICAL_VAULT", result.patient.id, req);

    return success(res, result, "Clinician access pass verified. Patient health vault unlocked.");
  } catch (err) {
    next(err);
  }
}

/**
 * Revoke Active Clinician Access Passes
 * POST /api/medical-records/access-pass/revoke
 */
async function revokeAccessPass(req, res, next) {
  try {
    const userId = req.user.id;
    await medicalRecordRepository.revokeActiveAccessPasses(userId);
    await recordAudit(userId, "REVOKE_DOCTOR_ACCESS_PASS", "ACCESS_PASS", userId, req);

    return success(res, null, "Doctor access pass revoked. Vault secured.");
  } catch (err) {
    next(err);
  }
}

/**
 * Patient Lists Active & Historical Access Grants (Scope, Expiry, Revocation Status)
 * GET /api/medical-records/access-grants
 */
async function getAccessGrants(req, res, next) {
  try {
    const grants = await medicalRecordRepository.listPatientAccessGrants(req.user.id);
    return success(res, grants, "Access grants retrieved.");
  } catch (err) {
    next(err);
  }
}

/**
 * Patient Revokes a Specific Access Grant by ID
 * POST /api/medical-records/access-grants/:grantId/revoke
 */
async function revokeAccessGrantById(req, res, next) {
  try {
    const updated = await medicalRecordRepository.revokeSpecificAccessGrant(req.user.id, req.params.grantId);
    if (!updated) {
      return error(res, "Access grant not found.", 404);
    }

    await recordAudit(req.user.id, "REVOKE_DOCTOR_ACCESS_PASS", "ACCESS_PASS", req.user.id, req, {
      grantId: updated.id
    });

    return success(res, { id: updated.id, revoked: true }, "Clinician access grant revoked.");
  } catch (err) {
    next(err);
  }
}

/**
 * Patient Views Recent Medical-Record Access History
 * GET /api/medical-records/access-history
 */
async function getAccessHistory(req, res, next) {
  try {
    const history = await medicalRecordRepository.listPatientAccessHistory(req.user.id);
    return success(res, history, "Medical record access history retrieved.");
  } catch (err) {
    next(err);
  }
}

/**
 * Controlled Break-Glass Emergency Access (DOCTOR or AMBULANCE_STAFF Only)
 * POST /api/medical-records/emergency-access
 */
async function requestEmergencyAccess(req, res, next) {
  try {
    const { patientIdentifier, patientId, reason, caseReference } = req.body || {};
    const targetIdentifier = patientIdentifier || patientId;

    if (!targetIdentifier || !String(targetIdentifier).trim()) {
      return error(res, "patientIdentifier is required for emergency access.", 400);
    }
    if (typeof reason !== "string" || reason.trim().length < 15) {
      return error(res, "A clear clinical emergency reason (at least 15 characters) is required.", 400);
    }
    if (typeof caseReference !== "string" || caseReference.trim().length < 4) {
      return error(res, "A valid emergency caseReference is required.", 400);
    }

    const result = await medicalRecordRepository.createEmergencyBreakGlassAccess({
      patientIdentifier: targetIdentifier,
      requesterId: req.user.id,
      reason,
      caseReference
    });

    if (!result) {
      return error(res, "Target patient account not found.", 404);
    }

    await recordAudit(req.user.id, "EMERGENCY_BREAK_GLASS_ACCESS", "MEDICAL_VAULT", result.patient.id, req, {
      grantId: result.grant.id,
      caseReference: result.grant.caseReference,
      scope: result.grant.scope,
      expiresAt: result.grant.expiresAt
    });

    return success(
      res,
      result,
      "Time-limited break-glass emergency summary granted and logged for privacy review.",
      201
    );
  } catch (err) {
    next(err);
  }
}

/**
 * Administrator Emergency Access Compliance Review Queue (No Clinical Content Exposed)
 * GET /api/medical-records/emergency-access/review
 */
async function listEmergencyAccessReview(req, res, next) {
  try {
    const rows = await medicalRecordRepository.listEmergencyAccessForReview();
    return success(res, rows, "Emergency access audit queue retrieved.");
  } catch (err) {
    next(err);
  }
}

/**
 * Administrator Marks Break-Glass Event as ACKNOWLEDGED or FLAGGED
 * PATCH /api/medical-records/emergency-access/:id/review
 */
async function reviewEmergencyAccess(req, res, next) {
  try {
    const status = String(req.body?.reviewStatus || "").trim().toUpperCase();
    if (!["ACKNOWLEDGED", "FLAGGED"].includes(status)) {
      return error(res, "reviewStatus must be ACKNOWLEDGED or FLAGGED.", 400);
    }

    const updated = await medicalRecordRepository.reviewEmergencyAccessGrant({
      grantId: req.params.id,
      reviewerId: req.user.id,
      status
    });
    if (!updated) {
      return error(res, "Emergency access grant not found.", 404);
    }

    await recordAudit(req.user.id, "REVIEW_EMERGENCY_BREAK_GLASS", "EMERGENCY_ACCESS", updated.id, req, {
      reviewStatus: updated.reviewStatus
    });

    return success(res, updated, "Emergency access review status recorded.");
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getMyRecords,
  listDocuments,
  uploadDocument,
  downloadDocument,
  deleteDocument,
  generateAccessPass,
  verifyAccessPass,
  revokeAccessPass,
  getAccessGrants,
  revokeAccessGrantById,
  getAccessHistory,
  requestEmergencyAccess,
  listEmergencyAccessReview,
  reviewEmergencyAccess
};
