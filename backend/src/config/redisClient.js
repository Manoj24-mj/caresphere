const net = require("node:net");
const tls = require("node:tls");
const { URL } = require("node:url");

/**
 * Validates REDIS_URL cleanly without logging passwords or DSNs.
 */
function parseRedisConfig(env = process.env) {
  const raw = typeof env.REDIS_URL === "string" ? env.REDIS_URL.trim() : "";
  if (!raw) {
    return { configured: false, reason: "REDIS_URL is not configured." };
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { configured: false, invalid: true, reason: "REDIS_URL is malformed." };
  }

  if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
    return { configured: false, invalid: true, reason: "REDIS_URL must use redis:// or rediss:// protocol." };
  }

  const isProd = String(env.NODE_ENV || "").toLowerCase() === "production";
  const requireTls = isProd && String(env.REDIS_TLS_REQUIRED || "true").toLowerCase() !== "false";
  if (requireTls && parsed.protocol !== "rediss:") {
    return { configured: false, invalid: true, reason: "Production Redis connections require TLS (rediss://)." };
  }

  const dbSegment = parsed.pathname && parsed.pathname !== "/" ? Number(parsed.pathname.slice(1)) : 0;
  return {
    configured: true,
    tls: parsed.protocol === "rediss:",
    host: parsed.hostname || "127.0.0.1",
    port: Number(parsed.port || 6379),
    username: parsed.username ? decodeURIComponent(parsed.username) : null,
    password: parsed.password ? decodeURIComponent(parsed.password) : null,
    db: Number.isInteger(dbSegment) && dbSegment >= 0 ? dbSegment : 0,
    connectTimeoutMs: Number(env.REDIS_CONNECT_TIMEOUT_MS || 2500),
    commandTimeoutMs: Number(env.REDIS_COMMAND_TIMEOUT_MS || 2000)
  };
}

function encodeRespCommand(args) {
  const chunks = [`*${args.length}\r\n`];
  for (const arg of args) {
    const buf = Buffer.from(String(arg), "utf8");
    chunks.push(`$${buf.length}\r\n`);
    chunks.push(buf.toString("binary"));
    chunks.push("\r\n");
  }
  return Buffer.from(chunks.join(""), "binary");
}

function parseRespReply(buffer, offset = 0) {
  if (offset >= buffer.length) return null;
  const prefix = String.fromCharCode(buffer[offset]);
  const lineEnd = buffer.indexOf("\r\n", offset);
  if (lineEnd === -1) return null;

  const line = buffer.slice(offset + 1, lineEnd).toString("utf8");
  if (prefix === "+") return { value: line, nextOffset: lineEnd + 2 };
  if (prefix === "-") return { value: new Error(line), isError: true, nextOffset: lineEnd + 2 };
  if (prefix === ":") return { value: Number(line), nextOffset: lineEnd + 2 };

  if (prefix === "$") {
    const len = Number(line);
    if (len === -1) return { value: null, nextOffset: lineEnd + 2 };
    const start = lineEnd + 2;
    const end = start + len;
    if (buffer.length < end + 2) return null;
    return { value: buffer.slice(start, end).toString("utf8"), nextOffset: end + 2 };
  }

  if (prefix === "*") {
    const count = Number(line);
    if (count === -1) return { value: null, nextOffset: lineEnd + 2 };
    const arr = [];
    let cursor = lineEnd + 2;
    for (let i = 0; i < count; i++) {
      const item = parseRespReply(buffer, cursor);
      if (!item) return null;
      arr.push(item.isError ? item.value : item.value);
      cursor = item.nextOffset;
    }
    return { value: arr, nextOffset: cursor };
  }

  throw new Error("Unsupported RESP reply prefix");
}

/**
 * Lightweight zero-dependency RESP2 client over Node net/tls sockets for health & atomic rate limits.
 * Does not persist PHI, medical records, Aadhaar data, or credentials.
 */
class RedisRespClient {
  constructor(config) {
    this.config = config;
  }

