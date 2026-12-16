"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { getPrisma } = require("../../config/database");
const { ingestWeatherObservations } = require("./weatherIngestion");
const {
  parseKarnatakaVectorAnnualCsv,
  ingestDiseaseCsvToDb,
  ingestWhoGhoResourceJson
} = require("./datasetIngestionService");

const RAW_DATA_DIR = path.resolve(__dirname, "..", "..", "..", "data", "predictai", "raw");

/**
 * Ingests verified, open-licensed public datasets saved locally in backend/data/predictai/raw/.
 * Strict no-fabrication guarantee: only files actually present on disk are ingested;
 * no synthetic patients or fake hospital/blood/medicine telemetry are created.
 */
async function ingestVerifiedPublicDatasets({ force = false } = {}) {
  const prisma = getPrisma();
  const existingSources = await prisma.predictDatasetSource.count();
  if (existingSources > 0 && !force) {
    return { skipped: true, reason: "BASELINE_SOURCES_ALREADY_PRESENT", existingSources };
  }

  const summary = { skipped: false, steps: [] };

  // 1. Karnataka District Dengue & Chikungunya (MIT License, 2021-2025 IDSP/NCVBDC panel)
  const kaCsvPath = path.join(RAW_DATA_DIR, "karnataka_district_dengue_chik_2021_2025_verified.csv");
  if (fs.existsSync(kaCsvPath)) {
    const csvText = fs.readFileSync(kaCsvPath, "utf8");
    const preParsed = parseKarnatakaVectorAnnualCsv(csvText);
    const res = await ingestDiseaseCsvToDb({
      csvText,
      preParsed,
      provenance: {
        title: "Karnataka District Dengue & Chikungunya Surveillance (2021–2025)",
        publisher: "One Health Bulletin / IDSP & NCVBDC Reproducibility Archive",
        sourceUrl: "https://github.com/hssling/karnataka-dengue-onehealth",
        licenseName: "MIT License",
        geographicCoverage: "Karnataka State (31 districts + BBMP)",
        cadence: "annual",
        dataTag: "PUBLIC_DATA",
        limitationsNote: "Annual district-level surveillance totals (2021–2025). Covers Dengue and Chikungunya only; weekly/monthly sub-annual seasonality requires monthly/weekly IDSP extracts."
      }
    });
    summary.steps.push({ name: "karnataka_dengue_chik_2021_2025", ...res });
  }

  // 2. NASA POWER Daily Weather (2021-2025) for Bengaluru & Mysuru
  const nasaJobs = [
    { file: "nasa_power_bengaluru_2021_2025.json", cityId: "bengaluru", state: "Karnataka", district: "Bengaluru Urban" },
    { file: "nasa_power_mysuru_2021_2025.json", cityId: "mysuru", state: "Karnataka", district: "Mysuru" }
  ];
  for (const job of nasaJobs) {
    const fp = path.join(RAW_DATA_DIR, job.file);
    if (fs.existsSync(fp)) {
      const res = await ingestWeatherObservations({
        filePath: fp,
        format: "nasa_power",
        cityId: job.cityId,
        state: job.state,
        district: job.district,
        sourceUrl: "https://power.larc.nasa.gov/api/temporal/daily/point"
      });
      summary.steps.push({ name: job.file, ...res });
    }
  }

  // 3. Open-Meteo 14-day Forecast snapshots (CC BY 4.0)
  const meteoJobs = [
    { file: "open_meteo_forecast_bengaluru.json", cityId: "bengaluru", state: "Karnataka", district: "Bengaluru Urban" },
    { file: "open_meteo_forecast_mysuru.json", cityId: "mysuru", state: "Karnataka", district: "Mysuru" }
  ];
  for (const job of meteoJobs) {
    const fp = path.join(RAW_DATA_DIR, job.file);
    if (fs.existsSync(fp)) {
      const res = await ingestWeatherObservations({
        filePath: fp,
        format: "open_meteo_forecast",
        cityId: job.cityId,
        state: job.state,
        district: job.district,
        sourceUrl: "https://api.open-meteo.com/v1/forecast"
      });
      summary.steps.push({ name: job.file, ...res });
    }
  }

  // 4. WHO GHO National Health System Benchmarks (CC BY 4.0)
  const bedsPath = path.join(RAW_DATA_DIR, "who_gho_beds_ind.json");
  if (fs.existsSync(bedsPath)) {
    const res = await ingestWhoGhoResourceJson({
      filePath: bedsPath,
      moduleType: "BED",
      itemKey: "WHO_GHO_HOSPITAL_BEDS_PER_10K",
      title: "WHO GHO Hospital Beds per 10,000 Population — India",
      sourceUrl: "https://ghoapi.azureedge.net/api/WHS6_102"
    });
    summary.steps.push({ name: "who_gho_beds_ind", ...res });
  }

  const docsPath = path.join(RAW_DATA_DIR, "who_gho_doctors_ind.json");
  if (fs.existsSync(docsPath)) {
    const res = await ingestWhoGhoResourceJson({
      filePath: docsPath,
      moduleType: "STAFF",
      itemKey: "WHO_GHO_PHYSICIANS_PER_10K",
      title: "WHO GHO Medical Doctors per 10,000 Population — India",
      sourceUrl: "https://ghoapi.azureedge.net/api/HWF_0001"
    });
    summary.steps.push({ name: "who_gho_doctors_ind", ...res });
  }

  return summary;
}

module.exports = {
  RAW_DATA_DIR,
  ingestVerifiedPublicDatasets
};
