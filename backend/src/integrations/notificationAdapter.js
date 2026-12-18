"use strict";

const crypto = require("node:crypto");
const {
  IntegrationStatus,
  IntegrationError,
  BaseIntegrationAdapter,
  assertSafeProviderUrl,
  fetchWithRetry,
  redactSensitive
} = require("./status");

const NotificationChannel = Object.freeze({
  SMS: "SMS",
  EMAIL: "EMAIL",
  PUSH: "PUSH"
});

const TEMPLATE_SCHEMAS = Object.freeze({
  APPOINTMENT_UPDATE: {
    dltRequired: true,
    requiredFields: ["referenceCode", "hospitalName", "status"],
    renderSms: ({ referenceCode, hospitalName, status }) =>
      `CareSphere: Appointment ${referenceCode} at ${hospitalName} is now ${status}. Check portal for details.`,
    renderEmailSubject: ({ referenceCode }) => `CareSphere Appointment Update (${referenceCode})`
  },
  OTP_LOGIN: {
    dltRequired: true,
    requiredFields: ["otpCode", "expiryMinutes"],
    renderSms: ({ otpCode, expiryMinutes }) =>
      `CareSphere: Your verification code is ${otpCode}. It expires in ${expiryMinutes} minutes. Do not share this code with anyone.`,
    renderEmailSubject: ({ otpCode }) => `CareSphere Verification Code (${otpCode})`
  },
  EMERGENCY_DISPATCH_ACK: {
    dltRequired: true,
    requiredFields: ["requestCode", "status"],
    renderSms: ({ requestCode, status }) =>
      `CareSphere 108 Update: Emergency request ${requestCode} status is ${status}. Keep your phone reachable.`,
    renderEmailSubject: ({ requestCode }) => `CareSphere Emergency Request ${requestCode}`
  },
  PRESCRIPTION_OR_RECORD_READY: {
    dltRequired: true,
    requiredFields: ["portalUrl"],
    renderSms: ({ portalUrl }) =>
      `CareSphere: A new health update is available in your secure Health Vault: ${portalUrl}`,
    renderEmailSubject: () => "CareSphere Health Vault Update Available"
  }
});

function scrubMedicalPii(text) {
  return String(text || "")
    .replace(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, "[REDACTED-ID]")
    .replace(/\b(?:otp|pin|password)\s*[:=]?\s*\d{4,8}\b/gi, "[REDACTED-OTP]")
    .replace(/\b(?:diagnosis|hiv|cancer|psychiatric|tb|tuberculosis)\b/gi, "[CLINICAL-DETAIL]");
}

function validateE164Phone(phone) {
  if (!phone || typeof phone !== "string") {
    return { valid: false, reason: "Recipient phone number is required." };
  }
  const normalized = phone.trim().replace(/[\s-]/g, "");
  const isValid = /^\+[1-9]\d{9,14}$/.test(normalized);
  return {
    valid: isValid,
    normalized: isValid ? normalized : null,
    reason: isValid ? null : "Phone number must be in E.164 format (e.g. +9198XXXXXXXX)."
  };
}

function validateEmailAddress(email) {
  if (!email || typeof email !== "string") {
    return { valid: false, reason: "Recipient email is required." };
  }
  const normalized = email.trim().toLowerCase();
  const isValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
  return {
    valid: isValid,
    normalized: isValid ? normalized : null,
    reason: isValid ? null : "Invalid email recipient format."
  };
}

class NotificationIntegrationAdapter extends BaseIntegrationAdapter {
  constructor(env = process.env, deps = {}) {
    super({
      id: "notifications",
      name: "TRAI DLT SMS, Transactional Email & Push Gateways",
      category: "NOTIFICATIONS",
      requiredEnvVars: [
        "SMS_GATEWAY_URL",
        "SMS_GATEWAY_API_KEY",
        "DLT_ENTITY_ID",
        "DLT_SENDER_ID",
        "EMAIL_GATEWAY_URL",
        "EMAIL_GATEWAY_API_KEY",
        "PUSH_GATEWAY_URL",
        "PUSH_GATEWAY_API_KEY"
      ],
      requiredApprovals: [
        "TRAI DLT Principal Entity & Template Registrations (India SMS)",
        "Verified Government SMTP / Transactional Email Domain DKIM/SPF"
      ]
    });
    this.env = env;
    this.fetchImpl = deps.fetchImpl || global.fetch;
    this._dedupKeys = new Map();
  }

