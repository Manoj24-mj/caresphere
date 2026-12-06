const crypto = require("node:crypto");
const express = require("express");
const router = express.Router();
const authController = require("../controllers/authController");
const { authenticate } = require("../middleware/auth");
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

router.post("/register", registerRateLimiter, authController.register);
router.post("/login", loginRateLimiter, authController.login);
router.get("/me", authenticate, authController.me);
router.post("/logout", authenticate, authController.logout);

router.rateLimiters = {
  loginRateLimiter,
  registerRateLimiter
};

module.exports = router;
