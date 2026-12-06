"use strict";

const crypto = require("node:crypto");
const {
  IntegrationStatus,
  IntegrationError,
  BaseIntegrationAdapter,
  assertSafeProviderUrl,
  verifySignedWebhook,
  fetchWithRetry,
  redactSensitive
} = require("./status");

const ConsentStatus = Object.freeze({
  REQUESTED: "REQUESTED",
  GRANTED: "GRANTED",
  DENIED: "DENIED",
  EXPIRED: "EXPIRED",
  REVOKED: "REVOKED"
});

const SUPPORTED_FHIR_RESOURCES = new Set([
  "Patient",
  "Condition",
  "Observation",
  "DiagnosticReport",
  "MedicationRequest",
  "DocumentReference",
  "Encounter",
  "Immunization"
]);

function validateAbhaAddress(abhaAddress) {
  if (!abhaAddress || typeof abhaAddress !== "string") {
    return { valid: false, reason: "ABHA address is required." };
  }
  const trimmed = abhaAddress.trim().toLowerCase();
  const isValid = /^[a-z0-9._-]{4,50}@(abdm|sbx)$/.test(trimmed);
  return {
    valid: isValid,
    normalized: isValid ? trimmed : null,
    reason: isValid ? null : "ABHA address must match <handle>@abdm or <handle>@sbx."
  };
}

class AbdmIntegrationAdapter extends BaseIntegrationAdapter {
  constructor(env = process.env, deps = {}) {
    super({
      id: "abdm",
      name: "ABDM Gateway (HIP / HIU / ABHA)",
      category: "HEALTH_EXCHANGE",
      requiredEnvVars: [
        "ABDM_ENV",
        "ABDM_GATEWAY_URL",
        "ABDM_CLIENT_ID",
        "ABDM_CLIENT_SECRET",
        "ABDM_HIP_ID",
        "ABDM_HIU_ID",
        "ABDM_WEBHOOK_SECRET"
      ],
      requiredApprovals: [
        "NHA ABDM Sandbox / Production Onboarding Approval",
        "WASA Security Audit & HIP/HIU Registration Certificate"
      ]
    });
    this.env = env;
    this.fetchImpl = deps.fetchImpl || global.fetch;
    this.webhookReplayStore = new Map();
    this._cachedToken = null;
    this._tokenExpiresAt = 0;
  }

  validateConfig() {
    const mode = String(this.env.ABDM_ENV || this.env.ABDM_MODE || "blocked").trim().toLowerCase();
    const gatewayUrl = String(this.env.ABDM_GATEWAY_URL || "").trim();
    const clientId = String(this.env.ABDM_CLIENT_ID || "").trim();
    const clientSecret = String(this.env.ABDM_CLIENT_SECRET || "").trim();
    const hipId = String(this.env.ABDM_HIP_ID || "").trim();
    const hiuId = String(this.env.ABDM_HIU_ID || "").trim();
    const webhookSecret = String(this.env.ABDM_WEBHOOK_SECRET || "").trim();

    if ((mode !== "sandbox" && mode !== "production") || !gatewayUrl || !clientId || !clientSecret || (!hipId && !hiuId)) {
      return {
        configured: false,
        reason: "BLOCKED — EXTERNAL ACCESS REQUIRED: ABDM gateway onboarding, HIP/HIU registration, and client credentials are not configured."
      };
    }

    if (String(this.env.NODE_ENV || "").toLowerCase() === "production" && mode === "sandbox") {
      return {
        configured: false,
        reason: "ABDM sandbox mode is forbidden when NODE_ENV=production."
      };
    }

    let safeUrl;
    try {
      safeUrl = assertSafeProviderUrl(gatewayUrl, { allowHttpInDev: true, env: this.env });
    } catch (err) {
      return { configured: false, reason: err.message };
    }

    return {
      configured: true,
      mode,
      gatewayUrl: safeUrl,
      clientId,
      clientSecret,
      hipId,
      hiuId,
      webhookSecret
    };
  }

