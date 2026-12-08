const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { success, error } = require("../utils/response");
const { recordAudit } = require("../middleware/audit");
const { getJwtSecret, getJwtExpiresIn } = require("../config/jwt");
const userRepository = require("../repositories/userRepository");
const otpService = require("../services/otpService");
const { defaultRegistry } = require("../integrations/registry");
const { NotificationChannel } = require("../integrations/notificationAdapter");
const { stripAadhaarSensitiveFields } = require("../integrations/aadhaarAdapter");

const PASSWORD_COMPLEXITY_REGEX = /^(?=.*[A-Za-z])(?=.*[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]).{8,128}$/;
const ALLOWED_PUBLIC_REGISTRATION_ROLE = "PATIENT";

function enforcePublicRegistrationRole(_requestedRole) {
  // Public self-registration is strictly restricted to PATIENT regardless of client input.
  return ALLOWED_PUBLIC_REGISTRATION_ROLE;
}

function buildAuthResponsePayload(user) {
  const token = jwt.sign(
    {
      id: user.id,
      role: user.role,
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
      role: user.role,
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
    const { email, mobile, password, fullName, address, pinCode, cityId = "bengaluru", gender } = req.body || {};

    if (!mobile || !password || !fullName || !address) {
      return error(res, "Missing required fields: mobile, password, fullName, address are required.", 400);
    }

    if (typeof password !== "string" || password.length < 6) {
      return error(res, "Password must be at least 6 characters.", 400);
    }

    const existing = await userRepository.findDuplicateUser({ mobile, email });
    if (existing) {
      return error(res, "A user with this mobile number or email already exists.", 409);
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const enforcedRole = enforcePublicRegistrationRole(req.body?.role);

    const newUser = await userRepository.createPatientAccount({
      email,
      mobile,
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
 * Login User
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

    const token = jwt.sign(
      {
        id: userRecord.id,
        role: userRecord.role,
        mobile: userRecord.mobile,
        cityId: userRecord.cityId,
        tv: typeof userRecord.tokenVersion === "number" ? userRecord.tokenVersion : 0,
        jti: crypto.randomUUID()
      },
      getJwtSecret(),
      { expiresIn: getJwtExpiresIn() }
    );

    await recordAudit(userRecord.id, "USER_LOGIN", "USER", userRecord.id, req);

    const user = userRepository.formatUser(userRecord);
    return success(res, {
      token,
      user: {
        id: user.id,
        email: user.email,
        mobile: user.mobile,
        role: user.role,
        cityId: user.cityId,
        isVerified: user.isVerified,
        privacyPolicyVersion: user.privacyPolicyVersion,
        privacyPolicyAcceptedAt: user.privacyPolicyAcceptedAt,
        createdAt: user.createdAt,
        profile: user.profile
      }
    }, "Login successful.");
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

    return success(res, {
      id: user.id,
      email: user.email,
      mobile: user.mobile,
      role: user.role,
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

    if (isProduction && !smsConfigured) {
      return error(
        res,
        "SMS gateway is not configured for live OTP delivery.",
        503,
        { code: "BLOCKED_EXTERNAL_ACCESS" }
      );
    }

    // Internal check only for audit telemetry; never exposed before server-side OTP verification
    await userRepository.findByMobileCandidates(challenge.canonicalMobile);

    let deliveryChannel = "LOCAL_DEV_PREVIEW";
    if (smsConfigured && String(process.env.NODE_ENV || "").toLowerCase() !== "test") {
      await notifications.sendNotification({
        channel: NotificationChannel.SMS,
        recipient: challenge.canonicalMobile,
        templateKey: "APPOINTMENT_UPDATE",
        variables: { referenceCode: "OTP", hospitalName: "CareSphere", status: "VERIFICATION" },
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
      { maskedMobile: challenge.maskedMobile, deliveryChannel }
    );

    const payload = {
      challengeId: challenge.challengeId,
      maskedMobile: challenge.maskedMobile,
      expiresInSeconds: challenge.expiresInSeconds,
      deliveryChannel,
      ...(!isProduction && deliveryChannel === "LOCAL_DEV_PREVIEW" ? { devOtpPreview: challenge.otp } : {})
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

    if (!fullName || !address || typeof password !== "string" || password.length < 6) {
      return error(res, "Full name, address, and a password of at least 6 characters are required.", 400);
    }

    const existing = await userRepository.findDuplicateUser({ mobile: tokenCheck.canonicalMobile, email });
    if (existing) {
      return error(res, "An account with this mobile number or email already exists. Please sign in instead.", 409);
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
      email,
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

module.exports = {
  register,
  login,
  me,
  logout,
  requestMobileOtp,
  verifyMobileOtp,
  verifyRegistrationAadhaar,
  completeOtpRegistration,
  resetPasswordWithOtp
};
