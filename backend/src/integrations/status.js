const { URL } = require("node:url");
const crypto = require("node:crypto");

const IntegrationStatus = Object.freeze({
  NOT_CONFIGURED: "NOT_CONFIGURED",
  CONFIGURED: "CONFIGURED",
  CONNECTING: "CONNECTING",
  CONNECTED: "CONNECTED",
  DEGRADED: "DEGRADED",
  UNAVAILABLE: "UNAVAILABLE",
  BLOCKED_EXTERNAL_ACCESS: "BLOCKED_EXTERNAL_ACCESS"
});

const SENSITIVE_KEY_PATTERN = /(pass(word)?|secret|token|key|authorization|cookie|aadhaar|otp|biometric|certificate|private|dsn|connectionstring|diagnosis|prescription|allerg|medicalrecord)/i;

/**
 * Recursively redacts credentials, secrets, OTPs, Aadhaar values, and medical payloads for safe logging.
 */
function redactSensitive(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 5) return "[REDACTED_DEPTH]";
  if (typeof value === "string") {
    if (value.length > 0 && /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/.test(value)) {
      return value.replace(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, "[REDACTED_ID]");
    }
    return value.length > 512 ? `${value.slice(0, 512)}...[TRUNCATED]` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map(item => redactSensitive(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitive(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

class IntegrationError extends Error {
  constructor(message, { code = "INTEGRATION_ERROR", statusCode = 502, retryable = false, integrationStatus = IntegrationStatus.UNAVAILABLE } = {}) {
    super(message);
    this.name = "IntegrationError";
    this.code = code;
    this.statusCode = statusCode;
    this.retryable = retryable;
    this.integrationStatus = integrationStatus;
  }
}

/**
 * Validates external provider URLs strictly: rejects unsafe schemes and embedded credentials.
 */
function assertSafeProviderUrl(rawUrl, { allowHttpInDev = false, env = process.env } = {}) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    throw new IntegrationError("Provider URL is required.", {
      code: "INVALID_PROVIDER_URL",
      statusCode: 400,
      integrationStatus: IntegrationStatus.NOT_CONFIGURED
    });
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new IntegrationError("Provider URL is malformed.", {
      code: "INVALID_PROVIDER_URL",
      statusCode: 400
    });
  }

  const isProd = String(env.NODE_ENV || "").toLowerCase() === "production";
  const allowHttp = allowHttpInDev && !isProd;
  if (parsed.protocol !== "https:" && !(allowHttp && parsed.protocol === "http:")) {
    throw new IntegrationError("Provider URL must use HTTPS.", {
      code: "UNSAFE_PROVIDER_PROTOCOL",
      statusCode: 400
    });
  }

  if (parsed.username || parsed.password) {
    throw new IntegrationError("Provider URL must not contain embedded credentials.", {
      code: "EMBEDDED_CREDENTIALS_FORBIDDEN",
      statusCode: 400
    });
  }

  return parsed.toString().replace(/\/+$/, "");
}

/**
 * Verifies HMAC-SHA256 webhook signature and timestamp replay protection window.
 */
function verifySignedWebhook({
  rawBody,
  signatureHeader,
  timestampHeader,
  secret,
  maxSkewSeconds = 300,
  nowMs = Date.now(),
  replayStore = null
}) {
  if (!secret || String(secret).trim().length < 16) {
    throw new IntegrationError("Webhook secret is not configured.", {
      code: "WEBHOOK_NOT_CONFIGURED",
      statusCode: 503,
      integrationStatus: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS
    });
  }

  const tsNum = Number(timestampHeader);
  if (!Number.isFinite(tsNum)) {
    throw new IntegrationError("Invalid webhook timestamp header.", {
      code: "INVALID_WEBHOOK_TIMESTAMP",
      statusCode: 401
    });
  }
  const tsMs = tsNum < 1e12 ? tsNum * 1000 : tsNum;
  if (Math.abs(nowMs - tsMs) > maxSkewSeconds * 1000) {
    throw new IntegrationError("Webhook timestamp is outside allowed replay window.", {
      code: "WEBHOOK_REPLAY_EXPIRED",
      statusCode: 401
    });
  }

  const normalizedSig = String(signatureHeader || "").replace(/^sha256=/i, "").trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalizedSig)) {
    throw new IntegrationError("Missing or malformed webhook HMAC signature.", {
      code: "INVALID_WEBHOOK_SIGNATURE",
      statusCode: 401
    });
  }

  const payloadString = typeof rawBody === "string" ? rawBody : JSON.stringify(rawBody || {});
  const expectedHex = crypto
    .createHmac("sha256", String(secret))
    .update(`${timestampHeader}.${payloadString}`)
    .digest("hex");

  const sigBuf = Buffer.from(normalizedSig, "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    throw new IntegrationError("Webhook signature verification failed.", {
      code: "INVALID_WEBHOOK_SIGNATURE",
      statusCode: 401
    });
  }

  if (replayStore) {
    const replayKey = `${timestampHeader}:${normalizedSig}`;
    if (replayStore.has(replayKey)) {
      throw new IntegrationError("Duplicate webhook replay detected.", {
        code: "WEBHOOK_REPLAY_DETECTED",
        statusCode: 409
      });
    }
    replayStore.set(replayKey, nowMs + maxSkewSeconds * 1000);
    if (replayStore.size > 5000) {
      for (const [k, exp] of replayStore.entries()) {
        if (nowMs >= exp) replayStore.delete(k);
      }
    }
  }

  return true;
}

