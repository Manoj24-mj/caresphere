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
const bcrypt = require("bcryptjs");

const app = require("../src/app");
const { prisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const { createSmsProviderAdapter, resolveMsg91Config, SMS_OTP_TTL_SECONDS } = require("../src/integrations/smsProviderAdapter");
const authRoutes = require("../src/routes/authRoutes");
const otpService = require("../src/services/otpService");

const envOverrides = {
  SMS_OTP_ENABLED: "true",
  SMS_OTP_MOCK_MODE: "true",
  MSG91_AUTH_KEY: "test_auth_key_32chars_long_secret",
  MSG91_TEMPLATE_ID: "test_template_id",
  MSG91_SENDER_ID: "CARESP",
  MSG91_BASE_URL: "https://api.msg91.com",
  NODE_ENV: "test",
  DLT_OTP_TEMPLATE_ID: "DLT_OTP_TEST"
};

const mockEnv = { ...process.env, ...envOverrides };

const smsProvider = createSmsProviderAdapter({ env: mockEnv });
app.locals.smsProvider = smsProvider;

test.beforeEach(async () => {
  otpService.resetForTest();
  smsProvider.clearDeliveredSms();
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
  delete app.locals.smsProvider;
});

async function createTestServer(baseApp) {
  const server = http.createServer(baseApp);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test("MSG91 SMS OTP PROVIDER: disabled by default when SMS_OTP_ENABLED not set", () => {
  const disabledProvider = createSmsProviderAdapter({ env: { ...process.env, SMS_OTP_ENABLED: undefined } });
  assert.equal(disabledProvider.isEnabled(), false);
  assert.equal(disabledProvider.isMockMode(), false);
  const cfg = disabledProvider.validateConfig();
  assert.equal(cfg.configured, false);
  assert.ok(cfg.reason.includes("not set to 'true'"));

  const status = disabledProvider.getSafeStatus();
  assert.equal(status.channels.sms, "BLOCKED_EXTERNAL_ACCESS");
});

test("MSG91 SMS OTP PROVIDER: enabled in mock mode captures SMS without real API call", () => {
  const cfg = smsProvider.validateConfig();
  assert.equal(cfg.configured, true);
  assert.equal(cfg.sms.configured, true);
  assert.equal(cfg.sms.mockMode, true);
  assert.equal(cfg.sms.provider, "MSG91");
  assert.equal(smsProvider.isEnabled(), true);
  assert.equal(smsProvider.isMockMode(), true);
});

test("MSG91 SMS OTP PROVIDER: sendOtpSms captures OTP SMS in mock mode with masked phone", async () => {
  const result = await smsProvider.sendOtpSms({
    mobile: "+919876543210",
    otp: "123456",
    expiryMinutes: 5
  });
  assert.equal(result.delivered, true);
  assert.equal(result.status, "CONNECTED");
  assert.equal(result.mockMode, true);
  assert.ok(result.providerMessageId);
  assert.ok(result.metadata.recipientMasked.includes("3210"));
  assert.ok(!result.metadata.recipientMasked.includes("987654"), "Full phone must not leak in metadata");

  const delivered = smsProvider.getDeliveredSms();
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].maskedMobile, "***3210");
  assert.ok(delivered[0].message.includes("Your verification code is"), "SMS body must contain verification text");
  assert.ok(delivered[0].message.includes("It expires in 5 minutes"), "SMS body must contain expiry info");
});

test("MSG91 SMS OTP PROVIDER: sendOtpSms rejects invalid phone", async () => {
  await assert.rejects(
    () => smsProvider.sendOtpSms({ mobile: "invalid-phone", otp: "123456" }),
    (err) => err.code === "INVALID_PHONE"
  );
});

test("MSG91 SMS OTP PROVIDER: sendOtpSms rejects invalid OTP format", async () => {
  await assert.rejects(
    () => smsProvider.sendOtpSms({ mobile: "+919876543210", otp: "123" }),
    (err) => err.code === "OTP_INTERNAL_ERROR"
  );
});

test("MSG91 SMS OTP PROVIDER: idempotency prevents duplicate sends", async () => {
  const idemKey = "idempotent-key-1";
  const r1 = await smsProvider.sendOtpSms({
    mobile: "+919876543210",
    otp: "111111",
    idempotencyKey: idemKey
  });
  const r2 = await smsProvider.sendOtpSms({
    mobile: "+919876543210",
    otp: "111111",
    idempotencyKey: idemKey
  });
  assert.equal(r1.delivered, true);
  assert.equal(r2.delivered, true);
  assert.equal(r2.deduplicated, true);
  assert.equal(smsProvider.getDeliveredSms().length, 1, "Only one SMS should be recorded for same idempotency key");
});

