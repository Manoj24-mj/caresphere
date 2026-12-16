require("dotenv").config();
const { validateJwtConfig } = require("./config/jwt");
const { validateEncryptionConfig } = require("./config/encryption");
const app = require("./app");
const { connectDatabase, disconnectDatabase, validateDatabaseConfig } = require("./config/database");
const { closeSharedRedisClient } = require("./config/redisClient");
const { defaultRegistry } = require("./integrations/registry");

const PORT = process.env.PORT || 5000;

async function startServer() {
  validateJwtConfig();
  validateEncryptionConfig();
  validateDatabaseConfig();
  const integrationStartup = defaultRegistry.validateStartupConfig();
  if (!integrationStartup.ok) {
    throw new Error(`Invalid integration configuration: ${integrationStartup.warnings.join("; ")}`);
  }
  console.log("==================================================");
  console.log("  🏥 CARESPHERE HEALTHCARE PLATFORM BACKEND");
  console.log("  AI-Powered, City-Based Government Healthcare Resource System");
  console.log("==================================================");

  // Attempt database connection
  await connectDatabase();

  const server = app.listen(PORT, () => {
    console.log(`🚀 [CareSphere Server] Running on http://localhost:${PORT}`);
    console.log(`📌 [Health Check]      http://localhost:${PORT}/api/health`);
    console.log(`📌 [Readiness Probe]   http://localhost:${PORT}/api/ready`);
    console.log(`🏙️  [Active City]       Bengaluru (Target Node)`);
  });

  // Protect against slow-loris / stalled keep-alive sockets in production
  server.requestTimeout = 30000;
  server.headersTimeout = 35000;
  server.keepAliveTimeout = 65000;

  // Idempotent graceful shutdown with forced exit fallback
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n🛑 [CareSphere Server] Received ${signal}. Gracefully shutting down...`);
    const forceTimer = setTimeout(() => {
      console.error("❌ [CareSphere Server] Forced shutdown after timeout.");
      process.exit(1);
    }, 10000);
    forceTimer.unref();

    server.close(async () => {
      try {
        await Promise.allSettled([
          disconnectDatabase(),
          closeSharedRedisClient()
        ]);
      } finally {
        clearTimeout(forceTimer);
        console.log("✅ [CareSphere Server] Shutdown complete.");
        process.exit(0);
      }
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("unhandledRejection", (reason) => {
    console.error("❌ [CareSphere Server] Unhandled promise rejection:", reason?.message || reason);
  });

  return server;
}

if (require.main === module) {
  startServer().catch(err => {
    console.error("❌ Fatal startup error:", err);
    process.exit(1);
  });
}

module.exports = { startServer };