  async sendCommands(commands) {
    if (!this.config?.configured) {
      throw new Error(this.config?.reason || "Redis is not configured.");
    }

    const { host, port, tls: useTls, username, password, db, connectTimeoutMs, commandTimeoutMs } = this.config;
    const preamble = [];
    if (password) {
      preamble.push(username ? ["AUTH", username, password] : ["AUTH", password]);
    }
    if (db > 0) {
      preamble.push(["SELECT", String(db)]);
    }
    const allCommands = [...preamble, ...commands];

    return new Promise((resolve, reject) => {
      let settled = false;
      let recvBuffer = Buffer.alloc(0);
      const replies = [];
      const socket = useTls
        ? tls.connect({ host, port, servername: host, rejectUnauthorized: true })
        : net.createConnection({ host, port });

      const timeoutTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          socket.destroy();
          reject(new Error("Redis connection/command timed out."));
        }
      }, connectTimeoutMs + commandTimeoutMs);
      if (typeof timeoutTimer.unref === "function") timeoutTimer.unref();

      const finish = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutTimer);
        socket.destroy();
        if (err) reject(err);
        else resolve(val);
      };

      socket.once("error", (err) => finish(err));

      socket.once("connect", () => {
        try {
          const payload = Buffer.concat(allCommands.map(cmd => encodeRespCommand(cmd)));
          socket.write(payload);
        } catch (err) {
          finish(err);
        }
      });

      socket.on("data", (chunk) => {
        recvBuffer = Buffer.concat([recvBuffer, chunk]);
        try {
          let parsed;
          while ((parsed = parseRespReply(recvBuffer, 0)) !== null) {
            recvBuffer = recvBuffer.slice(parsed.nextOffset);
            replies.push(parsed);
            if (replies.length === allCommands.length) {
              const userReplies = replies.slice(preamble.length);
              const firstErr = replies.find(r => r.isError);
              if (firstErr) {
                return finish(firstErr.value);
              }
              return finish(null, userReplies.map(r => r.value));
            }
          }
        } catch (err) {
          finish(err);
        }
      });

      socket.once("close", () => {
        if (!settled) {
          finish(new Error("Redis socket closed unexpectedly before reply completed."));
        }
      });
    });
  }

  async ping() {
    const [res] = await this.sendCommands([["PING"]]);
    return res === "PONG";
  }

  async get(key) {
    const [val] = await this.sendCommands([["GET", key]]);
    return val ?? null;
  }

  async setEx(key, ttlSeconds, value) {
    const safeTtl = Math.max(1, Math.ceil(Number(ttlSeconds) || 1));
    const [res] = await this.sendCommands([["SET", key, String(value), "EX", String(safeTtl)]]);
    return res === "OK";
  }

  async del(key) {
    const [deleted] = await this.sendCommands([["DEL", key]]);
    return Number(deleted || 0);
  }

  async delMany(keys) {
    const list = Array.isArray(keys) ? keys.filter(Boolean) : [];
    if (list.length === 0) return 0;
    const [deleted] = await this.sendCommands([["DEL", ...list]]);
    return Number(deleted || 0);
  }

  /**
   * Atomically reads and deletes a key in one MULTI/EXEC transaction for strict single-use semantics.
   */
  async consumeKey(key) {
    const replies = await this.sendCommands([
      ["MULTI"],
      ["GET", key],
      ["DEL", key],
      ["EXEC"]
    ]);
    const execResult = replies[3];
    if (!Array.isArray(execResult) || execResult.length < 2) {
      throw new Error("Redis MULTI/EXEC consumeKey failed.");
    }
    return {
      value: execResult[0] ?? null,
      deleted: Number(execResult[1] || 0)
    };
  }

  /**
   * Atomically increments rate counter and sets TTL on first hit via MULTI/EXEC pipeline.
   */
  async incrementWindow(key, windowMs, now = Date.now()) {
    const replies = await this.sendCommands([
      ["MULTI"],
      ["INCR", key],
      ["PTTL", key],
      ["EXEC"]
    ]);
    const execResult = replies[3];
    if (!Array.isArray(execResult) || execResult.length < 2) {
      throw new Error("Redis MULTI/EXEC failed.");
    }
    const count = Number(execResult[0]);
    let pttl = Number(execResult[1]);
    if (pttl < 0) {
      await this.sendCommands([["PEXPIRE", key, String(windowMs)]]);
      pttl = windowMs;
    }
    return {
      count,
      resetAt: now + Math.max(1, pttl)
    };
  }
}

