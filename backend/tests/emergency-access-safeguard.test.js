"use strict";

const crypto = require("node:crypto");
process.env.NODE_ENV = process.env.NODE_ENV || "test";
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = "caresphere-safeguard-unit-test-secret-32chars";
}
if (!process.env.REDIS_KEY_PREFIX) {
  process.env.REDIS_KEY_PREFIX = `caresphere:test:${crypto.randomUUID().slice(0, 8)}:`;
}

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

const { getJwtSecret } = require("../src/config/jwt");
const { getPrisma } = require("../src/config/database");
const { notFoundHandler, errorHandler } = require("../src/middleware/errorHandler");
const medicalRecordRoutes = require("../src/routes/medicalRecordRoutes");
const medicalRecordRepository = require("../src/repositories/medicalRecordRepository");
const userRepository = require("../src/repositories/userRepository");

const SYNTHETIC_PATIENT = Object.freeze({
  id: "synthetic-patient-00001",
  email: "synthetic.patient.00001@example.test",
  mobile: "+919000100001",
  role: "PATIENT",
  isVerified: false,
  tokenVersion: 0,
  profile: {
    fullName: "Synthetic Demo Patient",
    gender: "Female",
    dateOfBirth: new Date("1992-05-10T00:00:00Z")
  },
  medicalProfile: {
    bloodGroup: "O+",
    allergies: "Synthetic Allergy Marker",
    chronicConditions: "Synthetic Condition Marker",
    emergencyContactName: "Demo Emergency Contact",
    emergencyContactPhone: "+919000100099"
  }
});

const LEGITIMATE_PATIENT = Object.freeze({
  id: "patient-real-101",
  email: "ananya.real@caresphere.test",
  mobile: "+919845000101",
  role: "PATIENT",
  isVerified: true,
  tokenVersion: 0,
  profile: {
    fullName: "Ananya Verma",
    gender: "Female",
    dateOfBirth: new Date("1989-11-20T00:00:00Z")
  },
  medicalProfile: {
    bloodGroup: "B+",
    allergies: "Penicillin",
    chronicConditions: "Asthma",
    emergencyContactName: "Rohan Verma",
    emergencyContactPhone: "+919845000102"
  }
});

const CALLER_USERS = Object.freeze({
  "doctor-1": { id: "doctor-1", role: "DOCTOR", isVerified: true, tokenVersion: 0 },
  "amb-1": { id: "amb-1", role: "AMBULANCE_STAFF", isVerified: true, tokenVersion: 0 },
  "patient-real-101": { id: "patient-real-101", role: "PATIENT", isVerified: true, tokenVersion: 0 },
  "admin-1": { id: "admin-1", role: "ADMINISTRATOR", isVerified: true, tokenVersion: 0 },
  "staff-1": { id: "staff-1", role: "HOSPITAL_STAFF", isVerified: true, tokenVersion: 0 }
});

function signRoleToken(userId, role) {
  return jwt.sign({ id: userId, role, tv: 0 }, getJwtSecret(), { expiresIn: "1h" });
}

function createIsolatedEmergencyTestApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/medical-records", medicalRecordRoutes);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

