const express = require("express");
const router = express.Router();
const userController = require("../controllers/userController");
const { authenticate } = require("../middleware/auth");
const { createRateLimiter } = require("../middleware/rateLimiter");

const passwordChangeRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyGenerator: (req, source) => `pwd-change:${req.user?.id || "anon"}:${source}`,
  message: "Too many password change attempts. Please wait before trying again."
});

router.get("/me", authenticate, userController.getProfile);
router.patch("/me", authenticate, userController.updateProfile);
router.patch("/me/password", authenticate, passwordChangeRateLimiter, userController.changePassword);
router.post("/me/privacy-ack", authenticate, userController.acknowledgePrivacyPolicy);

router.get("/profile", authenticate, userController.getProfile);
router.put("/profile", authenticate, userController.updateProfile);

router.rateLimiters = {
  passwordChangeRateLimiter
};

module.exports = router;