const { createClient: createOfficialRedisClient } = require("redis");

let singletonEntry = null;

/**
 * Creates or returns a single managed official `redis` client instance for the configured REDIS_URL.
 * Never logs connection URLs or passwords and handles disconnects/reconnects cleanly.
 */
function getManagedRedisState(env = process.env, { createClientImpl = createOfficialRedisClient } = {}) {
  const cfg = parseRedisConfig(env);
  if (!cfg.configured) {
    return {
      configured: false,
      invalid: Boolean(cfg.invalid),
      reason: cfg.reason || "REDIS_URL is not configured.",
      client: null,
      ready: false
    };
  }

  const signature = `${cfg.tls ? "rediss" : "redis"}://${cfg.host}:${cfg.port}/${cfg.db}`;
  if (singletonEntry && singletonEntry.signature === signature && singletonEntry.client) {
    return singletonEntry;
  }

  const entry = {
    configured: true,
    invalid: false,
    signature,
    client: null,
    ready: false,
    everConnected: false,
    connectingPromise: null,
    lastError: null
  };

  const client = createClientImpl({
    url: env.REDIS_URL.trim(),
    socket: {
      connectTimeout: cfg.connectTimeoutMs,
      ...(cfg.tls ? { tls: true, rejectUnauthorized: true } : {}),
      reconnectStrategy: (retries) => {
        if (!entry.everConnected && retries >= 1) return false;
        if (retries > 10) return false;
        return Math.min(retries * 200, 3000);
      }
    }
  });
  entry.client = client;

  client.on("ready", () => {
    entry.ready = true;
    entry.everConnected = true;
    entry.lastError = null;
  });
  client.on("end", () => {
    entry.ready = false;
  });
  client.on("reconnecting", () => {
    entry.ready = false;
  });
  client.on("error", (err) => {
    entry.ready = false;
    entry.lastError = err?.message || "Redis connection error";
  });

  singletonEntry = entry;
  return entry;
}

async function ensureSharedRedisConnected(env = process.env, opts = {}) {
  const state = getManagedRedisState(env, opts);
  if (!state.configured || !state.client) {
    const err = new Error(state.reason || "Redis is not configured.");
    err.code = "REDIS_UNAVAILABLE";
    throw err;
  }
  if (state.client.isReady || state.ready) {
    return state.client;
  }
  if (!state.connectingPromise) {
    state.connectingPromise = state.client
      .connect()
      .then(() => {
        state.ready = true;
        return state.client;
      })
      .finally(() => {
        state.connectingPromise = null;
      });
  }
  await state.connectingPromise;
  return state.client;
}

async function checkOfficialRedisHealth(env = process.env, opts = {}) {
  const state = getManagedRedisState(env, opts);
  if (!state.configured) {
    return {
      configured: false,
      connected: false,
      status: state.invalid ? "MISCONFIGURED" : "NOT_CONFIGURED",
      reason: state.reason
    };
  }
  const start = Date.now();
  try {
    const client = await ensureSharedRedisConnected(env, opts);
    const pong = await client.ping();
    return {
      configured: true,
      connected: pong === "PONG",
      status: pong === "PONG" ? "CONNECTED" : "UNAVAILABLE",
      latencyMs: Date.now() - start
    };
  } catch (err) {
    return {
      configured: true,
      connected: false,
      status: "UNAVAILABLE",
      reason: err?.message || "Redis ping failed",
      latencyMs: Date.now() - start
    };
  }
}

async function closeSharedRedisClient() {
  if (!singletonEntry || !singletonEntry.client) return;
  const active = singletonEntry;
  singletonEntry = null;
  try {
    if (active.client.isOpen) {
      await active.client.quit();
    }
  } catch {
    try {
      active.client.disconnect?.();
    } catch {}
  }
}

module.exports = {
  parseRedisConfig,
  RedisRespClient,
  encodeRespCommand,
  parseRespReply,
  getManagedRedisState,
  ensureSharedRedisConnected,
  checkOfficialRedisHealth,
  closeSharedRedisClient
};
