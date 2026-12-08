"use strict";

const crypto = require("node:crypto");
const {
  IntegrationStatus,
  IntegrationError,
  BaseIntegrationAdapter,
  assertSafeProviderUrl,
  fetchWithRetry
} = require("./status");

const SENSITIVE_AADHAAR_KEYS = [
  "aadhaarNumber",
  "aadhaar",
  "uid",
  "vid",
  "otp",
  "biometric",
  "biometricData",
  "fingerprint",
  "iris",
  "xmlZip",
  "shareCode"
];

function stripAadhaarSensitiveFields(obj) {
  if (!obj || typeof obj !== "object") return obj;
  const clean = {};
  for (const [key, value] of Object.entries(obj)) {
    if (SENSITIVE_AADHAAR_KEYS.includes(key)) continue;
    clean[key] = value;
  }
  return clean;
}

class AadhaarIntegrationAdapter extends BaseIntegrationAdapter {
  constructor(env = process.env, deps = {}) {
    super({
      id: "aadhaar",
      name: "Authorized UIDAI Aadhaar KUA/AUA Verification (Opt-In)",
      category: "IDENTITY",
      requiredEnvVars: [
        "AADHAAR_VERIFICATION_ENABLED",
        "AADHAAR_PROVIDER_TYPE",
        "AADHAAR_KUA_GATEWAY_URL",
        "AADHAAR_AUA_LICENSE_KEY"
      ],
      requiredApprovals: [
        "UIDAI Licensed AUA/KUA Sub-KUA Authorization & ASA Connectivity",
        "Data Protection Officer (DPO) Privacy Impact Assessment & Consent Review"
      ]
    });
    this.env = env;
    this.fetchImpl = deps.fetchImpl || global.fetch;
  }

  validateConfig() {
    const enabled = String(this.env.AADHAAR_VERIFICATION_ENABLED || "false").trim().toLowerCase() === "true";
    const providerType = String(this.env.AADHAAR_PROVIDER_TYPE || "DISABLED").trim().toUpperCase();
    const gatewayUrl = String(this.env.AADHAAR_KUA_GATEWAY_URL || "").trim();
    const licenseKey = String(this.env.AADHAAR_AUA_LICENSE_KEY || "").trim();

    if (!enabled || providerType === "DISABLED" || !gatewayUrl || !licenseKey) {
      return {
        configured: false,
        reason: enabled
          ? "BLOCKED — EXTERNAL ACCESS REQUIRED: Authorized UIDAI AUA/KUA partner licensing and ASA connectivity are not configured."
          : "Aadhaar verification is legally restricted and disabled by default; non-Aadhaar verification paths remain active."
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
      providerType,
      gatewayUrl: safeUrl,
      licenseKey
    };
  }

  getAlternativeVerificationMethods({ isEmergency = false } = {}) {
    return {
      aadhaarRequired: false,
      emergencyBypassAllowed: true,
      isEmergency,
      alternatives: [
        "ABHA_NUMBER_OR_ADDRESS",
        "HOSPITAL_COUNTER_GOVT_ID",
        "CARESPHERE_ACCOUNT_PHONE_VERIFICATION",
        ...(isEmergency ? ["EMERGENCY_UNVERIFIED_FAST_TRACK"] : [])
      ]
    };
  }

  async verifyViaAuthorizedKua({ explicitConsent, patientId, verificationToken, isEmergency = false }) {
    if (isEmergency) {
      return {
        status: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS,
        emergencyAllowed: true,
        verified: false,
        message: "Emergency care proceeds immediately without Aadhaar verification.",
        fallback: this.getAlternativeVerificationMethods({ isEmergency: true })
      };
    }

    if (explicitConsent !== true) {
      throw new IntegrationError("Explicit patient consent is legally required before optional Aadhaar verification.", {
        code: "CONSENT_REQUIRED",
        statusCode: 400
      });
    }

    const cfg = this.validateConfig();
    if (!cfg.configured) {
      return {
        status: IntegrationStatus.BLOCKED_EXTERNAL_ACCESS,
        verified: false,
        reason: cfg.reason,
        fallback: this.getAlternativeVerificationMethods({ isEmergency: false })
      };
    }

    if (!verificationToken || typeof verificationToken !== "string") {
      throw new IntegrationError("Opaque provider session token is required; never send raw Aadhaar numbers.", {
        code: "OPAQUE_TOKEN_REQUIRED",
        statusCode: 400
      });
    }

    const requestId = crypto.randomUUID();
    const res = await fetchWithRetry({
      url: `${cfg.gatewayUrl}/v1/kyc/verify-token`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-AUA-License": cfg.licenseKey,
        "X-Request-Id": requestId
      },
      body: JSON.stringify({
        patientId,
        providerToken: verificationToken,
        consentRecorded: true
      }),
      timeoutMs: 6000,
      maxRetries: 1,
      idempotencyKey: requestId,
      fetchImpl: this.fetchImpl
    });

    if (!res.ok) {
      throw new IntegrationError(`Authorized KUA provider returned HTTP ${res.status}.`, {
        code: "KUA_UPSTREAM_ERROR",
        statusCode: 502,
        integrationStatus: IntegrationStatus.DEGRADED
      });
    }

    const rawResult = await res.json();
    const sanitized = stripAadhaarSensitiveFields(rawResult);
    const opaqueRef = sanitized.verificationReferenceId || sanitized.referenceToken || null;
    if (!opaqueRef) {
      throw new IntegrationError("Authorized KYC provider did not return an opaque verification reference.", {
        code: "INVALID_KYC_RESPONSE",
        statusCode: 502
      });
    }

    this.recordSuccess();
    return {
      status: IntegrationStatus.CONNECTED,
      verified: Boolean(sanitized.verified),
      verificationReferenceId: String(opaqueRef),
      verifiedAt: new Date().toISOString(),
      rawAadhaarStored: false
    };
  }
}

module.exports = {
  AadhaarIntegrationAdapter,
  stripAadhaarSensitiveFields,
  SENSITIVE_AADHAAR_KEYS
};
