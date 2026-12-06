const express = require("express");
const router = express.Router();
const chatController = require("../controllers/chatController");
const { createRateLimiter } = require("../middleware/rateLimiter");

const chatRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  keyGenerator: (_req, source) => `chat-query:${source}`,
  message: "Too many assistant queries. Please wait a moment before sending another message."
});

router.post("/", chatRateLimiter, chatController.handleChatQuery);

router.rateLimiters = {
  chatRateLimiter
};

module.exports = router;
