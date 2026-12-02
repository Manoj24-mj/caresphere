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

module.exports = {
  prisma: prismaInstance,
  getPrisma,
  connectDatabase,
  checkDatabaseHealth,
  disconnectDatabase,
  isDbConnected
};
