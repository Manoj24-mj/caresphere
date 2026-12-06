const express = require("express");
const router = express.Router();
const medicalRecordController = require("../controllers/medicalRecordController");
const { authenticate, authorizeRoles } = require("../middleware/auth");
const { createRateLimiter } = require("../middleware/rateLimiter");
const { ingestSingleDocument } = require("../middleware/multipartUpload");

const generateAccessPassRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  sourceMax: 100,
  keyGenerator: (req, source) => `pass-gen:${req.user?.id || "anon"}:${source}`,
  message: "Too many access pass generation requests. Please wait before generating another pass."
});

const verifyAccessPassRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  sourceMax: 60,
  keyGenerator: (req, source) => `pass-verify:${req.user?.id || "anon"}:${source}`,
  message: "Too many access pass verification attempts. Please wait before trying again."
});

const emergencyAccessRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  sourceMax: 40,
  keyGenerator: (req, source) => `emergency-access:${req.user?.id || "anon"}:${source}`,
  message: "Too many emergency break-glass access requests. Please contact the hospital privacy officer."
});

// Private Patient Health Vault (Strict Patient Owner Only — No Admin/Staff Blanket Access)
router.get("/me", authenticate, authorizeRoles("PATIENT"), medicalRecordController.getMyRecords);

// Secure Encrypted Private Document Storage Routes
router.get("/documents", authenticate, authorizeRoles("PATIENT"), medicalRecordController.listDocuments);
router.post(
  "/documents",
  authenticate,
  authorizeRoles("PATIENT"),
  ingestSingleDocument,
  medicalRecordController.uploadDocument
);
router.get(
  "/documents/:id/download",
  authenticate,
  authorizeRoles("PATIENT", "DOCTOR"),
  medicalRecordController.downloadDocument
);
router.delete(
  "/documents/:id",
  authenticate,
  authorizeRoles("PATIENT"),
  medicalRecordController.deleteDocument
);

// Patient Consent & Access History Management
router.get("/access-grants", authenticate, authorizeRoles("PATIENT"), medicalRecordController.getAccessGrants);
router.post("/access-grants/:grantId/revoke", authenticate, authorizeRoles("PATIENT"), medicalRecordController.revokeAccessGrantById);
router.get("/access-history", authenticate, authorizeRoles("PATIENT"), medicalRecordController.getAccessHistory);

// Clinician 6-Digit Access Pass Flow (Patients generate/revoke; verified DOCTORs redeem)
router.post(
  "/access-pass/generate",
  authenticate,
  authorizeRoles("PATIENT"),
  generateAccessPassRateLimiter,
  medicalRecordController.generateAccessPass
);
router.post(
  "/access-pass/verify",
  authenticate,
  authorizeRoles("DOCTOR"),
  verifyAccessPassRateLimiter,
  medicalRecordController.verifyAccessPass
);
router.post("/access-pass/revoke", authenticate, authorizeRoles("PATIENT"), medicalRecordController.revokeAccessPass);

// Controlled Break-Glass Emergency Access + Admin Metadata Review Queue
router.post(
  "/emergency-access",
  authenticate,
  authorizeRoles("DOCTOR", "AMBULANCE_STAFF"),
  emergencyAccessRateLimiter,
  medicalRecordController.requestEmergencyAccess
);
router.get(
  "/emergency-access/review",
  authenticate,
  authorizeRoles("ADMINISTRATOR"),
  medicalRecordController.listEmergencyAccessReview
);
router.patch(
  "/emergency-access/:id/review",
  authenticate,
  authorizeRoles("ADMINISTRATOR"),
  medicalRecordController.reviewEmergencyAccess
);

router.rateLimiters = {
  generateAccessPassRateLimiter,
  verifyAccessPassRateLimiter,
  emergencyAccessRateLimiter
};

module.exports = router;
