const crypto = require("node:crypto");
const express = require("express");
const router = express.Router();
const authController = require("../controllers/authController");
const { authenticate, authorizeRoles } = require("../middleware/auth");
const { createRateLimiter } = require("../middleware/rateLimiter");

function normalizeLoginKey(req, source) {
  const raw = String(req.body?.identifier || req.body?.mobile || req.body?.email || "unknown").trim().toLowerCase();
  const digest = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16);
  return `auth-login:${source}:${digest}`;
}

const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  sourceMax: 50,
  keyGenerator: normalizeLoginKey,
  message: "Too many authentication attempts. Please wait before trying again."
});

const registerRateLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 10,
  keyGenerator: (_req, source) => `auth-register:${source}`,
  message: "Too many registration attempts from this network source. Please wait before trying again."
});

const otpRequestRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  sourceMax: 20,
  keyGenerator: normalizeLoginKey,
  message: "Too many OTP requests. Please wait before requesting another verification code."
});

const otpVerifyRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 6,
  sourceMax: 50,
  keyGenerator: (req, source) => {
    const cid = String(req.body?.challengeId || normalizeLoginKey(req, source)).trim();
    const digest = crypto.createHash("sha256").update(cid).digest("hex").slice(0, 16);
    return `auth-otp-verify:${source}:${digest}`;
  },
  message: "Too many OTP verification attempts. Please request a new code."
});

const otpResendRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 6,
  sourceMax: 50,
  keyGenerator: (req, source) => {
    const cid = String(req.body?.challengeId || normalizeLoginKey(req, source)).trim();
    const digest = crypto.createHash("sha256").update(cid).digest("hex").slice(0, 16);
    return `auth-otp-resend:${source}:${digest}`;
  },
  message: "Too many OTP resend requests. Please wait before requesting another verification code."
});

router.post("/register", registerRateLimiter, authController.register);
router.post("/login", loginRateLimiter, authController.login);
router.post("/verify-otp", otpVerifyRateLimiter, authController.verifyLoginEmailOtp);
router.post("/resend-otp", otpResendRateLimiter, authController.resendLoginEmailOtp);
router.post("/otp/request", otpRequestRateLimiter, authController.requestMobileOtp);
router.post("/otp/verify", otpVerifyRateLimiter, authController.verifyMobileOtp);
router.post("/password/reset", otpVerifyRateLimiter, authController.resetPasswordWithOtp);
router.post("/aadhaar/verify-kyc", otpVerifyRateLimiter, authController.verifyRegistrationAadhaar);
router.post("/otp/complete-registration", registerRateLimiter, authController.completeOtpRegistration);
router.post(
  "/admin/register-role-account",
  authenticate,
  authorizeRoles("ADMINISTRATOR"),
  registerRateLimiter,
  authController.provisionRoleAccount
);
router.get("/me", authenticate, authController.me);
router.post("/logout", authenticate, authController.logout);

router.rateLimiters = {
  loginRateLimiter,
  registerRateLimiter,
  otpRequestRateLimiter,
  otpVerifyRateLimiter,
  otpResendRateLimiter
};

module.exports = router;
