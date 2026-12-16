"use strict";

const nodemailer = require("nodemailer");
const { EmailOtpStorageError, createEmailOtpService } = require("../../src/services/emailOtpService");
const { createEmailService, EmailDeliveryError } = require("../../src/services/emailService");

/**
 * In-process atomic Redis double implementing the exact Lua state machine contract
 * expected by `emailOtpService` for isolated PostgreSQL integration tests on hosts
 * without a local Redis daemon running. Never wired into production runtime code.
 */
function createInMemoryRedisOtpStore() {
  const kv = new Map(); // key -> { value, expiresAtMs }
  let unavailable = false;
  let clockOffsetMs = 0;

  function nowMs() {
    return Date.now() + clockOffsetMs;
  }

  function sweepExpired(key) {
    const rec = kv.get(key);
    if (!rec) return null;
    if (rec.expiresAtMs !== null && nowMs() >= rec.expiresAtMs) {
      kv.delete(key);
      return null;
    }
    return rec;
  }

  function assertOnline() {
    if (unavailable) {
      throw new EmailOtpStorageError("Simulated Redis disconnect (fail closed).", 503, "REDIS_UNAVAILABLE");
    }
  }

  return {
    setUnavailable(flag) {
      unavailable = Boolean(flag);
    },
    advanceTimeMs(ms) {
      clockOffsetMs += Number(ms || 0);
    },
    reset() {
      kv.clear();
      unavailable = false;
      clockOffsetMs = 0;
    },
    inspectRaw(key) {
      const rec = sweepExpired(key);
      return rec ? rec.value : null;
    },

    async storeNewChallenge(chKey, activeKey, entry, ttlSec, prevPrefix) {
      assertOnline();
      const prev = sweepExpired(activeKey);
      if (prev && prev.value) {
        kv.delete(`${prevPrefix}${prev.value}`);
      }
      const exp = nowMs() + Number(ttlSec) * 1000;
      kv.set(chKey, { value: JSON.stringify(entry), expiresAtMs: exp });
      kv.set(activeKey, { value: String(entry.challengeId), expiresAtMs: exp });
    },

    async deleteChallenge(chKey, activeKey, challengeId) {
      assertOnline();
      kv.delete(chKey);
      const cur = sweepExpired(activeKey);
      if (cur && cur.value === challengeId) {
        kv.delete(activeKey);
      }
    },

    async getChallengeMeta(chKey) {
      assertOnline();
      const rec = sweepExpired(chKey);
      if (!rec) return null;
      return JSON.parse(rec.value);
    },

    async verifyChallenge({ chKey, activeKey, challengeId, candidateHash, maxAttempts, nowMs: reqNowMs, formatValid }) {
      assertOnline();
      const effectiveNow = Math.max(nowMs(), Number(reqNowMs || 0));
      const rec = sweepExpired(chKey);
      if (!rec) return { status: "NOT_FOUND" };

      const entry = JSON.parse(rec.value);
      const activeRec = sweepExpired(activeKey);
      if (activeRec && activeRec.value !== challengeId) {
        return { status: "SUPERSEDED" };
      }

      if (effectiveNow >= Number(entry.expiresAt)) {
        kv.delete(chKey);
        if (activeRec && activeRec.value === challengeId) kv.delete(activeKey);
        return { status: "EXPIRED" };
      }

      if (Boolean(formatValid) && entry.otpHash === candidateHash) {
        kv.delete(chKey);
        if (activeRec && activeRec.value === challengeId) kv.delete(activeKey);
        return { status: "VERIFIED", userId: entry.userId, email: entry.email };
      }

      const attempts = Number(entry.attempts || 0) + 1;
      const limit = Number(entry.maxAttempts || maxAttempts || 5);
      if (attempts >= limit) {
        kv.delete(chKey);
        if (activeRec && activeRec.value === challengeId) kv.delete(activeKey);
        return { status: "ATTEMPTS_EXCEEDED", attemptsRemaining: 0 };
      }

      entry.attempts = attempts;
      rec.value = JSON.stringify(entry);
      return { status: "INVALID", attemptsRemaining: Math.max(0, limit - attempts) };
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
      assertOnline();
      const effectiveNowSec = Math.floor(nowMs() / 1000) || Number(nowSec || 0);
      const effectiveClockSec = Math.max(Math.floor(nowMs() / 1000), Number(nowSec || 0), effectiveNowSec);

      const oldRec = sweepExpired(oldChKey);
      if (!oldRec) return { status: "NOT_FOUND" };
      const activeRec = sweepExpired(activeKey);
      if (activeRec && activeRec.value !== oldChallengeId) {
        return { status: "SUPERSEDED" };
      }

      const oldEntry = JSON.parse(oldRec.value);
      const initialSentAt = Math.floor(Number(oldEntry.createdAt || 0) / 1000);

      const rRec = sweepExpired(resendKey);
      const state = rRec ? JSON.parse(rRec.value) : { count: 0, lastSentAt: initialSentAt, windowStart: effectiveClockSec };
      state.lastSentAt = Math.max(Number(state.lastSentAt || 0), initialSentAt);
      if (effectiveClockSec - state.windowStart >= windowSec) {
        state.count = 0;
        state.windowStart = effectiveClockSec;
      }

      if (state.count >= maxResends) {
        const wait = Math.max(1, windowSec - (effectiveClockSec - state.windowStart));
        return { status: "RESEND_LIMIT", retryAfterSeconds: wait };
      }

      if (state.lastSentAt > 0 && effectiveClockSec - state.lastSentAt < cooldownSec) {
        const wait = Math.max(1, cooldownSec - (effectiveClockSec - state.lastSentAt));
        return { status: "COOLDOWN", retryAfterSeconds: wait };
      }

      state.count += 1;
      state.lastSentAt = effectiveClockSec;
      const windowExpiresMs = (state.windowStart + windowSec) * 1000;
      kv.set(resendKey, { value: JSON.stringify(state), expiresAtMs: windowExpiresMs });

      kv.delete(oldChKey);
      const chExpiresMs = nowMs() + Number(otpTtlSec) * 1000;
      kv.set(newChKey, { value: JSON.stringify(newEntry), expiresAtMs: chExpiresMs });
      kv.set(activeKey, { value: String(newEntry.challengeId), expiresAtMs: chExpiresMs });

      return {
        status: "ROTATED",
        remainingResends: Math.max(0, maxResends - state.count)
      };
    }
  };
}

