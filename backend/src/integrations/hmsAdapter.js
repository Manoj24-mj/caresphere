const {
  IntegrationStatus,
  IntegrationError,
  BaseIntegrationAdapter,
  assertSafeProviderUrl,
  fetchWithRetry,
  redactSensitive
} = require("./status");

const DEFAULT_STALE_AFTER_MS = 15 * 60 * 1000;

/**
 * Hospital & HMS Provider Integration Adapter (Supports REST HMS or FHIR R4 Bundles).
 * Remains BLOCKED_EXTERNAL_ACCESS until HMS_API_BASE_URL, credentials, and hospital mappings are provided.
 */
class HmsIntegrationAdapter extends BaseIntegrationAdapter {
  constructor(env = process.env, deps = {}) {
    super({
      id: "hms",
      name: "Hospital & HMS Telemetry Adapter",
      category: "HOSPITAL_SYSTEMS",
      requiredEnvVars: ["HMS_API_BASE_URL", "HMS_AUTH_TOKEN", "HMS_PROVIDER_TYPE", "HMS_HOSPITAL_MAP_JSON"],
      requiredApprovals: [
        "Signed Hospital / Municipal MoU & Data Sharing Agreement",
        "Official Hospital HMS or FHIR R4 Endpoint Specification & Auth Credentials"
      ]
    });
    this.env = env;
    this.fetchImpl = deps.fetchImpl || global.fetch;
    this.lastSyncAt = null;
    this.syncedHospitalCount = 0;
  }

  validateConfig() {
    const baseUrlRaw = this.env.HMS_API_BASE_URL;
    const authToken = this.env.HMS_AUTH_TOKEN;
    if (!baseUrlRaw || !authToken) {
      return {
        configured: false,
        reason: "BLOCKED — EXTERNAL ACCESS REQUIRED: HMS_API_BASE_URL and HMS_AUTH_TOKEN are not configured."
      };
    }

    let safeBaseUrl;
    try {
      safeBaseUrl = assertSafeProviderUrl(baseUrlRaw, { allowHttpInDev: true, env: this.env });
    } catch (err) {
      return { configured: false, reason: err.message };
    }

    const providerType = String(this.env.HMS_PROVIDER_TYPE || "REST_HMS").toUpperCase();
    if (providerType !== "REST_HMS" && providerType !== "FHIR_R4") {
      return { configured: false, reason: "HMS_PROVIDER_TYPE must be REST_HMS or FHIR_R4." };
    }

    let hospitalMap = {};
    if (this.env.HMS_HOSPITAL_MAP_JSON) {
      try {
        const parsed = JSON.parse(this.env.HMS_HOSPITAL_MAP_JSON);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          hospitalMap = parsed;
        }
      } catch {
        return { configured: false, reason: "HMS_HOSPITAL_MAP_JSON contains invalid JSON." };
      }
    }

    return {
      configured: true,
      baseUrl: safeBaseUrl,
      providerType,
      authToken: String(authToken).trim(),
      hospitalMap,
      staleAfterMs: Number(this.env.HMS_STALE_AFTER_MS || DEFAULT_STALE_AFTER_MS)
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
      const healthPath = cfg.providerType === "FHIR_R4" ? "/metadata" : "/health";
      const res = await fetchWithRetry({
        url: `${cfg.baseUrl}${healthPath}`,
        method: "GET",
        headers: { Authorization: `Bearer ${cfg.authToken}`, Accept: "application/json" },
        timeoutMs: 4000,
        maxRetries: 1,
        fetchImpl: this.fetchImpl
      });
      if (res.ok) {
        this.recordSuccess();
      } else {
        this.recordFailure(new Error(`HMS provider health responded with HTTP ${res.status}`), IntegrationStatus.DEGRADED);
      }
    } catch (err) {
      this.recordFailure(err, IntegrationStatus.UNAVAILABLE);
    }

