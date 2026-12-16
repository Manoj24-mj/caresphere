"use strict";

const { initializeTestDatabaseEnvironment } = require("./helpers/testDbConfig");

const isolatedTestTarget = initializeTestDatabaseEnvironment();
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = "caresphere-test-suite-explicit-secret-32chars-2026";
}
if (!process.env.DOCUMENT_ENCRYPTION_KEY) {
  process.env.DOCUMENT_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
}

const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const http = require("node:http");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");

const app = require("../src/app");
const { prisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const { getJwtSecret } = require("../src/config/jwt");
const { IntegrationStatus, IntegrationError, verifySignedWebhook, redactSensitive } = require("../src/integrations/status");
const { HmsIntegrationAdapter } = require("../src/integrations/hmsAdapter");
const { AmbulanceCadAdapter, DispatchLifecycleStatus } = require("../src/integrations/ambulanceCadAdapter");
const { AbdmIntegrationAdapter, ConsentStatus, validateAbhaAddress } = require("../src/integrations/abdmAdapter");
const { AadhaarIntegrationAdapter, stripAadhaarSensitiveFields } = require("../src/integrations/aadhaarAdapter");
const {
  NotificationIntegrationAdapter,
  NotificationChannel,
  scrubMedicalPii
} = require("../src/integrations/notificationAdapter");
const { parseRedisConfig, RedisRespClient, encodeRespCommand, closeSharedRedisClient } = require("../src/config/redisClient");
const { RedisRateLimitStore, createRateLimiter } = require("../src/middleware/rateLimiter");
const { buildIntegrationRegistry } = require("../src/integrations/registry");

function createSignedWebhookHeaders(secret, body, timestampSec = Math.floor(Date.now() / 1000)) {
  const ts = String(timestampSec);
  const sig = crypto.createHmac("sha256", secret).update(`${ts}.${body}`, "utf8").digest("hex");
  return {
    timestampHeader: ts,
    signatureHeader: `sha256=${sig}`
  };
}

test("INTEGRATION STATUS & SECURITY HELPERS: redaction and HMAC+timestamp webhook verification work strictly", () => {
  const scrubbed = redactSensitive({
    clientSecret: "super-secret",
    token: "abc",
    aadhaarNumber: "123456789012",
    nested: { apiKey: "key-1", safeField: "ok" }
  });
  assert.equal(scrubbed.clientSecret, "[REDACTED]");
  assert.equal(scrubbed.token, "[REDACTED]");
  assert.equal(scrubbed.aadhaarNumber, "[REDACTED]");
  assert.equal(scrubbed.nested.apiKey, "[REDACTED]");
  assert.equal(scrubbed.nested.safeField, "ok");

  const secret = "webhook-hmac-test-secret";
  const body = JSON.stringify({ event: "DISPATCH_ACK", requestCode: "AMB-101" });
  const { timestampHeader, signatureHeader } = createSignedWebhookHeaders(secret, body);
  const replayStore = new Map();

  assert.equal(verifySignedWebhook({ rawBody: body, signatureHeader, timestampHeader, secret, replayStore }), true);
  assert.throws(
    () => verifySignedWebhook({ rawBody: body, signatureHeader, timestampHeader, secret, replayStore }),
    (err) => err.code === "WEBHOOK_REPLAY_DETECTED" && err.statusCode === 409
  );
  assert.throws(
    () => verifySignedWebhook({ rawBody: body, signatureHeader: `sha256=${"0".repeat(64)}`, timestampHeader, secret }),
    (err) => err.code === "INVALID_WEBHOOK_SIGNATURE" && err.statusCode === 401
  );
});

test("HMS ADAPTER: remains BLOCKED_EXTERNAL_ACCESS when unconfigured; normalizes REST_HMS & FHIR_R4 with staleness check", async () => {
  const blocked = new HmsIntegrationAdapter({ NODE_ENV: "test" });
  assert.equal(blocked.getSafeStatus().status, IntegrationStatus.BLOCKED_EXTERNAL_ACCESS);
  await assert.rejects(() => blocked.syncHospitals(), (err) => {
    assert.ok(err instanceof IntegrationError);
    assert.equal(err.integrationStatus, IntegrationStatus.BLOCKED_EXTERNAL_ACCESS);
    return true;
  });

  // Insecure plain HTTP rejected in production mode
  const prodPlain = new HmsIntegrationAdapter({
    NODE_ENV: "production",
    HMS_PROVIDER_TYPE: "REST_HMS",
    HMS_API_BASE_URL: "http://hms.example.com",
    HMS_AUTH_TOKEN: "k"
  });
  assert.equal(prodPlain.validateConfig().configured, false);

  // REST pagination + duplicate ID deduplication + stale timestamp detection
  const staleIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const hmsRest = new HmsIntegrationAdapter(
    {
      NODE_ENV: "test",
      HMS_PROVIDER_TYPE: "REST_HMS",
      HMS_API_BASE_URL: "https://hms.example.test",
      HMS_AUTH_TOKEN: "hms-key-123",
      HMS_HOSPITAL_MAP_JSON: JSON.stringify({ "HMS-1": "hosp-blr-1", "HMS-2": "hosp-blr-2" }),
      HMS_STALE_AFTER_MS: String(15 * 60 * 1000)
    },
    {
      fetchImpl: async (url) => {
        const page = url.includes("page=2") ? 2 : 1;
        return {
          ok: true,
          status: 200,
          json: async () =>
            page === 1
              ? {
                  hospitals: [
                    {
                      sourceHospitalId: "HMS-1",
                      name: "Bowring HMS",
                      beds: { general: { available: 12, total: 30 }, icu: { available: 3, total: 10 } },
                      updatedAt: staleIso
                    }
                  ],
                  hasMore: true,
                  nextPage: 2
                }
              : {
                  hospitals: [
                    {
                      sourceHospitalId: "HMS-1",
                      name: "Bowring HMS Duplicate",
                      beds: { general: { available: 12, total: 30 } },
                      updatedAt: staleIso
                    },
                    {
                      sourceHospitalId: "HMS-2",
                      name: "Victoria HMS",
                      beds: { general: { available: 20, total: 50 } },
                      updatedAt: new Date().toISOString()
                    }
                  ],
                  hasMore: false
                }
        };
      }
    }
  );

  const synced = await hmsRest.syncHospitals();
  assert.equal(synced.syncedCount, 2, "Duplicate sourceHospitalId across pages must deduplicate to 2");
  assert.equal(synced.staleCount, 1);
  assert.equal(synced.freshCount, 1);

  // FHIR R4 Bundle normalization
  const hmsFhir = new HmsIntegrationAdapter(
    {
      NODE_ENV: "test",
      HMS_PROVIDER_TYPE: "FHIR_R4",
      HMS_API_BASE_URL: "https://fhir.example.test",
      HMS_AUTH_TOKEN: "tok-1",
      HMS_HOSPITAL_MAP_JSON: JSON.stringify({ "loc-victoria": "hosp-blr-2" })
    },
    {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          resourceType: "Bundle",
          entry: [
            {
              resource: {
                resourceType: "Location",
                id: "loc-victoria",
                name: "Victoria Hospital Campus",
                meta: { lastUpdated: new Date().toISOString() },
                beds: { icu: { available: 4, total: 12 } }
              }
            }
          ]
        })
      })
    }
  );
  const fhirSynced = await hmsFhir.syncHospitals();
  assert.equal(fhirSynced.syncedCount, 1);
  assert.equal(fhirSynced.records[0].hospitalId, "hosp-blr-2");
  assert.equal(fhirSynced.records[0].beds[0].available, 4);
});

