const express = require("express");
const router = express.Router();
const { checkDatabaseHealth } = require("../config/database");
const { checkOfficialRedisHealth } = require("../config/redisClient");
const { resolveSmtpConfig } = require("../services/emailService");
const { defaultRegistry } = require("../integrations/registry");

const authRoutes = require("./authRoutes");
const userRoutes = require("./userRoutes");
const cityRoutes = require("./cityRoutes");
const hospitalRoutes = require("./hospitalRoutes");
const bedRoutes = require("./bedRoutes");
const doctorRoutes = require("./doctorRoutes");
const appointmentRoutes = require("./appointmentRoutes");
const bloodBankRoutes = require("./bloodBankRoutes");
const medicineRoutes = require("./medicineRoutes");
const ambulanceRoutes = require("./ambulanceRoutes");
const medicalRecordRoutes = require("./medicalRecordRoutes");
const prescriptionRoutes = require("./prescriptionRoutes");
const privacyRoutes = require("./privacyRoutes");
const chatRoutes = require("./chatRoutes");
const integrationRoutes = require("./integrationRoutes");
const predictaiRoutes = require("./predictaiRoutes");

function resolveRegistry(req) {
  return (req && req.app && req.app.locals && req.app.locals.integrationRegistry) || defaultRegistry;
}

// Health check endpoint (truthful runtime integration indicators; no secrets leaked)
router.get("/health", async (req, res) => {
  const dbConnected = await checkDatabaseHealth();
  const registry = resolveRegistry(req);
  const integrations = await registry.getPublicHealthSummary({ dbConnected });

  res.json({
    status: "healthy",
    service: "CareSphere Government Healthcare Resource Management API",
    version: "1.0.0",
    activeNode: "bengaluru",
    database: dbConnected ? "connected" : "unavailable",
    integrations,
    timestamp: new Date().toISOString()
  });
});

// Strict readiness probe (returns 503 if PostgreSQL or required production Redis is unreachable)
router.get("/ready", async (req, res) => {
  const dbConnected = await checkDatabaseHealth();
  const registry = resolveRegistry(req);
  const redisSnap = await registry.getRedisStatusSnapshot();
  const officialRedisSnap = redisSnap.configured ? await checkOfficialRedisHealth() : { configured: false, connected: false, status: "NOT_CONFIGURED" };
  const smtpSnap = resolveSmtpConfig();
  const redisMustBeHealthy =
    (process.env.NODE_ENV === "production" && redisSnap.requiredInProduction) ||
    (redisSnap.configured && redisSnap.failPolicy === "fail_closed");
  const redisReady = !redisMustBeHealthy || (redisSnap.status === "CONNECTED" && (!officialRedisSnap.configured || officialRedisSnap.connected));
  const isReady = Boolean(dbConnected && redisReady);

  res.status(isReady ? 200 : 503).json({
    status: isReady ? "ready" : "unavailable",
    database: dbConnected ? "connected" : "unavailable",
    redis: redisSnap.configured ? (officialRedisSnap.configured ? officialRedisSnap.status : redisSnap.status) : "not_configured_local_fallback",
    emailOtp: {
      redisStatus: officialRedisSnap.configured ? officialRedisSnap.status : (redisSnap.configured ? redisSnap.status : "NOT_CONFIGURED"),
      smtpConfigured: Boolean(smtpSnap.configured),
      smtpMode: smtpSnap.configured ? smtpSnap.mode : "unconfigured"
    },
    activeNode: "bengaluru",
    timestamp: new Date().toISOString()
  });
});

// Mount domain routes
router.use("/auth", authRoutes);
router.use("/users", userRoutes);
router.use("/cities", cityRoutes);
router.use("/hospitals", hospitalRoutes);
router.use("/beds", bedRoutes);
router.use("/doctors", doctorRoutes);
router.use("/appointments", appointmentRoutes);
router.use("/blood-banks", bloodBankRoutes);
router.use("/blood-inventory", bloodBankRoutes);
router.use("/medicines", medicineRoutes);
router.use("/medicine-inventory", medicineRoutes);
router.use("/ambulances", ambulanceRoutes);
router.use("/ambulance-requests", ambulanceRoutes);
router.use("/medical-records", medicalRecordRoutes);
router.use("/prescriptions", prescriptionRoutes);
router.use("/privacy", privacyRoutes);
router.use("/chat", chatRoutes);
router.use("/integrations", integrationRoutes);
router.use("/predictai", predictaiRoutes);

module.exports = router;
