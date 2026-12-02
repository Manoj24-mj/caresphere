const crypto = require("node:crypto");
const path = require("node:path");
const { success, error } = require("../utils/response");
const { recordAudit } = require("../middleware/audit");
const medicalRecordRepository = require("../repositories/medicalRecordRepository");
const documentStorage = require("../services/documentStorage");

/**
 * Get Patient Private Medical Vault (Private by default)
 * GET /api/medical-records/me
 */
async function getMyRecords(req, res, next) {
  try {
    const userId = req.user.id;
    const records = await medicalRecordRepository.getOrCreatePatientVault(userId, req.user.mobile || "");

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
    const docs = await medicalRecordRepository.listMedicalDocumentsForPatient(userId);
    return success(res, docs, `Retrieved ${docs.length} medical documents.`);
  } catch (err) {
    next(err);
  }
}

/**
 * Upload Real Medical Document Bytes + Register PostgreSQL Metadata Atomically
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

    // Store validated file bytes outside public web root using safe generated filename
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
      accessLevel: "PROTECTED"
    });

    await recordAudit(userId, "UPLOAD_MEDICAL_DOCUMENT", "DOCUMENT", formatted.id, req, {
      category,
      mimeType: savedStorage.mimeType
    });

    return success(res, formatted, "Medical document uploaded and registered in your health vault.", 201);
  } catch (err) {
    // Compensating cleanup so failed DB persistence never leaves orphan files in storage
    if (savedStorage?.storageKey) {
      await documentStorage.deletePrivateDocument(savedStorage.storageKey).catch(() => {});
    }
    next(err);
  }
}

/**
 * Download Private Medical Document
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
      await recordAudit(req.user?.id, "DENIED_DOCUMENT_DOWNLOAD", "DOCUMENT", doc.id, req);
      return error(res, "Access denied. You are not authorized to download this medical document.", 403);
    }

    const fileBuffer = await documentStorage.readPrivateDocument(doc.storagePath);
    await recordAudit(req.user.id, "DOWNLOAD_MEDICAL_DOCUMENT", "DOCUMENT", doc.id, req, {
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
 * Delete Private Medical Document (Owner or Admin)
 * DELETE /api/medical-records/documents/:id
 */
async function deleteDocument(req, res, next) {
  try {
    const docId = req.params.id;
    const doc = await medicalRecordRepository.findMedicalDocumentById(docId);

    if (!doc) {
      return error(res, "Requested medical document not found.", 404);
    }

    const isAdmin = String(req.user?.role || "").toUpperCase() === "ADMINISTRATOR";
    if (!isAdmin && doc.patientId !== req.user?.id) {
      await recordAudit(req.user?.id, "DENIED_DOCUMENT_DELETE", "DOCUMENT", doc.id, req);
      return error(res, "Access denied. Only the document owner can delete this record.", 403);
    }

    await medicalRecordRepository.deleteMedicalDocumentById(doc.id);
    await documentStorage.deletePrivateDocument(doc.storagePath).catch(() => {});

    await recordAudit(req.user.id, "DELETE_MEDICAL_DOCUMENT", "DOCUMENT", doc.id, req, {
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

    // Never log access-pass codes in audit logs or console output
    await recordAudit(userId, "GENERATE_DOCTOR_ACCESS_PASS", "ACCESS_PASS", userId, req, { expiresAt });

    return success(res, {
      passCode: code,
      expiresAt,
      durationMinutes: 15
    }, "Temporary clinician access pass generated. Share this code with your doctor.");
  } catch (err) {
    next(err);
  }
}

/**
 * Doctor Verifies Access Pass to Access Patient Records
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
      doctorUserId: req.user?.id || null
    });

    if (!result) {
      await recordAudit(req.user?.id, "DENIED_DOCTOR_ACCESS_PASS", "ACCESS_PASS", req.user?.id || "UNKNOWN", req);
      return error(res, "Invalid or expired clinician access pass.", 403);
    }

    // Never log access-pass codes in audit logs
    await recordAudit(req.user?.id, "DOCTOR_REDEEM_ACCESS_PASS", "MEDICAL_VAULT", result.patient.id, req);

    return success(res, result, "Clinician access pass verified. Patient health vault unlocked.");
  } catch (err) {
    next(err);
  }
}

/**
 * Revoke Clinician Access Pass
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

module.exports = {
  getMyRecords,
  listDocuments,
  uploadDocument,
  downloadDocument,
  deleteDocument,
  generateAccessPass,
  verifyAccessPass,
  revokeAccessPass
};
