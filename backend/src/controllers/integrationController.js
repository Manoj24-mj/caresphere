"use strict";

const { checkDatabaseHealth, getPrisma } = require("../config/database");
const { recordAudit } = require("../middleware/audit");
const { success, error } = require("../utils/response");
const { defaultRegistry } = require("../integrations/registry");
const { IntegrationStatus, IntegrationError } = require("../integrations/status");
const hospitalRepository = require("../repositories/hospitalRepository");

function resolveRegistry(req) {
  return (req && req.app && req.app.locals && req.app.locals.integrationRegistry) || defaultRegistry;
}

async function getIntegrationStatus(req, res, next) {
  try {
    const registry = resolveRegistry(req);
    const dbConnected = await checkDatabaseHealth();
    const verifyLive = String(req.query?.verify || "").toLowerCase() === "true";
    const snapshot = await registry.getAdminStatusSnapshot({ dbConnected, verifyLive });

    await recordAudit(
      req.user ? req.user.id : null,
      verifyLive ? "INTEGRATION_STATUS_VERIFIED" : "INTEGRATION_STATUS_VIEWED",
      "IntegrationRegistry",
      "system",
      req,
      { overallStatus: snapshot.overallStatus, verifyLive }
    );

    return success(res, snapshot, "Integration readiness snapshot retrieved.");
  } catch (err) {
    return next(err);
  }
}

async function verifyIntegrations(req, res, next) {
  try {
    const registry = resolveRegistry(req);
    const dbConnected = await checkDatabaseHealth();
    const snapshot = await registry.getAdminStatusSnapshot({ dbConnected, verifyLive: true });

    await recordAudit(
      req.user ? req.user.id : null,
      "INTEGRATION_LIVE_VERIFY",
      "IntegrationRegistry",
      "system",
      req,
      { overallStatus: snapshot.overallStatus, connected: snapshot.summary.connected }
    );

    return success(res, snapshot, "Configured integration health checks completed.");
  } catch (err) {
    return next(err);
  }
}

async function triggerHmsSync(req, res, next) {
  try {
    const registry = resolveRegistry(req);
    const hms = registry.adapters.hms;
    const cfg = hms.validateConfig();

    if (!cfg.configured) {
      await recordAudit(
        req.user ? req.user.id : null,
        "HMS_SYNC_BLOCKED",
        "IntegrationAdapter",
        hms.id,
        req,
        { reason: cfg.reason }
      );
      return error(
        res,
        cfg.reason,
        503,
        {
          code: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS,
          requiredEnvVars: hms.requiredEnvVars
        }
      );
    }

    const body = req.body || {};
    const syncResult = await hms.syncHospitals({
      maxPages: Number(body.maxPages || 5)
    });

    let persistedHospitals = 0;
    let skippedUnknownHospitals = 0;
    let staleSkipped = 0;

    for (const rec of syncResult.records || []) {
      if (rec.isStale) {
        staleSkipped += 1;
        continue;
      }
      if (!rec.beds || rec.beds.length === 0) continue;

      const bedsMap = {};
      for (const b of rec.beds) {
        bedsMap[b.category.toLowerCase()] = [b.available, b.total];
      }
      try {
        const updated = await hospitalRepository.updateBedAvailability({
          hospitalId: rec.hospitalId,
          beds: bedsMap,
          changedByUserId: req.user?.id || null
        });
        if (updated) persistedHospitals += 1;
        else skippedUnknownHospitals += 1;
      } catch {
        skippedUnknownHospitals += 1;
      }
    }

    await recordAudit(
      req.user ? req.user.id : null,
      "HMS_SYNC_COMPLETED",
      "IntegrationAdapter",
      hms.id,
      req,
      { syncedCount: syncResult.syncedCount, staleCount: syncResult.staleCount, persistedHospitals, staleSkipped }
    );

    return success(res, { ...syncResult, persistedHospitals, skippedUnknownHospitals, staleSkipped }, "HMS availability synchronized.");
  } catch (err) {
    if (err instanceof IntegrationError) {
      return error(res, err.message, err.statusCode, {
        code: err.code,
        integrationStatus: err.integrationStatus
      });
    }
    return next(err);
  }
}

async function handleAmbulanceCadWebhook(req, res, next) {
  try {
    const registry = resolveRegistry(req);
    const cad = registry.adapters.ambulanceCad;
    const signatureHeader = req.get("x-caresphere-signature") || req.get("x-cad-signature") || "";
    const timestampHeader = req.get("x-caresphere-timestamp") || req.get("x-cad-timestamp") || "";
    const rawBody = req.rawBody || JSON.stringify(req.body || {});

    const verifiedEvent = cad.verifyAndParseWebhook({
      rawBody,
      signatureHeader,
      timestampHeader,
      payload: req.body || {}
    });

    let updatedRequestId = null;
    const VALID_DB_STATUSES = new Set(["REQUESTED", "DISPATCHED", "EN_ROUTE", "ARRIVED", "COMPLETED", "CANCELLED"]);
    if (verifiedEvent.dispatchId && VALID_DB_STATUSES.has(verifiedEvent.status)) {
      try {
        const prisma = getPrisma();
        const existing = await prisma.ambulanceRequest.findUnique({
          where: { id: String(verifiedEvent.dispatchId) }
        });
        if (existing) {
          await prisma.ambulanceRequest.update({
            where: { id: existing.id },
            data: { status: verifiedEvent.status }
          });
          updatedRequestId = existing.id;
        }
      } catch {
        // Keep webhook acknowledgment honest without failing on optional lookup
      }
    }

    await recordAudit(
      null,
      "CAD_WEBHOOK_PROCESSED",
      "AmbulanceDispatch",
      verifiedEvent.dispatchId || verifiedEvent.providerAcknowledgementId || "unknown",
      req,
      {
        status: verifiedEvent.status,
        updatedRequestId
      }
    );

    return success(res, { ...verifiedEvent, accepted: true, updatedRequestId }, "Ambulance CAD webhook processed.");
  } catch (err) {
    if (err instanceof IntegrationError) {
      return error(res, err.message, err.statusCode, {
        code: err.code,
        integrationStatus: err.integrationStatus
      });
    }
    return next(err);
  }
}

async function handleAbdmWebhook(req, res, next) {
  try {
    const registry = resolveRegistry(req);
    const abdm = registry.adapters.abdm;
    const signatureHeader = req.get("x-caresphere-signature") || req.get("x-abdm-signature") || "";
    const timestampHeader = req.get("x-caresphere-timestamp") || req.get("x-abdm-timestamp") || "";
    const rawBody = req.rawBody || JSON.stringify(req.body || {});

    const verifiedEvent = abdm.verifyAndParseWebhook({
      rawBody,
      signatureHeader,
      timestampHeader,
      payload: req.body || {}
    });

    await recordAudit(
      null,
      "ABDM_WEBHOOK_PROCESSED",
      "AbdmGateway",
      verifiedEvent.requestId || "unknown",
      req,
      {
        consentStatus: verifiedEvent.consentStatus
      }
    );

    return success(res, verifiedEvent, "ABDM webhook callback processed.");
  } catch (err) {
    if (err instanceof IntegrationError) {
      return error(res, err.message, err.statusCode, {
        code: err.code,
        integrationStatus: err.integrationStatus
      });
    }
    return next(err);
  }
}

module.exports = {
  getIntegrationStatus,
  verifyIntegrations,
  triggerHmsSync,
  handleAmbulanceCadWebhook,
  handleAbdmWebhook
};
