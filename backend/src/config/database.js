/**
 * CareSphere Database Connection Configuration
 * Handles Prisma Client initialization, connectivity checks, and safe status diagnostics.
 */

const { DatabaseUnavailableError } = require("../utils/errors");

let prismaInstance = null;
let isConnected = false;

try {
  const { PrismaClient } = require("@prisma/client");
  prismaInstance = new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"]
  });
} catch (err) {
  console.warn("⚠️ [CareSphere Database] PrismaClient could not be initialized directly:", err.message);
}

/**
 * Verifies active database connection without exposing connection credentials.
 */
async function connectDatabase() {
  if (!prismaInstance) {
    console.warn("⚠️ [CareSphere Database] Prisma Client is not yet generated or installed.");
    return false;
  }

  try {
    await prismaInstance.$queryRaw`SELECT 1`;
    isConnected = true;
    console.log("✅ [CareSphere Database] Successfully connected to PostgreSQL via Prisma ORM.");
    return true;
  } catch (error) {
    isConnected = false;
    console.warn("⚠️ [CareSphere Database] PostgreSQL database connection unavailable.");
    return false;
  }
}

/**
 * Probes active database connectivity for health diagnostics.
 */
async function checkDatabaseHealth() {
  if (!prismaInstance) {
    isConnected = false;
    return false;
  }
  try {
    await prismaInstance.$queryRaw`SELECT 1`;
    isConnected = true;
    return true;
  } catch {
    isConnected = false;
    return false;
  }
}

/**
 * Disconnects from database gracefully
 */
async function disconnectDatabase() {
  if (prismaInstance) {
    await prismaInstance.$disconnect();
    isConnected = false;
    console.log("🔌 [CareSphere Database] Disconnected from database.");
  }
}

function getPrisma() {
  if (!prismaInstance) {
    throw new DatabaseUnavailableError();
  }
  return prismaInstance;
}

function isDbConnected() {
  return isConnected;
}

/**
 * Validates required database configuration for production startup without logging secrets.
 */
function validateDatabaseConfig(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || "development").toLowerCase();
  const dbUrl = typeof env.DATABASE_URL === "string" ? env.DATABASE_URL.trim() : "";
  if (nodeEnv === "production" && !dbUrl) {
    throw new Error("DATABASE_URL environment variable is required in production.");
  }
  if (nodeEnv === "production" && /(?:[?&])sslmode=disable(?:&|$)/i.test(dbUrl)) {
    throw new Error("DATABASE_URL must not disable TLS (sslmode=disable) in production.");
  }
  return { configured: Boolean(dbUrl), nodeEnv };
}

module.exports = {
  prisma: prismaInstance,
  getPrisma,
  connectDatabase,
  checkDatabaseHealth,
  disconnectDatabase,
  isDbConnected,
  validateDatabaseConfig
};