/**
 * Wraps genuine `nodemailer.createTransport({ jsonTransport: true })` so tests exercise
 * real Nodemailer formatting & envelope handling while capturing messages in memory only.
 */
function createCapturedNodemailerService() {
  const baseTransport = nodemailer.createTransport({ jsonTransport: true });
  const sentEmails = [];
  let failDelivery = false;

  const spyTransporter = {
    async sendMail(mailOptions) {
      if (failDelivery) {
        const err = new Error("Simulated SMTP transport rejection");
        err.code = "ECONNECTION";
        throw err;
      }
      const info = await baseTransport.sendMail(mailOptions);
      const otpMatch = String(mailOptions.text || "").match(/code is:\s*(\d{6})/i);
      sentEmails.push({
        to: String(mailOptions.to || "").toLowerCase(),
        from: mailOptions.from,
        subject: mailOptions.subject,
        text: mailOptions.text,
        html: mailOptions.html,
        messageId: info.messageId,
        rawJsonEnvelope: info.message,
        otp: otpMatch ? otpMatch[1] : null,
        sentAt: Date.now()
      });
      return info;
    }
  };

  const emailService = createEmailService({
    transporter: spyTransporter,
    env: { ...process.env, SMTP_FROM: "noreply@caresphere.test" }
  });

  return {
    emailService,
    sentEmails,
    setFailDelivery(flag) {
      failDelivery = Boolean(flag);
    },
    getLastEmailFor(email) {
      const target = String(email || "").trim().toLowerCase();
      for (let i = sentEmails.length - 1; i >= 0; i -= 1) {
        if (sentEmails[i].to === target) return sentEmails[i];
      }
      return null;
    },
    getLastOtpFor(email) {
      return this.getLastEmailFor(email)?.otp || null;
    },
    getAnyLastOtp() {
      return sentEmails.length > 0 ? sentEmails[sentEmails.length - 1].otp : null;
    },
    clear() {
      sentEmails.length = 0;
      failDelivery = false;
    }
  };
}

/**
 * Installs isolated Redis + Nodemailer test doubles on `app.locals` for a backend test suite.
 */
function installEmailOtpHarness(app, serviceOpts = {}) {
  const store = createInMemoryRedisOtpStore();
  const mail = createCapturedNodemailerService();
  const emailOtpService = createEmailOtpService({
    store,
    env: process.env,
    ...serviceOpts
  });

  app.locals.emailOtpService = emailOtpService;
  app.locals.emailService = mail.emailService;

  async function loginWithEmailOtp(baseUrl, { identifier, mobile, email, password }) {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(identifier ? { identifier } : {}),
        ...(mobile ? { mobile } : {}),
        ...(email ? { email } : {}),
        password
      })
    });
    const loginJson = await loginRes.json();
    if (loginRes.status !== 200 || !loginJson?.data?.requiresOtp) {
      return {
        status: loginRes.status,
        json: loginJson,
        step: "login"
      };
    }

    const challengeId = loginJson.data.challengeId;
    const otp =
      (email && mail.getLastOtpFor(email)) ||
      (identifier && identifier.includes("@") && mail.getLastOtpFor(identifier)) ||
      mail.getAnyLastOtp();

    const verifyRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeId, otp })
    });
    const verifyJson = await verifyRes.json();
    return {
      status: verifyRes.status,
      json: verifyJson,
      loginJson,
      challengeId,
      step: "verify"
    };
  }

  return {
    store,
    mail,
    emailOtpService,
    emailService: mail.emailService,
    loginWithEmailOtp,
    reset() {
      store.reset();
      mail.clear();
    },
    restore() {
      delete app.locals.emailOtpService;
      delete app.locals.emailService;
    }
  };
}

module.exports = {
  createInMemoryRedisOtpStore,
  createCapturedNodemailerService,
  installEmailOtpHarness,
  EmailOtpStorageError,
  EmailDeliveryError
};