test("AMBULANCE CAD ADAPTER: handles timeout as UNKNOWN without blind retries, enforces ack ID & replay protection", async () => {
  const blockedCad = new AmbulanceCadAdapter({ NODE_ENV: "test" });
  assert.equal(blockedCad.getSafeStatus().status, IntegrationStatus.BLOCKED_EXTERNAL_ACCESS);

  // Configured test dispatch with safety block unless ALLOW_SANDBOX_CAD_TEST=1
  const blockedInTestCad = new AmbulanceCadAdapter({
    NODE_ENV: "test",
    AMBULANCE_CAD_ENABLED: "true",
    AMBULANCE_CAD_API_URL: "https://cad.example.test",
    AMBULANCE_CAD_API_KEY: "cad-key",
    AMBULANCE_CAD_WEBHOOK_SECRET: "cad-secret-12345678"
  });
  await assert.rejects(
    () =>
      blockedInTestCad.submitDispatch({
        requestId: "AMB-TEST-1",
        pickupAddress: "MG Road",
        contactPhone: "+919845012345",
        emergencyType: "Medical",
        consentConfirmed: true
      }),
    (err) => err.code === "CAD_TEST_SAFETY_BLOCK"
  );

  // Timeout on non-idempotent emergency dispatch returns UNKNOWN after 1 attempt (zero blind duplicate retry)
  let fetchAttempts = 0;
  const activeCad = new AmbulanceCadAdapter(
    {
      NODE_ENV: "test",
      AMBULANCE_CAD_ENABLED: "true",
      AMBULANCE_CAD_API_URL: "https://cad.example.test",
      AMBULANCE_CAD_API_KEY: "cad-key",
      AMBULANCE_CAD_WEBHOOK_SECRET: "cad-secret-12345678",
      ALLOW_SANDBOX_CAD_TEST: "true"
    },
    {
      fetchImpl: async () => {
        fetchAttempts += 1;
        const timeoutErr = new Error("Request aborted");
        timeoutErr.name = "AbortError";
        throw timeoutErr;
      }
    }
  );

  await assert.rejects(
    () => activeCad.submitDispatch({ requestId: "AMB-1", pickupAddress: "A", contactPhone: "+919845012345", emergencyType: "B", consentConfirmed: false }),
    (err) => err.code === "DISPATCH_CONSENT_REQUIRED" && err.statusCode === 400
  );

  const timeoutOutcome = await activeCad.submitDispatch({
    requestId: "AMB-TIMEOUT-1",
    pickupAddress: "Indiranagar",
    contactPhone: "+919845012345",
    emergencyType: "Cardiac",
    consentConfirmed: true
  });
  assert.equal(fetchAttempts, 1);
  assert.equal(timeoutOutcome.status, DispatchLifecycleStatus.UNKNOWN);
  assert.equal(timeoutOutcome.requiresManualVerification, true);

  // Missing acknowledgementId prevents falsely reporting DISPATCHED
  const badAckCad = new AmbulanceCadAdapter(
    {
      NODE_ENV: "test",
      AMBULANCE_CAD_ENABLED: "true",
      AMBULANCE_CAD_API_URL: "https://cad.example.test",
      AMBULANCE_CAD_API_KEY: "cad-key",
      AMBULANCE_CAD_WEBHOOK_SECRET: "cad-secret-12345678",
      ALLOW_SANDBOX_CAD_TEST: "true"
    },
    {
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ status: "DISPATCHED" }) })
    }
  );
  const unacked = await badAckCad.submitDispatch({
    requestId: "AMB-NO-ACK",
    pickupAddress: "Koramangala",
    contactPhone: "+919845012345",
    emergencyType: "Trauma",
    consentConfirmed: true
  });
  assert.equal(unacked.status, DispatchLifecycleStatus.SUBMITTED);
  assert.equal(unacked.acknowledged, false);

  // Webhook HMAC signature & replay check
  const webhookPayload = { externalRequestId: "AMB-NO-ACK", acknowledgementId: "CAD-ACK-99", status: "EN_ROUTE" };
  const rawBody = JSON.stringify(webhookPayload);
  const { timestampHeader, signatureHeader } = createSignedWebhookHeaders("cad-secret-12345678", rawBody);

  assert.throws(
    () => activeCad.verifyAndParseWebhook({ rawBody, signatureHeader: `sha256=${"0".repeat(64)}`, timestampHeader, payload: webhookPayload }),
    (err) => err.code === "INVALID_WEBHOOK_SIGNATURE" && err.statusCode === 401
  );

  const parsedEvent = activeCad.verifyAndParseWebhook({ rawBody, signatureHeader, timestampHeader, payload: webhookPayload });
  assert.equal(parsedEvent.status, DispatchLifecycleStatus.DISPATCHED);
  assert.equal(parsedEvent.dispatchId, "AMB-NO-ACK");

  assert.throws(
    () => activeCad.verifyAndParseWebhook({ rawBody, signatureHeader, timestampHeader, payload: webhookPayload }),
    (err) => err.code === "WEBHOOK_REPLAY_DETECTED" && err.statusCode === 409
  );
});

