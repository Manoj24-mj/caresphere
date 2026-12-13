"use strict";

const { initializeTestDatabaseEnvironment } = require("./helpers/testDbConfig");

const isolatedTestTarget = initializeTestDatabaseEnvironment();
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = "caresphere-test-suite-explicit-secret-32chars-2026";
}
if (!process.env.DOCUMENT_ENCRYPTION_KEY) {
  process.env.DOCUMENT_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
}

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const bcrypt = require("bcryptjs");

const app = require("../src/app");
const { prisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const { RedisRespClient } = require("../src/config/redisClient");
const authRoutes = require("../src/routes/authRoutes");
const otpService = require("../src/services/otpService");

test.beforeEach(() => {
  otpService.resetForTest();
  authRoutes.rateLimiters?.otpRequestRateLimiter?.reset?.();
  authRoutes.rateLimiters?.otpVerifyRateLimiter?.reset?.();
  authRoutes.rateLimiters?.registerRateLimiter?.reset?.();
});

test("OTP FLOW SECURITY & REGRESSION: existing user logs in directly without Choose Profile Method; new user gets registrationToken and strict single-use completion", async () => {
  await connectDatabase();
  const activeDbRows = await prisma.$queryRawUnsafe("SELECT current_database() AS db");
  assert.equal(activeDbRows[0]?.db, isolatedTestTarget.database);
  assert.notEqual(activeDbRows[0]?.db, "caresphere_dev_db");
  const suffix = `${Date.now()}`.slice(-6);
  const existingMobile = `+919870${suffix}`;
  const newMobileRaw = `9871${suffix}`; // 10-digit Indian mobile -> canonical +919871<suffix>
  const newMobileCanonical = `+91${newMobileRaw}`;
  const pwHash = await bcrypt.hash("ExistingUser#2026", 10);
  const cleanupUserIds = [];

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const existingUser = await prisma.user.create({
      data: {
        email: `otp-existing-${suffix}@caresphere.test`,
        mobile: existingMobile,
        passwordHash: pwHash,
        role: "PATIENT",
        isVerified: true,
        profile: {
          create: {
            fullName: "Existing Patient OTP",
            address: "Indiranagar, Bengaluru",
            pinCode: "560038"
          }
        }
      }
    });
    cleanupUserIds.push(existingUser.id);

    // 1. Anti-enumeration: identical response shape & message for existing and non-existing mobiles
    const reqExist = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile: existingMobile })
    });
    const reqNew = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile: newMobileRaw })
    });
    assert.equal(reqExist.status, 200);
    assert.equal(reqNew.status, 200);
    const jsonExistReq = await reqExist.json();
    const jsonNewReq = await reqNew.json();
    assert.equal(jsonExistReq.message, jsonNewReq.message);
    assert.equal(jsonExistReq.data.exists, undefined, "Never leak account existence on /otp/request");
    assert.equal(jsonNewReq.data.exists, undefined, "Never leak account existence on /otp/request");
    assert.ok(jsonExistReq.data.challengeId && jsonExistReq.data.devOtpPreview);
    assert.ok(jsonNewReq.data.challengeId && jsonNewReq.data.devOtpPreview);

    // 2. Existing user OTP verification -> authenticates immediately as EXISTING_LOGIN (never NEW_REGISTRATION)
    const verifyExist = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: jsonExistReq.data.challengeId,
        mobile: existingMobile,
        otp: jsonExistReq.data.devOtpPreview
      })
    });
    assert.equal(verifyExist.status, 200);
    const jsonVerifyExist = await verifyExist.json();
    assert.equal(jsonVerifyExist.data.flow, "EXISTING_LOGIN");
    assert.equal(jsonVerifyExist.data.authenticated, true);
    assert.equal(jsonVerifyExist.data.registrationToken, undefined, "Existing user must never receive registrationToken");
    assert.ok(jsonVerifyExist.data.token);
    assert.equal(jsonVerifyExist.data.user.id, existingUser.id);

    // Single-use guarantee: replaying the same OTP fails with 401
    const replayExist = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: jsonExistReq.data.challengeId,
        mobile: existingMobile,
        otp: jsonExistReq.data.devOtpPreview
      })
    });
    assert.equal(replayExist.status, 401);

    // 3. New user wrong OTP failure + lockout after 5 attempts
    const badVerify = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: jsonNewReq.data.challengeId,
        mobile: newMobileRaw,
        otp: "000000"
      })
    });
    assert.equal(badVerify.status, 401);

    // Verify new user with valid OTP -> NEW_REGISTRATION without creating DB User row yet
    const verifyNew = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: jsonNewReq.data.challengeId,
        mobile: newMobileRaw,
        otp: jsonNewReq.data.devOtpPreview
      })
    });
    assert.equal(verifyNew.status, 200);
    const jsonVerifyNew = await verifyNew.json();
    assert.equal(jsonVerifyNew.data.flow, "NEW_REGISTRATION");
    assert.equal(jsonVerifyNew.data.authenticated, false);
    assert.equal(jsonVerifyNew.data.aadhaarAvailable, false);
    assert.ok(jsonVerifyNew.data.registrationToken);

    const beforeCompleteCount = await prisma.user.count({ where: { mobile: newMobileCanonical } });
    assert.equal(beforeCompleteCount, 0, "Account must NOT exist before final confirmation");

    // 3b. SIGNIN purpose must reject unregistered numbers with 404 ACCOUNT_NOT_FOUND & REGISTRATION purpose must reject already registered numbers with 409
    const signInMissingOtpReq = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile: newMobileRaw })
    });
    const signInMissingCh = (await signInMissingOtpReq.json()).data;
    const signInMissingVerify = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: signInMissingCh.challengeId,
        mobile: newMobileRaw,
        otp: signInMissingCh.devOtpPreview,
        purpose: "SIGNIN"
      })
    });
    assert.equal(signInMissingVerify.status, 404);
    const jsonSignInMissing = await signInMissingVerify.json();
    assert.equal(jsonSignInMissing.errors?.code, "ACCOUNT_NOT_FOUND");

    const regExistingOtpReq = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile: existingMobile })
    });
    const regExistingCh = (await regExistingOtpReq.json()).data;
    const regExistingVerify = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: regExistingCh.challengeId,
        mobile: existingMobile,
        otp: regExistingCh.devOtpPreview,
        purpose: "REGISTRATION"
      })
    });
    assert.equal(regExistingVerify.status, 409);
    const jsonRegExisting = await regExistingVerify.json();
    assert.equal(jsonRegExisting.errors?.code, "ALREADY_REGISTERED");

    // 4a. Aadhaar KYC endpoint refuses without explicit consent and reports honest BLOCKED_EXTERNAL_ACCESS when unconfigured
    const noConsentAadhaar = await fetch(`${baseUrl}/api/auth/aadhaar/verify-kyc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationToken: jsonVerifyNew.data.registrationToken,
        consentAccepted: false,
        providerSessionToken: "opaque-token"
      })
    });
    assert.equal(noConsentAadhaar.status, 400);

    const blockedAadhaar = await fetch(`${baseUrl}/api/auth/aadhaar/verify-kyc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationToken: jsonVerifyNew.data.registrationToken,
        consentAccepted: true,
        providerSessionToken: "opaque-token"
      })
    });
    assert.equal(blockedAadhaar.status, 503);
    const jsonBlockedAadhaar = await blockedAadhaar.json();
    assert.equal(jsonBlockedAadhaar.errors?.code, "BLOCKED_EXTERNAL_ACCESS");

    // 4b. Unverified, mismatched, or non-consented registration completion rejected cleanly
    const unverifiedComplete = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mobile: newMobileCanonical,
        fullName: "Bypass Attempt",
        password: "Password#2026",
        address: "Bengaluru",
        consentAccepted: true
      })
    });
    assert.equal(unverifiedComplete.status, 401);

    const noConsentComplete = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationToken: jsonVerifyNew.data.registrationToken,
        mobile: newMobileRaw,
        fullName: "No Consent Attempt",
        password: "Password#2026",
        address: "Bengaluru",
        consentAccepted: false
      })
    });
    assert.equal(noConsentComplete.status, 400);

    // Mismatched mobile number rejected
    const wrongMobileComplete = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationToken: jsonVerifyNew.data.registrationToken,
        mobile: "+919999999999",
        fullName: "Mismatch Attempt",
        password: "Password#2026",
        address: "Bengaluru",
        consentAccepted: true
      })
    });
    assert.equal(wrongMobileComplete.status, 401);

    // 5. Valid confirmation completes Patient registration cleanly, records consent, & locks role to PATIENT
    const completeRes = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationToken: jsonVerifyNew.data.registrationToken,
        role: "ADMINISTRATOR", // must be ignored server-side (same for ADMIN / SYSTEM / DOCTOR)
        mobile: newMobileRaw,
        fullName: "New Patient OTP",
        email: `otp-new-${suffix}@caresphere.test`,
        password: "NewPatient#2026",
        address: "Jayanagar 4th Block, Bengaluru",
        pinCode: "560011",
        cityId: "bengaluru",
        consentAccepted: true
      })
    });
    assert.equal(completeRes.status, 201);
    const jsonComplete = await completeRes.json();
    assert.equal(jsonComplete.data.authenticated, true);
    assert.ok(jsonComplete.data.token);
    assert.equal(jsonComplete.data.user.role, "PATIENT");
    assert.ok(jsonComplete.data.user.privacyPolicyAcceptedAt);
    cleanupUserIds.push(jsonComplete.data.user.id);

    // Health Vault & prescriptions immediately accessible with newly created patient token,
    // and strictly blocked (403) for non-patient roles
    const vaultRes = await fetch(`${baseUrl}/api/medical-records/me`, {
      headers: { Authorization: `Bearer ${jsonComplete.data.token}` }
    });
    assert.equal(vaultRes.status, 200);

    const rxPatientRes = await fetch(`${baseUrl}/api/prescriptions/my`, {
      headers: { Authorization: `Bearer ${jsonComplete.data.token}` }
    });
    assert.equal(rxPatientRes.status, 200);

    const staffLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: "staff.victoria@caresphere.gov.in", password: "CareStaff#2026" })
    });
    if (staffLoginRes.status === 200) {
      const staffToken = (await staffLoginRes.json()).data?.token;
      const rxStaffRes = await fetch(`${baseUrl}/api/prescriptions/my`, {
        headers: { Authorization: `Bearer ${staffToken}` }
      });
      assert.equal(rxStaffRes.status, 403, "Non-patient role must receive 403 on /api/prescriptions/my");
    }

    // Replay of registrationToken or duplicate registration fails cleanly
    const replayReg = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationToken: jsonVerifyNew.data.registrationToken,
        mobile: newMobileRaw,
        fullName: "Duplicate Attempt",
        password: "Password#2026",
        address: "Bengaluru"
      })
    });
    assert.equal(replayReg.status, 401);

    // Password reset via Forgot Password OTP works for existing account, revokes prior sessions, and rejects unregistered mobile
    const missingResetReq = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile: "+919873999888" })
    });
    const missingResetCh = (await missingResetReq.json()).data;
    const missingResetRes = await fetch(`${baseUrl}/api/auth/password/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: missingResetCh.challengeId,
        mobile: "+919873999888",
        otp: missingResetCh.devOtpPreview,
        newPassword: "ResetPass#2026"
      })
    });
    assert.equal(missingResetRes.status, 404);

    const oldToken = jsonComplete.data.token;
    const resetOtpReq = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile: newMobileCanonical })
    });
    const resetOtpCh = (await resetOtpReq.json()).data;
    const validResetRes = await fetch(`${baseUrl}/api/auth/password/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: resetOtpCh.challengeId,
        mobile: newMobileCanonical,
        otp: resetOtpCh.devOtpPreview,
        newPassword: "ResetPass#2026"
      })
    });
    assert.equal(validResetRes.status, 200);
    const jsonReset = await validResetRes.json();
    assert.equal(jsonReset.data.passwordReset, true);
    assert.equal(jsonReset.data.sessionsRevoked, true);

    const oldSessionMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${oldToken}` }
    });
    assert.equal(oldSessionMe.status, 401, "Prior JWT must be revoked immediately after OTP password reset");

    const loginWithReset = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: newMobileCanonical, password: "ResetPass#2026" })
    });
    assert.equal(loginWithReset.status, 200);

    const directDupRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mobile: newMobileCanonical,
        fullName: "Duplicate Direct",
        password: "Password#2026",
        address: "Bengaluru"
      })
    });
    assert.equal(directDupRes.status, 409);

    // OTP challenge attempt lockout unit check (5 bad OTPs -> 429)
    const lockChallenge = await otpService.createOtpChallenge({ mobile: "+919872000001" });
    for (let i = 0; i < 4; i++) {
      const attempt = await otpService.verifyOtpChallenge({
        challengeId: lockChallenge.challengeId,
        mobile: "+919872000001",
        otp: "111111"
      });
      assert.equal(attempt.ok, false);
      assert.equal(attempt.statusCode, 401);
    }
    const fifthAttempt = await otpService.verifyOtpChallenge({
      challengeId: lockChallenge.challengeId,
      mobile: "+919872000001",
      otp: "111111"
    });
    assert.equal(fifthAttempt.statusCode, 429);

    // Expired OTP unit check
    const expiredChallenge = await otpService.createOtpChallenge({ mobile: "+919872000002", now: 1000 });
    const expiredVerify = await otpService.verifyOtpChallenge({
      challengeId: expiredChallenge.challengeId,
      mobile: "+919872000002",
      otp: expiredChallenge.otp,
      now: 1000 + otpService.OTP_TTL_MS + 10
    });
    assert.equal(expiredVerify.ok, false);
    assert.equal(expiredVerify.statusCode, 401);
  } finally {
    if (cleanupUserIds.length) {
      await prisma.auditLog.deleteMany({ where: { userId: { in: cleanupUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: cleanupUserIds } } });
    }
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDatabase();
  }
});

test("SHARED REDIS OTP & JTI STORAGE: multi-instance synchronization, TTL expiry, atomic single-use, and fail-closed production policy", async () => {
  const store = new Map();
  const ttls = new Map();
  const mockRedisServer = net.createServer((socket) => {
    let buffer = "";
    let inMulti = false;
    let queue = [];
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      while (buffer.includes("\r\n")) {
        const lines = buffer.split("\r\n");
        if (!lines[0].startsWith("*")) break;
        const argc = Number(lines[0].slice(1));
        const neededLines = 1 + argc * 2;
        if (lines.length <= neededLines) break;
        const cmd = [];
        for (let i = 0; i < argc; i++) {
          cmd.push(lines[2 + i * 2]);
        }
        buffer = lines.slice(neededLines).join("\r\n");

        const execSingle = (c) => {
          const op = c[0].toUpperCase();
          if (op === "PING") return "+PONG\r\n";
          if (op === "SET") {
            const key = c[1];
            const val = c[2];
            store.set(key, val);
            if (c[3] && c[3].toUpperCase() === "EX") {
              ttls.set(key, Number(c[4]));
            }
            return "+OK\r\n";
          }
          if (op === "GET") {
            if (!store.has(c[1])) return "$-1\r\n";
            const v = String(store.get(c[1]));
            return `$${Buffer.byteLength(v, "utf8")}\r\n${v}\r\n`;
          }
          if (op === "DEL") {
            const existed = store.delete(c[1]);
            ttls.delete(c[1]);
            return existed ? ":1\r\n" : ":0\r\n";
          }
          return "+OK\r\n";
        };

        const op = cmd[0].toUpperCase();
        if (op === "MULTI") {
          inMulti = true;
          queue = [];
          socket.write("+OK\r\n");
        } else if (op === "EXEC") {
          const results = queue.map(execSingle);
          inMulti = false;
          queue = [];
          socket.write(`*${results.length}\r\n${results.join("")}`);
        } else if (inMulti) {
          queue.push(cmd);
          socket.write("+QUEUED\r\n");
        } else {
          socket.write(execSingle(cmd));
        }
      }
    });
  });

  await new Promise((resolve) => mockRedisServer.listen(0, "127.0.0.1", resolve));
  const redisPort = mockRedisServer.address().port;

  try {
    const client = new RedisRespClient({
      configured: true,
      host: "127.0.0.1",
      port: redisPort,
      tls: false,
      connectTimeoutMs: 1000,
      commandTimeoutMs: 1000
    });
    const config = { configured: true, keyPrefix: "caresphere:test:otp:" };
    const instanceA = otpService.createOtpService({ client, config, env: { NODE_ENV: "test", REDIS_FAIL_POLICY: "fail_closed" } });
    const instanceB = otpService.createOtpService({ client, config, env: { NODE_ENV: "test", REDIS_FAIL_POLICY: "fail_closed" } });

    // 1. Instance A creates OTP challenge -> persisted in shared Redis with TTL -> Instance B verifies atomically
    const ch = await instanceA.createOtpChallenge({ mobile: "+919845111222" });
    assert.equal(ch.ok, true);
    const challengeRedisKey = `caresphere:test:otp:challenge:${ch.challengeId}`;
    assert.equal(store.has(challengeRedisKey), true);
    assert.equal(ttls.get(challengeRedisKey), 300);

    const verifiedOnB = await instanceB.verifyOtpChallenge({
      challengeId: ch.challengeId,
      mobile: "+919845111222",
      otp: ch.otp
    });
    assert.equal(verifiedOnB.ok, true);
    assert.equal(store.has(challengeRedisKey), false, "Consumed OTP challenge must be deleted immediately");

    // Replaying on Instance A must fail cleanly
    const replayOnA = await instanceA.verifyOtpChallenge({
      challengeId: ch.challengeId,
      mobile: "+919845111222",
      otp: ch.otp
    });
    assert.equal(replayOnA.ok, false);
    assert.equal(replayOnA.statusCode, 401);

    // 2. Instance B issues registration token -> Instance A validates and atomically consumes JTI; second consume fails
    const regTok = await instanceB.issueRegistrationToken({ mobile: "+919845111222" });
    const validOnA = await instanceA.validateRegistrationToken({ registrationToken: regTok, mobile: "+919845111222" });
    assert.equal(validOnA.ok, true);
    assert.equal(ttls.get(`caresphere:test:otp:jti:${validOnA.jti}`), 900);

    const consumedFirst = await instanceA.consumeRegistrationJti(validOnA.jti);
    const consumedSecond = await instanceB.consumeRegistrationJti(validOnA.jti);
    assert.equal(consumedFirst, true);
    assert.equal(consumedSecond, false, "Concurrent or repeated JTI consumption across instances must fail");

    const postConsumeCheck = await instanceB.validateRegistrationToken({ registrationToken: regTok, mobile: "+919845111222" });
    assert.equal(postConsumeCheck.ok, false);
    assert.equal(postConsumeCheck.code, "REGISTRATION_TOKEN_CONSUMED");

    // 3. Cross-instance attempt lockout + TTL expiration
    const chLock = await instanceA.createOtpChallenge({ mobile: "+919845111333" });
    for (let i = 0; i < 4; i++) {
      const bad = await (i % 2 === 0 ? instanceA : instanceB).verifyOtpChallenge({
        challengeId: chLock.challengeId,
        mobile: "+919845111333",
        otp: "000000"
      });
      assert.equal(bad.statusCode, 401);
    }
    const fifthLock = await instanceB.verifyOtpChallenge({
      challengeId: chLock.challengeId,
      mobile: "+919845111333",
      otp: "000000"
    });
    assert.equal(fifthLock.statusCode, 429);

    const chExp = await instanceA.createOtpChallenge({ mobile: "+919845111444", now: 5000 });
    store.delete(`caresphere:test:otp:challenge:${chExp.challengeId}`); // simulate Redis TTL eviction
    const afterTtlVerify = await instanceB.verifyOtpChallenge({
      challengeId: chExp.challengeId,
      mobile: "+919845111444",
      otp: chExp.otp
    });
    assert.equal(afterTtlVerify.ok, false);

    // 4. Production fail-closed enforcement: missing REDIS_URL or unreachable Redis must throw 503 (never fall back to memory)
    const prodNoRedis = otpService.createOtpService({ env: { NODE_ENV: "production" } });
    await assert.rejects(
      () => prodNoRedis.createOtpChallenge({ mobile: "+919845111555" }),
      (err) => err instanceof otpService.OtpStorageUnavailableError && err.statusCode === 503
    );

    const deadClient = new RedisRespClient({
      configured: true,
      host: "127.0.0.1",
      port: 1,
      tls: false,
      connectTimeoutMs: 250,
      commandTimeoutMs: 250
    });
    const prodDeadRedis = otpService.createOtpService({
      client: deadClient,
      config: { configured: true, tls: true },
      env: { NODE_ENV: "production" }
    });
    await assert.rejects(
      () => prodDeadRedis.createOtpChallenge({ mobile: "+919845111555" }),
      (err) => err instanceof otpService.OtpStorageUnavailableError && err.statusCode === 503
    );
  } finally {
    await new Promise((resolve) => mockRedisServer.close(resolve));
  }
});
