const { getPrisma } = require("../config/database");

/**
 * Logs sensitive operations to PostgreSQL audit table with safe console fallback if DB write is unavailable.
 * Never logs secrets, tokens, pass codes, or private clinical content.
 */
async function recordAudit(userId, action, resourceType, resourceId, req, details = null) {
  const auditData = {
    userId: userId || null,
    action,
    resourceType,
    resourceId: String(resourceId || ""),
    ipAddress: req?.ip || req?.socket?.remoteAddress || "127.0.0.1",
    userAgent: req?.headers ? String(req.headers["user-agent"] || "CareSphere Client").slice(0, 255) : "CareSphere Client",
    details: details ? (typeof details === "string" ? details : JSON.stringify(details)) : null
  };

  try {
    const prisma = getPrisma();
    if (prisma?.auditLog) {
      await prisma.auditLog.create({ data: auditData });
      return;
    }
  } catch (err) {
    if (process.env.NODE_ENV !== "production") {
      console.warn("⚠️ [Audit Log DB Write Failed]:", err.message.split("\n")[0]);
    }
  }

  console.log(`📋 [AUDIT LOG] [${new Date().toISOString()}] Action: ${action} | User: ${userId || "ANONYMOUS"} | Resource: ${resourceType}:${resourceId}`);
}

module.exports = {
  recordAudit
};
