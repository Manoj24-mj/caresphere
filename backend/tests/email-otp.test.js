"use strict";

const { initializeTestDatabaseEnvironment } = require("./helpers/testDbConfig");

const isolatedTestTarget = initializeTestDatabaseEnvironment();
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = "caresphere-email-otp-test-secret-0123456789abcdef";
}
if (!process.env.DOCUMENT_ENCRYPTION_KEY) {
  process.env.DOCUMENT_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
}

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const app = require("../src/app");
const authRoutes = require("../src/routes/authRoutes");
const { USER_ROLES } = require("../src/config/roles");
const { getJwtSecret } = require("../src/config/jwt");
const { prisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const { closeSharedRedisClient } = require("../src/config/redisClient");
const {
  generateSixDigitOtp,
  computeEmailOtpHash,
  maskEmailAddress,
  createEmailOtpService,
  EmailOtpStorageError
} = require("../src/services/emailOtpService");
const { createEmailService, EmailDeliveryError } = require("../src/services/emailService");
const { installEmailOtpHarness } = require("./helpers/emailOtpTestHarness");

const createdUserIds = [];
let server = null;
let baseUrl = "";
let harness = null;

async function resetAllAuthRateLimiters() {
  await Promise.all([
    authRoutes.rateLimiters?.loginRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.registerRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.otpRequestRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.otpVerifyRateLimiter?.reset?.(),
    authRoutes.rateLimiters?.otpResendRateLimiter?.reset?.()
  ].filter(Boolean));
}

test.before(async () => {
  await connectDatabase();
  const dbCheck = await prisma.$queryRawUnsafe("SELECT current_database() AS db");
  assert.equal(dbCheck[0]?.db, isolatedTestTarget.database);
  assert.notEqual(dbCheck[0]?.db, "caresphere_dev_db");

  harness = installEmailOtpHarness(app);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.beforeEach(async () => {
  harness?.reset();
  await resetAllAuthRateLimiters();
});

test.after(async () => {
  await resetAllAuthRateLimiters();
  harness?.restore();
  if (createdUserIds.length > 0) {
    await prisma.auditLog.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
  }
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await closeSharedRedisClient();
  await disconnectDatabase();
});

test("UNIT CRYPTO & HASHING: generateSixDigitOtp and computeEmailOtpHash are random, HMAC-keyed, and mask emails cleanly", () => {
  const samples = new Set();
  for (let i = 0; i < 40; i += 1) {
    const code = generateSixDigitOtp();
    assert.match(code, /^\d{6}$/);
    samples.add(code);
  }
  assert.ok(samples.size >= 30, "crypto.randomInt must generate non-deterministic 6-digit OTPs");

  const challengeId = crypto.randomUUID();
  const digestA = computeEmailOtpHash({
    challengeId,
    userId: "user-1",
    email: "Doc@CareSphere.gov.in",
    otp: "123456"
  });
  const digestB = computeEmailOtpHash({
    challengeId,
    userId: "user-1",
    email: "doc@caresphere.gov.in",
    otp: "123456"
  });
  const digestWrong = computeEmailOtpHash({
    challengeId,
    userId: "user-1",
    email: "doc@caresphere.gov.in",
    otp: "654321"
  });

  assert.equal(digestA, digestB);
  assert.notEqual(digestA, digestWrong);
  assert.ok(!digestA.includes("123456"), "HMAC digest must never leak raw OTP");
  assert.equal(maskEmailAddress("priya.sharma@caresphere.gov.in"), "p***a@caresphere.gov.in");
  assert.equal(maskEmailAddress("ab@example.com"), "a***@example.com");
});

test("FAIL CLOSED INFRASTRUCTURE: unconfigured Redis or unreachable Redis throws 503 EmailOtpStorageError and unconfigured SMTP throws 503 EmailDeliveryError", async () => {
  const unconfiguredOtp = createEmailOtpService({
    env: { ...process.env, REDIS_URL: "" }
  });
  await assert.rejects(
    () => unconfiguredOtp.issueChallenge({ userId: "u-1", email: "pat@example.test" }),
    (err) => err instanceof EmailOtpStorageError && err.statusCode === 503 && err.code === "REDIS_UNAVAILABLE"
  );

  const deadPortOtp = createEmailOtpService({
    env: { ...process.env, REDIS_URL: "redis://127.0.0.1:6399/0", REDIS_CONNECT_TIMEOUT_MS: "250" }
  });
  await assert.rejects(
    () => deadPortOtp.issueChallenge({ userId: "u-1", email: "pat@example.test" }),
    (err) => err instanceof EmailOtpStorageError && err.statusCode === 503 && !String(err.message).includes("6399")
  );
  await closeSharedRedisClient();

  const unconfiguredEmail = createEmailService({
    env: { ...process.env, SMTP_HOST: "", EMAIL_DEV_TRANSPORT: "" }
  });
  await assert.rejects(
    () => unconfiguredEmail.sendLoginOtpEmail({ to: "pat@example.test", otp: "123456" }),
    (err) => err instanceof EmailDeliveryError && err.statusCode === 503 && err.code === "EMAIL_DELIVERY_FAILED"
  );
});

test("EMAIL OTP END-TO-END SECURITY: wrong password never sends OTP; success requires Redis OTP; replay & concurrency & expiry & attempt limits enforced", async () => {
  const suffix = Date.now().toString(36);
  const passwordPlain = "EmailOtp#2026";
  const email = `email-otp-${suffix}@caresphere.test`;
  const user = await prisma.user.create({
    data: {
      email,
      mobile: `+9195${String(Date.now()).slice(-8)}`,
      passwordHash: await bcrypt.hash(passwordPlain, 10),
      role: "PATIENT",
      cityId: "bengaluru",
      isVerified: true,
      profile: {
        create: { fullName: "Email OTP Test Citizen", address: "MG Road, Bengaluru", pinCode: "560001" }
      }
    }
  });
  createdUserIds.push(user.id);

  // 1. Wrong password must fail at step 1 without generating OTP or sending email
  const wrongPwRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: email, password: "WrongPassword#1" })
  });
  assert.equal(wrongPwRes.status, 401);
  assert.equal(harness.mail.sentEmails.length, 0, "Wrong password must NEVER trigger an OTP email");

  // 2. Valid credentials -> returns challengeId WITHOUT JWT/token; stores hashed OTP only
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: email, password: passwordPlain })
  });
  assert.equal(loginRes.status, 200);
  const loginJson = await loginRes.json();
  assert.equal(loginJson.data.requiresOtp, true);
  assert.ok(loginJson.data.challengeId);
  assert.equal(loginJson.data.token, undefined, "JWT MUST NOT be issued before Email OTP verification");
  assert.equal(harness.mail.sentEmails.length, 1);

  const sentMail = harness.mail.getLastEmailFor(email);
  assert.equal(sentMail.to, email);
  assert.ok(sentMail.subject.includes("CareSphere"));
  assert.match(sentMail.otp, /^\d{6}$/);

  const rawStored = harness.store.inspectRaw(`caresphere:auth:otp:${loginJson.data.challengeId}`);
  assert.ok(rawStored, "Redis entry must exist for active challenge");
  assert.ok(!rawStored.includes(sentMail.otp), "Plaintext OTP must NEVER be stored in Redis");

  // 3. Concurrent verify race condition: only 1 request succeeds, parallel duplicate is rejected
  const [raceA, raceB] = await Promise.all([
    fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeId: loginJson.data.challengeId, otp: sentMail.otp })
    }),
    fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeId: loginJson.data.challengeId, otp: sentMail.otp })
    })
  ]);
  const raceStatuses = [raceA.status, raceB.status].sort((a, b) => a - b);
  assert.deepEqual(raceStatuses, [200, 401], "Exactly one verify request can consume a single-use OTP");
  const winnerJson = raceA.status === 200 ? await raceA.json() : await raceB.json();
  assert.ok(winnerJson.data.token);
  assert.equal(winnerJson.data.user.role, "PATIENT");

  // 4. Subsequent replay of consumed OTP fails closed
  const replayRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challengeId: loginJson.data.challengeId, otp: sentMail.otp })
  });
  assert.equal(replayRes.status, 401);

  // 5. Max 5 wrong attempts invalidates challenge permanently
  const step1B = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: email, password: passwordPlain })
  });
  const chB = (await step1B.json()).data.challengeId;
  const realOtpB = harness.mail.getLastOtpFor(email);
  const wrongCode = realOtpB === "000000" ? "111111" : "000000";

  for (let i = 1; i <= 4; i += 1) {
    const badAttempt = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeId: chB, otp: wrongCode })
    });
    assert.equal(badAttempt.status, 401);
    const badJson = await badAttempt.json();
    assert.equal(badJson.errors.code, "EMAIL_OTP_INVALID");
    assert.equal(badJson.errors.attemptsRemaining, 5 - i);
  }

  const fifthAttempt = await fetch(`${baseUrl}/api/auth/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challengeId: chB, otp: wrongCode })
  });
  assert.equal(fifthAttempt.status, 429);
  assert.equal((await fifthAttempt.json()).errors.code, "EMAIL_OTP_ATTEMPTS_EXCEEDED");

  // Even the original valid OTP is rejected now that attempts exceeded deleted the challenge
  const afterLockout = await fetch(`${baseUrl}/api/auth/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challengeId: chB, otp: realOtpB })
  });
  assert.equal(afterLockout.status, 401);

  // 6. Expiry after 5 minutes (300s) fails closed
  const step1C = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: email, password: passwordPlain })
  });
  const chC = (await step1C.json()).data.challengeId;
  const realOtpC = harness.mail.getLastOtpFor(email);
  harness.store.advanceTimeMs(5 * 60 * 1000 + 2000);
  const expiredRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challengeId: chC, otp: realOtpC })
  });
  assert.equal(expiredRes.status, 401);
  assert.equal((await expiredRes.json()).errors.code, "EMAIL_OTP_EXPIRED");

  // 7. Missing challenge and non-existent / wrong-account challenge are rejected cleanly
  const missingChRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ otp: "123456" })
  });
  assert.equal(missingChRes.status, 400);
  assert.equal((await missingChRes.json()).errors.code, "EMAIL_OTP_FIELDS_REQUIRED");

  const unknownChRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challengeId: crypto.randomUUID(), otp: "123456" })
  });
  assert.equal(unknownChRes.status, 401);
  assert.equal((await unknownChRes.json()).errors.code, "EMAIL_OTP_EXPIRED");

  // Account B login issues a separate challenge; verifying Account A's OTP against Account B's challengeId fails
  const secondUser = await prisma.user.create({
    data: {
      email: `email-otp-other-${suffix}@caresphere.test`,
      mobile: `+9192${String(Date.now()).slice(-8)}`,
      passwordHash: await bcrypt.hash(passwordPlain, 10),
      role: "PATIENT",
      cityId: "bengaluru",
      isVerified: true,
      profile: { create: { fullName: "Other Account Citizen", address: "Indiranagar, Bengaluru", pinCode: "560038" } }
    }
  });
  createdUserIds.push(secondUser.id);

  const accALogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: email, password: passwordPlain })
  });
  const accACh = (await accALogin.json()).data.challengeId;
  const accAOtp = harness.mail.getLastOtpFor(email);

  const accBLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: secondUser.email, password: passwordPlain })
  });
  const accBCh = (await accBLogin.json()).data.challengeId;

  const wrongAccChallengeRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challengeId: accBCh, otp: accAOtp })
  });
  assert.equal(wrongAccChallengeRes.status, 401);
  assert.notEqual(accACh, accBCh);
});