  validateConfig() {
    const smsUrl = String(this.env.SMS_GATEWAY_URL || "").trim();
    const smsKey = String(this.env.SMS_GATEWAY_API_KEY || "").trim();
    const dltEntityId = String(this.env.DLT_ENTITY_ID || "").trim();
    const dltSenderId = String(this.env.DLT_SENDER_ID || "").trim();
    const emailUrl = String(this.env.EMAIL_GATEWAY_URL || "").trim();
    const emailKey = String(this.env.EMAIL_GATEWAY_API_KEY || "").trim();
    const pushUrl = String(this.env.PUSH_GATEWAY_URL || "").trim();
    const pushKey = String(this.env.PUSH_GATEWAY_API_KEY || "").trim();

    const smsConfigured = Boolean(smsUrl && smsKey && dltEntityId && dltSenderId);
    const emailConfigured = Boolean(emailUrl && emailKey);
    const pushConfigured = Boolean(pushUrl && pushKey);
    const anyConfigured = smsConfigured || emailConfigured || pushConfigured;

    if (!anyConfigured) {
      return {
        configured: false,
        reason: "BLOCKED — EXTERNAL ACCESS REQUIRED: TRAI DLT registration, SMS/Email/Push gateway credentials are not configured."
      };
    }

    try {
      return {
        configured: true,
        sms: {
          configured: smsConfigured,
          url: smsConfigured ? assertSafeProviderUrl(smsUrl, { allowHttpInDev: true, env: this.env }) : null,
          apiKey: smsKey,
          dltEntityId,
          dltSenderId
        },
        email: {
          configured: emailConfigured,
          url: emailConfigured ? assertSafeProviderUrl(emailUrl, { allowHttpInDev: true, env: this.env }) : null,
          apiKey: emailKey
        },
        push: {
          configured: pushConfigured,
          url: pushConfigured ? assertSafeProviderUrl(pushUrl, { allowHttpInDev: true, env: this.env }) : null,
          apiKey: pushKey
        }
      };
    } catch (err) {
      return { configured: false, reason: err.message };
    }
  }

  getSafeStatus() {
    const base = super.getSafeStatus();
    const cfg = this.validateConfig();
    return {
      ...base,
      channels: cfg.configured
        ? {
            sms: cfg.sms.configured ? this.status : IntegrationStatus.BLOCKED_EXTERNAL_ACCESS,
            email: cfg.email.configured ? this.status : IntegrationStatus.BLOCKED_EXTERNAL_ACCESS,
            push: cfg.push.configured ? this.status : IntegrationStatus.BLOCKED_EXTERNAL_ACCESS
          }
        : {
            sms: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS,
            email: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS,
            push: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS
          }
    };
  }

