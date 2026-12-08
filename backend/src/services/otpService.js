"use strict";

const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const { getJwtSecret } = require("../config/jwt");
const { parseRedisConfig, RedisRespClient } = require("../config/redisClient");

const OTP_TTL_MS = 5 * 60 * 1000;
const REG_TOKEN_TTL_SECONDS = 15 * 60;
const MAX_VERIFY_ATTEMPTS = 5;
const MAX_STORE_ENTRIES = 10000;

class OtpStorageUnavailableError extends Error {
  constructor(
    message = "Shared OTP session store is unavailable.",
    statusCode = 503,
    code = "OTP_STORAGE_UNAVAILABLE"
  ) {
    super(message);
    this.name = "OtpStorageUnavailableError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function normalizeMobileNumber(raw) {
  if (!raw || typeof raw !== "string") {
    return { valid: false, reason: "Mobile number is required." };
  }
  const trimmed = raw.trim();
  const compact = trimmed.replace(/[\s()-]/g, "");
  const digits = compact.replace(/^\+/, "");

  if (!/^\d{10,15}$/.test(digits)) {
    return { valid: false, reason: "Enter a valid mobile number (10 digits or E.164 format)." };
  }

  let canonical = compact.startsWith("+") ? compact : `+${digits}`;
  let tenDigits = digits.length === 10 ? digits : null;
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    canonical = `+91${digits}`;
    tenDigits = digits;
  } else if (digits.length === 12 && digits.startsWith("91") && /^[6-9]\d{9}$/.test(digits.slice(2))) {
    canonical = `+${digits}`;
    tenDigits = digits.slice(2);
  }

  const candidateSet = new Set([trimmed, compact, canonical, digits]);
  if (tenDigits) {
    candidateSet.add(tenDigits);
    candidateSet.add(`+91 ${tenDigits.slice(0, 5)} ${tenDigits.slice(5)}`);
    candidateSet.add(`+91-${tenDigits}`);
  }

  const masked = canonical.length >= 4
    ? `${"*".repeat(Math.max(2, canonical.length - 4))}${canonical.slice(-4)}`
    : "****";

  return {
    valid: true,
    canonical,
    candidates: Array.from(candidateSet),
    masked
  };
}

function hashOtp(challengeId, canonicalMobile, otp) {
  return crypto
    .createHmac("sha256", getJwtSecret())
    .update(`otp:${challengeId}:${canonicalMobile}:${String(otp).trim()}`)
    .digest("hex");
}