    return this.getSafeStatus();
  }

  /**
   * Normalizes incoming HMS REST or FHIR R4 resource entries into CareSphere hospital/bed models.
   * Rejects incomplete records or missing source timestamps so stale/fabricated numbers are never stored.
   */
  normalizeProviderPayload(payload, nowMs = Date.now()) {
    const cfg = this.validateConfig();
    const staleAfterMs = cfg.staleAfterMs || DEFAULT_STALE_AFTER_MS;
    const hospitalMap = cfg.hospitalMap || {};

    let rawItems = [];
    if (cfg.providerType === "FHIR_R4" && payload?.resourceType === "Bundle" && Array.isArray(payload.entry)) {
      rawItems = payload.entry
        .map(e => e?.resource)
        .filter(r => r && (r.resourceType === "Location" || r.resourceType === "Organization"));
    } else if (Array.isArray(payload?.hospitals)) {
      rawItems = payload.hospitals;
    } else if (Array.isArray(payload?.data)) {
      rawItems = payload.data;
    }

    const normalized = [];
    const seenSourceIds = new Set();

    for (const item of rawItems) {
      const sourceHospitalId = String(item.sourceHospitalId || item.id || "").trim();
      const sourceTimestampRaw = item.sourceTimestamp || item.updatedAt || item.meta?.lastUpdated;
      if (!sourceHospitalId || !sourceTimestampRaw) continue;
      if (seenSourceIds.has(sourceHospitalId)) continue;

      const parsedTs = Date.parse(sourceTimestampRaw);
      if (Number.isNaN(parsedTs)) continue;

      const mappedHospitalId = hospitalMap[sourceHospitalId] || item.caresphereHospitalId;
      if (!mappedHospitalId) continue;

      seenSourceIds.add(sourceHospitalId);
      const isStale = nowMs - parsedTs > staleAfterMs;

      const beds = [];
      const rawBeds = item.beds && typeof item.beds === "object" ? item.beds : {};
      for (const [cat, counts] of Object.entries(rawBeds)) {
        const available = Number(counts?.available ?? counts?.[0]);
        const total = Number(counts?.total ?? counts?.[1]);
        if (Number.isInteger(available) && Number.isInteger(total) && available >= 0 && total >= available) {
          beds.push({ category: cat.toUpperCase(), available, total });
        }
      }

      normalized.push({
        sourceSystem: String(item.sourceSystem || cfg.providerType),
        sourceHospitalId,
        hospitalId: String(mappedHospitalId),
        name: item.name ? String(item.name).trim() : null,
        sourceTimestamp: new Date(parsedTs).toISOString(),
        isStale,
        dataMode: "provider_verified",
        beds
      });
    }

    return normalized;
  }

  async syncHospitals({ maxPages = 5 } = {}) {
    const cfg = this.validateConfig();
    if (!cfg.configured) {
      throw new IntegrationError(cfg.reason, {
        code: "HMS_EXTERNAL_ACCESS_REQUIRED",
        statusCode: 503,
        integrationStatus: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS
      });
    }

    const collectedBySourceId = new Map();
    let nextCursor = null;

    try {
      for (let page = 1; page <= maxPages; page++) {
        const endpoint = cfg.providerType === "FHIR_R4"
          ? `${cfg.baseUrl}/Location?type=HOSP&_count=50${nextCursor ? `&page=${encodeURIComponent(nextCursor)}` : ""}`
          : `${cfg.baseUrl}/hospitals/availability?page=${page}&limit=50`;

        const res = await fetchWithRetry({
          url: endpoint,
          method: "GET",
          headers: { Authorization: `Bearer ${cfg.authToken}`, Accept: "application/json" },
          timeoutMs: 6000,
          maxRetries: 2,
          fetchImpl: this.fetchImpl
        });

        if (res.status === 401 || res.status === 403) {
          throw new IntegrationError("HMS provider rejected credentials.", {
            code: "HMS_AUTH_FAILED",
            statusCode: 502,
            integrationStatus: IntegrationStatus.DEGRADED
          });
        }
        if (res.status === 429) {
          throw new IntegrationError("HMS provider rate limit exceeded.", {
            code: "HMS_RATE_LIMITED",
            statusCode: 429,
            retryable: true,
            integrationStatus: IntegrationStatus.DEGRADED
          });
        }
        if (!res.ok) {
          throw new IntegrationError(`HMS provider returned HTTP ${res.status}.`, {
            code: "HMS_UPSTREAM_ERROR",
            statusCode: 502
          });
        }

        let json;
        try {
          json = await res.json();
        } catch {
          throw new IntegrationError("HMS provider returned malformed JSON payload.", {
            code: "HMS_MALFORMED_PAYLOAD",
            statusCode: 502
          });
        }

        const pageItems = this.normalizeProviderPayload(json);
        for (const item of pageItems) {
          if (!collectedBySourceId.has(item.sourceHospitalId)) {
            collectedBySourceId.set(item.sourceHospitalId, item);
          }
        }

        nextCursor = json.nextCursor || json.nextPage || null;
        if (!nextCursor && json.hasMore !== true) break;
      }

      const collected = Array.from(collectedBySourceId.values());
      this.recordSuccess();
      this.lastSyncAt = new Date().toISOString();
      this.syncedHospitalCount = collected.length;
      return {
        syncedCount: collected.length,
        freshCount: collected.filter(c => !c.isStale).length,
        staleCount: collected.filter(c => c.isStale).length,
        records: collected
      };
    } catch (err) {
      this.recordFailure(err, err.integrationStatus || IntegrationStatus.UNAVAILABLE);
      throw err;
    }
  }
}

module.exports = {
  HmsIntegrationAdapter,
  DEFAULT_STALE_AFTER_MS,
  redactSensitive
};
