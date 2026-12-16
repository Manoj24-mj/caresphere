const { error } = require("../utils/response");
const { parseRedisConfig, RedisRespClient } = require("../config/redisClient");

/**
 * Extracts normalized client network source identifier without trusting spoofable headers arbitrarily.
 */
function getClientSource(req) {
  return req.ip || req.socket?.remoteAddress || "unknown-source";
}

class RedisRateLimitUnavailableError extends Error {
  constructor(message = "Distributed rate limiter unavailable") {
    super(message);
    this.name = "RedisRateLimitUnavailableError";
    this.statusCode = 503;
  }
}

/**
 * In-memory fixed-window rate limit store (single-node dev/test fallback).
 */
class MemoryRateLimitStore {
  constructor(maxEntries = 10000) {
    this.store = new Map();
    this.maxEntries = maxEntries;
  }

  _prune(now) {
    for (const [k, v] of this.store.entries()) {
      if (!v || now >= v.resetAt) {
        this.store.delete(k);
      }
    }
    if (this.store.size >= this.maxEntries) {
      // Evict lowest-count entries first so high-count / rate-limited keys are preserved against flooding
      const candidates = Array.from(this.store.entries()).sort((a, b) => {
        const countDiff = (a[1]?.count || 0) - (b[1]?.count || 0);
        if (countDiff !== 0) return countDiff;
        return (a[1]?.resetAt || 0) - (b[1]?.resetAt || 0);
      });
      for (const [k] of candidates) {
        if (this.store.size < this.maxEntries) break;
        this.store.delete(k);
      }
    }
  }

  async increment(key, windowMs, now = Date.now()) {
    let entry = this.store.get(key);
    if (!entry || now >= entry.resetAt) {
      if (!entry && this.store.size >= this.maxEntries) {
        this._prune(now);
      }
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
 * Shared Redis rate limit store with explicit fail-closed vs degraded-memory outage policy.
 */
class RedisRateLimitStore {
  constructor({
    client = null,
    config = null,
    env = process.env,
    failPolicy = null,
    fallbackStore = null
  } = {}) {
    this.config = config || parseRedisConfig(env);
    this.client = client || (this.config.configured ? new RedisRespClient(this.config) : null);
    this.failPolicy = failPolicy || env.REDIS_FAIL_POLICY || (String(env.NODE_ENV || "").toLowerCase() === "production" ? "fail_closed" : "degraded_memory");
    this.fallbackStore = fallbackStore || new MemoryRateLimitStore();
    this.keyPrefix = this.config.keyPrefix || env.REDIS_KEY_PREFIX || "caresphere:rl:";
    this.isTestNamespace =
      String(env.NODE_ENV || "").toLowerCase() === "test" &&
      String(this.keyPrefix || "").startsWith("caresphere:test:");
    this.trackedKeys = new Set();
  }

  async increment(key, windowMs, now = Date.now()) {
    if (!this.client || this.config.invalid) {
      if (this.failPolicy === "fail_closed") {
        throw new RedisRateLimitUnavailableError(
          this.config.reason || "Shared Redis rate limiter is required by policy but unavailable."
        );
      }
      return this.fallbackStore.increment(key, windowMs, now);
    }

    try {
      const fullKey = `${this.keyPrefix}${key}`;
      if (this.isTestNamespace && this.trackedKeys.size < 5000) {
        this.trackedKeys.add(fullKey);
      }
      return await this.client.incrementWindow(fullKey, windowMs, now);
    } catch (err) {
      if (this.failPolicy === "fail_closed") {
        throw new RedisRateLimitUnavailableError(`Shared Redis rate limiter unreachable: ${err.message}`);
      }
      return this.fallbackStore.increment(key, windowMs, now);
    }
  }

  async reset() {
    await this.fallbackStore.reset();
    if (this.client && this.isTestNamespace && this.trackedKeys.size > 0) {
      const keysToDelete = Array.from(this.trackedKeys);
      this.trackedKeys.clear();
      if (typeof this.client.delMany === "function") {
        await this.client.delMany(keysToDelete).catch(() => {});
      } else {
        for (const k of keysToDelete) {
          await this.client.del(k).catch(() => {});
        }
      }
    }
  }
}

/**
 * Pluggable rate limiter middleware supporting shared stores (RedisRespClient via REDIS_URL)
 * alongside bounded MemoryRateLimitStore for local single-node dev/test environments.
 */
function createRateLimiter({
  windowMs = 15 * 60 * 1000,
  max = 5,
  keyGenerator,
  sourceMax = null,
  store = null,
  env = process.env,
  message = "Too many requests. Please wait before trying again."
} = {}) {
  const isProd = String(env.NODE_ENV || "").toLowerCase() === "production";
  const allowDegraded = String(env.REDIS_ALLOW_DEGRADED_MEMORY || "false").toLowerCase() === "true";
  const explicitPolicy = String(env.REDIS_FAIL_POLICY || (isProd ? "fail_closed" : "degraded_memory")).toLowerCase();
  const effectivePolicy = allowDegraded ? "degraded_memory" : explicitPolicy;
  const redisCfg = !store ? parseRedisConfig(env) : { configured: false };

  // In production, never silently fall back to per-process memory when Redis is missing unless explicitly allowed.
  const useRedisStore = Boolean(
    store instanceof RedisRateLimitStore ||
    (!store && (redisCfg.configured || (isProd && effectivePolicy === "fail_closed")))
  );

  const primaryStore = store || (useRedisStore
    ? new RedisRateLimitStore({ config: redisCfg, env, failPolicy: effectivePolicy })
    : new MemoryRateLimitStore());
  const sourceStore = !store && useRedisStore
    ? new RedisRateLimitStore({ config: redisCfg, env, failPolicy: effectivePolicy })
    : new MemoryRateLimitStore();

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
      if (err instanceof RedisRateLimitUnavailableError) {
        return error(res, err.message, 503);
      }
      return next(err);
    }
  }

  middleware.reset = () => Promise.all([
    Promise.resolve(primaryStore.reset()),
    Promise.resolve(sourceStore.reset())
  ]);

  middleware.storeType = store
    ? (store instanceof RedisRateLimitStore ? "redis" : "memory")
    : (useRedisStore ? (redisCfg.configured ? "redis" : "redis_required_fail_closed") : "memory");

  return middleware;
}

module.exports = {
  MemoryRateLimitStore,
  RedisRateLimitStore,
  RedisRateLimitUnavailableError,
  createRateLimiter,
  getClientSource
};