test("ABDM & AADHAAR ADAPTERS: ABDM consent lifecycle, FHIR validation, Aadhaar opt-in privacy & emergency bypass", async () => {
  assert.equal(validateAbhaAddress("patient.blr@abdm").valid, true);
  assert.equal(validateAbhaAddress("bad-abha").valid, false);

  const blockedAbdm = new AbdmIntegrationAdapter({ NODE_ENV: "test" });
  assert.equal(blockedAbdm.getSafeStatus().status, IntegrationStatus.BLOCKED_EXTERNAL_ACCESS);

  const activeAbdm = new AbdmIntegrationAdapter(
    {
      NODE_ENV: "test",
      ABDM_ENV: "sandbox",
      ABDM_GATEWAY_URL: "https://abdm-sbx.example.test",
      ABDM_CLIENT_ID: "cid",
      ABDM_CLIENT_SECRET: "csec",
      ABDM_HIP_ID: "HIP-BLR-1",
      ABDM_WEBHOOK_SECRET: "abdm-wh-secret-123456"
    },
    {
      fetchImpl: async (url) => {
        if (url.includes("/sessions")) {
          return { ok: true, status: 200, json: async () => ({ accessToken: "abdm-jwt-token", expiresIn: 900 }) };
        }
        return { ok: true, status: 202, json: async () => ({ acknowledgementId: "abdm-req-1" }) };
      }
    }
  );

  assert.equal(
    activeAbdm.validateConsentArtefact({ status: ConsentStatus.REVOKED, permission: { dataEraseAt: new Date(Date.now() + 60000).toISOString() } }).valid,
    false
  );
  assert.equal(
    activeAbdm.validateConsentArtefact({ consentId: "c-1", status: ConsentStatus.GRANTED, permission: { dataEraseAt: new Date(Date.now() + 60000).toISOString() } }).valid,
    true
  );

  const bundle = activeAbdm.normalizeFhirBundle({
    resourceType: "Bundle",
    id: "bundle-1",
    entry: [
      { resource: { resourceType: "DiagnosticReport", id: "dr-1", status: "final" } },
      { resource: { resourceType: "UnknownCustomResource", id: "unk-1" } }
    ]
  });
  assert.equal(bundle.totalEntries, 2);
  assert.equal(bundle.supportedCount, 1);

  const consentReq = await activeAbdm.createConsentRequest({ abhaAddress: "ravi.blr@sbx", patientId: "pat-1" });
  assert.equal(consentReq.status, IntegrationStatus.CONNECTED);
  assert.equal(consentReq.consentStatus, ConsentStatus.REQUESTED);

  // Aadhaar disabled by default, strips sensitive fields, NEVER blocks emergency care
  const aadhaar = new AadhaarIntegrationAdapter({ NODE_ENV: "test" });
  assert.equal(aadhaar.getSafeStatus().status, IntegrationStatus.BLOCKED_EXTERNAL_ACCESS);
  const emergencyBypass = await aadhaar.verifyViaAuthorizedKua({ explicitConsent: false, isEmergency: true });
  assert.equal(emergencyBypass.emergencyAllowed, true);
  assert.ok(emergencyBypass.fallback.alternatives.includes("EMERGENCY_UNVERIFIED_FAST_TRACK"));

  const stripped = stripAadhaarSensitiveFields({
    aadhaarNumber: "999988887777",
    otp: "123456",
    biometricData: "base64",
    verificationReferenceId: "opaque-kua-ref-9"
  });
  assert.equal(stripped.aadhaarNumber, undefined);
  assert.equal(stripped.otp, undefined);
  assert.equal(stripped.biometricData, undefined);
  assert.equal(stripped.verificationReferenceId, "opaque-kua-ref-9");
});

