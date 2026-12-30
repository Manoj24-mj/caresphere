const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { success, error } = require("../utils/response");
const { recordAudit } = require("../middleware/audit");
const { getJwtSecret, getJwtExpiresIn } = require("../config/jwt");
const { normalizeValidUserRole } = require("../config/roles");
const userRepository = require("../repositories/userRepository");
const otpService = require("../services/otpService");
const { createEmailOtpService } = require("../services/emailOtpService");
const { createEmailService } = require("../services/emailService");
const { defaultRegistry } = require("../integrations/registry");
const { NotificationChannel } = require("../integrations/notificationAdapter");
const { createSmsProviderAdapter } = require("../integrations/smsProviderAdapter");

const defaultEmailOtpService = createEmailOtpService();
const defaultEmailService = createEmailService();
const defaultSmsProvider = createSmsProviderAdapter();

function resolveEmailAuthServices(req) {
  return {
    emailOtpService: req?.app?.locals?.emailOtpService || defaultEmailOtpService,
    emailService: req?.app?.locals?.emailService || defaultEmailService
  };
}
const { stripAadhaarSensitiveFields } = require("../integrations/aadhaarAdapter");

const PASSWORD_COMPLEXITY_REGEX = /^(?=.*[A-Za-z])(?=.*[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]).{8,128}$/;
const ALLOWED_PUBLIC_REGISTRATION_ROLE = "PATIENT";

function enforcePublicRegistrationRole(_requestedRole) {
  // Public self-registration is strictly restricted to PATIENT regardless of client input.
  return ALLOWED_PUBLIC_REGISTRATION_ROLE;
}

function buildAuthResponsePayload(user) {
  const validRole = normalizeValidUserRole(user?.role);
  if (!validRole) {
    const err = new Error("Account role is missing or invalid. Please contact a CareSphere administrator.");
    err.statusCode = 403;
    err.code = "INVALID_USER_ROLE";
    throw err;
  }
  const token = jwt.sign(
    {
      id: user.id,
      role: validRole,
      mobile: user.mobile,
      cityId: user.cityId,
      tv: typeof user.tokenVersion === "number" ? user.tokenVersion : 0,
      jti: crypto.randomUUID()
    },
    getJwtSecret(),
    { expiresIn: getJwtExpiresIn() }
  );
  return {
    token,
    user: {
      id: user.id,
      email: user.email,
      mobile: user.mobile,
      role: validRole,
      cityId: user.cityId,
      isVerified: user.isVerified,
      privacyPolicyVersion: user.privacyPolicyVersion,
      privacyPolicyAcceptedAt: user.privacyPolicyAcceptedAt,
      createdAt: user.createdAt,
      profile: user.profile
    }
  };
}

/**
 * Register User
 * POST /api/auth/register
 * Security: Public registration always assigns PATIENT regardless of client input.
 */
