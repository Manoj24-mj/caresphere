const crypto = require("node:crypto");
const {
  IntegrationStatus,
  IntegrationError,
  BaseIntegrationAdapter,
  assertSafeProviderUrl,
  fetchWithRetry,
  verifySignedWebhook
} = require("./status");

const DispatchLifecycleStatus = Object.freeze({
  SUBMITTED: "SUBMITTED",
  ACCEPTED: "ACCEPTED",
  DISPATCHED: "DISPATCHED",
  ARRIVED: "ARRIVED",
  COMPLETED: "COMPLETED",
  REJECTED: "REJECTED",
  UNKNOWN: "UNKNOWN"
});

const PROVIDER_STATUS_MAP = {
  SUBMITTED: DispatchLifecycleStatus.SUBMITTED,
  ACCEPTED: DispatchLifecycleStatus.ACCEPTED,
  DISPATCHED: DispatchLifecycleStatus.DISPATCHED,
  EN_ROUTE: DispatchLifecycleStatus.DISPATCHED,
  ARRIVED: DispatchLifecycleStatus.ARRIVED,
  COMPLETED: DispatchLifecycleStatus.COMPLETED,
  REJECTED: DispatchLifecycleStatus.REJECTED,
  CANCELLED: DispatchLifecycleStatus.REJECTED
};

/**
 * Authorized Emergency Dispatch CAD Adapter (e.g. State 108 EMRI CAD API when officially approved).
 * Never calls 108/112 in dev/test, never fakes GPS coordinates, and uses Idempotency-Key safely.
 */
class AmbulanceCadAdapter extends BaseIntegrationAdapter {
  constructor(env = process.env, deps = {}) {
    super({
      id: "ambulanceCad",
      name: "Authorized Emergency CAD Dispatch Adapter",
      category: "EMERGENCY_DISPATCH",
      requiredEnvVars: [
        "AMBULANCE_CAD_ENABLED",
        "AMBULANCE_CAD_API_URL",
        "AMBULANCE_CAD_API_KEY",
        "AMBULANCE_CAD_WEBHOOK_SECRET",
        "AMBULANCE_CAD_PROVIDER_NAME"
      ],
      requiredApprovals: [
        "Official State 108 / EMRI / Municipal CAD API Integration Contract",
        "Non-emergency sandbox test endorsement & signed SLA"
      ]
    });
    this.env = env;
    this.fetchImpl = deps.fetchImpl || global.fetch;
    this.webhookReplayStore = new Map();
  }

  validateConfig() {
    const enabled = String(this.env.AMBULANCE_CAD_ENABLED || "").toLowerCase() === "true";
    const apiUrl = this.env.AMBULANCE_CAD_API_URL;
    const apiKey = this.env.AMBULANCE_CAD_API_KEY;
    const providerName = this.env.AMBULANCE_CAD_PROVIDER_NAME;

    if (!enabled || !apiUrl || !apiKey) {
      return {
        configured: false,
        reason: "BLOCKED — EXTERNAL ACCESS REQUIRED: Authorized emergency CAD credentials and AMBULANCE_CAD_ENABLED=true are not configured."
      };
    }

    const isProd = String(this.env.NODE_ENV || "").toLowerCase() === "production";
    if (isProd && String(this.env.AMBULANCE_CAD_ENV || "").toLowerCase() === "sandbox") {
      return {
        configured: false,
        reason: "Sandbox/test CAD mode is forbidden when NODE_ENV=production."
      };
    }

    let safeUrl;
    try {
      safeUrl = assertSafeProviderUrl(apiUrl, { allowHttpInDev: true, env: this.env });
    } catch (err) {
      return { configured: false, reason: err.message };
    }

    return {
      configured: true,
      baseUrl: safeUrl,
      apiKey: String(apiKey).trim(),
      webhookSecret: this.env.AMBULANCE_CAD_WEBHOOK_SECRET || "",
      providerName: String(providerName || "Official CAD Provider").trim()
    };
  }

  async checkHealth() {
    const cfg = this.validateConfig();
    if (!cfg.configured) {
      this.status = IntegrationStatus.BLOCKED_EXTERNAL_ACCESS;
      this.lastCheckedAt = new Date().toISOString();
      return this.getSafeStatus();
    }

    try {
      const res = await fetchWithRetry({
        url: `${cfg.baseUrl}/health`,
        method: "GET",
        headers: { "X-Api-Key": cfg.apiKey, Accept: "application/json" },
        timeoutMs: 4000,
        maxRetries: 1,
        fetchImpl: this.fetchImpl
      });
      if (res.ok) this.recordSuccess();
      else this.recordFailure(new Error(`CAD health HTTP ${res.status}`), IntegrationStatus.DEGRADED);
    } catch (err) {
      this.recordFailure(err, IntegrationStatus.UNAVAILABLE);
    }
    return this.getSafeStatus();
  }