/**
 * Executes HTTP calls with timeout and bounded retries strictly on safe idempotent requests.
 */
async function fetchWithRetry({
  url,
  method = "GET",
  headers = {},
  body = undefined,
  timeoutMs = 5000,
  maxRetries = 2,
  idempotencyKey = null,
  fetchImpl = global.fetch
}) {
  const upperMethod = String(method || "GET").toUpperCase();
  const canRetry = upperMethod === "GET" || upperMethod === "HEAD" || Boolean(idempotencyKey);
  const attempts = canRetry ? Math.max(1, maxRetries + 1) : 1;
  let lastErr = null;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    try {
      const requestHeaders = { ...headers };
      if (idempotencyKey) {
        requestHeaders["Idempotency-Key"] = String(idempotencyKey);
      }
      const res = await fetchImpl(url, {
        method: upperMethod,
        headers: requestHeaders,
        body,
        signal: controller.signal
      });
      clearTimeout(timer);

      if ((res.status === 429 || res.status >= 500) && attempt < attempts) {
        await new Promise(r => setTimeout(r, 150 * attempt));
        continue;
      }

      return res;
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err?.name === "AbortError";
      lastErr = new IntegrationError(
        isAbort ? "Provider request timed out." : "Provider network request failed.",
        {
          code: isAbort ? "PROVIDER_TIMEOUT" : "PROVIDER_NETWORK_ERROR",
          statusCode: isAbort ? 504 : 502,
          retryable: !isAbort || canRetry,
          integrationStatus: IntegrationStatus.UNAVAILABLE
        }
      );
      if (attempt < attempts) {
        await new Promise(r => setTimeout(r, 150 * attempt));
        continue;
      }
    }
  }

  throw lastErr;
}

class BaseIntegrationAdapter {
  constructor({ id, name, category, requiredEnvVars = [], requiredApprovals = [] }) {
    this.id = id;
    this.name = name;
    this.category = category;
    this.requiredEnvVars = requiredEnvVars;
    this.requiredApprovals = requiredApprovals;
    this.status = IntegrationStatus.NOT_CONFIGURED;
    this.lastCheckedAt = null;
    this.lastSuccessAt = null;
    this.lastError = null;
  }

  validateConfig() {
    return { valid: false, configured: false, reason: "Not implemented" };
  }

  async checkHealth() {
    return this.getSafeStatus();
  }

  recordSuccess() {
    this.status = IntegrationStatus.CONNECTED;
    const now = new Date().toISOString();
    this.lastCheckedAt = now;
    this.lastSuccessAt = now;
    this.lastError = null;
  }

  recordFailure(err, nextStatus = IntegrationStatus.UNAVAILABLE) {
    this.status = nextStatus;
    this.lastCheckedAt = new Date().toISOString();
    this.lastError = redactSensitive(err?.message || "Provider communication failed.");
  }

  getSafeStatus() {
    const cfg = this.validateConfig();
    return {
      id: this.id,
      name: this.name,
      category: this.category,
      status: cfg.configured ? this.status : IntegrationStatus.BLOCKED_EXTERNAL_ACCESS,
      configured: Boolean(cfg.configured),
      blockingReason: cfg.configured ? null : cfg.reason,
      requiredEnvVars: this.requiredEnvVars,
      requiredApprovals: this.requiredApprovals,
      lastCheckedAt: this.lastCheckedAt,
      lastSuccessAt: this.lastSuccessAt,
      lastError: this.lastError
    };
  }
}

module.exports = {
  IntegrationStatus,
  IntegrationError,
  BaseIntegrationAdapter,
  redactSensitive,
  assertSafeProviderUrl,
  verifySignedWebhook,
  fetchWithRetry
};
