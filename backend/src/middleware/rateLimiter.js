const { error } = require("../utils/response");

/**
 * Extracts normalized client network source identifier without trusting spoofable headers arbitrarily.
 */
function getClientSource(req) {
  return req.ip || req.socket?.remoteAddress || "unknown-source";
}

/**
 * Creates an in-memory fixed-window rate limiter middleware.
 * Supports primary composite keying (e.g., authenticated user + source) and an optional
 * higher-threshold source-only safety net so shared hospital NATs do not lock out other clinicians.
 */
function createRateLimiter({
  windowMs = 15 * 60 * 1000,
  max = 5,
  keyGenerator,
  sourceMax = null,
  message = "Too many requests. Please wait before trying again."
} = {}) {
  const buckets = new Map();
  const sourceBuckets = new Map();

  function checkBucket(storeMap, key, limit, now) {
    let entry = storeMap.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      storeMap.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, limit - entry.count);
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

    return {
      exceeded: entry.count > limit,
      remaining,
      resetAt: entry.resetAt,
      retryAfterSeconds
    };
  }

  function middleware(req, res, next) {
    const now = Date.now();
    const source = getClientSource(req);
    const primaryKey = keyGenerator
      ? keyGenerator(req, source)
      : `user:${req.user?.id || "anon"}|src:${source}`;

    const primary = checkBucket(buckets, primaryKey, max, now);

    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(primary.remaining));
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(primary.resetAt / 1000)));

    if (primary.exceeded) {
      res.setHeader("Retry-After", String(primary.retryAfterSeconds));
      return error(res, message, 429);
    }

    if (typeof sourceMax === "number" && sourceMax > 0) {
      const sourceResult = checkBucket(sourceBuckets, `src:${source}`, sourceMax, now);
      if (sourceResult.exceeded) {
        res.setHeader("Retry-After", String(sourceResult.retryAfterSeconds));
        return error(res, message, 429);
      }
    }

    return next();
  }

  middleware.reset = () => {
    buckets.clear();
    sourceBuckets.clear();
  };

  return middleware;
}

module.exports = {
  createRateLimiter,
  getClientSource
};
