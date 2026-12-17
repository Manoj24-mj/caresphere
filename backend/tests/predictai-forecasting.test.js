"use strict";

require("./helpers/testDbConfig").initializeTestDatabaseEnvironment();

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "caresphere-predictai-test-jwt-secret-0123456789abcdef";

const app = require("../src/app");
const { getPrisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const { runChronologicalForecast } = require("../src/predictai/forecasting/timeSeriesEngine");
const { ingestVerifiedPublicDatasets } = require("../src/predictai/ingestion/seedBaselinePredictData");
const { resolveDiseaseSpec } = require("../src/predictai/ingestion/catalogMapper");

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

test("PREDICTAI FORECASTING ENGINE: chronological holdout, Seasonal-Naive comparison, and insufficient-history honesty", () => {
  // 1. 36-month seasonal synthetic test series with clear monsoon peak
  const monthlySeries = [];
  for (let i = 0; i < 36; i += 1) {
    const m = i % 12;
    const monsoonBoost = (m >= 6 && m <= 9) ? 80 : 10;
    monthlySeries.push({
      date: new Date(Date.UTC(2023 + Math.floor(i / 12), m, 1)).toISOString(),
      value: 20 + monsoonBoost + (i * 0.5),
      precipMm: (m >= 6 && m <= 9) ? 180 : 10
    });
  }

  const evalRes = runChronologicalForecast(monthlySeries, { cadence: "monthly", horizonSteps: 3 });
  assert.equal(evalRes.status, "EVALUATED");
  assert.equal(evalRes.modelVersion, "predictai-ml-v2.0");
  assert.equal(evalRes.beatsBaseline, true);
  assert.ok(evalRes.evaluation.trainPoints >= 24);
  assert.ok(evalRes.evaluation.holdoutPoints >= 1);
  assert.ok(Number.isFinite(evalRes.evaluation.mae));
  assert.ok(Number.isFinite(evalRes.evaluation.rmse));
  assert.ok(Number.isFinite(evalRes.evaluation.smape));
  assert.ok(Number.isFinite(evalRes.evaluation.wape));
  assert.ok(Number.isFinite(evalRes.evaluation.baselineMae));
  assert.equal(evalRes.forecasts.length, 3);
  evalRes.forecasts.forEach(fc => {
    assert.ok(fc.lower80 <= fc.predictedValue);
    assert.ok(fc.predictedValue <= fc.upper80);
  });

  // 2. Experimental flagging when model MAE does not outperform naive/persistence baseline
  const noisyBounceSeries = [
    { date: "2021-01-01T00:00:00Z", value: 10 },
    { date: "2022-01-01T00:00:00Z", value: 120 },
    { date: "2023-01-01T00:00:00Z", value: 20 },
    { date: "2024-01-01T00:00:00Z", value: 25 },
    { date: "2025-01-01T00:00:00Z", value: 25 }
  ];
  const belowBaseRes = runChronologicalForecast(noisyBounceSeries, { cadence: "annual", horizonSteps: 1 });
  assert.equal(belowBaseRes.beatsBaseline, false);
  assert.equal(belowBaseRes.status, "EXPERIMENTAL_BELOW_BASELINE");
  assert.ok(belowBaseRes.limitations.some(l => /experimental|not outperform/i.test(l)));

  // 3. Insufficient history must NEVER fabricate model metrics
  const tiny = [
    { date: "2026-01-01T00:00:00Z", value: 12 },
    { date: "2026-02-01T00:00:00Z", value: 15 }
  ];
  const emptyEval = runChronologicalForecast(tiny, { cadence: "monthly" });
  assert.equal(emptyEval.status, "INSUFFICIENT_HISTORY");
  assert.equal(emptyEval.evaluation, null);
  assert.equal(emptyEval.forecasts.length, 0);
  assert.match(emptyEval.limitations[0], /insufficient|required/i);
});

test("PREDICTAI INTERVAL CALIBRATION: missing, sparse, seasonal, volatile observations; intervals not a guaranteed range", () => {
  // 1. Missing observations (gaps in monthly series) — calibration still computable
  const gappedMonthly = [];
  for (let i = 0; i < 36; i += 1) {
    if (i % 7 === 3) continue; // skip some months to create gaps
    const m = i % 12;
    gappedMonthly.push({
      date: new Date(Date.UTC(2023 + Math.floor(i / 12), m, 1)).toISOString(),
      value: 20 + ((m >= 6 && m <= 9) ? 80 : 10),
      precipMm: (m >= 6 && m <= 9) ? 180 : 10
    });
  }
  const gappedRes = runChronologicalForecast(gappedMonthly, { cadence: "monthly", horizonSteps: 2 });
  assert.ok(gappedRes.status !== "INSUFFICIENT_HISTORY");
  assert.ok(gappedRes.evaluation.calibrationCoverage === null || (gappedRes.evaluation.calibrationCoverage >= 0 && gappedRes.evaluation.calibrationCoverage <= 1));
  assert.ok(gappedRes.evaluation.calibrationSummary !== null);
  assert.ok(gappedRes.evaluation.calibrationSummary.intervalNotGuarantee.includes("not a guaranteed range"));

  // 2. Sparse observations (minimal viable series — 8 monthly points)
  const sparse = [
    { date: "2023-01-01T00:00:00Z", value: 5 },
    { date: "2023-02-01T00:00:00Z", value: 8 },
    { date: "2023-03-01T00:00:00Z", value: 6 },
    { date: "2023-04-01T00:00:00Z", value: 9 },
    { date: "2023-05-01T00:00:00Z", value: 7 },
    { date: "2023-06-01T00:00:00Z", value: 10 },
    { date: "2023-07-01T00:00:00Z", value: 6 },
    { date: "2023-08-01T00:00:00Z", value: 11 }
  ];
  const sparseRes = runChronologicalForecast(sparse, { cadence: "monthly" });
  assert.ok(sparseRes.status === "LIMITED_HISTORY_EVALUATED" || sparseRes.status === "EVALUATED");
  assert.ok(sparseRes.evaluation.calibrationSummary !== null);

  // 3. Seasonal observations (clear monsoon pattern)
  const seasonal = [];
  for (let i = 0; i < 24; i += 1) {
    const m = i % 12;
    seasonal.push({
      date: new Date(Date.UTC(2024 + Math.floor(i / 12), m, 1)).toISOString(),
      value: m >= 6 && m <= 9 ? 100 : 20,
      precipMm: m >= 6 && m <= 9 ? 200 : 5
    });
  }
  const seasonalRes = runChronologicalForecast(seasonal, { cadence: "monthly" });
  assert.ok(seasonalRes.status === "EVALUATED" || seasonalRes.status === "LIMITED_HISTORY_EVALUATED" || seasonalRes.status === "EXPERIMENTAL_BELOW_BASELINE");
  assert.ok(seasonalRes.evaluation.calibrationSummary !== null);
  if (seasonalRes.evaluation.calibrationCoverage !== null) {
    const cov = seasonalRes.evaluation.calibrationCoverage;
    assert.ok(cov >= 0 && cov <= 1, `Coverage ${cov} must be between 0 and 1`);
  }

  // 4. Volatile observations (high variance)
  const volatile = [];
  for (let i = 0; i < 24; i += 1) {
    volatile.push({
      date: new Date(Date.UTC(2024 + Math.floor(i / 12), i % 12, 1)).toISOString(),
      value: i % 2 === 0 ? 200 : 5
    });
  }
  const volatileRes = runChronologicalForecast(volatile, { cadence: "monthly" });
  assert.ok(volatileRes.status !== "INSUFFICIENT_HISTORY");
  assert.ok(volatileRes.evaluation.calibrationSummary !== null);
  assert.ok(Array.isArray(volatileRes.limitations));
  volatileRes.limitations.forEach(lim => {
    assert.ok(typeof lim === "string" && lim.length > 0);
  });

  // 5. Intervals must never be presented as guaranteed range
  assert.ok(gappedRes.limitations.some(l => /not a guaranteed range/i.test(l)), "Gapped series must carry not-a-guaranteed-range warning");
  assert.ok(volatileRes.limitations.some(l => /not a guaranteed range/i.test(l)), "Volatile series must carry not-a-guaranteed-range warning");

  // 6. All forecast points must have lower80 <= predictedValue <= upper80
  [gappedRes, sparseRes, seasonalRes, volatileRes].forEach(res => {
    res.forecasts.forEach(fc => {
      assert.ok(fc.lower80 <= fc.predictedValue, `lower80 ${fc.lower80} > predicted ${fc.predictedValue}`);
      assert.ok(fc.predictedValue <= fc.upper80, `predicted ${fc.predictedValue} > upper80 ${fc.upper80}`);
    });
  });
});

test("PREDICTAI DYNAMIC DISEASE DISCOVERY: resolves multiple disease categories dynamically", () => {
  assert.equal(resolveDiseaseSpec("Dengue").category, "VECTOR_BORNE");
  assert.equal(resolveDiseaseSpec("Leptospirosis").category, "WATERBORNE");
  assert.equal(resolveDiseaseSpec("Influenza / ILI").category, "RESPIRATORY");
  assert.equal(resolveDiseaseSpec("Kyasanur Forest Disease", { category: "ENDEMIC" }).category, "ENDEMIC");
  const novel = resolveDiseaseSpec("Nipah Virus Encephalitis");
  assert.equal(novel.canonicalCode, "nipah_virus_encephalitis");
  assert.equal(novel.category, "ENDEMIC");
});

test("PREDICTAI INGESTION & 6 ADMIN MODULES API: real datasets, dynamic ingestion, RBAC isolation, and separation of LIVE vs FORECAST", async () => {
  const connected = await connectDatabase();
  assert.equal(connected, true);
  const prisma = getPrisma();

  // Clean up any prior run of this exact unit-test dataset in isolated caresphere_test_db
  await prisma.diseaseSurveillanceSeries.deleteMany({
    where: { datasetSource: { title: "Test Multi-Disease Surveillance Extract" } }
  });
  await prisma.predictDatasetSource.deleteMany({
    where: { title: "Test Multi-Disease Surveillance Extract" }
  });

  // Ingest verified real open datasets idempotently into isolated test DB
  await ingestVerifiedPublicDatasets({ force: false });

  const adminUser = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR" } });
  const patientUser = await prisma.user.findFirst({ where: { role: "PATIENT" } });
  assert.ok(adminUser && patientUser);

  const adminToken = jwt.sign({ id: adminUser.id, role: adminUser.role, tv: adminUser.tokenVersion }, process.env.JWT_SECRET, { expiresIn: "15m" });
  const patientToken = jwt.sign({ id: patientUser.id, role: patientUser.role, tv: patientUser.tokenVersion }, process.env.JWT_SECRET, { expiresIn: "15m" });

  const server = app.listen(0);
  try {
    // 1. Public health & outlook without auth (no PII leaked)
    const healthRes = await requestJson(server, "GET", "/api/predictai/health");
    assert.equal(healthRes.status, 200);
    assert.ok(healthRes.json.data.sourcesCount >= 3);
    assert.ok(healthRes.json.data.discoveredDiseasesCount >= 2);

    const outlookRes = await requestJson(server, "GET", "/api/predictai/environmental/outlook?cityId=bengaluru");
    assert.equal(outlookRes.status, 200);
    assert.equal(outlookRes.json.data.city.id, "bengaluru");
    assert.ok(outlookRes.json.data.weatherSummary.upcoming14Day.length >= 7);

    // 2. Patient blocked from Admin Prediction Centre & dataset ingestion (RBAC 403)
    const forbidAdminMod = await requestJson(server, "GET", "/api/predictai/admin/modules/disease", { token: patientToken });
    assert.equal(forbidAdminMod.status, 403);
    const forbidIngest = await requestJson(server, "POST", "/api/predictai/admin/datasets/ingest", {
      token: patientToken,
      body: { moduleType: "DISEASE", csvText: "date,area,cases\n2025-01-01,Bengaluru,5" }
    });
    assert.equal(forbidIngest.status, 403);

    const badModIngest = await requestJson(server, "POST", "/api/predictai/admin/datasets/ingest", {
      token: adminToken,
      body: { moduleType: "UNKNOWN_MOD", csvText: "date,area,cases\n2025-01-01,Bengaluru,5" }
    });
    assert.equal(badModIngest.status, 400);

    // 3. Admin dynamically ingests multi-disease waterborne + respiratory monthly CSV & verifies catalog discovery
    const months = [];
    for (let i = 0; i < 24; i += 1) {
      const dt = new Date(Date.UTC(2024, i, 1)).toISOString().slice(0, 10);
      months.push(`${dt},Bengaluru Urban,Leptospirosis,WATERBORNE,${10 + (i % 6) * 3}`);
      months.push(`${dt},Bengaluru Urban,Influenza,RESPIRATORY,${30 + (i % 12) * 4}`);
    }
    const ingestRes = await requestJson(server, "POST", "/api/predictai/admin/datasets/ingest", {
      token: adminToken,
      body: {
        moduleType: "DISEASE",
        csvText: ["date,district,disease,category,cases", ...months].join("\n"),
        provenance: {
          title: "Test Multi-Disease Surveillance Extract",
          publisher: "IDSP Unit Test",
          sourceUrl: "https://idsp.mohfw.gov.in/",
          licenseName: "GODL-India",
          geographicCoverage: "Bengaluru Urban, Karnataka",
          cadence: "monthly",
          dataTag: "PUBLIC_DATA"
        }
      }
    });
    assert.equal(ingestRes.status, 201);
    assert.equal(ingestRes.json.data.inserted, 48);

    // 4. All 6 independent Admin modules respond cleanly with explicit LIVE vs FORECAST / INSUFFICIENT separation
    const modules = ["disease", "beds", "blood", "medicine", "hospital", "staff"];
    for (const mod of modules) {
      const r = await requestJson(server, "GET", `/api/predictai/admin/modules/${mod}?cityId=bengaluru`, { token: adminToken });
      assert.equal(r.status, 200, `Module ${mod} failed`);
    }

    const diseaseMod = await requestJson(server, "GET", "/api/predictai/admin/modules/disease?cityId=bengaluru", { token: adminToken });
    const discovered = diseaseMod.json.data.discoveredDiseases.map(d => d.canonicalCode);
    assert.ok(discovered.includes("dengue"));
    assert.ok(discovered.includes("leptospirosis"));
    assert.ok(discovered.includes("influenza_ili"));

    const bloodMod = await requestJson(server, "GET", "/api/predictai/admin/modules/blood?cityId=bengaluru", { token: adminToken });
    assert.equal(bloodMod.json.data.externalRegistryStatus.eraktkoshLiveTelemetry, "BLOCKED_EXTERNAL_ACCESS");
    assert.ok(bloodMod.json.data.liveSnapshot.every(row => row.dataTag === "LIVE_DATA"));

    const medMod = await requestJson(server, "GET", "/api/predictai/admin/modules/medicine?cityId=bengaluru", { token: adminToken });
    assert.match(medMod.json.data.clinicalSafetyPolicy, /never prescribes|not independently recommend/i);

    // 5. Chronological forecast timestamps must advance strictly past current reference year/date (no stale 2026-01-01 annual predictions when current date is Dec 2026)
    const diseaseSeries = diseaseMod.json.data.forecasts || [];
    const annualItem = diseaseSeries.find(s => s.cadence === "annual" && Array.isArray(s.forecasts) && s.forecasts.length);
    if (annualItem) {
      const curYear = new Date().getUTCFullYear();
      const firstForecastYear = new Date(annualItem.forecasts[0].targetDate).getUTCFullYear();
      assert.ok(
        firstForecastYear > curYear,
        `Annual forecast targetDate (${annualItem.forecasts[0].targetDate}) must be strictly in the future (> ${curYear})`
      );
    }
  } finally {
    await new Promise(r => server.close(r));
    await disconnectDatabase();
  }
});