async function register(req, res, next) {
  try {
    const { email, mobile, password, confirmPassword, fullName, address, pinCode, cityId = "bengaluru", gender } = req.body || {};

    if (Object.prototype.hasOwnProperty.call(req.body || {}, "passwordHash")) {
      return error(res, "Password hash cannot be supplied by client.", 400, { code: "INVALID_PASSWORD_INPUT" });
    }

    if (!mobile || !password || !fullName || !address) {
      return error(res, "Missing required fields: mobile, password, fullName, address are required.", 400);
    }

    const mobileNorm = otpService.normalizeMobileNumber(mobile);
    if (!mobileNorm.valid) {
      return error(res, mobileNorm.reason, 400, { code: "INVALID_MOBILE" });
    }
    const normalizedMobile = mobileNorm.canonical;

    if (confirmPassword !== undefined && confirmPassword !== password) {
      return error(res, "Password and Confirm Password do not match.", 400, { code: "PASSWORD_MISMATCH" });
    }

    if (typeof password !== "string" || !PASSWORD_COMPLEXITY_REGEX.test(password)) {
      return error(
        res,
        "Password must be 8-128 characters and include at least one letter and one number or symbol.",
        400,
        { code: "WEAK_PASSWORD" }
      );
    }

    const emailCheck = userRepository.normalizeAndValidateEmail(email, { required: false });
    if (!emailCheck.valid) {
      return error(res, emailCheck.reason, emailCheck.statusCode, { code: emailCheck.code });
    }

    const existing = await userRepository.findDuplicateUser({ mobile: normalizedMobile, email: emailCheck.normalized });
    if (existing) {
      const existingEmail = existing.email ? String(existing.email).trim().toLowerCase() : null;
      const emailConflict = Boolean(existingEmail && emailCheck.normalized && existingEmail === emailCheck.normalized);
      return error(
        res,
        emailConflict
          ? "An account with this email address already exists. Please sign in instead."
          : "A user with this mobile number or email already exists.",
        409,
        { code: emailConflict ? "DUPLICATE_EMAIL" : "ALREADY_REGISTERED" }
      );
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const enforcedRole = enforcePublicRegistrationRole(req.body?.role);

    const newUser = await userRepository.createPatientAccount({
      email: emailCheck.normalized,
      mobile: normalizedMobile,
      passwordHash,
      role: enforcedRole,
      cityId,
      fullName,
      address,
      pinCode,
      gender
    });

    const tokenPayload = buildAuthResponsePayload(newUser);
    await recordAudit(newUser.id, "USER_REGISTER", "USER", newUser.id, req, { role: newUser.role });

    return success(res, tokenPayload, "Account successfully created.", 201);
  } catch (err) {
    if (err && err.statusCode) {
      return error(res, err.message, err.statusCode, err.code ? { code: err.code } : undefined);
    }
    next(err);
  }
}

/**
 * Login User (Step 1: Verify Password -> Issue Redis Email OTP Challenge -> Send Email)
 * POST /api/auth/login
 */
async function login(req, res, next) {
  try {
    const { identifier, mobile, email, password } = req.body || {};
    const loginIdentifier = identifier || mobile || email;

    if (!loginIdentifier || !password) {
      return error(res, "Mobile/email identifier and password are required.", 400);
    }

    const userRecord = await userRepository.findByMobileOrEmail(loginIdentifier);
    if (!userRecord) {
      return error(res, "Invalid credentials.", 401);
    }

    const isMatch = await bcrypt.compare(String(password), userRecord.passwordHash);
    if (!isMatch) {
      return error(res, "Invalid credentials.", 401);
    }

    const user = userRepository.formatUser(userRecord);
    const canonicalRole = normalizeValidUserRole(user?.role);
    if (!canonicalRole) {
      return error(res, "User account role could not be verified safely.", 403, {
        code: "ROLE_RESOLUTION_FAILED"
      });
    }

    const emailCheck = userRepository.normalizeAndValidateEmail(user.email, { required: false });
    const targetEmail = emailCheck.valid ? emailCheck.normalized : "";

    if (!targetEmail) {
      const authPayload = buildAuthResponsePayload(user);
      await recordAudit(userRecord.id, "USER_LOGIN", "USER", userRecord.id, req, {
        role: canonicalRole,
        channel: "PASSWORD_NO_EMAIL"
      });
      return success(res, authPayload, "Login successful.");
    }

    const { emailOtpService, emailService } = resolveEmailAuthServices(req);
    const challenge = await emailOtpService.issueChallenge({
      userId: user.id,
      email: targetEmail,
      context: "LOGIN_EMAIL_OTP"
    });

    if (!challenge.ok) {
      return error(res, challenge.reason, challenge.statusCode || 400, {
        code: challenge.code
      });
    }

    try {
      await emailService.sendLoginOtpEmail({
        to: targetEmail,
        otp: challenge.otp,
        recipientName: user.profile?.fullName || "CareSphere User",
        expiresInSeconds: challenge.expiresInSeconds
      });
    } catch (deliveryErr) {
      await emailOtpService.revokeChallenge({
        challengeId: challenge.challengeId,
        userId: user.id
      });
      throw deliveryErr;
    }

    await recordAudit(userRecord.id, "USER_LOGIN_OTP_REQUESTED", "USER", userRecord.id, req, {
      role: canonicalRole,
      channel: "EMAIL",
      maskedEmail: challenge.maskedEmail
    });

    return success(
      res,
      {
        requiresOtp: true,
        emailOtpRequired: true,
        email: targetEmail,
        challengeId: challenge.challengeId,
        maskedEmail: challenge.maskedEmail,
        expiresInSeconds: challenge.expiresInSeconds,
        resendCooldownSeconds: challenge.resendCooldownSeconds
      },
      "Verification code sent to your registered email address."
    );
  } catch (err) {
    if (err && err.statusCode) {
      return error(res, err.message, err.statusCode, err.code ? { code: err.code } : undefined);
    }
    next(err);
  }
}

/**
 * Login User (Step 2: Verify Email OTP -> Issue Authoritative Role JWT)
 * POST /api/auth/verify-otp
 */
async function verifyLoginEmailOtp(req, res, next) {
  try {
    const { challengeId, otp } = req.body || {};
    const { emailOtpService } = resolveEmailAuthServices(req);

    const verified = await emailOtpService.verifyChallenge({ challengeId, otp });
    if (!verified.ok) {
      return error(res, verified.reason, verified.statusCode || 401, {
        code: verified.code,
        ...(typeof verified.attemptsRemaining === "number"
          ? { attemptsRemaining: verified.attemptsRemaining }
          : {})
      });
    }

    const user = await userRepository.findById(verified.userId);
    if (!user || String(user.email || "").trim().toLowerCase() !== String(verified.email || "").trim().toLowerCase()) {
      return error(res, "Verification session does not match account email. Please sign in again.", 401, {
        code: "EMAIL_OTP_EXPIRED"
      });
    }

    const authPayload = buildAuthResponsePayload(user);

    await recordAudit(user.id, "USER_LOGIN", "USER", user.id, req, {
      role: authPayload.user.role,
      channel: "EMAIL_OTP"
    });

    return success(res, authPayload, "Login successful.");
  } catch (err) {
    if (err && err.statusCode) {
      return error(res, err.message, err.statusCode, err.code ? { code: err.code } : undefined);
    }
    next(err);
  }
}

/**
 * Resend Login Email OTP Challenge
 * POST /api/auth/resend-otp
 */
async function resendLoginEmailOtp(req, res, next) {
  try {
    const { challengeId } = req.body || {};
    const { emailOtpService, emailService } = resolveEmailAuthServices(req);

    const resent = await emailOtpService.resendChallenge({ challengeId });
    if (!resent.ok) {
      return error(res, resent.reason, resent.statusCode || 429, {
        code: resent.code,
        ...(typeof resent.retryAfterSeconds === "number"
          ? { retryAfterSeconds: resent.retryAfterSeconds }
          : {})
      });
    }

    const user = await userRepository.findById(resent.userId);
    if (!user || String(user.email || "").trim().toLowerCase() !== String(resent.email || "").trim().toLowerCase()) {
      await emailOtpService.revokeChallenge({ challengeId: resent.challengeId, userId: resent.userId });
      return error(res, "Verification session is no longer valid. Please sign in again.", 401, {
        code: "EMAIL_OTP_EXPIRED"
      });
    }

    try {
      await emailService.sendLoginOtpEmail({
        to: resent.email,
        otp: resent.otp,
        recipientName: user.profile?.fullName || "CareSphere User",
        expiresInSeconds: resent.expiresInSeconds
      });
    } catch (deliveryErr) {
      await emailOtpService.revokeChallenge({
        challengeId: resent.challengeId,
        userId: user.id
      });
      throw deliveryErr;
    }

    await recordAudit(user.id, "USER_LOGIN_OTP_RESENT", "USER", user.id, req, {
      role: normalizeValidUserRole(user.role),
      channel: "EMAIL",
      maskedEmail: resent.maskedEmail
    });

    return success(
      res,
      {
        requiresOtp: true,
        emailOtpRequired: true,
        challengeId: resent.challengeId,
        maskedEmail: resent.maskedEmail,
        expiresInSeconds: resent.expiresInSeconds,
        resendCooldownSeconds: resent.resendCooldownSeconds,
        remainingResends: resent.remainingResends
      },
      "A new verification code has been sent to your registered email address."
    );
  } catch (err) {
    if (err && err.statusCode) {
      return error(res, err.message, err.statusCode, err.code ? { code: err.code } : undefined);
    }
    next(err);
  }
}

/**
 * Get Authenticated User Profile
 * GET /api/auth/me
 */
async function me(req, res, next) {
  try {
    const user = await userRepository.findById(req.user.id);
    if (!user) {
      return error(res, "User profile not found.", 404);
    }

    const validRole = normalizeValidUserRole(user.role);
    if (!validRole) {
      return error(res, "Account role is missing or invalid. Administrative review required.", 403, {
        code: "INVALID_USER_ROLE"
      });
    }

    return success(res, {
      id: user.id,
      email: user.email,
      mobile: user.mobile,
      role: validRole,
      cityId: user.cityId,
      isVerified: user.isVerified,
      privacyPolicyVersion: user.privacyPolicyVersion,
      privacyPolicyAcceptedAt: user.privacyPolicyAcceptedAt,
      createdAt: user.createdAt,
      profile: user.profile
    });
  } catch (err) {
    if (err && err.statusCode) {
      return error(res, err.message, err.statusCode, err.code ? { code: err.code } : undefined);
    }
    next(err);
  }
}

/**
 * Logout — revokes all existing sessions for the user by rotating server-side tokenVersion
 * POST /api/auth/logout
 */
async function logout(req, res, next) {
  try {
    if (req.user?.id) {
      await userRepository.incrementTokenVersion(req.user.id);
      await recordAudit(req.user.id, "USER_LOGOUT", "USER", req.user.id, req);
    }
    return success(res, { sessionRevoked: true }, "Logged out successfully.");
  } catch (err) {
    if (err && err.statusCode) {
      return error(res, err.message, err.statusCode, err.code ? { code: err.code } : undefined);
    }
    next(err);
  }
}

/**
 * Request Mobile OTP Challenge (Anti-Enumeration)
 * POST /api/auth/otp/request
 * Returns an identical response shape whether the mobile exists or not so unverified callers cannot enumerate accounts.
 */
async function requestMobileOtp(req, res, next) {
  try {
    const { mobile } = req.body || {};
    const challenge = await otpService.createOtpChallenge({ mobile });
    if (!challenge.ok) {
      return error(res, challenge.reason, challenge.statusCode, { code: challenge.code });
    }

    const registry = req.app?.locals?.integrationRegistry || defaultRegistry;
    const notifications = registry?.adapters?.notifications;
    const notifCfg = notifications?.validateConfig?.() || { configured: false };
    const smsConfigured = Boolean(notifCfg.configured && notifCfg.sms?.configured);
    const isProduction = String(process.env.NODE_ENV || "").toLowerCase() === "production";
    const isTest = String(process.env.NODE_ENV || "").toLowerCase() === "test";

    const smsProvider = req.app?.locals?.smsProvider || defaultSmsProvider;
    const smsOtpEnabled = smsProvider.isEnabled();
    const smsMockMode = smsProvider.isMockMode();

    // Production fail-closed: if SMS OTP is enabled but not configured, block delivery.
    if (isProduction && smsOtpEnabled && !smsMockMode) {
      const cfg = smsProvider.validateConfig();
      if (!cfg.configured || !cfg.sms?.configured) {
        return error(
          res,
          "SMS gateway is not configured for live OTP delivery.",
          503,
          { code: "BLOCKED_EXTERNAL_ACCESS" }
        );
      }
    }

    // Internal check only for audit telemetry; never exposed before server-side OTP verification
    await userRepository.findByMobileCandidates(challenge.canonicalMobile);

    let deliveryChannel = "LOCAL_DEV_PREVIEW";
    if (smsOtpEnabled && (!isTest || smsMockMode)) {
      try {
        await smsProvider.sendOtpSms({
          mobile: challenge.canonicalMobile,
          otp: challenge.otp,
          expiryMinutes: "5",
          dlTTemplateId: process.env.DLT_OTP_TEMPLATE_ID || "DLT_OTP"
        });
        deliveryChannel = smsMockMode ? "MSG91_SMS_MOCK" : "SMS";
      } catch (smsErr) {
        if (isProduction) {
          return error(
            res,
            "SMS OTP delivery failed. Please try again later.",
            503,
            { code: "SMS_DELIVERY_FAILED" }
          );
        }
        deliveryChannel = "LOCAL_DEV_PREVIEW";
      }
    } else if (isProduction && !smsConfigured) {
      return error(
        res,
        "SMS gateway is not configured for live OTP delivery.",
        503,
        { code: "BLOCKED_EXTERNAL_ACCESS" }
      );
    } else if (smsConfigured && !isTest) {
      await notifications.sendNotification({
        channel: NotificationChannel.SMS,
        recipient: challenge.canonicalMobile,
        templateKey: "OTP_LOGIN",
        variables: { otpCode: challenge.otp, expiryMinutes: "5" },
        dltTemplateId: process.env.DLT_OTP_TEMPLATE_ID || "DLT_OTP"
      });
      deliveryChannel = "SMS";
    }

    await recordAudit(
      null,
      "OTP_CHALLENGE_REQUESTED",
      "AUTH_OTP",
      challenge.challengeId,
      req,
      { maskedMobile: challenge.maskedMobile, deliveryChannel, smsOtpEnabled, smsMockMode }
    );

    const payload = {
      challengeId: challenge.challengeId,
      maskedMobile: challenge.maskedMobile,
      expiresInSeconds: challenge.expiresInSeconds,
      deliveryChannel,
      ...((!isProduction && deliveryChannel === "LOCAL_DEV_PREVIEW") ||
        (smsOtpEnabled && smsMockMode && !isProduction)
        ? { devOtpPreview: challenge.otp }
        : {})
    };

    return success(
      res,
      payload,
      "If eligible, a 6-digit verification code has been prepared for your mobile number."
    );
  } catch (err) {
    if (err && err.statusCode) {
      return error(res, err.message, err.statusCode, err.code ? { code: err.code } : undefined);
    }
    next(err);
  }
}

/**
 * Verify Mobile OTP Server-Side
 * POST /api/auth/otp/verify
 * Existing user -> issues JWT session directly (flow: EXISTING_LOGIN).
 * Non-existing mobile -> issues single-use registrationToken (flow: NEW_REGISTRATION) without creating User yet.
 */
async function verifyMobileOtp(req, res, next) {
  try {
    const { challengeId, mobile, otp, purpose = "AUTO" } = req.body || {};
    const normalizedPurpose = ["SIGNIN", "REGISTRATION"].includes(String(purpose || "").toUpperCase())
      ? String(purpose).toUpperCase()
      : "AUTO";

    const verification = await otpService.verifyOtpChallenge({ challengeId, mobile, otp });
    if (!verification.ok) {
      return error(res, verification.reason, verification.statusCode, { code: verification.code });
    }

    const existingRecord = await userRepository.findByMobileCandidates(verification.canonicalMobile);
    if (existingRecord) {
      if (normalizedPurpose === "REGISTRATION") {
        return error(
          res,
          "An account with this mobile number already exists. Please use Sign In instead.",
          409,
          { code: "ALREADY_REGISTERED" }
        );
      }
      const formatted = userRepository.formatUser(existingRecord);
      const authPayload = buildAuthResponsePayload(formatted);
      await recordAudit(formatted.id, "USER_OTP_LOGIN", "USER", formatted.id, req, { role: formatted.role });
      return success(res, {
        flow: "EXISTING_LOGIN",
        authenticated: true,
        ...authPayload
      }, "Mobile OTP verified. Signed in to existing CareSphere account.");
    }

    if (normalizedPurpose === "SIGNIN") {
      return error(
        res,
        "No CareSphere account is registered with this mobile number. Please use Create Account on the landing page.",
        404,
        { code: "ACCOUNT_NOT_FOUND" }
      );
    }

    const registry = req.app?.locals?.integrationRegistry || defaultRegistry;
    const aadhaarStatus = registry?.adapters?.aadhaar?.getSafeStatus?.() || {
      id: "aadhaar",
      status: "BLOCKED_EXTERNAL_ACCESS",
      configured: false,
      blockingReason: "Authorized UIDAI Aadhaar KUA/AUA integration is not configured."
    };
    const registrationToken = await otpService.issueRegistrationToken({ mobile: verification.canonicalMobile });

    await recordAudit(
      null,
      "OTP_NEW_USER_VERIFIED",
      "AUTH_OTP",
      verification.maskedMobile,
      req,
      { flow: "NEW_REGISTRATION" }
    );

    return success(res, {
      flow: "NEW_REGISTRATION",
      authenticated: false,
      mobile: verification.canonicalMobile,
      maskedMobile: verification.maskedMobile,
      registrationToken,
      aadhaarAvailable: aadhaarStatus.status === "CONNECTED",
      aadhaarStatus
    }, "Mobile number verified. Choose your profile completion method.");
  } catch (err) {
    if (err && err.statusCode) {
      return error(res, err.message, err.statusCode, err.code ? { code: err.code } : undefined);
    }
    next(err);
  }
}

/**
 * Authorized UIDAI eKYC Verification Step during Verified New-User Registration
 * POST /api/auth/aadhaar/verify-kyc
 * Never accepts/stores raw Aadhaar numbers, OTPs, or biometrics; requires explicit consent and configured KUA adapter.
 */
async function verifyRegistrationAadhaar(req, res, next) {
  try {
    const cleanBody = stripAadhaarSensitiveFields(req.body || {});
    const { registrationToken, consentAccepted, providerSessionToken } = cleanBody;

    const tokenCheck = await otpService.validateRegistrationToken({ registrationToken });
    if (!tokenCheck.ok) {
      return error(res, tokenCheck.reason, tokenCheck.statusCode, { code: tokenCheck.code });
    }

    if (consentAccepted !== true) {
      return error(
        res,
        "Explicit patient consent is required before initiating Aadhaar verification.",
        400,
        { code: "CONSENT_REQUIRED" }
      );
    }

    const registry = req.app?.locals?.integrationRegistry || defaultRegistry;
    const aadhaarAdapter = registry?.adapters?.aadhaar;
    const kycResult = await aadhaarAdapter.verifyViaAuthorizedKua({
      explicitConsent: true,
      patientId: tokenCheck.canonicalMobile,
      verificationToken: providerSessionToken
    });

    if (!kycResult?.verified || kycResult.status === "BLOCKED_EXTERNAL_ACCESS") {
      return error(
        res,
        kycResult?.reason || "Authorized UIDAI Aadhaar eKYC provider is not configured in this environment.",
        503,
        {
          code: "BLOCKED_EXTERNAL_ACCESS",
          fallback: kycResult?.fallback || aadhaarAdapter.getAlternativeVerificationMethods()
        }
      );
    }

    const prefill = kycResult?.prefill && typeof kycResult.prefill === "object"
      ? stripAadhaarSensitiveFields(kycResult.prefill)
      : {};

    await recordAudit(
      null,
      "AADHAAR_EKYC_VERIFIED",
      "AUTH_REGISTRATION",
      kycResult.verificationReferenceId,
      req,
      { rawAadhaarStored: false }
    );

    return success(res, {
      kycVerified: true,
      method: "AADHAAR_EKYC",
      verificationReferenceId: kycResult.verificationReferenceId,
      verifiedAt: kycResult.verifiedAt,
      rawAadhaarStored: false,
      prefill
    }, "Authorized Aadhaar verification completed without storing raw Aadhaar data.");
  } catch (err) {
    if (err && err.statusCode) {
      return error(res, err.message, err.statusCode, { code: err.code || "AADHAAR_KYC_ERROR" });
    }
    return next(err);
  }
}

/**
 * Complete Patient Registration After Server-Side OTP Verification
 * POST /api/auth/otp/complete-registration
 * Rejects unverified or replayed registration tokens; requires explicit privacy consent; enforces PATIENT role and duplicate guards.
 */
async function completeOtpRegistration(req, res, next) {
  try {
    const cleanBody = stripAadhaarSensitiveFields(req.body || {});
    const {
      registrationToken,
      email,
      mobile,
      password,
      confirmPassword,
      fullName,
      address,
      pinCode,
      cityId = "bengaluru",
      gender,
      dateOfBirth,
      preferredLanguage,
      bloodGroup,
      allergies,
      chronicConditions,
      emergencyContactName,
      emergencyContactPhone,
      consentAccepted,
      agreeTerms,
      agreeServices,
      privacyPolicyVersion = "2026-12-05-v1"
    } = cleanBody;

    if (Object.prototype.hasOwnProperty.call(req.body || {}, "passwordHash")) {
      return error(res, "Password hash cannot be supplied by client.", 400, { code: "INVALID_PASSWORD_INPUT" });
    }

    if (confirmPassword !== undefined && confirmPassword !== password) {
      return error(res, "Password and Confirm Password do not match.", 400, { code: "PASSWORD_MISMATCH" });
    }

    const tokenCheck = await otpService.validateRegistrationToken({ registrationToken, mobile });
    if (!tokenCheck.ok) {
      return error(res, tokenCheck.reason, tokenCheck.statusCode, { code: tokenCheck.code });
    }

    const hasExplicitConsent = consentAccepted === true || (agreeTerms === true && agreeServices === true);
    if (!hasExplicitConsent) {
      return error(
        res,
        "Privacy Policy and Terms consent is required before creating your account.",
        400,
        { code: "CONSENT_REQUIRED" }
      );
    }

    if (!fullName || !address || typeof password !== "string") {
      return error(res, "Full name, address, and a strong password are required.", 400);
    }

    if (!PASSWORD_COMPLEXITY_REGEX.test(password)) {
      return error(
        res,
        "Password must be 8-128 characters and include at least one letter and one number or symbol.",
        400,
        { code: "WEAK_PASSWORD" }
      );
    }

    const emailCheck = userRepository.normalizeAndValidateEmail(email, { required: true });
    if (!emailCheck.valid) {
      return error(res, emailCheck.reason, emailCheck.statusCode, { code: emailCheck.code });
    }

    const existing = await userRepository.findDuplicateUser({
      mobile: tokenCheck.canonicalMobile,
      email: emailCheck.normalized
    });
    if (existing) {
      const existingEmail = existing.email ? String(existing.email).trim().toLowerCase() : null;
      const emailConflict = Boolean(existingEmail && existingEmail === emailCheck.normalized);
      return error(
        res,
        emailConflict
          ? "An account with this email address already exists. Please sign in instead."
          : "An account with this mobile number or email already exists. Please sign in instead.",
        409,
        { code: emailConflict ? "DUPLICATE_EMAIL" : "ALREADY_REGISTERED" }
      );
    }

    const consumed = await otpService.consumeRegistrationJti(tokenCheck.jti);
    if (!consumed) {
      return error(
        res,
        "Verification token has already been used or revoked. Please verify OTP again.",
        401,
        { code: "REGISTRATION_TOKEN_CONSUMED" }
      );
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const enforcedRole = enforcePublicRegistrationRole(cleanBody?.role);
    const newUser = await userRepository.createPatientAccount({
      email: emailCheck.normalized,
      mobile: tokenCheck.canonicalMobile,
      passwordHash,
      role: enforcedRole,
      cityId,
      fullName,
      address,
      pinCode,
      gender,
      dateOfBirth,
      preferredLanguage,
      bloodGroup,
      allergies,
      chronicConditions,
      emergencyContactName,
      emergencyContactPhone,
      consentAccepted: true,
      privacyPolicyVersion
    });

    const authPayload = buildAuthResponsePayload(newUser);
    await recordAudit(newUser.id, "USER_REGISTER_OTP", "USER", newUser.id, req, { role: newUser.role });

    return success(res, {
      ...authPayload,
      authenticated: true
    }, "Patient account verified and created.", 201);
  } catch (err) {
    if (err && err.statusCode) {
      return error(res, err.message, err.statusCode, err.code ? { code: err.code } : undefined);
    }
    next(err);
  }
}

/**
 * Reset Password via Verified Mobile OTP Challenge
 * POST /api/auth/password/reset
 * Never exposes account status prior to OTP verification; updates password & increments tokenVersion to revoke prior sessions.
 */
async function resetPasswordWithOtp(req, res, next) {
  try {
    const { challengeId, mobile, otp, newPassword } = req.body || {};

    if (typeof newPassword !== "string" || !PASSWORD_COMPLEXITY_REGEX.test(newPassword)) {
      return error(
        res,
        "New password must be at least 8 characters and include at least one letter and one number or symbol.",
        400,
        { code: "WEAK_PASSWORD" }
      );
    }

    const verification = await otpService.verifyOtpChallenge({ challengeId, mobile, otp });
    if (!verification.ok) {
      return error(res, verification.reason, verification.statusCode, { code: verification.code });
    }

    const existingRecord = await userRepository.findByMobileCandidates(verification.canonicalMobile);
    if (!existingRecord) {
      return error(
        res,
        "No CareSphere account is registered with this mobile number.",
        404,
        { code: "ACCOUNT_NOT_FOUND" }
      );
    }

    await userRepository.resetPasswordById(existingRecord.id, newPassword);
    await recordAudit(existingRecord.id, "USER_PASSWORD_RESET_OTP", "USER", existingRecord.id, req, {
      sessionsRevoked: true
    });

    return success(
      res,
      { passwordReset: true, sessionsRevoked: true },
      "Password reset successfully and previous sessions revoked. Please sign in with your new password."
    );
  } catch (err) {
    if (err && err.statusCode) {
      return error(res, err.message, err.statusCode);
    }
    return next(err);
  }
}

/**
 * Administrator-Authorized Multi-Role Account Registration
 * POST /api/auth/admin/register-role-account
 * Supports creating any of the 9 CareSphere roles with mandatory password + confirmation,
 * server-side bcrypt hashing, email validation, and NO pre-OTP JWT issuance.
 */
async function provisionRoleAccount(req, res, next) {
  try {
    const body = req.body || {};
    if (Object.prototype.hasOwnProperty.call(body, "passwordHash")) {
      return error(res, "Password hash cannot be supplied by client.", 400, { code: "INVALID_PASSWORD_INPUT" });
    }

    const {
      fullName,
      email,
      mobile,
      password,
      confirmPassword,
      role,
      address = "Bengaluru Healthcare Network",
      pinCode = "560001",
      cityId = "bengaluru",
      gender,
      dateOfBirth,
      preferredLanguage
    } = body;

    const targetRole = normalizeValidUserRole(role);
    if (!targetRole) {
      return error(res, "A valid CareSphere role is required.", 400, { code: "INVALID_USER_ROLE" });
    }

    if (!fullName || !mobile || typeof password !== "string" || !password) {
      return error(res, "Full name, email, mobile number, and password are required.", 400, {
        code: "MISSING_REQUIRED_FIELDS"
      });
    }

    if (confirmPassword !== undefined && confirmPassword !== password) {
      return error(res, "Password and Confirm Password do not match.", 400, { code: "PASSWORD_MISMATCH" });
    }

    if (!PASSWORD_COMPLEXITY_REGEX.test(password)) {
      return error(
        res,
        "Password must be 8-128 characters and include at least one letter and one number or symbol.",
        400,
        { code: "WEAK_PASSWORD" }
      );
    }

    const emailCheck = userRepository.normalizeAndValidateEmail(email, { required: true });
    if (!emailCheck.valid) {
      return error(res, emailCheck.reason, emailCheck.statusCode, { code: emailCheck.code });
    }

    const normMob = otpService.normalizeMobileNumber(mobile);
    if (!normMob.valid) {
      return error(res, normMob.reason || "Enter a valid mobile number.", 400);
    }

    const existing = await userRepository.findDuplicateUser({
      mobile: normMob.canonical,
      email: emailCheck.normalized
    });
    if (existing) {
      const existingEmail = existing.email ? String(existing.email).trim().toLowerCase() : null;
      const emailConflict = Boolean(existingEmail && existingEmail === emailCheck.normalized);
      return error(
        res,
        emailConflict
          ? "An account with this email address already exists. Please sign in instead."
          : "An account with this mobile number or email already exists.",
        409,
        { code: emailConflict ? "DUPLICATE_EMAIL" : "ALREADY_REGISTERED" }
      );
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const created = await userRepository.createAccountWithRole({
      email: emailCheck.normalized,
      mobile: normMob.canonical,
      passwordHash,
      role: targetRole,
      cityId,
      fullName,
      address,
      pinCode,
      gender,
      dateOfBirth,
      preferredLanguage,
      consentAccepted: true
    });

    await recordAudit(req.user.id, "ADMIN_PROVISION_ROLE_ACCOUNT", "USER", created.id, req, {
      provisionedRole: created.role
    });

    return success(
      res,
      {
        registered: true,
        requiresSignIn: true,
        emailOtpRequiredOnLogin: true,
        user: created
      },
      `Account created for role ${created.role}. Sign in with Email OTP to activate session.`,
      201
    );
  } catch (err) {
    if (err && err.statusCode) {
      return error(res, err.message, err.statusCode, err.code ? { code: err.code } : undefined);
    }
    return next(err);
  }
}

module.exports = {
  register,
  login,
  verifyLoginEmailOtp,
  resendLoginEmailOtp,
  me,
  logout,
  requestMobileOtp,
  verifyMobileOtp,
  verifyRegistrationAadhaar,
  completeOtpRegistration,
  provisionRoleAccount,
  resetPasswordWithOtp
};
