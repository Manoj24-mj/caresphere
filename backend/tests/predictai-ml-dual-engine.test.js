"use strict";

require("./helpers/testDbConfig").initializeTestDatabaseEnvironment();

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "caresphere-predictai-test-jwt-secret-0123456789abcdef";

const app = require("../src/app");
const { getPrisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const { buildFeatureVector, analyzeSeriesCompleteness } = require("../src/predictai/forecasting/featureEngineering");
const { evaluateAndSelectBestModel } = require("../src/predictai/forecasting/modelArena");
const { runChronologicalForecast } = require("../src/predictai/forecasting/timeSeriesEngine");
const { INSUFFICIENT_CURRENT_MESSAGE } = require("../src/predictai/forecasting/nowcastEngine");

function requestJson(server, method, urlPath, { token = null, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: "127.0.0.1",
      port: addr.port,
      path: urlPath,
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {})
      }
    }, (res) => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        try {
          resolve({ status: res.statusCode, json: JSON.parse(text) });
        } catch {
          resolve({ status: res.statusCode, text });
        }
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test("FEATURE ENGINEERING & SERIES COMPLETENESS: lag safety, cyclical seasonality, and gap detection", () => {
  const obs = [];
  for (let i = 0; i < 16; i += 1) {
    obs.push({
      dateObj: new Date(Date.UTC(2025, 0, 1 + i * 7)),
      value: 25 + (i % 4) * 12 + (i > 12 ? 30 : 0),
      precipMm: 45 + (i % 5) * 20,
      tempMeanC: 24 + (i % 3),
      rhMeanPct: 68
    });
  }
  const vec = buildFeatureVector(obs, 15, "weekly", {
    targetDate: new Date(Date.UTC(2025, 4, 1)),
    precipMm: 90,
    tempMeanC: 26,
    rhMeanPct: 74
  });

  assert.equal(vec.lag1, obs[14].value);
  assert.equal(vec.lag2, obs[13].value);
  assert.equal(vec.lag3, obs[12].value);
  assert.ok(Number.isFinite(vec.rollingMean3) && vec.rollingMean3 > 0);
  assert.ok(Number.isFinite(vec.rollingStd3) && vec.rollingStd3 >= 0);
  assert.ok(Math.abs(vec.sinSeason) <= 1 && Math.abs(vec.cosSeason) <= 1);
  assert.equal(vec.precipMm, 90);
  assert.equal(vec.tempMeanC, 26);

  const comp = analyzeSeriesCompleteness(obs, "weekly", new Date("2025-05-05T00:00:00Z"));
  assert.equal(comp.cadence, "weekly");
  assert.equal(comp.totalPoints, 16);
  assert.equal(comp.hasWeatherFeatures, true);
  assert.equal(comp.missingStepCount, 0);
  assert.ok(comp.daysSinceLastObservation >= 15);
});