  _buildCorrelationHeaders(mode, requestId = null) {
    const corrId = requestId || crypto.randomUUID();
    return {
      requestId: corrId,
      headers: {
        "Content-Type": "application/json",
        "X-Request-Id": corrId,
        "X-CM-ID": mode === "production" ? "abdm" : "sbx",
        TIMESTAMP: new Date().toISOString()
      }
    };
  }

  async _getGatewayAccessToken(cfg) {
    if (this._cachedToken && Date.now() < this._tokenExpiresAt - 15000) {
      return this._cachedToken;
    }

    const { headers } = this._buildCorrelationHeaders(cfg.mode);
    const res = await fetchWithRetry({
      url: `${cfg.gatewayUrl}/gateway/v0.5/sessions`,
      method: "POST",
      headers,
      body: JSON.stringify({
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret,
        grantType: "client_credentials"
      }),
      timeoutMs: 6000,
      maxRetries: 1,
      idempotencyKey: headers["X-Request-Id"],
      fetchImpl: this.fetchImpl
    });

    if (!res.ok) {
      throw new IntegrationError(`ABDM gateway session returned HTTP ${res.status}.`, {
        code: "ABDM_SESSION_ERROR",
        statusCode: 502,
        integrationStatus: IntegrationStatus.DEGRADED
      });
    }

    const payload = await res.json();
    if (!payload || !payload.accessToken) {
      throw new IntegrationError("ABDM gateway session response did not include accessToken.", {
        code: "ABDM_SESSION_MALFORMED",
        statusCode: 502,
        integrationStatus: IntegrationStatus.UNAVAILABLE
      });
    }

    const ttlMs = Number(payload.expiresIn || 900) * 1000;
    this._cachedToken = payload.accessToken;
    this._tokenExpiresAt = Date.now() + Math.max(30000, ttlMs);
    return this._cachedToken;
  }

  async checkHealth() {
    const cfg = this.validateConfig();
    if (!cfg.configured) {
      this.status = IntegrationStatus.BLOCKED_EXTERNAL_ACCESS;
      this.lastCheckedAt = new Date().toISOString();
      return this.getSafeStatus();
    }

    try {
      await this._getGatewayAccessToken(cfg);
      this.recordSuccess();
    } catch (err) {
      this.recordFailure(err, err.integrationStatus || IntegrationStatus.UNAVAILABLE);
    }
    return this.getSafeStatus();
  }

  async createConsentRequest({ abhaAddress, patientId, purposeCode = "CAREMGT", hiTypes = ["DiagnosticReport", "Prescription"], expiryIso }) {
    const cfg = this.validateConfig();
    if (!cfg.configured) {
      throw new IntegrationError(cfg.reason, {
        code: "ABDM_EXTERNAL_ACCESS_REQUIRED",
        statusCode: 503,
        integrationStatus: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS
      });
    }

    const abhaCheck = validateAbhaAddress(abhaAddress);
    if (!abhaCheck.valid) {
      throw new IntegrationError(abhaCheck.reason, { code: "INVALID_ABHA_ADDRESS", statusCode: 400 });
    }
    if (!patientId) {
      throw new IntegrationError("Internal patientId is required for ABDM consent linkage.", { code: "PATIENT_ID_REQUIRED", statusCode: 400 });
    }

    const token = await this._getGatewayAccessToken(cfg);
    const { requestId, headers } = this._buildCorrelationHeaders(cfg.mode);
    const consentExpiresAt = expiryIso || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const res = await fetchWithRetry({
      url: `${cfg.gatewayUrl}/gateway/v0.5/consent-requests/init`,
      method: "POST",
      headers: {
        ...headers,
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        requestId,
        timestamp: headers.TIMESTAMP,
        consent: {
          purpose: { code: purposeCode, text: "Care Management" },
          patient: { id: abhaCheck.normalized },
          hiu: { id: cfg.hiuId || cfg.hipId },
          hiTypes,
          permission: {
            accessMode: "VIEW",
            dateRange: {
              from: new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString(),
              to: new Date().toISOString()
            },
            dataEraseAt: consentExpiresAt
          }
        }
      }),
      timeoutMs: 6000,
      maxRetries: 1,
      idempotencyKey: requestId,
      fetchImpl: this.fetchImpl
    });

