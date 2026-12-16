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
const { installEmailOtpHarness } = require("./helpers/emailOtpTestHarness");

const emailOtpHarness = installEmailOtpHarness(app);

test.beforeEach(async () => {
  otpService.resetForTest();
  emailOtpHarness.reset();
  await Promise.all([
    authRoutes.rateLimiters?.loginRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.otpRequestRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.otpVerifyRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.otpResendRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.registerRateLimiter?.reset?.()
  ].filter(Boolean));
});

test.after(async () => {
  await Promise.all([
    authRoutes.rateLimiters?.loginRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.otpRequestRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.otpVerifyRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.otpResendRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.registerRateLimiter?.reset?.()
  ].filter(Boolean));
  emailOtpHarness.restore();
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

    const staffLoginRes = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
      identifier: "staff.victoria@caresphere.gov.in",
      password: "CareStaff#2026"
    });
    if (staffLoginRes.status === 200) {
      const staffToken = staffLoginRes.json.data?.token;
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

    const loginWithReset = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
      identifier: newMobileCanonical,
      password: "ResetPass#2026"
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

test("STEP 1 EMAIL ADDRESS REGISTRATION & EMAIL OTP INTEGRATION: validates/normalizes Gmail & other providers, rejects invalid/missing/duplicate emails, and authenticates via Email OTP", async () => {
  await connectDatabase();
  const activeDbRows = await prisma.$queryRawUnsafe("SELECT current_database() AS db");
  assert.equal(activeDbRows[0]?.db, isolatedTestTarget.database);
  assert.notEqual(activeDbRows[0]?.db, "caresphere_dev_db");

  const cleanupUserIds = [];
  const tag = Date.now().toString(36);
  const mobileA = `+9191${String(Date.now()).slice(-8)}`;
  const mobileB = `+9192${String(Date.now() + 7).slice(-8)}`;
  const rawGmail = `  CareSphere.User+${tag}@Gmail.COM `;
  const normalizedGmail = `caresphere.user+${tag}@gmail.com`;
  const otherProviderEmail = `Citizen.${tag}@healthcare.org.in`;
  const normalizedOther = `citizen.${tag}@healthcare.org.in`;

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Missing mobile rejected on Mobile OTP request
    const missingMobReq = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    assert.equal(missingMobReq.status, 400);

    // 2. Request & verify Mobile OTP (SMS verification workflow completely intact)
    const otpReqA = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile: mobileA })
    });
    assert.equal(otpReqA.status, 200);
    const chA = (await otpReqA.json()).data;
    const verifyA = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: chA.challengeId,
        mobile: mobileA,
        otp: chA.devOtpPreview,
        purpose: "REGISTRATION"
      })
    });
    assert.equal(verifyA.status, 200);
    const regTokenA = (await verifyA.json()).data.registrationToken;
    assert.ok(regTokenA);

    // 3. Reject missing email on OTP registration completion (400 EMAIL_REQUIRED)
    const missingEmailRes = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationToken: regTokenA,
        mobile: mobileA,
        fullName: "Missing Email Patient",
        password: "StrongPassword#2026",
        address: "MG Road, Bengaluru",
        consentAccepted: true
      })
    });
    assert.equal(missingEmailRes.status, 400);
    assert.equal((await missingEmailRes.json()).errors.code, "EMAIL_REQUIRED");

    // 4. Reject invalid email format (400 INVALID_EMAIL)
    const badEmailRes = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationToken: regTokenA,
        mobile: mobileA,
        email: "not-a-valid-email@",
        fullName: "Bad Email Patient",
        password: "StrongPassword#2026",
        address: "MG Road, Bengaluru",
        consentAccepted: true
      })
    });
    assert.equal(badEmailRes.status, 400);
    assert.equal((await badEmailRes.json()).errors.code, "INVALID_EMAIL");

    // 5. Complete 12-step registration with Gmail (normalized lowercase, PATIENT role forced)
    const gmailCompleteRes = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationToken: regTokenA,
        role: "DOCTOR", // must stay strictly PATIENT
        mobile: mobileA,
        email: rawGmail,
        fullName: "Gmail Registered Citizen",
        password: "GmailUser#2026",
        address: "Koramangala, Bengaluru",
        pinCode: "560034",
        cityId: "bengaluru",
        consentAccepted: true
      })
    });
    assert.equal(gmailCompleteRes.status, 201);
    const gmailJson = await gmailCompleteRes.json();
    assert.equal(gmailJson.data.user.email, normalizedGmail);
    assert.equal(gmailJson.data.user.role, "PATIENT");
    cleanupUserIds.push(gmailJson.data.user.id);

    // 6. Newly registered Gmail user can authenticate through 2-step Email OTP login
    const otpLoginRes = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
      identifier: normalizedGmail.toUpperCase(),
      password: "GmailUser#2026"
    });
    assert.equal(otpLoginRes.status, 200);
    assert.equal(otpLoginRes.json.data.requiresOtp, undefined);
    assert.equal(otpLoginRes.loginJson.data.requiresOtp, true);
    assert.ok(otpLoginRes.json.data.token);
    assert.equal(otpLoginRes.json.data.user.email, normalizedGmail);
    assert.equal(otpLoginRes.json.data.user.role, "PATIENT");

    // 7. Reject duplicate email registration (case-insensitive 409 DUPLICATE_EMAIL), then succeed with non-Gmail email
    const otpReqB = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile: mobileB })
    });
    const chB = (await otpReqB.json()).data;
    const verifyB = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: chB.challengeId,
        mobile: mobileB,
        otp: chB.devOtpPreview,
        purpose: "REGISTRATION"
      })
    });
    const regTokenB = (await verifyB.json()).data.registrationToken;

    const dupEmailRes = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationToken: regTokenB,
        mobile: mobileB,
        email: normalizedGmail.toUpperCase(),
        fullName: "Duplicate Email Citizen",
        password: "OtherUser#2026",
        address: "Indiranagar, Bengaluru",
        consentAccepted: true
      })
    });
    assert.equal(dupEmailRes.status, 409);
    assert.equal((await dupEmailRes.json()).errors.code, "DUPLICATE_EMAIL");

    // Non-Gmail email succeeds using same single-use registrationTokenB (not consumed on 409!)
    const otherRes = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationToken: regTokenB,
        mobile: mobileB,
        email: otherProviderEmail,
        fullName: "Non-Gmail Provider Citizen",
        password: "OtherUser#2026",
        address: "Indiranagar, Bengaluru",
        consentAccepted: true
      })
    });
    assert.equal(otherRes.status, 201);
    const otherJson = await otherRes.json();
    assert.equal(otherJson.data.user.email, normalizedOther);
    cleanupUserIds.push(otherJson.data.user.id);

    // 8. Verify PostgreSQL stores a bcrypt passwordHash (never plaintext) for registered user
    const dbUser = await prisma.user.findUnique({
      where: { id: gmailJson.data.user.id },
      select: { passwordHash: true }
    });
    assert.ok(dbUser && dbUser.passwordHash.startsWith("$2"));
    assert.notEqual(dbUser.passwordHash, "GmailUser#2026");

    // 9. Reject weak password and client-supplied passwordHash on OTP registration
    const weakMobile = `+9193${String(Date.now() + 19).slice(-8)}`;
    const weakReq = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile: weakMobile })
    });
    const weakCh = (await weakReq.json()).data;
    const weakVerify = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: weakCh.challengeId,
        mobile: weakMobile,
        otp: weakCh.devOtpPreview,
        purpose: "REGISTRATION"
      })
    });
    const weakRegTok = (await weakVerify.json()).data.registrationToken;

    const clientHashRes = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        registrationToken: weakRegTok,
        mobile: weakMobile,
        email: `clienthash.${tag}@gmail.com`,
        fullName: "Client Hash Reject",
        password: "ValidPass#2026",
        passwordHash: "$2b$10$fakehashsuppliedbyclient",
        address: "MG Road, Bengaluru",
        consentAccepted: true
      })
    });
    assert.equal(clientHashRes.status, 400);
    assert.equal((await clientHashRes.json()).errors.code, "INVALID_PASSWORD_INPUT");

    for (const weakPwd of ["short1", "onlyletters", "12345678"]) {
      const weakPwdRes = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          registrationToken: weakRegTok,
          mobile: weakMobile,
          email: `weak.${tag}@gmail.com`,
          fullName: "Weak Pwd Reject",
          password: weakPwd,
          address: "MG Road, Bengaluru",
          consentAccepted: true
        })
      });
      assert.equal(weakPwdRes.status, 400);
      assert.equal((await weakPwdRes.json()).errors.code, "WEAK_PASSWORD");
    }
  } finally {
    if (cleanupUserIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { userId: { in: cleanupUserIds } } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: cleanupUserIds } } }).catch(() => {});
    }
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDatabase();
  }
});