  /**
   * Submits an emergency dispatch request strictly using minimum necessary data & idempotency key.
   * On timeout, returns UNKNOWN rather than blindly retrying and creating duplicate ambulances!
   */
  async submitDispatch({
    requestId,
    pickupAddress,
    contactPhone,
    emergencyType,
    destinationHospital,
    consentConfirmed,
    idempotencyKey
  }) {
    if (String(this.env.NODE_ENV || "").toLowerCase() === "test" && !this.env.ALLOW_SANDBOX_CAD_TEST) {
      throw new IntegrationError("Live/external dispatch calls are disabled during automated tests.", {
        code: "CAD_TEST_SAFETY_BLOCK",
        statusCode: 503,
        integrationStatus: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS
      });
    }

    const cfg = this.validateConfig();
    if (!cfg.configured) {
      throw new IntegrationError(cfg.reason, {
        code: "CAD_EXTERNAL_ACCESS_REQUIRED",
        statusCode: 503,
        integrationStatus: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS
      });
    }

    if (consentConfirmed !== true) {
      throw new IntegrationError("Explicit patient or caller dispatch consent is required.", {
        code: "DISPATCH_CONSENT_REQUIRED",
        statusCode: 400
      });
    }
    if (!pickupAddress || !contactPhone || !emergencyType) {
      throw new IntegrationError("Minimum required dispatch location, contact, and emergencyType must be provided.", {
        code: "INVALID_DISPATCH_PAYLOAD",
        statusCode: 400
      });
    }

    const idemKey = String(idempotencyKey || requestId || crypto.randomUUID());

    try {
      // maxRetries: 0 on emergency dispatch submit to avoid blindly dispatching duplicate vehicles on timeout
      const res = await fetchWithRetry({
        url: `${cfg.baseUrl}/dispatches`,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Api-Key": cfg.apiKey
        },
        body: JSON.stringify({
          externalRequestId: requestId || idemKey,
          pickupAddress: String(pickupAddress).trim(),
          contactPhone: String(contactPhone).trim(),
          emergencyType: String(emergencyType).trim(),
          destinationHospital: destinationHospital ? String(destinationHospital).trim() : null
        }),
        timeoutMs: 5000,
        maxRetries: 0,
        idempotencyKey: idemKey,
        fetchImpl: this.fetchImpl
      });

      if (!res.ok) {
        const mapped = res.status >= 400 && res.status < 500 ? DispatchLifecycleStatus.REJECTED : DispatchLifecycleStatus.UNKNOWN;
        return {
          status: mapped,
          acknowledged: false,
          providerAcknowledgementId: null,
          idempotencyKey: idemKey
        };
      }

      const json = await res.json();
      const ackId = json.acknowledgementId || json.dispatchId || null;
      const normalizedStatus = PROVIDER_STATUS_MAP[String(json.status || "").toUpperCase()] || DispatchLifecycleStatus.UNKNOWN;

      // Never report DISPATCHED unless provider gave an authenticated acknowledgement ID
      const effectiveStatus = normalizedStatus === DispatchLifecycleStatus.DISPATCHED && !ackId
        ? DispatchLifecycleStatus.SUBMITTED
        : normalizedStatus;

      this.recordSuccess();
      return {
        status: effectiveStatus,
        acknowledged: Boolean(ackId),
        providerAcknowledgementId: ackId,
        idempotencyKey: idemKey
      };
    } catch (err) {
      this.recordFailure(err, IntegrationStatus.UNAVAILABLE);
      if (err.code === "PROVIDER_TIMEOUT") {
        return {
          status: DispatchLifecycleStatus.UNKNOWN,
          acknowledged: false,
          providerAcknowledgementId: null,
          idempotencyKey: idemKey,
          requiresManualVerification: true
        };
      }
      throw err;
    }
  }

  verifyAndParseWebhook({ rawBody, signatureHeader, timestampHeader, payload }) {
    const cfg = this.validateConfig();
    const secret = cfg.webhookSecret || this.env.AMBULANCE_CAD_WEBHOOK_SECRET;
    verifySignedWebhook({
      rawBody,
      signatureHeader,
      timestampHeader,
      secret,
      replayStore: this.webhookReplayStore
    });

    const eventStatus = PROVIDER_STATUS_MAP[String(payload?.status || "").toUpperCase()] || DispatchLifecycleStatus.UNKNOWN;
    return {
      dispatchId: payload?.externalRequestId || payload?.dispatchId || null,
      providerAcknowledgementId: payload?.acknowledgementId || null,
      status: eventStatus,
      receivedAt: new Date().toISOString()
    };
  }
}

module.exports = {
  AmbulanceCadAdapter,
  DispatchLifecycleStatus
};