async function withMockedEmergencyEnvironment(runFn) {
  const prisma = getPrisma();
  const origUserFindUnique = prisma.user.findUnique;
  const origUserFindFirst = prisma.user.findFirst;
  const origGrantCreate = prisma.emergencyAccessGrant.create;
  const origAuditCreate = prisma.auditLog.create;

  const origNodeEnv = process.env.NODE_ENV;
  const origAllowSynthetic = process.env.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP;

  const stats = {
    userLookupCalls: 0,
    createdGrants: [],
    createdAudits: []
  };

  prisma.user.findUnique = async ({ where }) => CALLER_USERS[String(where?.id || "")] || null;

  prisma.user.findFirst = async ({ where }) => {
    stats.userLookupCalls += 1;
    const orClauses = Array.isArray(where?.OR) ? where.OR : [];
    const candidates = [SYNTHETIC_PATIENT, LEGITIMATE_PATIENT];

    for (const candidate of candidates) {
      if (where?.role && candidate.role !== where.role) continue;
      for (const clause of orClauses) {
        if (clause.id && candidate.id === clause.id) return candidate;
        if (clause.mobile && typeof clause.mobile === "string" && candidate.mobile === clause.mobile) return candidate;
        if (clause.mobile && Array.isArray(clause.mobile.in) && clause.mobile.in.includes(candidate.mobile)) return candidate;
        if (clause.email && typeof clause.email === "string" && candidate.email === clause.email) return candidate;
        if (clause.email && typeof clause.email === "object" && clause.email.equals) {
          if (candidate.email.toLowerCase() === String(clause.email.equals).toLowerCase()) return candidate;
        }
      }
    }
    return null;
  };

  prisma.emergencyAccessGrant.create = async ({ data }) => {
    const grant = {
      id: `grant-mock-${stats.createdGrants.length + 1}`,
      ...data,
      grantedAt: new Date("2026-12-13T12:00:00Z")
    };
    stats.createdGrants.push(grant);
    return grant;
  };

  prisma.auditLog.create = async ({ data }) => {
    const log = {
      id: `audit-mock-${stats.createdAudits.length + 1}`,
      ...data,
      timestamp: new Date("2026-12-13T12:00:00Z")
    };
    stats.createdAudits.push(log);
    return log;
  };

  await medicalRecordRoutes.rateLimiters?.emergencyAccessRateLimiter?.reset?.();

  const server = http.createServer(createIsolatedEmergencyTestApp());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    await runFn({ baseUrl, stats });
  } finally {
    await medicalRecordRoutes.rateLimiters?.emergencyAccessRateLimiter?.reset?.();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));

    prisma.user.findUnique = origUserFindUnique;
    prisma.user.findFirst = origUserFindFirst;
    prisma.emergencyAccessGrant.create = origGrantCreate;
    prisma.auditLog.create = origAuditCreate;

    if (origNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = origNodeEnv;
    }
    if (origAllowSynthetic === undefined) {
      delete process.env.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP;
    } else {
      process.env.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP = origAllowSynthetic;
    }
  }
}