    if (!res.ok) {
      throw new IntegrationError(`ABDM consent init returned HTTP ${res.status}.`, {
        code: "ABDM_CONSENT_INIT_FAILED",
        statusCode: 502,
        integrationStatus: IntegrationStatus.DEGRADED
      });
    }

    const ack = await res.json();
    this.recordSuccess();
    return {
      status: IntegrationStatus.CONNECTED,
      correlationRequestId: requestId,
      consentStatus: ConsentStatus.REQUESTED,
      gatewayAcknowledged: Boolean(ack)
    };
  }

  validateConsentArtefact(artefact) {
    if (!artefact || typeof artefact !== "object") {
      return { valid: false, reason: "Missing ABDM consent artefact." };
    }
    const status = String(artefact.status || "").toUpperCase();
    if (status === ConsentStatus.REVOKED) {
      return { valid: false, reason: "Patient consent has been revoked." };
    }
    if (status === ConsentStatus.DENIED) {
      return { valid: false, reason: "Patient consent request was denied." };
    }
    if (status !== ConsentStatus.GRANTED) {
      return { valid: false, reason: `Consent status ${status || "UNKNOWN"} is not GRANTED.` };
    }
    const eraseAt = artefact.permission?.dataEraseAt ? Date.parse(artefact.permission.dataEraseAt) : NaN;
    if (!Number.isFinite(eraseAt) || eraseAt <= Date.now()) {
      return { valid: false, reason: "ABDM consent artefact has expired or lacks dataEraseAt." };
    }
    return { valid: true, consentId: artefact.consentId ? String(artefact.consentId).trim() : null };
  }

  normalizeFhirBundle(bundle) {
    if (!bundle || bundle.resourceType !== "Bundle" || !Array.isArray(bundle.entry)) {
      throw new IntegrationError("Invalid ABDM FHIR R4 Bundle payload.", {
        code: "INVALID_FHIR_BUNDLE",
        statusCode: 422,
        integrationStatus: IntegrationStatus.DEGRADED
      });
    }

    const resources = [];
    for (const item of bundle.entry) {
      const resource = item && item.resource;
      if (!resource || !resource.resourceType || !SUPPORTED_FHIR_RESOURCES.has(resource.resourceType)) {
        continue;
      }
      resources.push({
        resourceType: resource.resourceType,
        id: resource.id ? String(resource.id) : null,
        status: resource.status ? String(resource.status) : null,
        recordedAt: resource.effectiveDateTime || resource.recordedDate || resource.authoredOn || null
      });
    }

    return {
      bundleId: bundle.id ? String(bundle.id) : null,
      totalEntries: bundle.entry.length,
      supportedCount: resources.length,
      resources
    };
  }

  verifyAndParseWebhook({ rawBody, signatureHeader, timestampHeader, payload }) {
    const cfg = this.validateConfig();
    const secret = cfg.webhookSecret || this.env.ABDM_WEBHOOK_SECRET;
    verifySignedWebhook({
      rawBody,
      signatureHeader,
      timestampHeader,
      secret,
      replayStore: this.webhookReplayStore
    });

    const requestId = payload?.requestId || payload?.resp?.requestId;
    if (!requestId) {
      throw new IntegrationError("ABDM webhook callback missing requestId.", {
        code: "INVALID_WEBHOOK_PAYLOAD",
        statusCode: 400
      });
    }

    const notification = payload?.notification || {};
    const rawStatus = notification.status ? String(notification.status).toUpperCase() : "CALLBACK_RECEIVED";
    this.recordSuccess();
    return {
      accepted: true,
      requestId: String(requestId),
      consentStatus: Object.values(ConsentStatus).includes(rawStatus) ? rawStatus : null,
      consentArtefactIds: Array.isArray(notification.consentArtefacts)
        ? notification.consentArtefacts.map(item => item?.id).filter(Boolean)
        : [],
      metadata: redactSensitive({ status: rawStatus, callbackType: payload?.callbackType || "abdm-notify" })
    };
  }
}

module.exports = {
  AbdmIntegrationAdapter,
  ConsentStatus,
  SUPPORTED_FHIR_RESOURCES,
  validateAbhaAddress
};