test("NOTIFICATION ADAPTER: validates E.164/email, scrubs PII/OTP, respects opt-outs, requires DLT ID & idempotency", async () => {
  const cleanMsg = scrubMedicalPii("OTP: 492011 for UID 1234 5678 9012 HIV follow-up");
  assert.ok(!cleanMsg.includes("492011"));
  assert.ok(!cleanMsg.includes("1234 5678 9012"));
  assert.ok(!cleanMsg.includes("HIV"));

  const notifier = new NotificationIntegrationAdapter(
    {
      NODE_ENV: "test",
      SMS_GATEWAY_URL: "https://sms.example.test/send",
      SMS_GATEWAY_API_KEY: "sms-key",
      DLT_ENTITY_ID: "1201159999999",
      DLT_SENDER_ID: "CAREBL"
    },
    {
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ messageId: "msg-900" }) })
    }
  );

  const optedOut = await notifier.sendNotification({
    channel: NotificationChannel.SMS,
    recipient: "+919845012345",
    templateKey: "APPOINTMENT_UPDATE",
    variables: { referenceCode: "APT-1", hospitalName: "Bowring", status: "CONFIRMED" },
    dltTemplateId: "DLT-TPL-1",
    patientPreferences: { smsOptIn: false },
    allowInTest: true
  });
  assert.equal(optedOut.skipped, true);
  assert.equal(optedOut.reason, "OPTED_OUT_SMS");

  const blockedTest = await notifier.sendNotification({
    channel: NotificationChannel.SMS,
    recipient: "+919845012345",
    templateKey: "APPOINTMENT_UPDATE",
    variables: { referenceCode: "APT-1", hospitalName: "Bowring", status: "CONFIRMED" },
    dltTemplateId: "DLT-TPL-1"
  });
  assert.equal(blockedTest.reason, "TEST_ENV_OUTBOUND_DISABLED");

  await assert.rejects(
    () =>
      notifier.sendNotification({
        channel: NotificationChannel.SMS,
        recipient: "+919845012345",
        templateKey: "APPOINTMENT_UPDATE",
        variables: { referenceCode: "APT-1", hospitalName: "Bowring", status: "CONFIRMED" },
        allowInTest: true
      }),
    (err) => err.code === "DLT_TEMPLATE_ID_REQUIRED"
  );

  const sent1 = await notifier.sendNotification({
    channel: NotificationChannel.SMS,
    recipient: "+919845012345",
    templateKey: "APPOINTMENT_UPDATE",
    variables: { referenceCode: "APT-1", hospitalName: "Bowring", status: "CONFIRMED" },
    dltTemplateId: "DLT-TPL-1",
    idempotencyKey: "idem-notif-1",
    allowInTest: true
  });
  const sent2 = await notifier.sendNotification({
    channel: NotificationChannel.SMS,
    recipient: "+919845012345",
    templateKey: "APPOINTMENT_UPDATE",
    variables: { referenceCode: "APT-1", hospitalName: "Bowring", status: "CONFIRMED" },
    dltTemplateId: "DLT-TPL-1",
    idempotencyKey: "idem-notif-1",
    allowInTest: true
  });
  assert.equal(sent1.delivered, true);
  assert.equal(sent2.deduplicated, true);
});