async function postEmergencyAccess(baseUrl, token, body) {
  const headers = { "Content-Type": "application/json" };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${baseUrl}/api/medical-records/emergency-access`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  });
  return { status: res.status, json: await res.json() };
}

test("1 & 7 & 8: Synthetic patient ID (existing or non-existing) is rejected by default with indistinguishable 404, 0 grants, and 0 audit logs", async () => {
  await withMockedEmergencyEnvironment(async ({ baseUrl, stats }) => {
    process.env.NODE_ENV = "development";
    delete process.env.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP;

    const docTok = signRoleToken("doctor-1", "DOCTOR");
    const ambTok = signRoleToken("amb-1", "AMBULANCE_STAFF");

    const existingIdRes = await postEmergencyAccess(baseUrl, docTok, {
      patientIdentifier: SYNTHETIC_PATIENT.id,
      caseReference: "ER-BLR-1001",
      reason: "Cardiac arrhythmia acute presentation in ER"
    });
    const mixedCaseIdRes = await postEmergencyAccess(baseUrl, ambTok, {
      patientId: "  Synthetic-Patient-00001  ",
      caseReference: "ER-BLR-1002",
      reason: "Emergency ambulance arrival requiring triage history"
    });
    const nonExistingIdRes = await postEmergencyAccess(baseUrl, docTok, {
      patientIdentifier: "synthetic-patient-99999",
      caseReference: "ER-BLR-1003",
      reason: "Suspected poisoning patient identification attempt"
    });

    assert.equal(existingIdRes.status, 404);
    assert.equal(mixedCaseIdRes.status, 404);
    assert.equal(nonExistingIdRes.status, 404);

    assert.equal(existingIdRes.json.message, "Target patient account not found.");
    assert.equal(existingIdRes.json.message, nonExistingIdRes.json.message);
    assert.equal(stats.userLookupCalls, 0, "Pre-query safeguard prevents querying DB for synthetic ID prefix");
    assert.equal(stats.createdGrants.length, 0);
    assert.equal(stats.createdAudits.length, 0);
  });
});

test("2 & 7 & 8: Synthetic @example.test email and synthetic-matched mobile number are rejected by default with 404, 0 grants, and 0 audit logs", async () => {
  await withMockedEmergencyEnvironment(async ({ baseUrl, stats }) => {
    process.env.NODE_ENV = "test";
    delete process.env.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP;

    const docTok = signRoleToken("doctor-1", "DOCTOR");

    const emailRes = await postEmergencyAccess(baseUrl, docTok, {
      patientIdentifier: SYNTHETIC_PATIENT.email,
      caseReference: "ER-BLR-2001",
      reason: "Unresponsive patient triage break-glass request"
    });
    const upperEmailRes = await postEmergencyAccess(baseUrl, docTok, {
      patientIdentifier: "ANY.USER@EXAMPLE.TEST",
      caseReference: "ER-BLR-2002",
      reason: "Unresponsive patient triage break-glass request"
    });
    const mobileRes = await postEmergencyAccess(baseUrl, docTok, {
      patientIdentifier: SYNTHETIC_PATIENT.mobile,
      caseReference: "ER-BLR-2003",
      reason: "Patient mobile lookup in emergency trauma triage"
    });

    assert.equal(emailRes.status, 404);
    assert.equal(upperEmailRes.status, 404);
    assert.equal(mobileRes.status, 404);
    assert.equal(emailRes.json.message, "Target patient account not found.");
    assert.equal(mobileRes.json.message, "Target patient account not found.");
    assert.equal(stats.userLookupCalls, 1, "Only mobile lookup queries DB, then post-query safeguard blocks synthetic row");
    assert.equal(stats.createdGrants.length, 0);
    assert.equal(stats.createdAudits.length, 0);
  });
});

test("3: Production ALWAYS rejects synthetic patients (ID, email, mobile) even when ALLOW_SYNTHETIC_EMERGENCY_LOOKUP=true", async () => {
  await withMockedEmergencyEnvironment(async ({ baseUrl, stats }) => {
    process.env.NODE_ENV = "production";
    process.env.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP = "true";

    assert.equal(
      medicalRecordRepository.isSyntheticEmergencyLookupAllowed({
        NODE_ENV: "production",
        ALLOW_SYNTHETIC_EMERGENCY_LOOKUP: "true"
      }),
      false
    );
    assert.equal(
      medicalRecordRepository.isSyntheticEmergencyLookupAllowed({
        NODE_ENV: " PRODUCTION ",
        ALLOW_SYNTHETIC_EMERGENCY_LOOKUP: "true"
      }),
      false
    );

    const docTok = signRoleToken("doctor-1", "DOCTOR");

    for (const identifier of [SYNTHETIC_PATIENT.id, SYNTHETIC_PATIENT.email, SYNTHETIC_PATIENT.mobile]) {
      const res = await postEmergencyAccess(baseUrl, docTok, {
        patientIdentifier: identifier,
        caseReference: "ER-PROD-9001",
        reason: "Critical emergency lookup must still block synthetic in prod"
      });
      assert.equal(res.status, 404);
      assert.equal(res.json.message, "Target patient account not found.");
    }

    assert.equal(stats.createdGrants.length, 0);
    assert.equal(stats.createdAudits.length, 0);
  });
});

test("4: Synthetic patient lookup IS permitted in development/test ONLY when ALLOW_SYNTHETIC_EMERGENCY_LOOKUP=true", async () => {
  await withMockedEmergencyEnvironment(async ({ baseUrl, stats }) => {
    const docTok = signRoleToken("doctor-1", "DOCTOR");

    for (const mode of ["development", "test"]) {
      process.env.NODE_ENV = mode;
      process.env.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP = "true";

      const res = await postEmergencyAccess(baseUrl, docTok, {
        patientIdentifier: SYNTHETIC_PATIENT.id,
        caseReference: `ER-DEV-${mode.toUpperCase()}`,
        reason: "Explicitly enabled non-prod synthetic rehearsal emergency lookup"
      });

      assert.equal(res.status, 201);
      assert.equal(res.json.success, true);
      assert.equal(res.json.data.patient.id, SYNTHETIC_PATIENT.id);
      assert.equal(res.json.data.grant.scope, "EMERGENCY_MINIMUM");
      assert.equal(res.json.data.emergencySummary.bloodGroup, "O+");
    }

    assert.equal(stats.createdGrants.length, 2);
    assert.equal(stats.createdAudits.length, 2);
    assert.equal(stats.createdAudits.every((a) => a.action === "EMERGENCY_BREAK_GLASS_ACCESS"), true);
  });
});

test("5: Legitimate non-synthetic patient lookup remains fully functional in development, test, and production", async () => {
  await withMockedEmergencyEnvironment(async ({ baseUrl, stats }) => {
    const ambTok = signRoleToken("amb-1", "AMBULANCE_STAFF");
    const docTok = signRoleToken("doctor-1", "DOCTOR");

    process.env.NODE_ENV = "test";
    delete process.env.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP;

    const devRes = await postEmergencyAccess(baseUrl, ambTok, {
      patientIdentifier: LEGITIMATE_PATIENT.mobile,
      caseReference: "EMRI-108-771",
      reason: "Severe trauma patient transported via 108 emergency unit"
    });

    process.env.NODE_ENV = "production";
    delete process.env.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP;

    const prodRes = await postEmergencyAccess(baseUrl, docTok, {
      patientIdentifier: LEGITIMATE_PATIENT.email,
      caseReference: "ER-PROD-772",
      reason: "Acute anaphylaxis patient admitted to emergency bay"
    });

    assert.equal(devRes.status, 201);
    assert.equal(prodRes.status, 201);
    assert.equal(devRes.json.data.emergencySummary.allergies, "Penicillin");
    assert.equal(prodRes.json.data.patient.id, LEGITIMATE_PATIENT.id);
    assert.equal(stats.createdGrants.length, 2);
    assert.equal(stats.createdAudits.length, 2);
  });
});

test("6: Existing RBAC and request validation rules remain strictly enforced even with override enabled", async () => {
  await withMockedEmergencyEnvironment(async ({ baseUrl, stats }) => {
    process.env.NODE_ENV = "development";
    process.env.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP = "true";

    const unauth = await postEmergencyAccess(baseUrl, null, {
      patientIdentifier: LEGITIMATE_PATIENT.id,
      caseReference: "ER-RBAC-1",
      reason: "Unauthenticated caller test"
    });
    assert.equal(unauth.status, 401);

    for (const [uid, role] of [
      ["patient-real-101", "PATIENT"],
      ["admin-1", "ADMINISTRATOR"],
      ["staff-1", "HOSPITAL_STAFF"]
    ]) {
      const tok = signRoleToken(uid, role);
      for (const target of [LEGITIMATE_PATIENT.id, SYNTHETIC_PATIENT.id]) {
        const res = await postEmergencyAccess(baseUrl, tok, {
          patientIdentifier: target,
          caseReference: "ER-RBAC-2",
          reason: "Unauthorized role must never invoke break-glass access"
        });
        assert.equal(res.status, 403);
      }
    }

    const docTok = signRoleToken("doctor-1", "DOCTOR");
    const shortReason = await postEmergencyAccess(baseUrl, docTok, {
      patientIdentifier: LEGITIMATE_PATIENT.id,
      caseReference: "ER-RBAC-3",
      reason: "Too short"
    });
    assert.equal(shortReason.status, 400);

    assert.equal(stats.userLookupCalls, 0);
    assert.equal(stats.createdGrants.length, 0);
    assert.equal(stats.createdAudits.length, 0);
  });
});

test("9: Missing, empty, and invalid ALLOW_SYNTHETIC_EMERGENCY_LOOKUP values all fail closed", async () => {
  await withMockedEmergencyEnvironment(async ({ baseUrl, stats }) => {
    process.env.NODE_ENV = "development";
    const docTok = signRoleToken("doctor-1", "DOCTOR");
    const invalidValues = [undefined, "", "   ", "false", "0", "1", "yes", "on", "enabled", "invalid", "true-ish"];

    for (const val of invalidValues) {
      if (val === undefined) {
        delete process.env.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP;
      } else {
        process.env.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP = val;
      }

      assert.equal(
        medicalRecordRepository.isSyntheticEmergencyLookupAllowed(process.env),
        false,
        `Value ${JSON.stringify(val)} must fail closed`
      );

      await medicalRecordRoutes.rateLimiters?.emergencyAccessRateLimiter?.reset?.();
      const res = await postEmergencyAccess(baseUrl, docTok, {
        patientIdentifier: SYNTHETIC_PATIENT.id,
        caseReference: "ER-FAIL-CLOSED",
        reason: "Testing invalid ALLOW_SYNTHETIC_EMERGENCY_LOOKUP config"
      });
      assert.equal(res.status, 404);
    }

    assert.equal(stats.createdGrants.length, 0);
    assert.equal(stats.createdAudits.length, 0);
  });
});

test("Isolation check: Non-emergency user lookup path does not impose broad @example.test block", async () => {
  await withMockedEmergencyEnvironment(async () => {
    process.env.NODE_ENV = "production";
    delete process.env.ALLOW_SYNTHETIC_EMERGENCY_LOOKUP;

    const found = await userRepository.findByMobileOrEmail(SYNTHETIC_PATIENT.email);
    assert.ok(found, "Standard lookup for auth/login path must remain unaffected");
    assert.equal(found.id, SYNTHETIC_PATIENT.id);
    assert.equal(found.email, SYNTHETIC_PATIENT.email);
  });
});