function createOtpService({
  client = null,
  config = null,
  env = process.env,
  allowMemoryFallback = null,
  keyPrefix = null
} = {}) {
  const challenges = new Map();
  const activeRegistrationJtis = new Map();
  let cachedRedisUrl = null;
  let cachedNodeEnv = null;
  let cachedClient = client;

  function resolveStoragePolicy() {
    const isProd = String(env.NODE_ENV || "").toLowerCase() === "production";
    const resolvedConfig = config || parseRedisConfig(env);
    if (!client) {
      const currentUrl = String(env.REDIS_URL || "");
      const currentNodeEnv = String(env.NODE_ENV || "");
      if (currentUrl !== cachedRedisUrl || currentNodeEnv !== cachedNodeEnv) {
        cachedRedisUrl = currentUrl;
        cachedNodeEnv = currentNodeEnv;
        cachedClient = resolvedConfig.configured ? new RedisRespClient(resolvedConfig) : null;
      }
    }

    const activeClient = client || cachedClient;
    const prefix = keyPrefix || resolvedConfig.keyPrefix || env.REDIS_KEY_PREFIX || "caresphere:otp:";
    const explicitPolicy = env.REDIS_FAIL_POLICY ? String(env.REDIS_FAIL_POLICY).toLowerCase() : null;
    const failPolicy = explicitPolicy || (isProd ? "fail_closed" : "degraded_memory");
    const allowDegradedProd = String(env.REDIS_ALLOW_DEGRADED_MEMORY || "").toLowerCase() === "true";

    // Never silently fall back to process memory in production unless explicitly opted into degraded mode.
    const memoryPermitted = typeof allowMemoryFallback === "boolean"
      ? allowMemoryFallback
      : (isProd ? (allowDegradedProd && failPolicy !== "fail_closed") : failPolicy !== "fail_closed");

    if (resolvedConfig.invalid) {
      if (!memoryPermitted) {
        throw new OtpStorageUnavailableError(resolvedConfig.reason || "Invalid shared Redis OTP configuration.");
      }
      return { useRedis: false, memoryPermitted, prefix };
    }

    if (resolvedConfig.configured && activeClient) {
      return { useRedis: true, client: activeClient, memoryPermitted, failPolicy, prefix };
    }

    if (client) {
      return { useRedis: true, client, memoryPermitted, failPolicy, prefix };
    }

    if (!memoryPermitted) {
      throw new OtpStorageUnavailableError(
        resolvedConfig.reason || "Shared TLS Redis (REDIS_URL) is required for OTP/session storage in production."
      );
    }

    return { useRedis: false, memoryPermitted: true, prefix };
  }

  function pruneChallenges(now = Date.now()) {
    for (const [id, entry] of challenges.entries()) {
      if (!entry || entry.consumed || now >= entry.expiresAt) {
        challenges.delete(id);
      }
    }
    while (challenges.size >= MAX_STORE_ENTRIES) {
      const oldestKey = challenges.keys().next().value;
      if (!oldestKey) break;
      challenges.delete(oldestKey);
    }
  }

  function pruneJtis(now = Date.now()) {
    for (const [id, entry] of activeRegistrationJtis.entries()) {
      if (!entry || now >= entry.expiresAt) {
        activeRegistrationJtis.delete(id);
      }
    }
    while (activeRegistrationJtis.size >= MAX_STORE_ENTRIES) {
      const oldestKey = activeRegistrationJtis.keys().next().value;
      if (!oldestKey) break;
      activeRegistrationJtis.delete(oldestKey);
    }
  }

  async function saveChallenge(entry, now = Date.now()) {
    const policy = resolveStoragePolicy();
    if (!policy.useRedis) {
      pruneChallenges(now);
      challenges.set(entry.challengeId, entry);
      return;
    }

    const ttlSec = Math.max(1, Math.ceil((entry.expiresAt - now) / 1000));
    try {
      await policy.client.setEx(`${policy.prefix}challenge:${entry.challengeId}`, ttlSec, JSON.stringify(entry));
    } catch (err) {
      if (!policy.memoryPermitted) {
        throw new OtpStorageUnavailableError(`Shared Redis OTP store unreachable: ${err.message}`);
      }
      pruneChallenges(now);
      challenges.set(entry.challengeId, entry);
    }
  }

  async function getChallenge(challengeId, now = Date.now()) {
    const policy = resolveStoragePolicy();
    if (!policy.useRedis) {
      const local = challenges.get(challengeId);
      if (local && now >= local.expiresAt) {
        challenges.delete(challengeId);
        return null;
      }
      return local || null;
    }

    try {
      const raw = await policy.client.get(`${policy.prefix}challenge:${challengeId}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.consumed || now >= parsed.expiresAt) {
        await policy.client.del(`${policy.prefix}challenge:${challengeId}`).catch(() => {});
        return null;
      }
      return parsed;
    } catch (err) {
      if (!policy.memoryPermitted) {
        throw new OtpStorageUnavailableError(`Shared Redis OTP lookup failed: ${err.message}`);
      }
      return challenges.get(challengeId) || null;
    }
  }

  async function deleteChallenge(challengeId) {
    const policy = resolveStoragePolicy();
    if (!policy.useRedis) {
      challenges.delete(challengeId);
      return;
    }
    try {
      await policy.client.del(`${policy.prefix}challenge:${challengeId}`);
    } catch (err) {
      if (!policy.memoryPermitted) {
        throw new OtpStorageUnavailableError(`Shared Redis OTP delete failed: ${err.message}`);
      }
      challenges.delete(challengeId);
    }
  }

  async function consumeChallengeAtomically(challengeId) {
    const policy = resolveStoragePolicy();
    if (!policy.useRedis) {
      const entry = challenges.get(challengeId);
      if (!entry || entry.consumed) return false;
      entry.consumed = true;
      challenges.delete(challengeId);
      return true;
    }

    try {
      const res = await policy.client.consumeKey(`${policy.prefix}challenge:${challengeId}`);
      return Boolean(res && res.value !== null && res.deleted >= 1);
    } catch (err) {
      if (!policy.memoryPermitted) {
        throw new OtpStorageUnavailableError(`Shared Redis OTP consume failed: ${err.message}`);
      }
      const entry = challenges.get(challengeId);
      if (!entry || entry.consumed) return false;
      entry.consumed = true;
      challenges.delete(challengeId);
      return true;
    }
  }

  async function createOtpChallenge({ mobile, now = Date.now() }) {
    const norm = normalizeMobileNumber(mobile);
    if (!norm.valid) {
      return { ok: false, statusCode: 400, code: "INVALID_MOBILE", reason: norm.reason };
    }

    const challengeId = crypto.randomUUID();
    const otp = String(crypto.randomInt(100000, 1000000));
    const otpHash = hashOtp(challengeId, norm.canonical, otp);
    const expiresAt = now + OTP_TTL_MS;

    await saveChallenge({
      challengeId,
      canonicalMobile: norm.canonical,
      maskedMobile: norm.masked,
      otpHash,
      expiresAt,
      attempts: 0,
      maxAttempts: MAX_VERIFY_ATTEMPTS,
      consumed: false
    }, now);

    return {
      ok: true,
      challengeId,
      canonicalMobile: norm.canonical,
      maskedMobile: norm.masked,
      expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
      otp
    };
  }

  async function verifyOtpChallenge({ challengeId, mobile, otp, now = Date.now() }) {
    if (!challengeId || typeof challengeId !== "string" || !otp || typeof otp !== "string") {
      return { ok: false, statusCode: 400, code: "OTP_FIELDS_REQUIRED", reason: "Verification challenge ID, mobile number, and 6-digit OTP are required." };
    }

    const norm = normalizeMobileNumber(mobile);
    if (!norm.valid) {
      return { ok: false, statusCode: 400, code: "INVALID_MOBILE", reason: norm.reason };
    }

    const cleanedChallengeId = challengeId.trim();
    const entry = await getChallenge(cleanedChallengeId, now);
    if (!entry || entry.consumed || now >= entry.expiresAt) {
      return { ok: false, statusCode: 401, code: "INVALID_OR_EXPIRED_OTP", reason: "Verification code is invalid or has expired. Please request a new OTP." };
    }

    if (entry.canonicalMobile !== norm.canonical) {
      return { ok: false, statusCode: 401, code: "INVALID_OR_EXPIRED_OTP", reason: "Verification code does not match this mobile number." };
    }

    if (entry.attempts >= entry.maxAttempts) {
      await deleteChallenge(entry.challengeId);
      return { ok: false, statusCode: 429, code: "OTP_ATTEMPTS_EXCEEDED", reason: "Too many invalid OTP attempts. Please request a new OTP." };
    }

    const cleanedOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanedOtp)) {
      entry.attempts += 1;
      if (entry.attempts >= entry.maxAttempts) {
        await deleteChallenge(entry.challengeId);
        return { ok: false, statusCode: 429, code: "OTP_ATTEMPTS_EXCEEDED", reason: "Maximum OTP verification attempts exceeded. Request a new code." };
      }
      await saveChallenge(entry, now);
      return { ok: false, statusCode: 401, code: "INVALID_OTP", reason: "Invalid 6-digit verification code." };
    }

    const expectedBuf = Buffer.from(entry.otpHash, "hex");
    const candidateBuf = Buffer.from(hashOtp(entry.challengeId, entry.canonicalMobile, cleanedOtp), "hex");
    const matches = expectedBuf.length === candidateBuf.length && crypto.timingSafeEqual(expectedBuf, candidateBuf);

    if (!matches) {
      entry.attempts += 1;
      if (entry.attempts >= entry.maxAttempts) {
        await deleteChallenge(entry.challengeId);
        return { ok: false, statusCode: 429, code: "OTP_ATTEMPTS_EXCEEDED", reason: "Maximum OTP verification attempts exceeded. Request a new code." };
      }
      await saveChallenge(entry, now);
      return { ok: false, statusCode: 401, code: "INVALID_OTP", reason: "Invalid verification code." };
    }

    // Atomic single-use guarantee across all app instances
    const consumed = await consumeChallengeAtomically(entry.challengeId);
    if (!consumed) {
      return { ok: false, statusCode: 401, code: "INVALID_OR_EXPIRED_OTP", reason: "Verification code has already been used or expired. Please request a new OTP." };
    }

    return {
      ok: true,
      canonicalMobile: entry.canonicalMobile,
      maskedMobile: entry.maskedMobile
    };
  }

  async function issueRegistrationToken({ mobile, now = Date.now() }) {
    const norm = normalizeMobileNumber(mobile);
    if (!norm.valid) {
      throw new Error("Cannot issue registration token for invalid mobile number.");
    }
    const jti = crypto.randomUUID();
    const record = {
      jti,
      mobile: norm.canonical,
      issuedAt: now,
      expiresAt: now + REG_TOKEN_TTL_SECONDS * 1000
    };

    const policy = resolveStoragePolicy();
    if (!policy.useRedis) {
      pruneJtis(now);
      activeRegistrationJtis.set(jti, record);
    } else {
      try {
        await policy.client.setEx(`${policy.prefix}jti:${jti}`, REG_TOKEN_TTL_SECONDS, JSON.stringify(record));
      } catch (err) {
        if (!policy.memoryPermitted) {
          throw new OtpStorageUnavailableError(`Shared Redis registration token write failed: ${err.message}`);
        }
        pruneJtis(now);
        activeRegistrationJtis.set(jti, record);
      }
    }

    return jwt.sign(
      {
        purpose: "OTP_MOBILE_REGISTRATION",
        mobile: norm.canonical,
        jti
      },
      getJwtSecret(),
      { expiresIn: REG_TOKEN_TTL_SECONDS }
    );
  }

  async function hasActiveJti(jti, now = Date.now()) {
    const policy = resolveStoragePolicy();
    if (!policy.useRedis) {
      const entry = activeRegistrationJtis.get(jti);
      if (!entry || now >= entry.expiresAt) {
        activeRegistrationJtis.delete(jti);
        return false;
      }
      return true;
    }

    try {
      const raw = await policy.client.get(`${policy.prefix}jti:${jti}`);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed || (parsed.expiresAt && now >= parsed.expiresAt)) {
        await policy.client.del(`${policy.prefix}jti:${jti}`).catch(() => {});
        return false;
      }
      return true;
    } catch (err) {
      if (!policy.memoryPermitted) {
        throw new OtpStorageUnavailableError(`Shared Redis registration token check failed: ${err.message}`);
      }
      const entry = activeRegistrationJtis.get(jti);
      return Boolean(entry && now < entry.expiresAt);
    }
  }

  async function validateRegistrationToken({ registrationToken, mobile, now = Date.now() }) {
    if (!registrationToken || typeof registrationToken !== "string") {
      return { ok: false, statusCode: 401, code: "OTP_VERIFICATION_REQUIRED", reason: "Mobile OTP verification is required before completing registration." };
    }

    let expectedCanonical = null;
    if (mobile !== undefined && mobile !== null && String(mobile).trim() !== "") {
      const norm = normalizeMobileNumber(mobile);
      if (!norm.valid) {
        return { ok: false, statusCode: 400, code: "INVALID_MOBILE", reason: norm.reason };
      }
      expectedCanonical = norm.canonical;
    }

    let decoded;
    try {
      decoded = jwt.verify(registrationToken.trim(), getJwtSecret());
    } catch {
      return { ok: false, statusCode: 401, code: "REGISTRATION_TOKEN_INVALID", reason: "Mobile verification session has expired or is invalid. Please verify OTP again." };
    }

    if (
      decoded?.purpose !== "OTP_MOBILE_REGISTRATION" ||
      !decoded?.mobile ||
      (expectedCanonical && decoded.mobile !== expectedCanonical) ||
      !decoded?.jti
    ) {
      return { ok: false, statusCode: 401, code: "REGISTRATION_TOKEN_MISMATCH", reason: "Registration token does not match the verified mobile number." };
    }

    const exists = await hasActiveJti(decoded.jti, now);
    if (!exists) {
      return { ok: false, statusCode: 401, code: "REGISTRATION_TOKEN_CONSUMED", reason: "Verification token has already been used or revoked. Please verify OTP again." };
    }

    return {
      ok: true,
      jti: decoded.jti,
      canonicalMobile: decoded.mobile
    };
  }

  async function consumeRegistrationJti(jti) {
    if (!jti) return false;
    const policy = resolveStoragePolicy();
    if (!policy.useRedis) {
      const existed = activeRegistrationJtis.has(jti);
      activeRegistrationJtis.delete(jti);
      return existed;
    }
    try {
      const res = await policy.client.consumeKey(`${policy.prefix}jti:${jti}`);
      return Boolean(res && res.value !== null && res.deleted >= 1);
    } catch (err) {
      if (!policy.memoryPermitted) {
        throw new OtpStorageUnavailableError(`Shared Redis registration token consume failed: ${err.message}`);
      }
      const existed = activeRegistrationJtis.has(jti);
      activeRegistrationJtis.delete(jti);
      return existed;
    }
  }

  function resetForTest() {
    challenges.clear();
    activeRegistrationJtis.clear();
  }

  return {
    createOtpChallenge,
    verifyOtpChallenge,
    issueRegistrationToken,
    validateRegistrationToken,
    consumeRegistrationJti,
    resetForTest,
    resolveStoragePolicy
  };
}

const defaultOtpService = createOtpService();

module.exports = {
  OtpStorageUnavailableError,
  createOtpService,
  normalizeMobileNumber,
  createOtpChallenge: (...args) => defaultOtpService.createOtpChallenge(...args),
  verifyOtpChallenge: (...args) => defaultOtpService.verifyOtpChallenge(...args),
  issueRegistrationToken: (...args) => defaultOtpService.issueRegistrationToken(...args),
  validateRegistrationToken: (...args) => defaultOtpService.validateRegistrationToken(...args),
  consumeRegistrationJti: (...args) => defaultOtpService.consumeRegistrationJti(...args),
  resetForTest: () => defaultOtpService.resetForTest(),
  OTP_TTL_MS,
  REG_TOKEN_TTL_SECONDS
};