  async sendNotification({
    channel,
    recipient,
    templateKey,
    variables = {},
    dltTemplateId = null,
    idempotencyKey = null,
    patientPreferences = null,
    allowInTest = false
  }) {
    if (patientPreferences) {
      if (channel === NotificationChannel.SMS && patientPreferences.smsOptIn === false) {
        return { delivered: false, skipped: true, reason: "OPTED_OUT_SMS" };
      }
      if (channel === NotificationChannel.EMAIL && patientPreferences.emailOptIn === false) {
        return { delivered: false, skipped: true, reason: "OPTED_OUT_EMAIL" };
      }
      if (channel === NotificationChannel.PUSH && patientPreferences.pushOptIn === false) {
        return { delivered: false, skipped: true, reason: "OPTED_OUT_PUSH" };
      }
    }

    const template = TEMPLATE_SCHEMAS[templateKey];
    if (!template) {
      throw new IntegrationError(`Unknown notification template: ${templateKey}`, {
        code: "UNKNOWN_NOTIFICATION_TEMPLATE",
        statusCode: 400
      });
    }

    for (const field of template.requiredFields) {
      if (!variables || !variables[field]) {
        throw new IntegrationError(`Template ${templateKey} missing required field: ${field}`, {
          code: "TEMPLATE_FIELD_MISSING",
          statusCode: 400
        });
      }
    }

    const cfg = this.validateConfig();
    let normalizedRecipient = null;
    let channelConfig = null;

    if (channel === NotificationChannel.SMS) {
      const check = validateE164Phone(recipient);
      if (!check.valid) throw new IntegrationError(check.reason, { code: "INVALID_PHONE", statusCode: 400 });
      normalizedRecipient = check.normalized;
      channelConfig = cfg.configured ? cfg.sms : { configured: false };
      if (channelConfig.configured && template.dltRequired && !dltTemplateId) {
        throw new IntegrationError("DLT template ID is mandatory for Indian SMS delivery.", {
          code: "DLT_TEMPLATE_ID_REQUIRED",
          statusCode: 400
        });
      }
    } else if (channel === NotificationChannel.EMAIL) {
      const check = validateEmailAddress(recipient);
      if (!check.valid) throw new IntegrationError(check.reason, { code: "INVALID_EMAIL", statusCode: 400 });
      normalizedRecipient = check.normalized;
      channelConfig = cfg.configured ? cfg.email : { configured: false };
    } else if (channel === NotificationChannel.PUSH) {
      if (!recipient || typeof recipient !== "string" || recipient.trim().length < 16) {
        throw new IntegrationError("Valid push device registration token is required.", { code: "INVALID_PUSH_TOKEN", statusCode: 400 });
      }
      normalizedRecipient = recipient.trim();
      channelConfig = cfg.configured ? cfg.push : { configured: false };
    } else {
      throw new IntegrationError(`Unsupported notification channel: ${channel}`, { code: "UNSUPPORTED_CHANNEL", statusCode: 400 });
    }

    if (String(this.env.NODE_ENV || "").toLowerCase() === "test" && !allowInTest) {
      return {
        delivered: false,
        skipped: true,
        status: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS,
        reason: "TEST_ENV_OUTBOUND_DISABLED"
      };
    }

    if (!channelConfig.configured) {
      return {
        delivered: false,
        skipped: false,
        status: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS,
        reason: `Channel ${channel} credentials are not configured.`
      };
    }

    if (idempotencyKey && this._dedupKeys.has(idempotencyKey)) {
      return { ...this._dedupKeys.get(idempotencyKey), deduplicated: true };
    }

    const cleanBody = scrubMedicalPii(template.renderSms(variables));
    const payload = channel === NotificationChannel.SMS
      ? {
          to: normalizedRecipient,
          message: cleanBody,
          dltEntityId: channelConfig.dltEntityId,
          dltSenderId: channelConfig.dltSenderId,
          dltTemplateId
        }
      : {
          to: normalizedRecipient,
          subject: scrubMedicalPii(template.renderEmailSubject(variables)),
          message: cleanBody
        };

    const reqId = idempotencyKey || crypto.randomUUID();
    const res = await fetchWithRetry({
      url: channelConfig.url,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${channelConfig.apiKey}`
      },
      body: JSON.stringify(payload),
      timeoutMs: 6000,
      maxRetries: 2,
      idempotencyKey: reqId,
      fetchImpl: this.fetchImpl
    });

    if (!res.ok) {
      throw new IntegrationError(`Notification provider returned HTTP ${res.status}.`, {
        code: "NOTIFICATION_PROVIDER_ERROR",
        statusCode: 502,
        integrationStatus: IntegrationStatus.DEGRADED
      });
    }

    const providerResult = await res.json();
    const receipt = {
      delivered: true,
      status: IntegrationStatus.CONNECTED,
      channel,
      providerMessageId: providerResult?.messageId || providerResult?.id ? String(providerResult.messageId || providerResult.id) : reqId,
      metadata: redactSensitive({ channel, recipientMasked: `***${normalizedRecipient.slice(-4)}` })
    };

    if (idempotencyKey) {
      this._dedupKeys.set(idempotencyKey, receipt);
    }
    this.recordSuccess();
    return receipt;
  }
}

module.exports = {
  NotificationIntegrationAdapter,
  NotificationChannel,
  TEMPLATE_SCHEMAS,
  scrubMedicalPii,
  validateE164Phone,
  validateEmailAddress
};