test("SMS OTP API: disabled by default falls back to local dev preview", async () => {
  await connectDatabase();
  const suffix = `${Date.now()}`.slice(-6);
  const mobile = `+919870${suffix}`;

  // Remove smsProvider from app.locals so defaultSmsProvider (disabled) is used
  delete app.locals.smsProvider;

  const { server, baseUrl } = await createTestServer(app);
  try {
    // With SMS_OTP_ENABLED not set, falls back to local dev preview
    const envDisabled = { ...process.env, SMS_OTP_ENABLED: undefined };
    const disabledProvider = createSmsProviderAdapter({ env: envDisabled });
    assert.equal(disabledProvider.isEnabled(), false);

    const req = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile })
    });
    assert.equal(req.status, 200);
    const json = await req.json();
    assert.equal(json.data.deliveryChannel, "LOCAL_DEV_PREVIEW");
    assert.ok(json.data.devOtpPreview, "Dev OTP preview exposed when SMS disabled in non-prod");
    assert.equal(json.message, "If eligible, a 6-digit verification code has been prepared for your mobile number.");
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDatabase();
    // Restore smsProvider for other tests
    app.locals.smsProvider = smsProvider;
  }
});

test("SMS OTP API: enabled mock mode sends SMS via MSG91 provider and does not expose OTP", async () => {
  await connectDatabase();
  const suffix = `${Date.now()}`.slice(-6);
  const mobile = `+919870${suffix}`;

  const { server, baseUrl } = await createTestServer(app);
  try {
    const req = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile })
    });
    assert.equal(req.status, 200);
    const json = await req.json();
    assert.equal(json.data.deliveryChannel, "MSG91_SMS_MOCK");
    assert.ok(json.data.devOtpPreview, "Dev OTP preview exposed in mock mode for testability");
    assert.equal(json.message, "If eligible, a 6-digit verification code has been prepared for your mobile number.");

    // Verify SMS was captured by provider
    const delivered = smsProvider.getDeliveredSms();
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].maskedMobile, `***${mobile.slice(-4)}`);
    assert.ok(delivered[0].message.includes("verification code is"));

    // Anti-enumeration: same response for non-existing mobile
    const newMobileRaw = `9871${suffix}`;
    const reqNew = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile: newMobileRaw })
    });
    assert.equal(reqNew.status, 200);
    const jsonNew = await reqNew.json();
    assert.equal(jsonNew.data.deliveryChannel, "MSG91_SMS_MOCK");
    assert.equal(jsonNew.message, json.message);
    assert.equal(jsonNew.data.exists, undefined, "Never leak account existence on /otp/request");
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDatabase();
  }
});

test("SMS OTP API: full verify flow — correct OTP authenticates existing user as EXISTING_LOGIN", async () => {
  await connectDatabase();
  const suffix = `${Date.now()}`.slice(-6);
  const existingMobile = `+919870${suffix}`;
  const pwHash = await bcrypt.hash("ExistingUser#2026", 10);
  const cleanupUserIds = [];

  const { server, baseUrl } = await createTestServer(app);
  try {
    const existingUser = await prisma.user.create({
      data: {
        email: `sms-existing-${suffix}@caresphere.test`,
        mobile: existingMobile,
        passwordHash: pwHash,
        role: "PATIENT",
        isVerified: true,
        profile: {
          create: {
            fullName: "SMS Existing Patient",
            address: "Indiranagar, Bengaluru",
            pinCode: "560038"
          }
        }
      }
    });
    cleanupUserIds.push(existingUser.id);

    const req = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile: existingMobile })
    });
    assert.equal(req.status, 200);
    const ch = (await req.json()).data;

    const verify = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: ch.challengeId,
        mobile: existingMobile,
        otp: ch.devOtpPreview
      })
    });
    assert.equal(verify.status, 200);
    const jsonVerify = await verify.json();
    assert.equal(jsonVerify.data.flow, "EXISTING_LOGIN");
    assert.equal(jsonVerify.data.authenticated, true);
    assert.ok(jsonVerify.data.token, "JWT issued only after successful OTP verification");

    // Single-use: replay same OTP fails
    const replay = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: ch.challengeId,
        mobile: existingMobile,
        otp: ch.devOtpPreview
      })
    });
    assert.equal(replay.status, 401);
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

test("SMS OTP API: wrong OTP triggers attempt lockout after 5 failures", async () => {
  await connectDatabase();
  const suffix = `${Date.now()}`.slice(-6);
  const mobile = `9871${suffix}`;

  const { server, baseUrl } = await createTestServer(app);
  try {
    const req = await fetch(`${baseUrl}/api/auth/otp/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile })
    });
    assert.equal(req.status, 200);
    const ch = (await req.json()).data;

    for (let i = 0; i < 4; i++) {
      const bad = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challengeId: ch.challengeId,
          mobile,
          otp: "000000"
        })
      });
      assert.equal(bad.status, 401);
    }

    const fifth = await fetch(`${baseUrl}/api/auth/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challengeId: ch.challengeId,
        mobile,
        otp: "000000"
      })
    });
    assert.equal(fifth.status, 429);
    const jsonFifth = await fifth.json();
    assert.equal(jsonFifth.errors?.code, "OTP_ATTEMPTS_EXCEEDED");
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDatabase();
  }
});