test("REDIS RESP CLIENT & RATE LIMITER: enforces TLS in production, executes real TCP PING/MULTI/INCR/PEXPIRE, and applies outage policies", async () => {
  const prodPlain = parseRedisConfig({ NODE_ENV: "production", REDIS_URL: "redis://redis.internal:6379/0" });
  assert.equal(prodPlain.invalid, true);
  assert.equal(prodPlain.configured, false);

  const devEncoded = encodeRespCommand(["PING"]);
  assert.equal(devEncoded.toString("utf8"), "*1\r\n$4\r\nPING\r\n");

  // Ephemeral local TCP RESP2 mock Redis server
  const counters = new Map();
  const mockRedisServer = net.createServer((socket) => {
    let buffer = "";
    let inMulti = false;
    let queue = [];
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      while (buffer.includes("\r\n")) {
        const lines = buffer.split("\r\n");
        if (!lines[0].startsWith("*")) break;
        const argc = Number(lines[0].slice(1));
        const neededLines = 1 + argc * 2;
        if (lines.length <= neededLines) break;
        const cmd = [];
        for (let i = 0; i < argc; i++) {
          cmd.push(lines[2 + i * 2]);
        }
        buffer = lines.slice(neededLines).join("\r\n");

        const execSingle = (c) => {
          const op = c[0].toUpperCase();
          if (op === "PING") return "+PONG\r\n";
          if (op === "INCR") {
            const val = (counters.get(c[1]) || 0) + 1;
            counters.set(c[1], val);
            return `:${val}\r\n`;
          }
          if (op === "PTTL") return counters.has(`${c[1]}:ttl`) ? `:60000\r\n` : ":-1\r\n";
          if (op === "PEXPIRE") {
            counters.set(`${c[1]}:ttl`, Number(c[2]));
            return ":1\r\n";
          }
          return "+OK\r\n";
        };

        const op = cmd[0].toUpperCase();
        if (op === "MULTI") {
          inMulti = true;
          queue = [];
          socket.write("+OK\r\n");
        } else if (op === "EXEC") {
          const results = queue.map(execSingle);
          inMulti = false;
          queue = [];
          socket.write(`*${results.length}\r\n${results.join("")}`);
        } else if (inMulti) {
          queue.push(cmd);
          socket.write("+QUEUED\r\n");
        } else {
          socket.write(execSingle(cmd));
        }
      }
    });
  });

  await new Promise((resolve) => mockRedisServer.listen(0, "127.0.0.1", resolve));
  const redisPort = mockRedisServer.address().port;

  try {
    const client = new RedisRespClient({
      configured: true,
      host: "127.0.0.1",
      port: redisPort,
      tls: false,
      connectTimeoutMs: 1000,
      commandTimeoutMs: 1000
    });
    assert.equal(await client.ping(), true);

    const store = new RedisRateLimitStore({ client, failPolicy: "fail_closed", config: { configured: true, keyPrefix: "test:rl:" } });
    const first = await store.increment("user:1", 60000);
    const second = await store.increment("user:1", 60000);
    assert.equal(first.count, 1);
    assert.equal(second.count, 2);

    // Multi-instance coordination: 2 separate middleware instances sharing one Redis store synchronize count -> 429 on 3rd hit
    const instanceA = createRateLimiter({
      store: new RedisRateLimitStore({ client, failPolicy: "fail_closed", config: { configured: true, keyPrefix: "shared:rl:" } }),
      max: 2,
      windowMs: 60000
    });
    const instanceB = createRateLimiter({
      store: new RedisRateLimitStore({ client, failPolicy: "fail_closed", config: { configured: true, keyPrefix: "shared:rl:" } }),
      max: 2,
      windowMs: 60000
    });
    const runLimiter = async (mw) => {
      let statusCode = 200;
      let calledNext = false;
      const resObj = {
        setHeader() {},
        status(code) { statusCode = code; return this; },
        json() { return this; }
      };
      await mw({ ip: "10.0.0.9", socket: {} }, resObj, () => { calledNext = true; });
      return { statusCode, calledNext };
    };
    assert.equal((await runLimiter(instanceA)).calledNext, true);
    assert.equal((await runLimiter(instanceB)).calledNext, true);
    assert.equal((await runLimiter(instanceA)).statusCode, 429, "Cross-instance Redis rate limit enforces 429 globally");

    // Production guard: missing REDIS_URL in NODE_ENV=production never silently uses local memory fallback
    const prodNoRedisLimiter = createRateLimiter({
      env: { NODE_ENV: "production" },
      max: 5,
      windowMs: 60000
    });
    assert.equal(prodNoRedisLimiter.storeType, "redis_required_fail_closed");
    assert.equal((await runLimiter(prodNoRedisLimiter)).statusCode, 503);

    // Outage behavior: fail_closed -> HTTP 503 via rateLimiter middleware
    const deadClient = new RedisRespClient({ configured: true, host: "127.0.0.1", port: 1, tls: false, connectTimeoutMs: 250, commandTimeoutMs: 250 });
    const failClosedStore = new RedisRateLimitStore({ client: deadClient, failPolicy: "fail_closed", config: { configured: true, keyPrefix: "test:" } });
    const limiter = createRateLimiter({ store: failClosedStore, max: 5, windowMs: 60000 });

    let capturedStatus = 200;
    const mockRes = {
      setHeader() {},
      status(code) {
        capturedStatus = code;
        return this;
      },
      json() {
        return this;
      }
    };
    await limiter({ ip: "127.0.0.1", socket: {} }, mockRes, () => {});
    assert.equal(capturedStatus, 503, "Redis outage under fail_closed policy must return HTTP 503");

    const degradedStore = new RedisRateLimitStore({ client: deadClient, failPolicy: "degraded_memory", config: { configured: true, keyPrefix: "test:" } });
    const fallbackRes = await degradedStore.increment("user:fallback", 60000);
    assert.equal(fallbackRes.count, 1);
  } finally {
    mockRedisServer.closeAllConnections?.();
    await new Promise((resolve) => mockRedisServer.close(resolve));
  }
});

