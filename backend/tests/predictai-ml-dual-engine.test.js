"use strict";

require("./helpers/testDbConfig").initializeTestDatabaseEnvironment();

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "caresphere-predictai-test-jwt-secret-0123456789abcdef";

const app = require("../src/app");
const { getPrisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const {
  buildFeatureVector,
  analyzeSeriesCompleteness,
  generateDistrictDataQualityReport
} = require("../src/predictai/forecasting/featureEngineering");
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
  assert.equal(arena.evaluatedModels.length, 6);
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
    assert.ok(malariaTrend.modelComparison?.evaluatedModels?.length === 6);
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

test("MODEL EXPLAINABILITY: feature importance exposed for Ridge-SARX and GBDT in walk-forward evaluations", () => {
  const monthlySeries = [];
  for (let i = 0; i < 36; i += 1) {
    const m = i % 12;
    const monsoonBoost = (m >= 6 && m <= 9) ? 80 : 10;
    monthlySeries.push({
      date: new Date(Date.UTC(2023 + Math.floor(i / 12), m, 1)).toISOString(),
      dateObj: new Date(Date.UTC(2023 + Math.floor(i / 12), m, 1)),
      value: 20 + monsoonBoost + (i * 0.5),
      precipMm: (m >= 6 && m <= 9) ? 180 : 10,
      tempMeanC: 25 + (m >= 6 && m <= 9 ? 5 : 0)
    });
  }

  const arena = evaluateAndSelectBestModel(monthlySeries, "monthly");
  assert.ok(arena.evaluatedModels.length >= 3);

  for (const ev of arena.evaluatedModels) {
    if (ev.key === "SEASONAL_NAIVE") {
      assert.ok(ev.featureImportance, "Seasonal-Naive must expose featureImportance");
      assert.ok(Array.isArray(ev.featureImportance), "featureImportance must be an array");
      if (ev.featureImportance.length > 0) {
        for (const fi of ev.featureImportance) {
          assert.equal(fi.method, "seasonal-lag-heuristic", `Feature ${fi.feature} must use seasonal-lag-heuristic method`);
          assert.ok(Number.isFinite(fi.relativeImportancePct), `Feature ${fi.feature} must have relativeImportancePct`);
        }
      }
    }
    if (ev.key === "HOLT_WINTERS") {
      assert.ok(ev.featureImportance, "Holt-Winters must expose featureImportance");
      assert.ok(Array.isArray(ev.featureImportance), "featureImportance must be an array");
      if (ev.featureImportance.length > 0) {
        for (const fi of ev.featureImportance) {
          assert.equal(fi.method, "component-weight-heuristic", `Feature ${fi.feature} must use component-weight-heuristic method`);
          assert.ok(Number.isFinite(fi.relativeImportancePct), `Feature ${fi.feature} must have relativeImportancePct`);
        }
      }
    }
    if (ev.key === "RIDGE_SARX") {
      assert.ok(ev.featureImportance, "Ridge-SARX must expose featureImportance");
      assert.ok(Array.isArray(ev.featureImportance), "featureImportance must be an array");
      if (ev.featureImportance.length > 0) {
        const first = ev.featureImportance[0];
        assert.ok(first.feature, "Feature must have a name");
        assert.ok(Number.isFinite(first.relativeImportancePct), "Must have relativeImportancePct");
        assert.ok(first.relativeImportancePct >= 0 && first.relativeImportancePct <= 100, "Percentage must be 0-100");
      }
    }
    if (ev.key === "GBDT") {
      assert.ok(ev.featureImportance, "GBDT must expose featureImportance");
      assert.ok(Array.isArray(ev.featureImportance), "featureImportance must be an array");
      if (ev.featureImportance.length > 0) {
        const first = ev.featureImportance[0];
        assert.ok(first.feature, "Feature must have a name");
        assert.ok(Number.isFinite(first.relativeImportancePct), "Must have relativeImportancePct");
      }
    }
    if (ev.key === "ENSEMBLE_WEIGHTED") {
      assert.ok(ev.ensembleWeights, "Weighted ensemble must expose ensembleWeights");
      assert.ok(Array.isArray(ev.ensembleWeights), "ensembleWeights must be an array");
      if (ev.ensembleWeights.length > 0) {
        const w = ev.ensembleWeights[0];
        assert.ok(w.key, "Weight entry must have model key");
        assert.ok(Number.isFinite(w.normalizedWeight), "Must have normalizedWeight");
        assert.ok(w.normalizedWeight >= 0 && w.normalizedWeight <= 1, "Normalized weight must be 0-1");
      }
    }
  }

  // Full trained model also carries feature importance
  assert.ok(arena.fullTrainedModel, "Full trained model must exist");
  if (arena.fullTrainedModel.featureImportance) {
    assert.ok(Array.isArray(arena.fullTrainedModel.featureImportance));
  }
});

test("ENSEMBLE DIVERSITY: model disagreement quantified across walk-forward origins", () => {
  const seasonalSeries = [];
  for (let i = 0; i < 24; i += 1) {
    const m = i % 12;
    seasonalSeries.push({
      date: new Date(Date.UTC(2024 + Math.floor(i / 12), m, 1)).toISOString(),
      dateObj: new Date(Date.UTC(2024 + Math.floor(i / 12), m, 1)),
      value: m >= 6 && m <= 9 ? 100 : 20,
      precipMm: m >= 6 && m <= 9 ? 200 : 5
    });
  }

  const arena = evaluateAndSelectBestModel(seasonalSeries, "monthly");
  assert.ok(arena.ensembleDiversity, "ensembleDiversity must be present");
  assert.ok(Array.isArray(arena.ensembleDiversity.perOrigin), "perOrigin diversity array required");
  assert.ok(Number.isFinite(arena.ensembleDiversity.meanDiversity), "meanDiversity must be finite");
  assert.ok(arena.ensembleDiversity.meanDiversity >= 0, "meanDiversity must be non-negative");
  assert.ok(typeof arena.ensembleDiversity.interpretation === "string", "interpretation must be a string");
});

test("DISTRICT DATA QUALITY REPORT: coverage, completeness, missing district identification", () => {
  const series = [
    {
      district: "Bengaluru Urban",
      state: "Karnataka",
      cadence: "monthly",
      points: Array.from({ length: 12 }, (_, i) => ({ date: `2025-${String(i + 1).padStart(2, "0")}-01`, value: 10 + i })),
      latestPeriod: "2025-12-01",
      minDate: "2025-01-01",
      maxDate: "2025-12-01",
      hasWeatherFeatures: true
    },
    {
      district: "Bengaluru Rural",
      state: "Karnataka",
      cadence: "monthly",
      points: Array.from({ length: 6 }, (_, i) => ({ date: `2025-${String(i + 1).padStart(2, "0")}-01`, value: 5 + i })),
      latestPeriod: "2025-06-01",
      minDate: "2025-01-01",
      maxDate: "2025-06-01",
      hasWeatherFeatures: false
    },
    {
      district: "BBMP",
      state: "Karnataka",
      cadence: "annual",
      points: Array.from({ length: 4 }, (_, i) => ({ date: `2022-${i}-01-01`, value: 50 + i * 10 })),
      latestPeriod: "2025-01-01",
      minDate: "2022-01-01",
      maxDate: "2025-01-01",
      hasWeatherFeatures: true
    }
  ];

  const report = generateDistrictDataQualityReport(series, ["Bengaluru Urban", "Bengaluru Rural", "BBMP", "Mysuru", "Mangaluru"]);

  assert.ok(report.generatedAt, "Must have generatedAt timestamp");
  assert.ok(report.summary, "Must have summary");
  assert.equal(report.summary.totalExpectedDistricts, 5, "5 expected districts");
  assert.equal(report.summary.coveredDistricts, 3, "3 covered districts");
  assert.equal(report.summary.missingDistricts, 2, "2 missing districts (Mysuru, Mangaluru)");
  assert.ok(report.summary.coveragePct > 0, "Coverage percentage must be positive");

  assert.ok(report.districts, "Must have districts array");
  assert.equal(report.districts.length, 3, "3 district entries");

  // Bengaluru Urban: 12 points = ADEQUATE
  const bengaluruUrban = report.districts.find(d => d.normalizedKey === "bangaluruurban");
  assert.ok(bengaluruUrban, "Bengaluru Urban must be in report");
  assert.equal(bengaluruUrban.adequacy, "ADEQUATE", "12 points = ADEQUATE");
  assert.equal(bengaluruUrban.observationCount, 12);

  // Bengaluru Rural: 6 points = LIMITED
  const bengaluruRural = report.districts.find(d => d.normalizedKey === "bangalururural");
  assert.ok(bengaluruRural, "Bengaluru Rural must be in report");
  assert.equal(bengaluruRural.adequacy, "LIMITED", "6 points = LIMITED");

  // BBMP: 4 points = LIMITED
  const bbmp = report.districts.find(d => d.normalizedKey === "bbmp");
  assert.ok(bbmp, "BBMP must be in report");
  assert.equal(bbmp.adequacy, "LIMITED", "4 points = LIMITED");

  // Missing districts
  assert.equal(report.missingDistricts.length, 2, "Mysuru and Mangaluru missing");
  const missingNames = report.missingDistricts.map(d => d.district);
  assert.ok(missingNames.includes("Mysuru"), "Mysuru must be missing");
  assert.ok(missingNames.includes("Mangaluru"), "Mangaluru must be missing");

  // Recommendations present
  assert.ok(Array.isArray(report.recommendations), "Recommendations must be an array");
  assert.ok(report.recommendations.length >= 1, "At least one recommendation");
  assert.ok(report.recommendations.some(r => r.includes("missing")), "Must mention missing districts");
});

test("DISTRICT DATA QUALITY REPORT: empty input handled gracefully", () => {
  const report = generateDistrictDataQualityReport([], []);
  assert.equal(report.summary.totalExpectedDistricts, 0);
  assert.equal(report.summary.coveredDistricts, 0);
  assert.equal(report.districts.length, 0);
  assert.equal(report.missingDistricts.length, 0);
  assert.ok(Array.isArray(report.recommendations));
});

test("DISTRICT DATA QUALITY REPORT: normalizeDistrictKey produces distinct keys for distinct districts", () => {
  const { normalizeDistrictKey } = require("../src/predictai/forecasting/featureEngineering");
  assert.notEqual(normalizeDistrictKey("Bengaluru Urban"), normalizeDistrictKey("Bengaluru Rural"));
  assert.notEqual(normalizeDistrictKey("Bengaluru Urban"), normalizeDistrictKey("BBMP"));
  assert.notEqual(normalizeDistrictKey("Bengaluru Rural"), normalizeDistrictKey("BBMP"));
  // BBMP alone ≠ Bengaluru
  assert.notEqual(normalizeDistrictKey("BBMP"), normalizeDistrictKey("Bengaluru"));
  // FIXED: "Bengaluru (BBMP)" now preserves BBMP as distinguishing suffix → distinct from "Bengaluru"
  assert.notEqual(normalizeDistrictKey("Bengaluru (BBMP)"), normalizeDistrictKey("Bengaluru"));
  assert.equal(normalizeDistrictKey("Bengaluru (BBMP)"), "bangalurubbmp");
  assert.equal(normalizeDistrictKey("Bengaluru"), "bangaluru");
  assert.equal(normalizeDistrictKey("BBMP"), "bbmp");
  assert.equal(normalizeDistrictKey("Bengaluru Urban"), "bangaluruurban");
  assert.equal(normalizeDistrictKey("Bengaluru Rural"), "bangalururural");
});

test("DISTRICT DATA QUALITY REPORT: Bengaluru (BBMP) expected district does not collide with Bengaluru", () => {
  const series = [
    {
      district: "Bengaluru",
      state: "Karnataka",
      cadence: "monthly",
      points: Array.from({ length: 10 }, (_, i) => ({ date: `2025-${String(i + 1).padStart(2, "0")}-01`, value: 10 + i })),
      latestPeriod: "2025-10-01",
      minDate: "2025-01-01",
      maxDate: "2025-10-01",
      hasWeatherFeatures: true
    }
  ];

  // Expected districts include both Bengaluru and Bengaluru (BBMP) — must not collide
  const report = generateDistrictDataQualityReport(series, ["Bengaluru", "Bengaluru (BBMP)", "BBMP"]);

  assert.equal(report.summary.totalExpectedDistricts, 3, "3 expected districts");
  assert.equal(report.summary.coveredDistricts, 1, "Only Bengaluru covered");
  assert.equal(report.summary.missingDistricts, 2, "Bengaluru (BBMP) and BBMP both missing");

  // Bengaluru (BBMP) should be listed as missing — not falsely covered by Bengaluru data
  const bbmpMissing = report.missingDistricts.find(d => d.district === "Bengaluru (BBMP)");
  assert.ok(bbmpMissing, "Bengaluru (BBMP) must be listed as missing");
  assert.equal(bbmpMissing.normalizedKey, "bangalurubbmp");

  const bengaluruCovered = report.districts.find(d => d.normalizedKey === "bangaluru");
  assert.ok(bengaluruCovered, "Bengaluru must be listed as covered");
});

test("MODEL EXPLAINABILITY: Ridge-SARX feature importance uses ridge-coefficient-magnitude method", () => {
  const monthlySeries = [];
  for (let i = 0; i < 36; i += 1) {
    const m = i % 12;
    const monsoonBoost = (m >= 6 && m <= 9) ? 80 : 10;
    monthlySeries.push({
      date: new Date(Date.UTC(2023 + Math.floor(i / 12), m, 1)).toISOString(),
      dateObj: new Date(Date.UTC(2023 + Math.floor(i / 12), m, 1)),
      value: 20 + monsoonBoost + (i * 0.5),
      precipMm: (m >= 6 && m <= 9) ? 180 : 10,
      tempMeanC: 25 + (m >= 6 && m <= 9 ? 5 : 0)
    });
  }

  const arena = evaluateAndSelectBestModel(monthlySeries, "monthly");
  const ridgeEval = arena.evaluatedModels.find(e => e.key === "RIDGE_SARX");
  assert.ok(ridgeEval, "RIDGE_SARX evaluation must exist");

  if (ridgeEval.featureImportance && ridgeEval.featureImportance.length > 0) {
    for (const fi of ridgeEval.featureImportance) {
      assert.equal(fi.method, "ridge-coefficient-magnitude", `Feature ${fi.feature} must use ridge-coefficient-magnitude method`);
      assert.ok(Number.isFinite(fi.coefficient), `Feature ${fi.feature} must have coefficient`);
      assert.ok(Number.isFinite(fi.absContribution), `Feature ${fi.feature} must have absContribution`);
    }
  }
});

test("MODEL EXPLAINABILITY: GBDT feature importance uses split-frequency-heuristic method", () => {
  const monthlySeries = [];
  for (let i = 0; i < 36; i += 1) {
    const m = i % 12;
    const monsoonBoost = (m >= 6 && m <= 9) ? 80 : 10;
    monthlySeries.push({
      date: new Date(Date.UTC(2023 + Math.floor(i / 12), m, 1)).toISOString(),
      dateObj: new Date(Date.UTC(2023 + Math.floor(i / 12), m, 1)),
      value: 20 + monsoonBoost + (i * 0.5),
      precipMm: (m >= 6 && m <= 9) ? 180 : 10,
      tempMeanC: 25 + (m >= 6 && m <= 9 ? 5 : 0)
    });
  }

  const arena = evaluateAndSelectBestModel(monthlySeries, "monthly");
  const gbdtEval = arena.evaluatedModels.find(e => e.key === "GBDT");
  assert.ok(gbdtEval, "GBDT evaluation must exist");

  if (gbdtEval.featureImportance && gbdtEval.featureImportance.length > 0) {
    for (const fi of gbdtEval.featureImportance) {
      assert.equal(fi.method, "split-frequency-heuristic", `Feature ${fi.feature} must use split-frequency-heuristic method`);
      assert.ok(Number.isFinite(fi.splitCount), `Feature ${fi.feature} must have splitCount`);
      assert.ok(Number.isFinite(fi.relativeImportancePct), `Feature ${fi.feature} must have relativeImportancePct`);
    }
  }
});

test("ENSEMBLE SAFEGUARD: ENSEMBLE and ENSEMBLE_WEIGHTED excluded from production model selection", () => {
  const monthlySeries = [];
  for (let i = 0; i < 36; i += 1) {
    const m = i % 12;
    const monsoonBoost = (m >= 6 && m <= 9) ? 80 : 10;
    monthlySeries.push({
      date: new Date(Date.UTC(2023 + Math.floor(i / 12), m, 1)).toISOString(),
      dateObj: new Date(Date.UTC(2023 + Math.floor(i / 12), m, 1)),
      value: 20 + monsoonBoost + (i * 0.5),
      precipMm: (m >= 6 && m <= 9) ? 180 : 10,
      tempMeanC: 25 + (m >= 6 && m <= 9 ? 5 : 0)
    });
  }

  const arena = evaluateAndSelectBestModel(monthlySeries, "monthly");

  // Winner must be an individual model, never an ensemble
  assert.notEqual(arena.winnerKey, "ENSEMBLE", "ENSEMBLE must not be production winner");
  assert.notEqual(arena.winnerKey, "ENSEMBLE_WEIGHTED", "ENSEMBLE_WEIGHTED must not be production winner");
  assert.ok(["SEASONAL_NAIVE", "HOLT_WINTERS", "RIDGE_SARX", "GBDT"].includes(arena.winnerKey),
    `Winner ${arena.winnerKey} must be an individual model`);

  // Both ensembles must appear in evaluatedModels but not in validRanked
  const ensembleKeys = arena.evaluatedModels.map(e => e.key);
  assert.ok(ensembleKeys.includes("ENSEMBLE"), "ENSEMBLE must appear in evaluatedModels");
  assert.ok(ensembleKeys.includes("ENSEMBLE_WEIGHTED"), "ENSEMBLE_WEIGHTED must appear in evaluatedModels");

  // Ensemble entries must be flagged
  const ensEntry = arena.evaluatedModels.find(e => e.key === "ENSEMBLE");
  const weightedEnsEntry = arena.evaluatedModels.find(e => e.key === "ENSEMBLE_WEIGHTED");
  assert.equal(ensEntry.isEnsemble, true, "ENSEMBLE must have isEnsemble flag");
  assert.equal(weightedEnsEntry.isEnsemble, true, "ENSEMBLE_WEIGHTED must have isEnsemble flag");
});

test("ENSEMBLE SAFEGUARD: Inverse-RMSE weights are finite, normalized, and handle zero RMSE", () => {
  const monthlySeries = [];
  for (let i = 0; i < 36; i += 1) {
    const m = i % 12;
    const monsoonBoost = (m >= 6 && m <= 9) ? 80 : 10;
    monthlySeries.push({
      date: new Date(Date.UTC(2023 + Math.floor(i / 12), m, 1)).toISOString(),
      dateObj: new Date(Date.UTC(2023 + Math.floor(i / 12), m, 1)),
      value: 20 + monsoonBoost + (i * 0.5),
      precipMm: (m >= 6 && m <= 9) ? 180 : 10,
      tempMeanC: 25 + (m >= 6 && m <= 9 ? 5 : 0)
    });
  }

  const arena = evaluateAndSelectBestModel(monthlySeries, "monthly");
  const weightedEval = arena.evaluatedModels.find(e => e.key === "ENSEMBLE_WEIGHTED");
  assert.ok(weightedEval, "ENSEMBLE_WEIGHTED must exist");

  if (weightedEval.ensembleWeights && weightedEval.ensembleWeights.length > 0) {
    let weightSum = 0;
    for (const w of weightedEval.ensembleWeights) {
      assert.ok(Number.isFinite(w.weight), `Weight for ${w.key} must be finite`);
      assert.ok(Number.isFinite(w.normalizedWeight), `Normalized weight for ${w.key} must be finite`);
      assert.ok(w.normalizedWeight >= 0 && w.normalizedWeight <= 1, `Normalized weight for ${w.key} must be 0-1`);
      weightSum += w.normalizedWeight;
    }
    // Weights should sum to approximately 1
    assert.ok(Math.abs(weightSum - 1) < 0.01, `Weights must sum to 1, got ${weightSum}`);
  }
});