test("ENGINE A (NOWCAST) + ENGINE B (FUTURE): honest refusal on annual data and reliable lag-bridged estimation on recent weekly data", () => {
  const annualObs = [
    { date: "2021-01-01T00:00:00Z", value: 120 },
    { date: "2022-01-01T00:00:00Z", value: 185 },
    { date: "2023-01-01T00:00:00Z", value: 240 },
    { date: "2024-01-01T00:00:00Z", value: 310 },
    { date: "2025-01-01T00:00:00Z", value: 290 }
  ];
  const annualRes = runChronologicalForecast(annualObs, {
    cadence: "annual",
    referenceNow: new Date("2026-12-16T00:00:00Z"),
    population: 1400000
  });

  assert.equal(annualRes.currentNowcast.reliable, false);
  assert.equal(annualRes.currentNowcast.status, "INSUFFICIENT_RECENT_DATA");
  assert.equal(annualRes.currentNowcast.message, INSUFFICIENT_CURRENT_MESSAGE);
  assert.equal(annualRes.currentNowcast.estimatedCurrentCases, null);
  assert.ok(annualRes.futurePrediction.supportedHorizons.find(h => h.key === "7d").supported === false);
  assert.ok(annualRes.futurePrediction.supportedHorizons.find(h => h.key === "30d").supported === false);
  assert.ok(annualRes.futurePrediction.supportedHorizons.find(h => h.key === "2y").supported === true);
  annualRes.forecasts.forEach(fc => assert.ok(fc.lower80 >= 0 && fc.predictedValue >= 0));

  // Recent weekly observations ending 14 days before referenceNow (simulating normal reporting lag)
  const weeklyObs = [];
  const endRef = new Date("2026-12-16T00:00:00Z");
  for (let w = 65; w >= 2; w -= 1) {
    const dt = new Date(endRef.getTime() - w * 7 * 86400000);
    const seasonal = Math.sin((2 * Math.PI * (65 - w)) / 52) * 35;
    weeklyObs.push({
      date: dt.toISOString(),
      value: Math.max(5, Math.round(70 + seasonal + (65 - w) * 0.3)),
      precipMm: seasonal > 0 ? 110 : 12,
      tempMeanC: 25 + (seasonal / 20),
      rhMeanPct: 70
    });
  }

  const arena = evaluateAndSelectBestModel(
    weeklyObs.map(o => ({ ...o, dateObj: new Date(o.date) })),
    "weekly"
  );
  assert.equal(arena.evaluatedModels.length, 5);
  assert.ok(arena.evaluatedModels.some(m => m.key === "RIDGE_SARX"));
  assert.ok(arena.evaluatedModels.some(m => m.key === "GBDT"));

  const weeklyRes = runChronologicalForecast(weeklyObs, {
    cadence: "weekly",
    referenceNow: endRef,
    population: 2500000
  });
  assert.equal(weeklyRes.currentNowcast.reliable, true);
  assert.equal(weeklyRes.currentNowcast.status, "ESTIMATED_RELIABLY");
  assert.ok(Number.isFinite(weeklyRes.currentNowcast.estimatedCurrentCases));
  assert.ok(weeklyRes.currentNowcast.lower80 >= 0);
  assert.ok(weeklyRes.currentNowcast.upper80 >= weeklyRes.currentNowcast.estimatedCurrentCases);
  assert.ok(Number.isFinite(weeklyRes.currentNowcast.estimatedIncidencePer100k));
  assert.ok(["LOW", "MODERATE", "HIGH", "VERY_HIGH"].includes(weeklyRes.currentNowcast.riskLevel));

  // Supported sub-annual horizons unlock cleanly for weekly cadence and chain from current estimate
  for (const k of ["7d", "14d", "30d", "3m", "6m", "12m"]) {
    const h = weeklyRes.futurePrediction.supportedHorizons.find(x => x.key === k);
    assert.ok(h && h.supported, `Expected horizon ${k} to be supported for 64-week series`);
    assert.ok(h.forecastPoints.length >= 1);
    assert.equal(h.forecastPoints[0].isFromCurrentEstimate, true);
    h.forecastPoints.forEach(pt => {
      assert.ok(pt.lower80 >= 0 && pt.predictedCases >= 0 && pt.upper80 >= pt.predictedCases);
    });
  }
});