test("RESEND CONTROLS, FAIL-CLOSED OUTAGES, AND CROSS-LOGIN INVALIDATION", async () => {
  const suffix = `${Date.now().toString(36)}r`;
  const passwordPlain = "ResendGuard#2026";
  const email = `resend-${suffix}@caresphere.test`;
  const user = await prisma.user.create({
    data: {
      email,
      mobile: `+9194${String(Date.now()).slice(-8)}`,
      passwordHash: await bcrypt.hash(passwordPlain, 10),
      role: "DOCTOR",
      cityId: "bengaluru",
      isVerified: true,
      profile: { create: { fullName: "Dr. Resend Test", address: "Victoria Road, Bengaluru", pinCode: "560001" } }
    }
  });
  createdUserIds.push(user.id);

  // Start challenge 1
  const login1 = await (await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: email, password: passwordPlain })
  })).json();
  const ch1 = login1.data.challengeId;
  const otp1 = harness.mail.getLastOtpFor(email);

  // Immediate resend within 60s blocked
  const earlyResend = await fetch(`${baseUrl}/api/auth/resend-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challengeId: ch1 })
  });
  assert.equal(earlyResend.status, 429);
  assert.equal((await earlyResend.json()).errors.code, "EMAIL_OTP_COOLDOWN");

  // Advance 61s -> resend #1 rotates challenge & invalidates ch1/otp1
  harness.store.advanceTimeMs(61 * 1000);
  const resend1 = await fetch(`${baseUrl}/api/auth/resend-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challengeId: ch1 })
  });
  assert.equal(resend1.status, 200);
  let activeCh = (await resend1.json()).data.challengeId;
  assert.notEqual(activeCh, ch1);

  const staleOldVerify = await fetch(`${baseUrl}/api/auth/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challengeId: ch1, otp: otp1 })
  });
  assert.equal(staleOldVerify.status, 401, "Previous OTP challenge must be invalidated on resend");

  // Resends #2 and #3 succeed; #4 within 15m window returns 429 EMAIL_OTP_RESEND_LIMIT
  for (let n = 2; n <= 3; n += 1) {
    harness.store.advanceTimeMs(61 * 1000);
    const r = await fetch(`${baseUrl}/api/auth/resend-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeId: activeCh })
    });
    assert.equal(r.status, 200);
    activeCh = (await r.json()).data.challengeId;
  }

  harness.store.advanceTimeMs(61 * 1000);
  const fourthResend = await fetch(`${baseUrl}/api/auth/resend-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challengeId: activeCh })
  });
  assert.equal(fourthResend.status, 429);
  assert.equal((await fourthResend.json()).errors.code, "EMAIL_OTP_RESEND_LIMIT");

  // Nodemailer delivery failure returns 503 and rolls back Redis challenge (no dangling usable code)
  harness.mail.setFailDelivery(true);
  const smtpDownLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: email, password: passwordPlain })
  });
  assert.equal(smtpDownLogin.status, 503);
  assert.equal((await smtpDownLogin.json()).errors.code, "EMAIL_DELIVERY_FAILED");
  harness.mail.setFailDelivery(false);

  // Redis disconnect failure returns 503 fail closed (no JWT issued)
  harness.store.setUnavailable(true);
  const redisDownLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: email, password: passwordPlain })
  });
  assert.equal(redisDownLogin.status, 503);
  assert.equal((await redisDownLogin.json()).errors.code, "REDIS_UNAVAILABLE");
  harness.store.setUnavailable(false);
});

test("ALL 9 ROLES + LOGOUT TOKENVERSION: Email OTP preserves authoritative backend role for every role and revokes token on logout", async () => {
  const passwordPlain = "NineRoles#2026";
  const pwHash = await bcrypt.hash(passwordPlain, 10);
  const tag = Date.now().toString(36);
  let mobileOffset = Number(String(Date.now()).slice(-6));

  for (const role of USER_ROLES) {
    mobileOffset += 1;
    const email = `role-otp-${role.toLowerCase()}-${tag}@caresphere.test`;
    const u = await prisma.user.create({
      data: {
        email,
        mobile: `+9193${String(mobileOffset).padStart(8, "0")}`,
        passwordHash: pwHash,
        role,
        cityId: "bengaluru",
        isVerified: true,
        profile: { create: { fullName: `OTP ${role}`, address: "Bengaluru Test Node", pinCode: "560001" } }
      }
    });
    createdUserIds.push(u.id);

    await resetAllAuthRateLimiters();
    const res = await harness.loginWithEmailOtp(baseUrl, { identifier: email, password: passwordPlain });
    assert.equal(res.status, 200, `Email OTP login failed for role ${role}`);
    assert.equal(res.json.data.user.role, role);
    const tok = res.json.data.token;
    assert.ok(tok);

    const decoded = jwt.verify(tok, getJwtSecret());
    assert.equal(decoded.role, role);

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${tok}` }
    });
    assert.equal(meRes.status, 200);
    assert.equal((await meRes.json()).data.role, role);

    // Logout must increment tokenVersion and reject the just-issued token immediately
    const outRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tok}` }
    });
    assert.equal(outRes.status, 200);

    const meAfterLogout = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${tok}` }
    });
    assert.equal(meAfterLogout.status, 401);
  }
});