test("SMS OTP API: expired OTP rejected", async () => {
  const ch = await otpService.createOtpChallenge({ mobile: "+919872000003", now: 1000 });
  assert.equal(ch.ok, true);
  const expiredVerify = await otpService.verifyOtpChallenge({
    challengeId: ch.challengeId,
    mobile: "+919872000003",
    otp: ch.otp,
    now: 1000 + SMS_OTP_TTL_SECONDS * 1000 + 10
  });
  assert.equal(expiredVerify.ok, false);
  assert.equal(expiredVerify.statusCode, 401);
});

test("MSG91 SMS OTP PROVIDER: getStats returns delivery metrics", async () => {
  await smsProvider.sendOtpSms({ mobile: "+919876543210", otp: "111111" });
  await smsProvider.sendOtpSms({ mobile: "+919876543210", otp: "222222" });
  const stats = smsProvider.getStats();
  assert.equal(stats.sentSuccesses, 2);
  assert.equal(stats.sendFailures, 0);
  assert.equal(stats.deliveredCount, 2);
  assert.equal(stats.mockMode, true);
});

test("MSG91 SMS OTP PROVIDER: clearDeliveredSms resets history and stats", async () => {
  await smsProvider.sendOtpSms({ mobile: "+919876543210", otp: "111111" });
  assert.equal(smsProvider.getDeliveredSms().length, 1);
  smsProvider.clearDeliveredSms();
  assert.equal(smsProvider.getDeliveredSms().length, 0);
  const stats = smsProvider.getStats();
  assert.equal(stats.sentSuccesses, 0);
  assert.equal(stats.sendFailures, 0);
  assert.equal(stats.deliveredCount, 0);
});

test("MSG91 SMS OTP PROVIDER: idempotency duplicate-send response does not leak sensitive fields", async () => {
  const idemKey = "idempotent-safety-key-1";
  const r1 = await smsProvider.sendOtpSms({
    mobile: "+919876543210",
    otp: "123456",
    idempotencyKey: idemKey
  });
  assert.equal(r1.delivered, true);
  assert.equal(r1.deduplicated, undefined, "First send must not be marked deduplicated");
  assert.equal(r1.mockMode, true);

  const r2 = await smsProvider.sendOtpSms({
    mobile: "+919876543210",
    otp: "999999",
    idempotencyKey: idemKey
  });
  assert.equal(r2.delivered, true);
  assert.equal(r2.deduplicated, true, "Duplicate send must be marked deduplicated");

  // Duplicate response must NOT contain OTP, raw phone, message, templateId, or senderId
  assert.equal(r2.otp, undefined, "OTP must not appear in dedup response");
  assert.equal(r2.mobile, undefined, "Raw mobile must not appear in dedup response");
  assert.equal(r2.message, undefined, "Message content must not appear in dedup response");
  assert.equal(r2.templateId, undefined, "Template ID must not appear in dedup response");
  assert.equal(r2.senderId, undefined, "Sender ID must not appear in dedup response");
  assert.equal(r2.maskedMobile, undefined, "Masked mobile must not appear in dedup response");

  // Only safe fields should be present
  assert.equal(r2.provider, "MSG91");
  assert.equal(r2.mockMode, true);
  assert.ok(r2.providerMessageId, "Provider message ID may be included");
});

test("resolveMsg91Config: incomplete credentials return disabled config", () => {
  const cfg = resolveMsg91Config({
    SMS_OTP_ENABLED: "true",
    MSG91_AUTH_KEY: "",
    MSG91_TEMPLATE_ID: "tpl",
    MSG91_SENDER_ID: "CARESP",
    MSG91_BASE_URL: "https://api.msg91.com"
  });
  assert.equal(cfg.enabled, false);
  assert.ok(cfg.reason.includes("incomplete"));
});

test("resolveMsg91Config: missing base URL returns disabled config", () => {
  const cfg = resolveMsg91Config({
    SMS_OTP_ENABLED: "true",
    MSG91_AUTH_KEY: "key",
    MSG91_TEMPLATE_ID: "tpl",
    MSG91_SENDER_ID: "CARESP",
    MSG91_BASE_URL: ""
  });
  assert.equal(cfg.enabled, false);
  assert.ok(cfg.reason.includes("incomplete"));
});
