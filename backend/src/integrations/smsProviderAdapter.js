"use strict";

const {
  IntegrationStatus,
  IntegrationError,
  BaseIntegrationAdapter,
  assertSafeProviderUrl,
  fetchWithRetry,
  redactSensitive
} = require("./status");

const { validateE164Phone, scrubMedicalPii } = require("./notificationAdapter");

const MSG91_API_PATH = "/api/v5/flow/";
const SMS_OTP_TTL_SECONDS = 300;

function maskMobile(mobile) {
  const clean = String(mobile || "").replace(/\s/g, "");
  if (clean.length < 4) return "****";
  return `***${clean.slice(-4)}`;
}

function resolveMsg91Config(env = process.env) {
  const enabled = String(env.SMS_OTP_ENABLED || "").toLowerCase() === "true";
  const mockMode = String(env.SMS_OTP_MOCK_MODE || "").toLowerCase() === "true";
  const authKey = String(env.MSG91_AUTH_KEY || "").trim();
  const templateId = String(env.MSG91_TEMPLATE_ID || "").trim();
  const senderId = String(env.MSG91_SENDER_ID || "").trim();
  const baseUrl = String(env.MSG91_BASE_URL || "").trim();

  if (!enabled) {
    return {
      enabled: false,
      mockMode: false,
      reason: "SMS_OTP_ENABLED is not set to 'true'. MSG91 SMS OTP delivery is disabled by default."
    };
  }

  if (mockMode) {
    return {
      enabled: true,
      mockMode: true,
      reason: "MSG91 SMS OTP is running in mock mode. No real SMS will be delivered."
    };
  }

  if (!authKey || !templateId || !senderId || !baseUrl) {
    return {
      enabled: false,
      mockMode: false,
      reason: "SMS_OTP_ENABLED=true but MSG91 credentials are incomplete (MSG91_AUTH_KEY, MSG91_TEMPLATE_ID, MSG91_SENDER_ID, MSG91_BASE_URL required)."
    };
  }

  try {
    const resolvedUrl = assertSafeProviderUrl(baseUrl, { allowHttpInDev: true, env });
    return {
      enabled: true,
      mockMode: false,
      baseUrl: resolvedUrl,
      authKey,
      templateId,
      senderId,
      reason: null
    };
  } catch (err) {
    return {
      enabled: false,
      mockMode: false,
      reason: err.message
    };
  }
}

class SmsProviderAdapter extends BaseIntegrationAdapter {
  constructor(env = process.env, deps = {}) {
    super({
      id: "sms_provider_msg91",
      name: "MSG91 SMS OTP Provider",
      category: "NOTIFICATIONS",
      requiredEnvVars: [
        "SMS_OTP_ENABLED",
        "MSG91_AUTH_KEY",
        "MSG91_TEMPLATE_ID",
        "MSG91_SENDER_ID",
        "MSG91_BASE_URL"
      ],
      requiredApprovals: [
        "TRAI DLT Principal Entity & Template Registration (India SMS)",
        "MSG91 account activation and route approval"
      ]
    });
    this.env = env;
    this.fetchImpl = deps.fetchImpl || global.fetch;
    this._deliveredSms = [];
    this._maxDeliveredHistory = 1000;
    this._sendFailures = 0;
    this._sendSuccesses = 0;
  }

  isEnabled() {
    const cfg = resolveMsg91Config(this.env);
    return cfg.enabled;
  }

  isMockMode() {
    const cfg = resolveMsg91Config(this.env);
    return cfg.mockMode;
  }

  validateConfig() {
    const cfg = resolveMsg91Config(this.env);
    if (!cfg.enabled) {
      return { configured: false, reason: cfg.reason };
    }
    if (cfg.mockMode) {
      return {
        configured: true,
        sms: {
          configured: true,
          provider: "MSG91",
          mockMode: true,
          baseUrl: null,
          reason: "MSG91 SMS OTP mock mode enabled (no real delivery)"
        }
      };
    }
    return {
      configured: true,
      sms: {
        configured: true,
        provider: "MSG91",
        mockMode: false,
        baseUrl: cfg.baseUrl,
        templateId: cfg.templateId,
        senderId: cfg.senderId
      }
    };
  }

  getSafeStatus() {
    const cfg = this.validateConfig();
    return {
      ...super.getSafeStatus(),
      provider: "MSG91",
      channels: cfg.configured
        ? {
            sms: cfg.sms.mockMode
              ? IntegrationStatus.CONNECTED
              : this.status
          }
        : {
            sms: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS
          }
    };
  }

