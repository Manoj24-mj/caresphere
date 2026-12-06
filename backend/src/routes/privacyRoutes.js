const express = require("express");
const router = express.Router();
const privacyController = require("../controllers/privacyController");
const { optionalAuth } = require("../middleware/auth");

router.get("/policy", privacyController.getPrivacyPolicy);
router.all("/police-access", optionalAuth, privacyController.handleDisabledPoliceAccess);
router.all("/police-access/*", optionalAuth, privacyController.handleDisabledPoliceAccess);

module.exports = router;
