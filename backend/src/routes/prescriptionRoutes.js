const express = require("express");
const router = express.Router();
const prescriptionController = require("../controllers/prescriptionController");
const { authenticate, authorizeRoles } = require("../middleware/auth");

router.get("/my", authenticate, authorizeRoles("PATIENT"), prescriptionController.getMyPrescriptions);
router.get("/", authenticate, authorizeRoles("PATIENT"), prescriptionController.getMyPrescriptions);

module.exports = router;
