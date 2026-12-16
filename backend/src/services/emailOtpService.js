"use strict";

const crypto = require("node:crypto");
const { getJwtSecret } = require("../config/jwt");
const { ensureSharedRedisConnected } = require("../config/redisClient");

const EMAIL_OTP_TTL_SECONDS = 5 * 60;
const EMAIL_OTP_MAX_ATTEMPTS = 5;
const EMAIL_OTP_RESEND_COOLDOWN_SECONDS = 60;
const EMAIL_OTP_RESEND_WINDOW_SECONDS = 15 * 60;
const EMAIL_OTP_MAX_RESENDS_PER_WINDOW = 3;

const KEY_PREFIX = "caresphere:auth:otp:";

class EmailOtpStorageError extends Error {
  constructor(
    message = "Email OTP verification storage is temporarily unavailable.",
    statusCode = 503,
    code = "REDIS_UNAVAILABLE"
  ) {
    super(message);
    this.name = "EmailOtpStorageError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function getOtpHmacSecret(env = process.env) {
  const raw = env.EMAIL_OTP_SECRET || env.OTP_HMAC_SECRET;
  if (typeof raw === "string" && raw.trim().length >= 32) {
    return raw.trim();
  }
  return `caresphere-email-otp:${getJwtSecret(env)}`;
}

function normalizeEmailAddress(raw) {
  if (typeof raw !== "string") return "";
  return raw.trim().toLowerCase();
}

function maskEmailAddress(email) {
  const clean = normalizeEmailAddress(email);
  const atIdx = clean.indexOf("@");
  if (atIdx <= 0) return "***@***";
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  if (local.length <= 2) {
    return `${local[0]}***@${domain}`;
  }
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

function generateSixDigitOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

function computeEmailOtpHash({ challengeId, userId, email, otp, env = process.env }) {
  const secret = getOtpHmacSecret(env);
  return crypto
    .createHmac("sha256", secret)
    .update(`email-otp:${String(challengeId)}:${String(userId)}:${normalizeEmailAddress(email)}:${String(otp).trim()}`)
    .digest("hex");
}

function challengeKey(challengeId) {
  return `${KEY_PREFIX}${challengeId}`;
}

function activeUserChallengeKey(userId) {
  return `${KEY_PREFIX}active:${userId}`;
}

function resendLimitKey(userId) {
  return `${KEY_PREFIX}resend:${userId}`;
}

// Atomic Lua scripts executed on Redis so attempts, invalidation, and single-use deletion have zero race window
const LUA_STORE_NEW_CHALLENGE = `
local chKey = KEYS[1]
local activeKey = KEYS[2]
local chJson = ARGV[1]
local chId = ARGV[2]
local ttlSec = tonumber(ARGV[3])
local prevPrefix = ARGV[4]

local prevId = redis.call("GET", activeKey)
if prevId and prevId ~= "" then
  redis.call("DEL", prevPrefix .. prevId)
end

redis.call("SET", chKey, chJson, "EX", ttlSec)
redis.call("SET", activeKey, chId, "EX", ttlSec)
return 1
`;

const LUA_CHECK_RESEND_AND_ROTATE = `
local oldChKey = KEYS[1]
local activeKey = KEYS[2]
local resendKey = KEYS[3]
local newChKey = KEYS[4]

local oldChId = ARGV[1]
local newChJson = ARGV[2]
local newChId = ARGV[3]
local otpTtlSec = tonumber(ARGV[4])
local cooldownSec = tonumber(ARGV[5])
local windowSec = tonumber(ARGV[6])
local maxResends = tonumber(ARGV[7])
local nowSec = tonumber(ARGV[8])

local existingActive = redis.call("GET", activeKey)
local existingOld = redis.call("GET", oldChKey)
if not existingOld then
  return cjson.encode({ status = "NOT_FOUND" })
end
if existingActive and existingActive ~= oldChId then
  return cjson.encode({ status = "SUPERSEDED" })
end

local parsedOld = cjson.decode(existingOld)
local initialCooldownUntil = math.floor(tonumber(parsedOld.createdAt or 0) / 1000) + cooldownSec
local resendRaw = redis.call("GET", resendKey)
local count = 0
local cooldownUntil = initialCooldownUntil
local windowExpiresAt = nowSec + windowSec

if resendRaw then
  local parsed = cjson.decode(resendRaw)
  count = tonumber(parsed.count or 0)
  cooldownUntil = math.max(cooldownUntil, tonumber(parsed.cooldownUntil or 0))
  windowExpiresAt = tonumber(parsed.windowExpiresAt or (nowSec + windowSec))
  if nowSec >= windowExpiresAt then
    count = 0
    windowExpiresAt = nowSec + windowSec
  end
end

if nowSec < cooldownUntil then
  return cjson.encode({ status = "COOLDOWN", retryAfterSeconds = math.max(1, cooldownUntil - nowSec) })
end

if count >= maxResends then
  return cjson.encode({ status = "RESEND_LIMIT", retryAfterSeconds = math.max(1, windowExpiresAt - nowSec) })
end

local newCount = count + 1
local nextCooldown = nowSec + cooldownSec
local resendTtl = math.max(1, windowExpiresAt - nowSec)
redis.call("SET", resendKey, cjson.encode({
  count = newCount,
  cooldownUntil = nextCooldown,
  windowExpiresAt = windowExpiresAt
}), "EX", resendTtl)

redis.call("DEL", oldChKey)
redis.call("SET", newChKey, newChJson, "EX", otpTtlSec)
redis.call("SET", activeKey, newChId, "EX", otpTtlSec)

return cjson.encode({
  status = "ROTATED",
  userId = parsedOld.userId,
  email = parsedOld.email,
  remainingResends = math.max(0, maxResends - newCount)
})
`;

const LUA_VERIFY_AND_CONSUME = `
local chKey = KEYS[1]
local activeKey = KEYS[2]
local chId = ARGV[1]
local candidateHash = ARGV[2]
local maxAttempts = tonumber(ARGV[3])
local nowMs = tonumber(ARGV[4])
local formatValid = ARGV[5]

local raw = redis.call("GET", chKey)
if not raw then
  return cjson.encode({ status = "NOT_FOUND" })
end

local currentActive = redis.call("GET", activeKey)
if currentActive and currentActive ~= chId then
  redis.call("DEL", chKey)
  return cjson.encode({ status = "SUPERSEDED" })
end

local entry = cjson.decode(raw)
if not entry or entry.consumed or (entry.expiresAt and nowMs >= tonumber(entry.expiresAt)) then
  redis.call("DEL", chKey)
  return cjson.encode({ status = "EXPIRED" })
end

local attempts = tonumber(entry.attempts or 0)
if attempts >= maxAttempts then
  redis.call("DEL", chKey)
  if currentActive == chId then redis.call("DEL", activeKey) end
  return cjson.encode({ status = "ATTEMPTS_EXCEEDED" })
end

if formatValid ~= "1" or entry.otpHash ~= candidateHash then
  attempts = attempts + 1
  if attempts >= maxAttempts then
    redis.call("DEL", chKey)
    if currentActive == chId then redis.call("DEL", activeKey) end
    return cjson.encode({ status = "ATTEMPTS_EXCEEDED" })
  end
  entry.attempts = attempts
  local ttlRem = math.max(1, redis.call("TTL", chKey))
  redis.call("SET", chKey, cjson.encode(entry), "EX", ttlRem)
  return cjson.encode({ status = "INVALID", attemptsRemaining = math.max(0, maxAttempts - attempts) })
end

-- Exact atomic one-time consumption
redis.call("DEL", chKey)
if currentActive == chId then
  redis.call("DEL", activeKey)
end

return cjson.encode({
  status = "VERIFIED",
  userId = entry.userId,
  email = entry.email,
  otpHash = entry.otpHash
})
`;

function createOfficialRedisAdapter({ env = process.env, getClient = null } = {}) {
  async function resolveClient() {
    try {
      return getClient ? await getClient() : await ensureSharedRedisConnected(env);
    } catch (_err) {
      throw new EmailOtpStorageError("Email OTP verification storage is temporarily unavailable.");
    }
  }

  return {
    async storeNewChallenge(chKey, activeKey, entry, ttlSec, prevPrefix) {
      const client = await resolveClient();
      try {
        await client.eval(LUA_STORE_NEW_CHALLENGE, {
          keys: [chKey, activeKey],
          arguments: [JSON.stringify(entry), entry.challengeId, String(ttlSec), prevPrefix]
        });
      } catch (_err) {
        throw new EmailOtpStorageError("Email OTP challenge storage is temporarily unavailable.");
      }
    },

    async deleteChallenge(chKey, activeKey, challengeId) {
      const client = await resolveClient();
      try {
        await client.del(chKey);
        const cur = await client.get(activeKey);
        if (cur === challengeId) {
          await client.del(activeKey);
        }
      } catch (_err) {
        throw new EmailOtpStorageError("Email OTP cleanup failed due to verification storage outage.");
      }
    },

    async getChallengeMeta(chKey) {
      const client = await resolveClient();
      try {
        const raw = await client.get(chKey);
        if (!raw) return null;
        return JSON.parse(raw);
      } catch (_err) {
        throw new EmailOtpStorageError("Email OTP verification storage lookup failed.");
      }
    },

    async verifyChallenge({ chKey, activeKey, challengeId, candidateHash, maxAttempts, nowMs, formatValid }) {
      const client = await resolveClient();
      try {
        const rawRes = await client.eval(LUA_VERIFY_AND_CONSUME, {
          keys: [chKey, activeKey],
          arguments: [
            challengeId,
            candidateHash,
            String(maxAttempts),
            String(nowMs),
            formatValid ? "1" : "0"
          ]
        });
        return JSON.parse(rawRes);
      } catch (_err) {
        throw new EmailOtpStorageError("Email OTP verification storage failed.");
      }
    },

    async rotateResend({
      oldChKey,
      activeKey,
      resendKey,
      newChKey,
      oldChallengeId,
      newEntry,
      otpTtlSec,
      cooldownSec,
      windowSec,
      maxResends,
      nowSec
    }) {
      const client = await resolveClient();
      try {
        const rawRes = await client.eval(LUA_CHECK_RESEND_AND_ROTATE, {
          keys: [oldChKey, activeKey, resendKey, newChKey],
          arguments: [
            oldChallengeId,
            JSON.stringify(newEntry),
            newEntry.challengeId,
            String(otpTtlSec),
            String(cooldownSec),
            String(windowSec),
            String(maxResends),
            String(nowSec)
          ]
        });
        return JSON.parse(rawRes);
      } catch (_err) {
        throw new EmailOtpStorageError("Email OTP resend storage failed.");
      }
    }
  };
}

function createEmailOtpService({
  store = null,
  env = process.env,
  ttlSeconds = EMAIL_OTP_TTL_SECONDS,
  maxAttempts = EMAIL_OTP_MAX_ATTEMPTS,
  resendCooldownSeconds = EMAIL_OTP_RESEND_COOLDOWN_SECONDS,
  resendWindowSeconds = EMAIL_OTP_RESEND_WINDOW_SECONDS,
  maxResendsPerWindow = EMAIL_OTP_MAX_RESENDS_PER_WINDOW
} = {}) {
  function getActiveStore() {
    if (store) return store;
    return createOfficialRedisAdapter({ env });
  }

  async function issueChallenge({ userId, email, context = "LOGIN_EMAIL_OTP", nowMs = Date.now() }) {
    const cleanEmail = normalizeEmailAddress(email);
    if (!userId || !cleanEmail || !cleanEmail.includes("@")) {
      return {
        ok: false,
        statusCode: 400,
        code: "EMAIL_REQUIRED",
        reason: "A verified account email address is required for Email OTP sign-in."
      };
    }

    const challengeId = crypto.randomUUID();
    const otp = generateSixDigitOtp();
    const otpHash = computeEmailOtpHash({ challengeId, userId, email: cleanEmail, otp, env });
    const expiresAt = nowMs + ttlSeconds * 1000;

    const entry = {
      challengeId,
      userId: String(userId),
      email: cleanEmail,
      maskedEmail: maskEmailAddress(cleanEmail),
      context,
      otpHash,
      attempts: 0,
      maxAttempts,
      createdAt: nowMs,
      expiresAt,
      consumed: false
    };

    const activeStore = getActiveStore();
    await activeStore.storeNewChallenge(
      challengeKey(challengeId),
      activeUserChallengeKey(userId),
      entry,
      ttlSeconds,
      KEY_PREFIX
    );

    return {
      ok: true,
      challengeId,
      userId: String(userId),
      email: cleanEmail,
      maskedEmail: entry.maskedEmail,
      expiresInSeconds: ttlSeconds,
      resendCooldownSeconds,
      maxAttempts,
      otp // Returned strictly in-process to EmailService; NEVER returned by controllers or logged
    };
  }

  async function revokeChallenge({ challengeId, userId }) {
    if (!challengeId) return;
    const activeStore = getActiveStore();
    await activeStore.deleteChallenge(
      challengeKey(challengeId),
      userId ? activeUserChallengeKey(userId) : `${KEY_PREFIX}active:none`,
      challengeId
    ).catch(() => {});
  }

  async function verifyChallenge({ challengeId, otp, nowMs = Date.now() }) {
    if (!challengeId || typeof challengeId !== "string" || !otp || typeof otp !== "string") {
      return {
        ok: false,
        statusCode: 400,
        code: "EMAIL_OTP_FIELDS_REQUIRED",
        reason: "Verification challenge ID and 6-digit email verification code are required."
      };
    }

    const cleanedChallengeId = challengeId.trim();
    const cleanedOtp = otp.trim();
    const formatValid = /^\d{6}$/.test(cleanedOtp);

    const activeStore = getActiveStore();
    const meta = await activeStore.getChallengeMeta(challengeKey(cleanedChallengeId));
    if (!meta || meta.consumed) {
      return {
        ok: false,
        statusCode: 401,
        code: "EMAIL_OTP_EXPIRED",
        reason: "Verification code is invalid or has expired. Please sign in again."
      };
    }

    if (nowMs >= Number(meta.expiresAt)) {
      await revokeChallenge({ challengeId: cleanedChallengeId, userId: meta.userId });
      return {
        ok: false,
        statusCode: 401,
        code: "EMAIL_OTP_EXPIRED",
        reason: "Verification code has expired. Please request a new verification code."
      };
    }

    const candidateHash = computeEmailOtpHash({
      challengeId: cleanedChallengeId,
      userId: meta.userId,
      email: meta.email,
      otp: cleanedOtp,
      env
    });

    // Constant-time local verification signal before atomic single-use consume in Redis
    const expectedBuf = Buffer.from(String(meta.otpHash || ""), "hex");
    const candidateBuf = Buffer.from(candidateHash, "hex");
    const timingMatched = Boolean(
      formatValid &&
      expectedBuf.length > 0 &&
      expectedBuf.length === candidateBuf.length &&
      crypto.timingSafeEqual(expectedBuf, candidateBuf)
    );

    const outcome = await activeStore.verifyChallenge({
      chKey: challengeKey(cleanedChallengeId),
      activeKey: activeUserChallengeKey(meta.userId),
      challengeId: cleanedChallengeId,
      candidateHash: timingMatched ? candidateHash : "__MISMATCH__",
      maxAttempts,
      nowMs,
      formatValid
    });

    if (!outcome || outcome.status === "NOT_FOUND" || outcome.status === "EXPIRED" || outcome.status === "SUPERSEDED") {
      return {
        ok: false,
        statusCode: 401,
        code: "EMAIL_OTP_EXPIRED",
        reason: "Verification code is invalid or has expired. Please request a new code."
      };
    }

    if (outcome.status === "ATTEMPTS_EXCEEDED") {
      return {
        ok: false,
        statusCode: 429,
        code: "EMAIL_OTP_ATTEMPTS_EXCEEDED",
        reason: "Maximum 5 verification attempts exceeded. Please sign in again to request a new code."
      };
    }

    if (outcome.status !== "VERIFIED") {
      return {
        ok: false,
        statusCode: 401,
        code: "EMAIL_OTP_INVALID",
        attemptsRemaining: outcome.attemptsRemaining ?? 0,
        reason: `Incorrect verification code.${typeof outcome.attemptsRemaining === "number" ? ` ${outcome.attemptsRemaining} attempt(s) remaining.` : ""}`
      };
    }

    return {
      ok: true,
      userId: outcome.userId,
      email: outcome.email
    };
  }

  async function resendChallenge({ challengeId, nowMs = Date.now() }) {
    if (!challengeId || typeof challengeId !== "string") {
      return {
        ok: false,
        statusCode: 400,
        code: "EMAIL_OTP_FIELDS_REQUIRED",
        reason: "Active verification challengeId is required to resend a verification code."
      };
    }

    const cleanedOldId = challengeId.trim();
    const activeStore = getActiveStore();
    const existing = await activeStore.getChallengeMeta(challengeKey(cleanedOldId));
    if (!existing || existing.consumed || nowMs >= Number(existing.expiresAt)) {
      return {
        ok: false,
        statusCode: 401,
        code: "EMAIL_OTP_EXPIRED",
        reason: "Your verification session expired. Please sign in again with your password."
      };
    }

    const newChallengeId = crypto.randomUUID();
    const newOtp = generateSixDigitOtp();
    const newOtpHash = computeEmailOtpHash({
      challengeId: newChallengeId,
      userId: existing.userId,
      email: existing.email,
      otp: newOtp,
      env
    });

    const newEntry = {
      challengeId: newChallengeId,
      userId: existing.userId,
      email: existing.email,
      maskedEmail: maskEmailAddress(existing.email),
      context: existing.context || "LOGIN_EMAIL_OTP",
      otpHash: newOtpHash,
      attempts: 0,
      maxAttempts,
      createdAt: nowMs,
      expiresAt: nowMs + ttlSeconds * 1000,
      consumed: false
    };

    const result = await activeStore.rotateResend({
      oldChKey: challengeKey(cleanedOldId),
      activeKey: activeUserChallengeKey(existing.userId),
      resendKey: resendLimitKey(existing.userId),
      newChKey: challengeKey(newChallengeId),
      oldChallengeId: cleanedOldId,
      newEntry,
      otpTtlSec: ttlSeconds,
      cooldownSec: resendCooldownSeconds,
      windowSec: resendWindowSeconds,
      maxResends: maxResendsPerWindow,
      nowSec: Math.floor(nowMs / 1000)
    });

    if (!result || result.status === "NOT_FOUND" || result.status === "SUPERSEDED") {
      return {
        ok: false,
        statusCode: 401,
        code: "EMAIL_OTP_EXPIRED",
        reason: "Verification session is no longer active. Please sign in again."
      };
    }

    if (result.status === "COOLDOWN") {
      return {
        ok: false,
        statusCode: 429,
        code: "EMAIL_OTP_COOLDOWN",
        retryAfterSeconds: result.retryAfterSeconds,
        reason: `Please wait ${result.retryAfterSeconds}s before requesting another verification code.`
      };
    }

    if (result.status === "RESEND_LIMIT") {
      return {
        ok: false,
        statusCode: 429,
        code: "EMAIL_OTP_RESEND_LIMIT",
        retryAfterSeconds: result.retryAfterSeconds,
        reason: "Maximum 3 resend requests reached for this 15-minute window. Please wait before trying again."
      };
    }

    return {
      ok: true,
      challengeId: newChallengeId,
      userId: existing.userId,
      email: existing.email,
      maskedEmail: newEntry.maskedEmail,
      expiresInSeconds: ttlSeconds,
      resendCooldownSeconds,
      remainingResends: result.remainingResends ?? 0,
      otp: newOtp // Delivered solely to EmailService; never exposed externally
    };
  }

  return {
    issueChallenge,
    verifyChallenge,
    resendChallenge,
    revokeChallenge
  };
}

module.exports = {
  EMAIL_OTP_TTL_SECONDS,
  EMAIL_OTP_MAX_ATTEMPTS,
  EMAIL_OTP_RESEND_COOLDOWN_SECONDS,
  EMAIL_OTP_RESEND_WINDOW_SECONDS,
  EMAIL_OTP_MAX_RESENDS_PER_WINDOW,
  KEY_PREFIX,
  EmailOtpStorageError,
  normalizeEmailAddress,
  maskEmailAddress,
  generateSixDigitOtp,
  computeEmailOtpHash,
  createEmailOtpService
};