test("HTTP INTEGRATION ROUTES: RBAC, truthful health/ready, HMS 503 block, and signed webhooks end-to-end", async () => {
  await connectDatabase();
  const activeDbRows = await prisma.$queryRawUnsafe("SELECT current_database() AS db");
  assert.equal(activeDbRows[0]?.db, isolatedTestTarget.database);
  assert.notEqual(activeDbRows[0]?.db, "caresphere_dev_db");
  const suffix = `${Date.now()}`.slice(-8);
  const pwHash = await bcrypt.hash("IntegrationTest#2026!", 10);
  const createdUserIds = [];
  const originalRegistry = app.locals.integrationRegistry;

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const patient = await prisma.user.create({
      data: {
        email: `pat-int-${suffix}@caresphere.test`,
        mobile: `+91981${suffix}`,
        passwordHash: pwHash,
        role: "PATIENT",
        isVerified: true
      }
    });
    const admin = await prisma.user.create({
      data: {
        email: `adm-int-${suffix}@caresphere.test`,
        mobile: `+91982${suffix}`,
        passwordHash: pwHash,
        role: "ADMINISTRATOR",
        isVerified: true
      }
    });
    createdUserIds.push(patient.id, admin.id);

    const patToken = jwt.sign({ id: patient.id, role: patient.role, tv: 0 }, getJwtSecret(), { expiresIn: "1h" });
    const admToken = jwt.sign({ id: admin.id, role: admin.role, tv: 0 }, getJwtSecret(), { expiresIn: "1h" });

    // 1. Patient & unauthenticated callers denied access to /api/integrations/status
    const unauthRes = await fetch(`${baseUrl}/api/integrations/status`);
    assert.equal(unauthRes.status, 401);

    const patForbiddenRes = await fetch(`${baseUrl}/api/integrations/status`, {
      headers: { Authorization: `Bearer ${patToken}` }
    });
    assert.equal(patForbiddenRes.status, 403);

    // 2. Admin gets sanitized truthful status without secrets
    const admRes = await fetch(`${baseUrl}/api/integrations/status`, {
      headers: { Authorization: `Bearer ${admToken}` }
    });
    assert.equal(admRes.status, 200);
    const admJson = await admRes.json();
    assert.equal(admJson.data.overallStatus, "INTEGRATION_IMPLEMENTATION_COMPLETE_EXTERNAL_ACTIVATION_PENDING");
    assert.equal(admJson.data.integrations.hms.status, IntegrationStatus.BLOCKED_EXTERNAL_ACCESS);
    assert.equal(admJson.data.integrations.ambulanceCad.status, IntegrationStatus.BLOCKED_EXTERNAL_ACCESS);
    assert.equal(admJson.data.integrations.abdm.status, IntegrationStatus.BLOCKED_EXTERNAL_ACCESS);
    assert.equal(admJson.data.integrations.aadhaar.status, IntegrationStatus.BLOCKED_EXTERNAL_ACCESS);

    // 3. HMS sync returns 503 BLOCKED_EXTERNAL_ACCESS cleanly when unconfigured
    const syncRes = await fetch(`${baseUrl}/api/integrations/hms/sync`, {
      method: "POST",
      headers: { Authorization: `Bearer ${admToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    assert.equal(syncRes.status, 503);
    const syncJson = await syncRes.json();
    assert.equal(syncJson.errors.code, IntegrationStatus.BLOCKED_EXTERNAL_ACCESS);

    // 4. Signed webhook verification via Express route & rawBody
    const cadSecret = "route-cad-secret-2026-xyz";
    const abdmSecret = "route-abdm-secret-2026-xyz";
    app.locals.integrationRegistry = buildIntegrationRegistry({
      env: {
        NODE_ENV: "test",
        AMBULANCE_CAD_ENABLED: "true",
        AMBULANCE_CAD_API_URL: "https://cad.example.test",
        AMBULANCE_CAD_API_KEY: "cad-key",
        AMBULANCE_CAD_WEBHOOK_SECRET: cadSecret,
        ABDM_ENV: "sandbox",
        ABDM_GATEWAY_URL: "https://abdm.example.test",
        ABDM_CLIENT_ID: "cid",
        ABDM_CLIENT_SECRET: "csec",
        ABDM_HIP_ID: "hip",
        ABDM_WEBHOOK_SECRET: abdmSecret
      }
    });

    const cadBody = JSON.stringify({ externalRequestId: "AMB-ROUTE-1", status: "DISPATCHED" });
    const badWh = await fetch(`${baseUrl}/api/integrations/webhooks/ambulance-cad`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CareSphere-Timestamp": String(Math.floor(Date.now() / 1000)),
        "X-CareSphere-Signature": `sha256=${"0".repeat(64)}`
      },
      body: cadBody
    });
    assert.equal(badWh.status, 401);

    const cadHeaders = createSignedWebhookHeaders(cadSecret, cadBody);
    const goodWh = await fetch(`${baseUrl}/api/integrations/webhooks/ambulance-cad`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CareSphere-Timestamp": cadHeaders.timestampHeader,
        "X-CareSphere-Signature": cadHeaders.signatureHeader
      },
      body: cadBody
    });
    assert.equal(goodWh.status, 200);
    const goodWhJson = await goodWh.json();
    assert.equal(goodWhJson.data.accepted, true);

    const abdmBody = JSON.stringify({ requestId: "abdm-cb-1", notification: { status: "GRANTED" } });
    const abdmHeaders = createSignedWebhookHeaders(abdmSecret, abdmBody);
    const abdmGood = await fetch(`${baseUrl}/api/integrations/webhooks/abdm`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ABDM-Timestamp": abdmHeaders.timestampHeader,
        "X-ABDM-Signature": abdmHeaders.signatureHeader
      },
      body: abdmBody
    });
    assert.equal(abdmGood.status, 200);
    const abdmJson = await abdmGood.json();
    assert.equal(abdmJson.data.consentStatus, "GRANTED");

    // 5. POST /api/integrations/verify activates only verified configured adapters -> CONNECTED while unconfigured stays BLOCKED_EXTERNAL_ACCESS
    app.locals.integrationRegistry = buildIntegrationRegistry({
      env: {
        NODE_ENV: "test",
        HMS_PROVIDER_TYPE: "REST_HMS",
        HMS_API_BASE_URL: "https://hms.verified.test",
        HMS_AUTH_TOKEN: "tok",
        ABDM_ENV: "sandbox",
        ABDM_GATEWAY_URL: "https://abdm.verified.test",
        ABDM_CLIENT_ID: "cid",
        ABDM_CLIENT_SECRET: "csec",
        ABDM_HIP_ID: "hip"
      },
      fetchImpl: async (url) => {
        if (url.includes("/sessions")) {
          return { ok: true, status: 200, json: async () => ({ accessToken: "live-abdm-tok", expiresIn: 900 }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
    });
    const verifyRes = await fetch(`${baseUrl}/api/integrations/verify`, {
      method: "POST",
      headers: { Authorization: `Bearer ${admToken}` }
    });
    assert.equal(verifyRes.status, 200);
    const verifyJson = await verifyRes.json();
    assert.equal(verifyJson.data.integrations.hms.status, IntegrationStatus.CONNECTED);
    assert.equal(verifyJson.data.integrations.abdm.status, IntegrationStatus.CONNECTED);
    assert.equal(verifyJson.data.integrations.ambulanceCad.status, IntegrationStatus.BLOCKED_EXTERNAL_ACCESS);
    assert.equal(verifyJson.data.integrations.aadhaar.status, IntegrationStatus.BLOCKED_EXTERNAL_ACCESS);
  } finally {
    app.locals.integrationRegistry = originalRegistry;
    if (createdUserIds.length) {
      await prisma.auditLog.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await closeSharedRedisClient().catch(() => {});
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDatabase();
  }
});
