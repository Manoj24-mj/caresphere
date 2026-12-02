const express = require("express");
const router = express.Router();
const medicalRecordController = require("../controllers/medicalRecordController");
const { authenticate, authorizeRoles } = require("../middleware/auth");
const { createRateLimiter } = require("../middleware/rateLimiter");
const { ingestSingleDocument } = require("../middleware/multipartUpload");

// Rate limiters using authenticated identity + client source so shared hospital networks stay isolated per clinician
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

// Private Patient Health Vault (Patient / Admin)
router.get("/me", authenticate, authorizeRoles("PATIENT", "ADMINISTRATOR"), medicalRecordController.getMyRecords);

// Secure Private Document Storage Routes
router.get("/documents", authenticate, authorizeRoles("PATIENT", "ADMINISTRATOR"), medicalRecordController.listDocuments);
router.post(
  "/documents",
  authenticate,
  authorizeRoles("PATIENT", "ADMINISTRATOR"),
  ingestSingleDocument,
  medicalRecordController.uploadDocument
);
router.get(
  "/documents/:id/download",
  authenticate,
  authorizeRoles("PATIENT", "DOCTOR", "ADMINISTRATOR"),
  medicalRecordController.downloadDocument
);
router.delete(
  "/documents/:id",
  authenticate,
  authorizeRoles("PATIENT", "ADMINISTRATOR"),
  medicalRecordController.deleteDocument
);

// Clinician 6-Digit Access Pass Flow
router.post(
  "/access-pass/generate",
  authenticate,
  authorizeRoles("PATIENT", "ADMINISTRATOR"),
  generateAccessPassRateLimiter,
  medicalRecordController.generateAccessPass
);
router.post(
  "/access-pass/verify",
  authenticate,
  authorizeRoles("DOCTOR", "HOSPITAL_STAFF", "ADMINISTRATOR"),
  verifyAccessPassRateLimiter,
  medicalRecordController.verifyAccessPass
);
router.post("/access-pass/revoke", authenticate, authorizeRoles("PATIENT", "ADMINISTRATOR"), medicalRecordController.revokeAccessPass);

router.rateLimiters = {
  generateAccessPassRateLimiter,
  verifyAccessPassRateLimiter
};

module.exports = router;