  async sendOtpSms({ mobile, otp, expiryMinutes = 5, dlTTemplateId = null, idempotencyKey = null }) {
    const cfg = resolveMsg91Config(this.env);
    if (!cfg.enabled) {
      throw new IntegrationError(
        "MSG91 SMS OTP provider is not enabled. Set SMS_OTP_ENABLED=true and configure MSG91 credentials.",
        { code: "SMS_PROVIDER_DISABLED", statusCode: 503, integrationStatus: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS }
      );
    }

    const phoneCheck = validateE164Phone(mobile);
    if (!phoneCheck.valid) {
      throw new IntegrationError(phoneCheck.reason, { code: "INVALID_PHONE", statusCode: 400 });
    }
    const normalizedMobile = phoneCheck.normalized;

    if (!otp || typeof otp !== "string" || !/^\d{6}$/.test(String(otp).trim())) {
      throw new IntegrationError("Invalid OTP payload for SMS delivery.", { code: "OTP_INTERNAL_ERROR", statusCode: 500 });
    }

    const templateId = dlTTemplateId || cfg.templateId || process.env.DLT_OTP_TEMPLATE_ID || "DLT_OTP";
    const senderId = cfg.senderId || process.env.DLT_SENDER_ID || "CARESP";

    const message = `CareSphere: Your verification code is ${otp}. It expires in ${expiryMinutes} minutes. Do not share this code with anyone.`;

    if (cfg.mockMode) {
      if (idempotencyKey) {
        const existing = this._deliveredSms.find((r) => r.idempotencyKey === idempotencyKey);
        if (existing) {
          return {
            delivered: true,
            deduplicated: true,
            provider: "MSG91",
            mockMode: true,
            providerMessageId: existing.id || null
          };
        }
      }
      const record = {
      idempotencyKey: idempotencyKey || null,
      id: idempotencyKey || require("node:crypto").randomUUID(),
      mobile: normalizedMobile,
      maskedMobile: maskMobile(normalizedMobile),
      otp,
      message: scrubMedicalPii(message),
      templateId,
      senderId,
      status: IntegrationStatus.CONNECTED,
      deliveredAt: new Date().toISOString(),
      mockMode: true
    };
      this._recordDelivery(record);
      this._sendSuccesses += 1;
      this.recordSuccess();
      return {
        delivered: true,
        status: IntegrationStatus.CONNECTED,
        provider: "MSG91",
        mockMode: true,
        providerMessageId: record.id,
        metadata: redactSensitive({
          channel: "SMS",
          recipientMasked: `***${normalizedMobile.slice(-4)}`,
          messageLength: message.length
        })
      };
    }

    if (idempotencyKey) {
      const existing = this._deliveredSms.find((r) => r.idempotencyKey === idempotencyKey);
      if (existing) {
        return {
          delivered: true,
          deduplicated: true,
          provider: "MSG91",
          mockMode: false,
          providerMessageId: existing.providerMessageId || null
        };
      }
    }

    const payload = {
      flow_id: templateId,
      sender: senderId,
      mobiles: normalizedMobile.replace(/^\+/, ""),
      variables: {
        otp: String(otp).trim()
      },
      template_id: templateId
    };

    const url = `${cfg.baseUrl.replace(/\/+$/, "")}${MSG91_API_PATH}`;

    const reqId = idempotencyKey || require("node:crypto").randomUUID();
    let res;
    try {
      res = await fetchWithRetry({
        url,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authkey: cfg.authKey
        },
        body: JSON.stringify(payload),
        timeoutMs: 6000,
        maxRetries: 2,
        idempotencyKey: reqId,
        fetchImpl: this.fetchImpl
      });
    } catch (err) {
      this._sendFailures += 1;
      this.recordFailure(err);
      throw new IntegrationError(
        err.message || "MSG91 SMS provider request failed.",
        {
          code: err.code || "MSG91_PROVIDER_ERROR",
          statusCode: err.statusCode || 502,
          retryable: err.retryable,
          integrationStatus: err.integrationStatus || IntegrationStatus.UNAVAILABLE
        }
      );
    }

    if (!res.ok) {
      this._sendFailures += 1;
      this.recordFailure(new Error(`MSG91 returned HTTP ${res.status}`));
      throw new IntegrationError(
        `MSG91 SMS provider returned HTTP ${res.status}.`,
        {
          code: "MSG91_PROVIDER_ERROR",
          statusCode: 502,
          retryable: res.status === 429 || res.status >= 500,
          integrationStatus: IntegrationStatus.DEGRADED
        }
      );
    }

    let providerResult;
    try {
      providerResult = await res.json();
    } catch {
      providerResult = {};
    }

    const messageId =
      providerResult?.messageId ||
      providerResult?.id ||
      providerResult?.request_id ||
      reqId;

    const record = {
      idempotencyKey: reqId,
      mobile: normalizedMobile,
      maskedMobile: maskMobile(normalizedMobile),
      message: scrubMedicalPii(message),
      templateId,
      senderId,
      status: IntegrationStatus.CONNECTED,
      deliveredAt: new Date().toISOString(),
      mockMode: false,
      providerMessageId: String(messageId)
    };

    if (idempotencyKey) {
      record.idempotencyKey = idempotencyKey;
    }

    this._recordDelivery(record);
    this._sendSuccesses += 1;
    this.recordSuccess();

    return {
      delivered: true,
      status: IntegrationStatus.CONNECTED,
      provider: "MSG91",
      mockMode: false,
      providerMessageId: String(messageId),
      metadata: redactSensitive({
        channel: "SMS",
        recipientMasked: `***${normalizedMobile.slice(-4)}`,
        messageLength: message.length
      })
    };
  }

  _recordDelivery(record) {
    this._deliveredSms.push(record);
    if (this._deliveredSms.length > this._maxDeliveredHistory) {
      this._deliveredSms.shift();
    }
  }

  getDeliveredSms() {
    return this._deliveredSms.map((r) => ({
      ...r,
      otp: "[REDACTED]",
      message: r.message
    }));
  }

  clearDeliveredSms() {
    this._deliveredSms = [];
    this._sendFailures = 0;
    this._sendSuccesses = 0;
  }

  getStats() {
    return {
      sentSuccesses: this._sendSuccesses,
      sendFailures: this._sendFailures,
      deliveredCount: this._deliveredSms.length,
      mockMode: this.isMockMode()
    };
  }
}

function createSmsProviderAdapter({ env = process.env, fetchImpl = null } = {}) {
  return new SmsProviderAdapter(env, { fetchImpl });
}

module.exports = {
  SmsProviderAdapter,
  createSmsProviderAdapter,
  resolveMsg91Config,
  SMS_OTP_TTL_SECONDS,
  maskMobile
};
