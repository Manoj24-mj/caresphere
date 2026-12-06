const { error } = require("../utils/response");

/**
 * Extracts normalized client network source identifier without trusting spoofable headers arbitrarily.
 */
function getClientSource(req) {
  return req.ip || req.socket?.remoteAddress || "unknown-source";
}

/**
 * In-memory fixed-window rate limit store (single-node dev/test fallback).
 */
class MemoryRateLimitStore {
  constructor() {
    this.store = new Map();
  }

  async increment(key, windowMs, now = Date.now()) {
    let entry = this.store.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      this.store.set(key, entry);
    }
    entry.count += 1;
    return {
      count: entry.count,
      resetAt: entry.resetAt
    };
  }

  async reset() {
    this.store.clear();
  }
}

/**
 * Pluggable rate limiter middleware supporting shared stores (e.g. Redis adapter via REDIS_URL)
 * alongside local MemoryRateLimitStore for single-node environments.
 */
function createRateLimiter({
  windowMs = 15 * 60 * 1000,
  max = 5,
  keyGenerator,
  sourceMax = null,
  store = null,
  message = "Too many requests. Please wait before trying again."
} = {}) {
  const primaryStore = store || new MemoryRateLimitStore();
  const sourceStore = new MemoryRateLimitStore();

  async function middleware(req, res, next) {
    try {
      const now = Date.now();
      const source = getClientSource(req);
      const primaryKey = keyGenerator
        ? keyGenerator(req, source)
        : `user:${req.user?.id || "anon"}|src:${source}`;

      const primary = await primaryStore.increment(primaryKey, windowMs, now);
      const remaining = Math.max(0, max - primary.count);
      const retryAfterSeconds = Math.max(1, Math.ceil((primary.resetAt - now) / 1000));

      res.setHeader("X-RateLimit-Limit", String(max));
      res.setHeader("X-RateLimit-Remaining", String(remaining));
      res.setHeader("X-RateLimit-Reset", String(Math.ceil(primary.resetAt / 1000)));

      if (primary.count > max) {
        res.setHeader("Retry-After", String(retryAfterSeconds));
        return error(res, message, 429);
      }

      if (typeof sourceMax === "number" && sourceMax > 0) {
        const srcEntry = await sourceStore.increment(`src:${source}`, windowMs, now);
        if (srcEntry.count > sourceMax) {
          const srcRetryAfter = Math.max(1, Math.ceil((srcEntry.resetAt - now) / 1000));
          res.setHeader("Retry-After", String(srcRetryAfter));
          return error(res, message, 429);
        }
      }

      return next();
    } catch (err) {
      return next(err);
    }
  }

  middleware.reset = () => {
    primaryStore.reset();
    sourceStore.reset();
  };

  middleware.storeType = process.env.REDIS_URL && store ? "redis" : "memory";

  return middleware;
}

module.exports = {
  MemoryRateLimitStore,
  createRateLimiter,
  getClientSource
};
