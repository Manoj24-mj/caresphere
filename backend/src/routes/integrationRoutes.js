"use strict";

const express = require("express");
const { authenticate, authorizeRoles } = require("../middleware/auth");
const { createRateLimiter } = require("../middleware/rateLimiter");
const controller = require("../controllers/integrationController");

const router = express.Router();

const webhookRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 120,
  keyGenerator: (req) => `webhook:${req.path}:${req.ip || req.socket?.remoteAddress || "unknown"}`,
  message: "Webhook rate limit exceeded."
});

const adminSyncRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 10,
  keyGenerator: (req) => `hms-sync:${req.user?.id || req.ip || "unknown"}`,
  message: "Too many HMS sync triggers. Please wait before retrying."
});

router.get(
  "/status",
  authenticate,
  authorizeRoles("ADMINISTRATOR", "GOVERNMENT"),
  controller.getIntegrationStatus
);

router.post(
  "/verify",
  authenticate,
  authorizeRoles("ADMINISTRATOR", "GOVERNMENT"),
  adminSyncRateLimiter,
  controller.verifyIntegrations
);

router.post(
  "/hms/sync",
  authenticate,
  authorizeRoles("ADMINISTRATOR", "GOVERNMENT"),
  adminSyncRateLimiter,
  controller.triggerHmsSync
);

router.post("/webhooks/ambulance-cad", webhookRateLimiter, controller.handleAmbulanceCadWebhook);
router.post("/webhooks/abdm", webhookRateLimiter, controller.handleAbdmWebhook);

module.exports = router;
module.exports.rateLimiters = {
  webhookRateLimiter,
  adminSyncRateLimiter
};