test("MOBILE IDENTIFIER LOGIN & NO ACCOUNT ENUMERATION: mobile login sends OTP only to registered email and rejects arbitrary email overrides", async () => {
  const tag = Date.now().toString(36);
  const passwordPlain = "MobIdEmailOtp#2026";
  const registeredEmail = `mob-login-${tag}@caresphere.test`;
  const mobile = `+9198${String(Date.now()).slice(-8)}`;

  const user = await prisma.user.create({
    data: {
      email: registeredEmail,
      mobile,
      passwordHash: await bcrypt.hash(passwordPlain, 10),
      role: "NURSE",
      cityId: "bengaluru",
      isVerified: true,
      profile: { create: { fullName: "Nurse Mobile Identifier", address: "Koramangala, Bengaluru", pinCode: "560034" } }
    }
  });
  createdUserIds.push(user.id);

  // Unknown account matches wrong-password 401 status and message without leaking existence
  const unknownRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: `missing-${tag}@caresphere.test`, password: passwordPlain })
  });
  const wrongPwRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier: mobile, password: "WrongPassword!1" })
  });
  assert.equal(unknownRes.status, 401);
  assert.equal(wrongPwRes.status, 401);
  assert.equal((await unknownRes.json()).message, (await wrongPwRes.json()).message);
  assert.equal(harness.mail.sentEmails.length, 0);

  // Login using mobile number + password + spoofed email override -> must send OTP strictly to registeredEmail and never return JWT
  const step1Res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      identifier: mobile,
      email: "attacker-override@evil.test",
      password: passwordPlain
    })
  });
  assert.equal(step1Res.status, 200);
  const step1Json = await step1Res.json();
  assert.equal(step1Json.data.requiresOtp, true);
  assert.equal(step1Json.data.emailOtpRequired, true);
  assert.equal(step1Json.data.token, undefined);
  assert.equal(step1Json.data.maskedEmail, maskEmailAddress(registeredEmail));

  assert.equal(harness.mail.sentEmails.length, 1);
  const mail = harness.mail.sentEmails[0];
  assert.equal(mail.to, registeredEmail);

  const verifyRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challengeId: step1Json.data.challengeId, otp: mail.otp })
  });
  assert.equal(verifyRes.status, 200);
  const verifyJson = await verifyRes.json();
  assert.ok(verifyJson.data.token);
  assert.equal(verifyJson.data.user.role, "NURSE");
});
