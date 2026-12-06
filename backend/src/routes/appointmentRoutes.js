const express = require("express");
const router = express.Router();
const appointmentController = require("../controllers/appointmentController");
const { authenticate, authorizeRoles } = require("../middleware/auth");

router.post("/", authenticate, authorizeRoles("PATIENT"), appointmentController.requestAppointment);
router.get("/my", authenticate, authorizeRoles("PATIENT"), appointmentController.getMyAppointments);

module.exports = router;
