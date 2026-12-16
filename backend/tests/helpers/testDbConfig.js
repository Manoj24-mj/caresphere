"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");
const { parseDatabaseTarget } = require("../../scripts/synthetic-import/lib/config");

const DEV_DATABASE_NAME = "caresphere_dev_db";
const DEFAULT_TEST_ENV_PATH = path.resolve(__dirname, "../../.env.test");

class TestDatabaseIsolationError extends Error {
  constructor(message, code = "UNSAFE_TEST_DATABASE") {
    super(message);
    this.name = "TestDatabaseIsolationError";
    this.code = code;
  }
}

/**
 * Resolves a safe PostgreSQL connection string for isolated automated tests without
 * reading or touching production/development databases by accident.
 */
function resolveTestDatabaseUrl(env = process.env) {
  const candidate =
    typeof env.TEST_DATABASE_URL === "string" && env.TEST_DATABASE_URL.trim()
      ? env.TEST_DATABASE_URL.trim()
      : typeof env.DATABASE_URL === "string"
        ? env.DATABASE_URL.trim()
        : "";

  if (!candidate) {
    throw new TestDatabaseIsolationError(
      "TEST_DATABASE_URL is not configured. Refusing to run DB tests without an isolated test database URL."
    );
  }

  const parsed = parseDatabaseTarget(candidate);
  if (!parsed.valid) {
    throw new TestDatabaseIsolationError(`Invalid test database URL: ${parsed.error}`);
  }

  return {
    url: candidate,
    target: parsed
  };
}

/**
 * Fail-fast guard refusing execution of mutating DB tests against caresphere_dev_db
 * (or any database name that does not clearly denote an isolated test database).
 */
function assertIsolatedTestDatabase(env = process.env, options = {}) {
  const { requireTestDbSuffix = true } = options;
  const resolved = resolveTestDatabaseUrl(env);
  const dbName = resolved.target.database;

  if (dbName.toLowerCase() === DEV_DATABASE_NAME) {
    throw new TestDatabaseIsolationError(
      `Refusing to run mutating tests against development database '${DEV_DATABASE_NAME}'. Set TEST_DATABASE_URL to an isolated test database (e.g. 'caresphere_test_db').`
    );
  }

  if (requireTestDbSuffix && !/test/i.test(dbName)) {
    throw new TestDatabaseIsolationError(
      `Refusing to run mutating tests against '${dbName}'. Isolated test database name must include 'test' (e.g. 'caresphere_test_db').`
    );
  }

  return resolved;
}

/**
 * Loads optional local .env.test, enforces isolated test DB validation BEFORE Prisma initializes,
 * and binds env.DATABASE_URL strictly to the verified isolated test database.
 * Never loads backend/.env so dev credentials and caresphere_dev_db are never touched by tests.
 */
function initializeTestDatabaseEnvironment(options = {}) {
  const {
    env = process.env,
    envTestPath = DEFAULT_TEST_ENV_PATH,
    fsModule = fs,
    requireTestDbSuffix = true
  } = options;

  if (!env.TEST_DATABASE_URL && envTestPath && fsModule.existsSync(envTestPath)) {
    const parsed = dotenv.parse(fsModule.readFileSync(envTestPath, "utf8"));
    for (const [k, v] of Object.entries(parsed)) {
      if (env[k] === undefined || env[k] === "") {
        env[k] = v;
      }
    }
  }

  const resolved = assertIsolatedTestDatabase(env, { requireTestDbSuffix });
  env.NODE_ENV = env.NODE_ENV || "test";
  env.DATABASE_URL = resolved.url;
  if (!env.REDIS_KEY_PREFIX) {
    env.REDIS_KEY_PREFIX = `caresphere:test:${crypto.randomUUID().slice(0, 8)}:`;
  }

  return {
    database: resolved.target.database,
    host: resolved.target.host,
    port: resolved.target.port,
    schema: resolved.target.schema
  };
}

module.exports = {
  DEV_DATABASE_NAME,
  DEFAULT_TEST_ENV_PATH,
  TestDatabaseIsolationError,
  resolveTestDatabaseUrl,
  assertIsolatedTestDatabase,
  initializeTestDatabaseEnvironment
};
