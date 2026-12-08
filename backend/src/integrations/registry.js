"use strict";

const { IntegrationStatus } = require("./status");
const { HmsIntegrationAdapter } = require("./hmsAdapter");
const { AmbulanceCadAdapter } = require("./ambulanceCadAdapter");
const { AbdmIntegrationAdapter } = require("./abdmAdapter");
const { AadhaarIntegrationAdapter } = require("./aadhaarAdapter");
const { NotificationIntegrationAdapter } = require("./notificationAdapter");
const { parseRedisConfig, RedisRespClient } = require("../config/redisClient");

function buildIntegrationRegistry({ env = process.env, fetchImpl = null, redisClient = null } = {}) {
  const hms = new HmsIntegrationAdapter(env, { fetchImpl });
  const ambulanceCad = new AmbulanceCadAdapter(env, { fetchImpl });
  const abdm = new AbdmIntegrationAdapter(env, { fetchImpl });
  const aadhaar = new AadhaarIntegrationAdapter(env, { fetchImpl });
  const notifications = new NotificationIntegrationAdapter(env, { fetchImpl });
  const redisConfig = parseRedisConfig(env);
  const ownedRedisClient = redisClient || (redisConfig.configured ? new RedisRespClient(redisConfig) : null);

  const requireInProd = String(env.REDIS_REQUIRE_IN_PRODUCTION || "true").toLowerCase() !== "false";
  const failPolicy = String(env.REDIS_FAIL_POLICY || (String(env.NODE_ENV || "").toLowerCase() === "production" ? "fail_closed" : "degraded_memory")).toLowerCase();

  async function getRedisStatusSnapshot() {
    if (!redisConfig.configured) {
      return {
        id: "redis",
        name: "Shared Redis Rate Limiter",
        category: "INFRASTRUCTURE",
        status: redisConfig.invalid ? IntegrationStatus.UNAVAILABLE : IntegrationStatus.BLOCKED_EXTERNAL_ACCESS,
        configured: false,
        invalid: Boolean(redisConfig.invalid),
        requiredInProduction: requireInProd,
        failPolicy,
        tlsEnabled: false,
        blockingReason: redisConfig.reason,
        requiredEnvVars: ["REDIS_URL", "REDIS_FAIL_POLICY"],
        checkedAt: new Date().toISOString()
      };
    }

    try {
      const pong = await ownedRedisClient.ping();
      return {
        id: "redis",
        name: "Shared Redis Rate Limiter",
        category: "INFRASTRUCTURE",
        status: pong ? IntegrationStatus.CONNECTED : IntegrationStatus.DEGRADED,
        configured: true,
        requiredInProduction: requireInProd,
        failPolicy,
        tlsEnabled: Boolean(redisConfig.tls),
        checkedAt: new Date().toISOString()
      };
    } catch (err) {
      return {
        id: "redis",
        name: "Shared Redis Rate Limiter",
        category: "INFRASTRUCTURE",
        status: IntegrationStatus.UNAVAILABLE,
        configured: true,
        requiredInProduction: requireInProd,
        failPolicy,
        tlsEnabled: Boolean(redisConfig.tls),
        lastError: err.message,
        checkedAt: new Date().toISOString()
      };
    }
  }

  function isConnected(snapshot) {
    return snapshot && snapshot.status === IntegrationStatus.CONNECTED;
  }

  async function getPublicHealthSummary({ dbConnected = false, checkRedis = false } = {}) {
    const hmsSnap = hms.getSafeStatus();
    const cadSnap = ambulanceCad.getSafeStatus();
    const abdmSnap = abdm.getSafeStatus();
    const aadhaarSnap = aadhaar.getSafeStatus();
    const notifSnap = notifications.getSafeStatus();
    const redisSnap = checkRedis || redisConfig.configured
      ? await getRedisStatusSnapshot()
      : {
          status: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS,
          configured: false,
          requiredInProduction: requireInProd
        };

    return {
      postgresqlPersistence: Boolean(dbConnected),
      realTimeHospitalTelemetry: isConnected(hmsSnap),
      liveEmergency108Dispatch: isConnected(cadSnap),
      realAadhaarAbdmVerification: isConnected(abdmSnap) || isConnected(aadhaarSnap),
      externalSmsPushGateway: isConnected(notifSnap),
      sharedRedisRateLimiting: isConnected(redisSnap),
      statuses: {
        hms: hmsSnap.status,
        ambulanceCad: cadSnap.status,
        abdm: abdmSnap.status,
        aadhaar: aadhaarSnap.status,
        notifications: notifSnap.status,
        redis: redisSnap.status
      }
    };
  }

  async function verifyConfiguredConnections() {
    await Promise.all([
      hms.checkHealth(),
      ambulanceCad.checkHealth(),
      abdm.checkHealth(),
      aadhaar.checkHealth(),
      notifications.checkHealth()
    ]);
    return getAdminStatusSnapshot();
  }

  async function getAdminStatusSnapshot({ dbConnected = false, verifyLive = false } = {}) {
    if (verifyLive) {
      await Promise.all([
        hms.checkHealth(),
        ambulanceCad.checkHealth(),
        abdm.checkHealth(),
        aadhaar.checkHealth(),
        notifications.checkHealth()
      ]);
    }
    const redisSnap = await getRedisStatusSnapshot();
    const integrations = {
      hms: hms.getSafeStatus(),
      ambulanceCad: ambulanceCad.getSafeStatus(),
      abdm: abdm.getSafeStatus(),
      aadhaar: aadhaar.getSafeStatus(),
      notifications: notifications.getSafeStatus(),
      redis: redisSnap
    };

    const allValues = Object.values(integrations);
    const activeCount = allValues.filter(item => item.status === IntegrationStatus.CONNECTED).length;
    const blockedCount = allValues.filter(item => item.status === IntegrationStatus.BLOCKED_EXTERNAL_ACCESS).length;

    return {
      service: "CareSphere Government Healthcare Resource Management API",
      activeNode: "bengaluru",
      database: dbConnected ? "connected" : "unavailable",
      overallStatus: activeCount === allValues.length
        ? IntegrationStatus.CONNECTED
        : "INTEGRATION_IMPLEMENTATION_COMPLETE_EXTERNAL_ACTIVATION_PENDING",
      summary: {
        totalAdapters: allValues.length,
        connected: activeCount,
        blockedExternalAccess: blockedCount
      },
      integrations,
      checkedAt: new Date().toISOString()
    };
  }

  function validateStartupConfig() {
    const warnings = [];
    if (redisConfig.invalid) {
      warnings.push(redisConfig.reason);
    }
    if (String(env.NODE_ENV || "").toLowerCase() === "production" && !redisConfig.configured && requireInProd) {
      warnings.push("REDIS_URL is missing or invalid in production; shared rate limiting and OTP/registration session storage will fail closed (503) unless REDIS_ALLOW_DEGRADED_MEMORY=true.");
    }
    return {
      ok: !redisConfig.invalid,
      warnings
    };
  }

  return {
    adapters: {
      hms,
      ambulanceCad,
      abdm,
      aadhaar,
      notifications
    },
    redisConfig,
    redisClient: ownedRedisClient,
    getRedisStatusSnapshot,
    verifyConfiguredConnections,
    getPublicHealthSummary,
    getAdminStatusSnapshot,
    validateStartupConfig
  };
}

const defaultRegistry = buildIntegrationRegistry();

module.exports = {
  buildIntegrationRegistry,
  defaultRegistry
};
