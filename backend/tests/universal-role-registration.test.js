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
const authRoutes = require("../src/routes/authRoutes");
const otpService = require("../src/services/otpService");
const { installEmailOtpHarness } = require("./helpers/emailOtpTestHarness");

const emailOtpHarness = installEmailOtpHarness(app);

const ALL_NINE_ROLES = [
  "PATIENT",
  "DOCTOR",
  "NURSE",
  "HOSPITAL_STAFF",
  "BLOOD_BANK_STAFF",
  "AMBULANCE_STAFF",
  "SUPPLIER",
  "GOVERNMENT",
  "ADMINISTRATOR"
];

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

test("UNIVERSAL 9-ROLE PASSWORD REGISTRATION + EMAIL OTP LOGIN + RBAC PROTECTION (ISOLATED DB)", async () => {
  await connectDatabase();
  const activeDbRows = await prisma.$queryRawUnsafe("SELECT current_database() AS db");
  assert.equal(activeDbRows[0]?.db, isolatedTestTarget.database);
  assert.notEqual(activeDbRows[0]?.db, "caresphere_dev_db");

  const cleanupUserIds = [];
  const tag = String(Date.now()).slice(-6);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // Seed one ADMINISTRATOR & one DOCTOR in caresphere_test_db to verify admin-only role provisioning RBAC
    const adminPwd = `AdminSeed#${tag}`;
    const adminUser = await prisma.user.create({
      data: {
        email: `seed.admin.${tag}@caresphere.test`,
        mobile: `+919800${tag}`,
        passwordHash: await bcrypt.hash(adminPwd, 10),
        role: "ADMINISTRATOR",
        isVerified: true,
        profile: { create: { fullName: "Seed Administrator", address: "Bengaluru HQ", pinCode: "560001" } }
      }
    });
    cleanupUserIds.push(adminUser.id);

    const adminLogin = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
      identifier: adminUser.email,
      password: adminPwd
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.json.data.token;
    assert.ok(adminToken, "Seed administrator must authenticate via Password + Email OTP");

    // 1. Reject unauthenticated access to multi-role provisioning
    const unauthProvision = await fetch(`${baseUrl}/api/auth/admin/register-role-account`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "DOCTOR", fullName: "Unauth Doc", email: `unauth.${tag}@gmail.com`, mobile: `+919801${tag}`, password: "ValidPass#2026" })
    });
    assert.equal(unauthProvision.status, 401);

    // 2. Public registration still enforces PATIENT even if role=DOCTOR/ADMINISTRATOR is supplied
    const publicRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        role: "ADMINISTRATOR",
        fullName: "Public Spoof Check",
        mobile: `+919802${tag}`,
        email: `public.spoof.${tag}@gmail.com`,
        password: "PublicPass#2026",
        confirmPassword: "PublicPass#2026",
        address: "Jayanagar, Bengaluru",
        consentAccepted: true
      })
    });
    assert.equal(publicRes.status, 201);
    const publicJson = await publicRes.json();
    assert.equal(publicJson.data.user.role, "PATIENT");
    cleanupUserIds.push(publicJson.data.user.id);

    // 3. Reject missing/weak/mismatched/client-hashed passwords and invalid roles on /admin/register-role-account
    const mismatchRes = await fetch(`${baseUrl}/api/auth/admin/register-role-account`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        role: "DOCTOR",
        fullName: "Mismatch Doctor",
        email: `mismatch.${tag}@gmail.com`,
        mobile: `+919803${tag}`,
        password: "ValidPass#2026",
        confirmPassword: "DifferentPass#2026"
      })
    });
    assert.equal(mismatchRes.status, 400);
    assert.equal((await mismatchRes.json()).errors.code, "PASSWORD_MISMATCH");

    const clientHashRes = await fetch(`${baseUrl}/api/auth/admin/register-role-account`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        role: "NURSE",
        fullName: "Client Hash Nurse",
        email: `clienthash.${tag}@gmail.com`,
        mobile: `+919804${tag}`,
        password: "ValidPass#2026",
        confirmPassword: "ValidPass#2026",
        passwordHash: "$2b$10$clientprovidedhash"
      })
    });
    assert.equal(clientHashRes.status, 400);
    assert.equal((await clientHashRes.json()).errors.code, "INVALID_PASSWORD_INPUT");

    const weakPwdRes = await fetch(`${baseUrl}/api/auth/admin/register-role-account`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        role: "SUPPLIER",
        fullName: "Weak Supplier",
        email: `weak.sup.${tag}@gmail.com`,
        mobile: `+919805${tag}`,
        password: "short",
        confirmPassword: "short"
      })
    });
    assert.equal(weakPwdRes.status, 400);
    assert.equal((await weakPwdRes.json()).errors.code, "WEAK_PASSWORD");

    // 4. Provision & verify Password + Email OTP login across EVERY ONE of the 9 CareSphere roles
    const createdByRole = [];
    for (let idx = 0; idx < ALL_NINE_ROLES.length; idx += 1) {
      await authRoutes.rateLimiters?.registerRateLimiter?.reset?.();
      const targetRole = ALL_NINE_ROLES[idx];
      const suffix = `${idx}${tag}`.slice(-7);
      const rolePassword = `RolePass_${targetRole.slice(0, 4)}#${tag}`;
      const roleEmail = `reg.${targetRole.toLowerCase().replace(/_/g, ".")}.${tag}@caresphere.test`;
      const roleMobile = `+9197${suffix.padStart(8, "0").slice(0, 8)}`;

      const regRes = await fetch(`${baseUrl}/api/auth/admin/register-role-account`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          role: targetRole,
          fullName: `Verified ${targetRole} User`,
          email: roleEmail,
          mobile: roleMobile,
          password: rolePassword,
          confirmPassword: rolePassword,
          cityId: "bengaluru"
        })
      });
      assert.equal(regRes.status, 201, `Expected 201 creating ${targetRole}`);
      const regJson = await regRes.json();
      assert.equal(Boolean(regJson.data.authenticated), false, "Provisioning must NEVER issue a pre-OTP session");
      assert.equal(regJson.data.registered, true);
      assert.equal(regJson.data.requiresSignIn, true);
      assert.equal(regJson.data.emailOtpRequiredOnLogin, true);
      assert.equal(regJson.data.token, undefined, "Provisioning must NEVER return JWT");
      assert.equal(regJson.data.user.role, targetRole);
      assert.equal(regJson.data.user.email, roleEmail);
      cleanupUserIds.push(regJson.data.user.id);

      // Verify bcrypt hash stored in PostgreSQL
      const dbUser = await prisma.user.findUnique({
        where: { id: regJson.data.user.id },
        select: { passwordHash: true, role: true, email: true }
      });
      assert.equal(dbUser.role, targetRole);
      assert.ok(dbUser.passwordHash.startsWith("$2"));
      assert.notEqual(dbUser.passwordHash, rolePassword);

      createdByRole.push({ targetRole, roleEmail, roleMobile, rolePassword, userId: regJson.data.user.id });
    }

    // 5. Reject non-ADMINISTRATOR role from provisioning other accounts (RBAC 403)
    const doctorInfo = createdByRole.find(r => r.targetRole === "DOCTOR");
    const docLogin = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
      identifier: doctorInfo.roleEmail,
      password: doctorInfo.rolePassword
    });
    assert.equal(docLogin.status, 200);
    assert.equal(docLogin.json.data.user.role, "DOCTOR");
    const doctorForbidden = await fetch(`${baseUrl}/api/auth/admin/register-role-account`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${docLogin.json.data.token}` },
      body: JSON.stringify({
        role: "ADMINISTRATOR",
        fullName: "Doctor Escalation Attempt",
        email: `escalate.${tag}@gmail.com`,
        mobile: `+919809${tag}`,
        password: "ValidPass#2026",
        confirmPassword: "ValidPass#2026"
      })
    });
    assert.equal(doctorForbidden.status, 403);

    // 6. Verify remaining roles authenticate via Password + Email OTP and preserve exact DB/JWT role on /auth/me
    for (const acc of createdByRole) {
      if (acc.targetRole === "DOCTOR") continue; // already tested above

      // Reset login limiter cleanly so all 9 role logins test inside one run without rate-limit collision on 127.0.0.1
      await Promise.all([
        authRoutes.rateLimiters?.loginRateLimiter?.reset?.(),
        authRoutes.rateLimiters?.otpVerifyRateLimiter?.reset?.(),
        authRoutes.rateLimiters?.otpResendRateLimiter?.reset?.()
      ].filter(Boolean));

      // Wrong password must fail before issuing OTP challenge
      const badPwdRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: acc.roleEmail, password: "WrongPassword#999" })
      });
      assert.equal(badPwdRes.status, 401);

      // Correct password + Email OTP flow completes cleanly
      const otpRes = await emailOtpHarness.loginWithEmailOtp(baseUrl, {
        identifier: acc.roleEmail,
        password: acc.rolePassword
      });
      assert.equal(otpRes.status, 200, `${acc.targetRole} Email OTP login failed`);
      assert.equal(otpRes.json.data.user.role, acc.targetRole);
      const token = otpRes.json.data.token;
      assert.ok(token);

      const meRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      assert.equal(meRes.status, 200);
      const meJson = await meRes.json();
      assert.equal(meJson.data.role, acc.targetRole);

      // OTP replay must fail after consumption
      const consumedOtp = emailOtpHarness.mail.getLastOtpFor(acc.roleEmail);
      const replayRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeId: otpRes.challengeId, otp: consumedOtp })
      });
      assert.ok([400, 401, 410].includes(replayRes.status));
    }

    // 7. Verify Expired Email OTP & Wrong Email OTP on newly created PATIENT account
    await Promise.all([
      authRoutes.rateLimiters?.loginRateLimiter?.reset?.(),
      authRoutes.rateLimiters?.otpVerifyRateLimiter?.reset?.()
    ].filter(Boolean));
    const patientAcc = createdByRole.find(r => r.targetRole === "PATIENT");
    const initLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: patientAcc.roleEmail, password: patientAcc.rolePassword })
    });
    assert.equal(initLogin.status, 200);
    const { challengeId } = (await initLogin.json()).data;

    const wrongOtpRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeId, otp: "000000" })
    });
    assert.equal(wrongOtpRes.status, 401);

    emailOtpHarness.store.advanceTimeMs(11 * 60 * 1000);
    const validOtp = emailOtpHarness.mail.getLastOtpFor(patientAcc.roleEmail);
    const expiredRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challengeId, otp: validOtp })
    });
    assert.ok([401, 410].includes(expiredRes.status), `Expected 401 or 410 for expired OTP, got ${expiredRes.status}`);
    const expiredJson = await expiredRes.json();
    assert.equal(expiredJson.data?.token, undefined);

    // 8. Verify duplicate email rejection across role provisioning
    await authRoutes.rateLimiters?.registerRateLimiter?.reset?.();
    const dupRes = await fetch(`${baseUrl}/api/auth/admin/register-role-account`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        role: "GOVERNMENT",
        fullName: "Duplicate Email Govt",
        email: patientAcc.roleEmail,
        mobile: `+919819${tag}`,
        password: "ValidPass#2026",
        confirmPassword: "ValidPass#2026"
      })
    });
    assert.equal(dupRes.status, 409);
    assert.equal((await dupRes.json()).errors.code, "DUPLICATE_EMAIL");
  } finally {
    if (cleanupUserIds.length > 0) {
      await prisma.auditLog.deleteMany({ where: { userId: { in: cleanupUserIds } } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: cleanupUserIds } } }).catch(() => {});
    }
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    await disconnectDatabase();
  }
});
