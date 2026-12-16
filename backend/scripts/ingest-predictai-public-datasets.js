"use strict";

/**
 * CareSphere PredictAI — Verified Open Dataset Ingestion CLI
 * Loads ONLY real, verified open-licensed files in backend/data/predictai/raw/
 * (MIT Karnataka Dengue/Chikungunya 2021-2025, NASA POWER daily weather 2021-2025,
 *  Open-Meteo 14-day forecasts, WHO GHO India health indicators).
 * Never writes synthetic patient records or modifies existing CareSphere clinical/audit records.
 */

const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });
const { connectDatabase, disconnectDatabase } = require("../src/config/database");
const { ingestVerifiedPublicDatasets } = require("../src/predictai/ingestion/seedBaselinePredictData");

async function main() {
  const force = process.argv.includes("--force");
  const connected = await connectDatabase();
  if (!connected) {
    throw new Error("PostgreSQL connection unavailable.");
  }
  try {
    const result = await ingestVerifiedPublicDatasets({ force });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await disconnectDatabase();
  }
}

main().catch((err) => {
  console.error("INGEST_ERROR:", err.message);
  process.exit(1);
});
