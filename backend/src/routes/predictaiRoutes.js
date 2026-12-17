"use strict";

const express = require("express");
const router = express.Router();
const predictaiController = require("../controllers/predictaiController");
const { authenticate, authorizeRoles } = require("../middleware/auth");
const { createRateLimiter } = require("../middleware/rateLimiter");

const predictaiMutationLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 40,
  sourceMax: 120,
  keyGenerator: (req, source) => `predictai-write:${req.user?.id || "anon"}:${source}`,
  message: "Too many PredictAI update requests. Please wait a moment."
});

// Public Non-PII Environmental & Provenance Endpoints
router.get("/health", predictaiController.getHealth);
router.get("/datasets", predictaiController.listDatasetSources);
router.get("/environmental/outlook", predictaiController.getPublicEnvironmentalOutlook);

// Patient & Guardian Personalised / Paediatric Health Intelligence (Strict PATIENT / Guardian RBAC)
router.get("/me/consent", authenticate, authorizeRoles("PATIENT"), predictaiController.getMyConsents);
router.put("/me/consent", authenticate, authorizeRoles("PATIENT"), predictaiMutationLimiter, predictaiController.updateMyConsent);
router.put("/me/clinical-context", authenticate, authorizeRoles("PATIENT"), predictaiMutationLimiter, predictaiController.updateClinicalContext);
router.get("/me/summary", authenticate, authorizeRoles("PATIENT"), predictaiController.getMyPredictionSummary);
router.get("/me/dependents", authenticate, authorizeRoles("PATIENT"), predictaiController.listMyDependents);
router.post("/me/dependents", authenticate, authorizeRoles("PATIENT"), predictaiMutationLimiter, predictaiController.createDependentProfile);
router.post("/me/growth", authenticate, authorizeRoles("PATIENT"), predictaiMutationLimiter, predictaiController.addPediatricGrowthRecord);
router.post("/me/symptom-check", authenticate, authorizeRoles("PATIENT"), predictaiMutationLimiter, predictaiController.submitSymptomCheckIn);
router.post("/me/disease-assessment", authenticate, authorizeRoles("PATIENT"), predictaiMutationLimiter, predictaiController.assessDiseaseRisk);

// Doctor Clinical Decision-Support Predictor (Strict DOCTOR RBAC + Pass/Break-Glass Isolation)
router.get(
  "/doctor/authorized-patients",
  authenticate,
  authorizeRoles("DOCTOR"),
  predictaiController.getDoctorAuthorizedPatients
);
router.get(
  "/doctor/predictor",
  authenticate,
  authorizeRoles("DOCTOR"),
  predictaiController.getDoctorPredictor
);

// Hospital Member Predictor Overview (Zero Patient PII)
router.get(
  "/hospital/predictor",
  authenticate,
  authorizeRoles("HOSPITAL_STAFF", "ADMINISTRATOR", "GOVERNMENT"),
  predictaiController.getHospitalPredictor
);

// Administrator Model Monitoring & Data-Quality Error Reporting
router.get(
  "/admin/monitoring",
  authenticate,
  authorizeRoles("ADMINISTRATOR", "GOVERNMENT"),
  predictaiController.getAdminMonitoring
);

// Administrator Prediction Centre — 6 Independent Forecasting Modules (Zero Patient PII)
router.get(
  "/admin/modules/disease",
  authenticate,
  authorizeRoles("ADMINISTRATOR", "GOVERNMENT", "HOSPITAL_STAFF", "DOCTOR"),
  predictaiController.getAdminDiseaseModule
);
router.get(
  "/admin/modules/beds",
  authenticate,
  authorizeRoles("ADMINISTRATOR", "GOVERNMENT", "HOSPITAL_STAFF"),
  predictaiController.getAdminBedModule
);
router.get(
  "/admin/modules/blood",
  authenticate,
  authorizeRoles("ADMINISTRATOR", "GOVERNMENT", "BLOOD_BANK_STAFF", "HOSPITAL_STAFF"),
  predictaiController.getAdminBloodModule
);
router.get(
  "/admin/modules/medicine",
  authenticate,
  authorizeRoles("ADMINISTRATOR", "GOVERNMENT", "SUPPLIER", "HOSPITAL_STAFF"),
  predictaiController.getAdminMedicineModule
);
router.get(
  "/admin/modules/hospital",
  authenticate,
  authorizeRoles("ADMINISTRATOR", "GOVERNMENT", "HOSPITAL_STAFF"),
  predictaiController.getAdminHospitalModule
);
router.get(
  "/admin/modules/staff",
  authenticate,
  authorizeRoles("ADMINISTRATOR", "GOVERNMENT", "HOSPITAL_STAFF", "NURSE"),
  predictaiController.getAdminStaffModule
);
router.get(
  "/admin/datasets/template",
  authenticate,
  authorizeRoles("ADMINISTRATOR", "GOVERNMENT"),
  predictaiController.getDatasetTemplate
);
router.post(
  "/admin/datasets/ingest",
  authenticate,
  authorizeRoles("ADMINISTRATOR", "GOVERNMENT"),
  predictaiMutationLimiter,
  predictaiController.ingestAdminDataset
);
router.post(
  "/admin/weather/refresh",
  authenticate,
  authorizeRoles("ADMINISTRATOR", "GOVERNMENT"),
  predictaiMutationLimiter,
  predictaiController.refreshCityWeatherForecast
);

router.rateLimiters = {
  predictaiMutationLimiter
};

module.exports = router;