test("DYNAMIC JSON DATASET INGESTION & AUTOMATIC MODEL RETRAINING PERSISTENCE ON ISOLATED TEST DB", async () => {
  const connected = await connectDatabase();
  assert.equal(connected, true);
  const prisma = getPrisma();

  await prisma.forecastOutput.deleteMany({
    where: { modelRun: { datasetSource: { title: "Unit Test Live Weekly JSON Disease Feed" } } }
  });
  await prisma.forecastModelRun.deleteMany({
    where: { datasetSource: { title: "Unit Test Live Weekly JSON Disease Feed" } }
  });
  await prisma.diseaseSurveillanceSeries.deleteMany({
    where: { datasetSource: { title: "Unit Test Live Weekly JSON Disease Feed" } }
  });
  await prisma.predictDatasetSource.deleteMany({
    where: { title: "Unit Test Live Weekly JSON Disease Feed" }
  });

  const adminUser = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR" } });
  assert.ok(adminUser);
  const adminToken = jwt.sign(
    { id: adminUser.id, role: adminUser.role, tv: adminUser.tokenVersion },
    process.env.JWT_SECRET,
    { expiresIn: "15m" }
  );

  // Build 18 recent monthly records up to last month so Engine A nowcast & automatic ForecastModelRun persist
  const now = new Date();
  const jsonRecords = [];
  for (let back = 18; back >= 1; back -= 1) {
    const dt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    jsonRecords.push({
      date: dt.toISOString().slice(0, 10),
      district: "Bengaluru Urban",
      state: "Karnataka",
      disease: "Malaria",
      category: "VECTOR_BORNE",
      cases: 42 + ((18 - back) % 6) * 11
    });
  }

  const server = app.listen(0);
  try {
    const ingestRes = await requestJson(server, "POST", "/api/predictai/admin/datasets/ingest", {
      token: adminToken,
      body: {
        moduleType: "DISEASE",
        jsonRecords,
        provenance: {
          title: "Unit Test Live Weekly JSON Disease Feed",
          publisher: "PredictAI QA Verification",
          sourceUrl: "https://idsp.mohfw.gov.in/",
          licenseName: "GODL-India",
          geographicCoverage: "Bengaluru Urban, Karnataka",
          cadence: "monthly",
          dataTag: "PUBLIC_DATA"
        }
      }
    });
    assert.equal(ingestRes.status, 201);
    assert.equal(ingestRes.json.data.inserted, 18);
    assert.ok(ingestRes.json.data.modelEvaluation, "Expected automatic retraining metadata after DISEASE ingestion");
    assert.ok(ingestRes.json.data.modelEvaluation.evaluatedSeriesCount >= 1);

    const savedRun = await prisma.forecastModelRun.findFirst({
      where: { datasetSourceId: ingestRes.json.data.datasetSourceId, module: "DISEASE" },
      orderBy: { evaluatedAt: "desc" }
    });
    assert.ok(savedRun, "Expected persisted ForecastModelRun after ingestion");

    const outlookRes = await requestJson(server, "GET", "/api/predictai/environmental/outlook?cityId=bengaluru");
    assert.equal(outlookRes.status, 200);
    const malariaTrend = (outlookRes.json.data.regionalDiseaseTrends || []).find(
      t => t.diseaseCode === "malaria" && /Bengaluru/i.test(t.district)
    );
    assert.ok(malariaTrend, "Dynamically ingested Malaria series must appear automatically in environmental outlook");
    assert.ok(malariaTrend.currentNowcast, "Trend must expose Engine A currentNowcast");
    assert.equal(malariaTrend.currentNowcast.reliable, true);
    assert.ok(malariaTrend.futurePrediction?.supportedHorizons?.length >= 1);
    assert.ok(malariaTrend.modelComparison?.evaluatedModels?.length === 5);
  } finally {
    await prisma.forecastOutput.deleteMany({
      where: { modelRun: { datasetSource: { title: "Unit Test Live Weekly JSON Disease Feed" } } }
    });
    await prisma.forecastModelRun.deleteMany({
      where: { datasetSource: { title: "Unit Test Live Weekly JSON Disease Feed" } }
    });
    await prisma.diseaseSurveillanceSeries.deleteMany({
      where: { datasetSource: { title: "Unit Test Live Weekly JSON Disease Feed" } }
    });
    await prisma.predictDatasetSource.deleteMany({
      where: { title: "Unit Test Live Weekly JSON Disease Feed" }
    });
    await new Promise(r => server.close(r));
    await disconnectDatabase();
  }
});
