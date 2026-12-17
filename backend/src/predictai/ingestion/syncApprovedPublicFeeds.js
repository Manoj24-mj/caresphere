"use strict";

const { connectDatabase, disconnectDatabase, getPrisma } = require("../../config/database");
const { backfillNasaPowerForCities } = require("./weatherIngestion");
const { ingestWhoFlunetIndiaToDb } = require("./whoFlunetIngestion");
const { evaluateAndPersistDiseaseModels } = require("./datasetIngestionService");

/**
 * Syncs verified open-licensed public feeds approved for CareSphere PredictAI:
 *   1. NASA POWER Daily Weather 2026 Backfill (Bengaluru Urban & Mysuru)
 *   2. WHO FluNet Weekly Sentinel Respiratory Surveillance (India National Admin0)
 *   3. Chronological walk-forward model retraining & ForecastModelRun persistence
 *
 * NOTE: OpenDengue V1.4 integration is intentionally excluded/halted due to unresolved
 * CC BY 4.0 vs CC BY-SA 4.0 licensing ambiguity across repository/Figshare metadata.
 */
async function syncApprovedPublicFeeds({
  cityIds = ["bengaluru", "mysuru"],
  nasaStartYyyymmdd = "20260101",
  referenceNow = new Date()
} = {}) {
  const weather = await backfillNasaPowerForCities({
    cityIds,
    startYyyymmdd: nasaStartYyyymmdd,
    referenceNow
  });

  const flunet = await ingestWhoFlunetIndiaToDb({ referenceNow });

  const retrain = await evaluateAndPersistDiseaseModels({
    datasetSourceId: flunet?.datasetSourceId || null
  });

  return {
    ok: Boolean(weather.ok && flunet.ok),
    weather,
    flunet,
    retrain,
    openDengueStatus: "HALTED_UNRESOLVED_LICENSE_CC_BY_VS_CC_BY_SA"
  };
}

if (require.main === module) {
  require("dotenv").config();
  (async () => {
    const connected = await connectDatabase();
    if (!connected) {
      console.error("Failed to connect to database.");
      process.exit(1);
    }
    const prisma = getPrisma();
    const dbCheck = await prisma.$queryRawUnsafe("SELECT current_database() AS db");
    const result = await syncApprovedPublicFeeds();
    console.log(JSON.stringify({ database: dbCheck[0]?.db, ...result }, null, 2));
    await disconnectDatabase();
  })().catch(async err => {
    console.error("Sync failed:", err.message);
    await disconnectDatabase().catch(() => {});
    process.exit(1);
  });
}

module.exports = { syncApprovedPublicFeeds };
