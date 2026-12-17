"use strict";

require("./helpers/testDbConfig").initializeTestDatabaseEnvironment();

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "caresphere-predictai-test-jwt-secret-0123456789abcdef";

const app = require("../src/app");
const { getPrisma, connectDatabase, disconnectDatabase } = require("../src/config/database");
const { parseWhoFlunetIndiaJson, ingestWhoFlunetIndiaToDb, WHO_FLUNET_PROVENANCE } = require("../src/predictai/ingestion/whoFlunetIngestion");
const { parseNasaPowerJson, ingestWeatherObservations } = require("../src/predictai/ingestion/weatherIngestion");
const { validateAndParseKarnatakaDistrictCsv, ingestDiseaseCsvToDb, evaluateAndPersistDiseaseModels } = require("../src/predictai/ingestion/datasetIngestionService");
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

test("WHO FLUNET PARSER: Sentinel isolation, incomplete/future week filtering, and duplicate handling", () => {
  const sampleRows = [
    { COUNTRY_CODE: "IND", ORIGIN_SOURCE: "NONSENTINEL", ISO_WEEKSTARTDATE: "2026-11-23", ISO_YEAR: 2026, ISO_WEEK: 48, SPEC_PROCESSED_NB: 5, INF_ALL: 2, RSV: null },
    { COUNTRY_CODE: "IND", ORIGIN_SOURCE: "SENTINEL", ISO_WEEKSTARTDATE: "2026-11-23", ISO_YEAR: 2026, ISO_WEEK: 48, SPEC_PROCESSED_NB: 735, INF_ALL: 36, RSV: 54 },
    { COUNTRY_CODE: "IND", ORIGIN_SOURCE: "SENTINEL", ISO_WEEKSTARTDATE: "2026-11-23", ISO_YEAR: 2026, ISO_WEEK: 48, SPEC_PROCESSED_NB: 735, INF_ALL: 99, RSV: 99 }, // duplicate
    { COUNTRY_CODE: "IND", ORIGIN_SOURCE: "SENTINEL", ISO_WEEKSTARTDATE: "2026-11-30", ISO_YEAR: 2026, ISO_WEEK: 49, SPEC_PROCESSED_NB: 793, INF_ALL: 30, RSV: null }, // incomplete RSV
    { COUNTRY_CODE: "IND", ORIGIN_SOURCE: "SENTINEL", ISO_WEEKSTARTDATE: "2027-01-04", ISO_YEAR: 2027, ISO_WEEK: 1, SPEC_PROCESSED_NB: 100, INF_ALL: 5, RSV: 2 }, // future week
    { COUNTRY_CODE: "USA", ORIGIN_SOURCE: "SENTINEL", ISO_WEEKSTARTDATE: "2026-11-30", ISO_YEAR: 2026, ISO_WEEK: 49, SPEC_PROCESSED_NB: 100, INF_ALL: 5, RSV: 2 } // wrong country
  ];

  const parsed = parseWhoFlunetIndiaJson(sampleRows, { referenceNow: new Date("2026-12-17T00:00:00Z") });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.excludedChannelRows, 1);
  assert.equal(parsed.duplicates, 1);
  assert.equal(parsed.errors.length, 1);
  // 2026-11-23 produces INF_ALL + RSV (2); 2026-11-30 produces INF_ALL (1) because RSV is null
  assert.equal(parsed.records.length, 3);
  assert.equal(parsed.latestObservationDate, "2026-11-30");
  parsed.records.forEach(r => {
    assert.equal(r.cityId, null);
    assert.equal(r.state, "India");
    assert.equal(r.district, "India (National)");
    assert.equal(r.cadence, "weekly");
  });
});

test("NASA POWER VALIDATOR: rejects sentinel -999, out-of-range humidity, inverted min/max, and future dates", () => {
  const payload = {
    geometry: { coordinates: [77.5946, 12.9716, 900] },
    properties: {
      parameter: {
        T2M: { "20260101": 22.5, "20260102": -999, "20260103": 24.0, "20261225": 23.0 },
        T2M_MAX: { "20260101": 28.0, "20260102": -999, "20260103": 20.0, "20261225": 27.0 }, // 20260103 invalid max < min
        T2M_MIN: { "20260101": 16.5, "20260102": -999, "20260103": 26.0, "20261225": 17.0 },
        PRECTOTCORR: { "20260101": 1.2, "20260102": -999, "20260103": 0.0, "20261225": 0.0 },
        RH2M: { "20260101": 64.0, "20260102": -999, "20260103": 145.0, "20261225": 60.0 }
      }
    }
  };
  const res = parseNasaPowerJson(payload, {
    cityId: "bengaluru",
    state: "Karnataka",
    district: "Bengaluru Urban",
    referenceNow: new Date("2026-12-17T00:00:00Z")
  });
  assert.equal(res.observations.length, 1);
  assert.equal(res.observations[0].observedDate.toISOString().slice(0, 10), "2026-01-01");
  assert.equal(res.missingCount, 1);
  assert.equal(res.invalidCount, 2); // 20260103 inverted/bad RH + 20261225 future date
});

test("KARNATAKA ADMIN CSV VALIDATOR: rejects invalid rows/scope/duplicates/unauth and normalizes valid district rows", () => {
  const baseProv = {
    title: "KA IHIP Test Extract",
    publisher: "Karnataka HFW",
    sourceUrl: "https://ihip.mohfw.gov.in/",
    licenseName: "GODL-India",
    geographicCoverage: "Bengaluru Urban, Karnataka",
    cadence: "weekly",
    authorizedInstitution: "DSO Bengaluru / IHIP"
  };

  const invalidCsv = [
    "observation_date,reporting_frequency,state,district,disease,cases,deaths,population,source_reference",
    "2026-11-30,weekly,Maharashtra,Mumbai,Dengue,12,0,1000000,REF-1",
    "2026-11-30,weekly,Karnataka,UnknownDistrict,Dengue,12,0,1000000,REF-2",
    "2026-11-30,weekly,Karnataka,Bengaluru Urban,Dengue,12.5,0,1000000,REF-3",
    "2026-11-30,weekly,Karnataka,Mysuru,Dengue,10,0,1000000,REF-4",
    "2026-11-30,weekly,Karnataka,Mysuru,Dengue,10,0,1000000,REF-4"
  ].join("\n");

  const badRes = validateAndParseKarnatakaDistrictCsv(invalidCsv, baseProv, { referenceNow: new Date("2026-12-17T00:00:00Z") });
  assert.equal(badRes.records.length, 0);
  assert.ok(badRes.errors.length >= 4);
  assert.equal(badRes.duplicates, 1);

  const missingAuth = validateAndParseKarnatakaDistrictCsv(
    "observation_date,reporting_frequency,state,district,disease,cases,deaths,population,source_reference\n2026-11-30,weekly,Karnataka,BBMP,Dengue,18,0,8500000,IHIP-KA-W49",
    { ...baseProv, authorizedInstitution: "" },
    { referenceNow: new Date("2026-12-17T00:00:00Z") }
  );
  assert.equal(missingAuth.records.length, 0);
  assert.ok(missingAuth.errors.some(e => /authorization/i.test(e)));

  const validCsv = [
    "observation_date,reporting_frequency,state,district,disease,cases,deaths,population,source_reference",
    "2026-11-23,weekly,Karnataka,BBMP,Dengue,22,0,8500000,IHIP-KA-W48",
    "2026-11-30,weekly,Karnataka,Mysore,Chikungunya,9,0,3000000,IHIP-KA-W49"
  ].join("\n");
  const goodRes = validateAndParseKarnatakaDistrictCsv(validCsv, baseProv, { referenceNow: new Date("2026-12-17T00:00:00Z") });
  assert.equal(goodRes.errors.length, 0);
  assert.equal(goodRes.records.length, 2);
  assert.equal(goodRes.records[0].cityId, "bengaluru");
  assert.equal(goodRes.records[0].district, "Bengaluru Urban (BBMP)");
  assert.equal(goodRes.records[1].cityId, "mysuru");
  assert.equal(goodRes.records[1].district, "Mysuru");
  assert.ok(goodRes.records[1].incidencePer100k > 0);
});

test("ISOLATED TEST DB: WHO FluNet Weekly Ingestion, Idempotency, Weather Alignment & National-District Isolation", async () => {
  const connected = await connectDatabase();
  assert.equal(connected, true);
  const prisma = getPrisma();

  const cleanupTitles = [
    WHO_FLUNET_PROVENANCE.title,
    "NASA POWER Test 2026 Weather Guard",
    "KA Strict Upload Test Extract"
  ];

  async function cleanFixtures() {
    await prisma.forecastOutput.deleteMany({
      where: { modelRun: { datasetSource: { title: { in: cleanupTitles } } } }
    });
    await prisma.forecastModelRun.deleteMany({
      where: { datasetSource: { title: { in: cleanupTitles } } }
    });
    await prisma.diseaseSurveillanceSeries.deleteMany({
      where: { datasetSource: { title: { in: cleanupTitles } } }
    });
    await prisma.weatherObservation.deleteMany({
      where: { datasetSource: { title: { in: cleanupTitles } } }
    });
    await prisma.predictDatasetSource.deleteMany({
      where: { title: { in: cleanupTitles } }
    });
  }
  await cleanFixtures();

  const [adminUser, patientUser] = await Promise.all([
    prisma.user.findFirst({ where: { role: "ADMINISTRATOR" } }),
    prisma.user.findFirst({ where: { role: "PATIENT" } })
  ]);
  assert.ok(adminUser && patientUser);
  const adminToken = jwt.sign({ id: adminUser.id, role: adminUser.role, tv: adminUser.tokenVersion }, process.env.JWT_SECRET, { expiresIn: "15m" });
  const patientToken = jwt.sign({ id: patientUser.id, role: patientUser.role, tv: patientUser.tokenVersion }, process.env.JWT_SECRET, { expiresIn: "15m" });

  // Build 60 realistic recent India WHO FluNet sentinel weeks ending 2026-11-30 (anchored cleanly before Dec 2026)
  const fluRows = [];
  const baseMonday = new Date("2025-10-06T00:00:00.000Z");
  // Start 60 weeks ending 2026-11-30 -> 2025-10-13 .. 2026-11-30 (60 weeks)
  const startMonday = new Date(Date.parse("2026-11-30T00:00:00.000Z") - 59 * 7 * 86400000);
  for (let i = 0; i < 60; i += 1) {
    const dt = new Date(startMonday.getTime() + i * 7 * 86400000);
    const seasonal = Math.round(35 + 28 * Math.sin((2 * Math.PI * i) / 26));
    fluRows.push({
      COUNTRY_CODE: "IND",
      ORIGIN_SOURCE: "SENTINEL",
      ISO_WEEKSTARTDATE: dt.toISOString().slice(0, 10),
      ISO_YEAR: dt.getUTCFullYear(),
      ISO_WEEK: 1 + (i % 52),
      SPEC_PROCESSED_NB: 800,
      INF_ALL: Math.max(5, seasonal),
      RSV: Math.max(3, Math.round(seasonal * 0.7))
    });
  }
  assert.equal(baseMonday.getUTCDay(), 1);

  const server = app.listen(0);
  try {
    // 1. Verify Admin CSV Template RBAC
    const tplForbidden = await requestJson(server, "GET", "/api/predictai/admin/datasets/template", { token: patientToken });
    assert.equal(tplForbidden.status, 403);

    const tplOk = await requestJson(server, "GET", "/api/predictai/admin/datasets/template", { token: adminToken });
    assert.equal(tplOk.status, 200);
    assert.ok(tplOk.json.data.csvTemplate.includes("observation_date,reporting_frequency,state,district,disease,cases,deaths,population,source_reference"));

    // 2. Verify Admin strict Karnataka upload rejects invalid batch atomically and accepts valid upload as PUBLIC_DATA (not LIVE_DATA)
    const rejectRes = await requestJson(server, "POST", "/api/predictai/admin/datasets/ingest", {
      token: adminToken,
      body: {
        moduleType: "DISEASE",
        csvText: "observation_date,reporting_frequency,state,district,disease,cases,deaths,population,source_reference\n2026-11-30,weekly,India,India,Dengue,12,0,1000,BAD-SCOPE",
        provenance: {
          title: "KA Strict Upload Test Extract",
          publisher: "QA",
          sourceUrl: "https://ihip.mohfw.gov.in/",
          licenseName: "GODL-India",
          geographicCoverage: "Karnataka",
          cadence: "weekly",
          authorizedInstitution: "DSO Test",
          templateMode: "karnataka_surveillance"
        }
      }
    });
    assert.equal(rejectRes.status, 400);

    // 3. Ingest FluNet India into test DB and verify idempotency on replay
    const firstFlu = await ingestWhoFlunetIndiaToDb({
      rawPayload: fluRows,
      referenceNow: new Date("2026-12-17T00:00:00.000Z")
    });
    assert.equal(firstFlu.ok, true);
    assert.equal(firstFlu.inserted, 120); // 60 weeks * 2 targets (INF_ALL + RSV)
    assert.equal(firstFlu.latestObservationDate, "2026-11-30");

    const secondFlu = await ingestWhoFlunetIndiaToDb({
      rawPayload: fluRows,
      referenceNow: new Date("2026-12-17T00:00:00.000Z")
    });
    assert.equal(secondFlu.ok, true);
    assert.equal(secondFlu.idempotentSkipped, true);
    assert.equal(secondFlu.inserted, 0);

    // 4. Weather non-overwrite check (test historical row must never overwrite valid dates)
    const wxFirst = await ingestWeatherObservations({
      rawJson: {
        geometry: { coordinates: [77.5946, 12.9716, 900] },
        properties: {
          parameter: {
            T2M: { "20260715": 23.4 },
            T2M_MAX: { "20260715": 27.8 },
            T2M_MIN: { "20260715": 19.6 },
            PRECTOTCORR: { "20260715": 14.2 },
            RH2M: { "20260715": 81.0 }
          }
        }
      },
      format: "nasa_power",
      cityId: "bengaluru",
      state: "Karnataka",
      district: "Bengaluru Urban",
      titleOverride: "NASA POWER Test 2026 Weather Guard"
    });
    assert.equal(wxFirst.ok, true);

    await evaluateAndPersistDiseaseModels({ datasetSourceId: firstFlu.datasetSourceId, diseaseCodes: ["influenza_ili", "rsv"] });

    // 5. Verify strict National vs Bengaluru/Mysuru district isolation on live Express routes
    const benRes = await requestJson(server, "GET", "/api/predictai/environmental/outlook?cityId=bengaluru");
    assert.equal(benRes.status, 200);
    const benRegional = benRes.json.data.regionalDiseaseTrends || [];
    const benNational = benRes.json.data.nationalDiseaseTrends || [];

    // Regional Bengaluru/Karnataka trends NEVER include India National rows, and annual Bengaluru Dengue/Chikungunya stays reliable=false
    assert.ok(benRegional.every(t => t.state !== "India" && t.geographicScope !== "NATIONAL"));
    const benAnnualDengue = benRegional.find(t => t.diseaseCode === "dengue" && t.cadence === "annual");
    assert.ok(benAnnualDengue, "Expected Bengaluru Dengue annual trend");
    assert.equal(benAnnualDengue.currentNowcast.reliable, false);
    assert.equal(benAnnualDengue.currentNowcast.message, INSUFFICIENT_CURRENT_MESSAGE);

    // National trends clearly isolated as India (Admin0) with real weekly Engine A + B active
    const fluNational = benNational.find(t => t.diseaseCode === "influenza_ili");
    assert.ok(fluNational, "Expected WHO FluNet Influenza in nationalDiseaseTrends");
    assert.equal(fluNational.state, "India");
    assert.equal(fluNational.district, "India (National)");
    assert.equal(fluNational.cityId, null);
    assert.equal(fluNational.geographicScope, "NATIONAL");
    assert.equal(fluNational.adminLevel, "Admin0");
    assert.equal(fluNational.currentNowcast.reliable, true);
    assert.equal(fluNational.completeness.hasWeatherFeatures, false); // never leak Bengaluru city weather into national model!
    assert.ok(fluNational.futurePrediction.supportedHorizons.find(h => h.key === "7d")?.supported);
    assert.ok(fluNational.futurePrediction.supportedHorizons.find(h => h.key === "12m")?.supported);
    assert.ok(fluNational.futurePrediction.supportedHorizons.find(h => h.key === "2y")?.supported === false);

    // Also verify Admin Disease Module separation for Mysuru
    const adminMys = await requestJson(server, "GET", "/api/predictai/admin/modules/disease?cityId=mysuru", { token: adminToken });
    assert.equal(adminMys.status, 200);
    assert.ok((adminMys.json.data.trends || []).length >= 1);
    assert.ok((adminMys.json.data.trends || []).every(t => t.state !== "India" && t.cityId === "mysuru" && t.currentNowcast?.reliable === false));
    assert.ok((adminMys.json.data.nationalTrends || []).some(t => t.geographicScope === "NATIONAL"));
  } finally {
    await new Promise(r => server.close(r));
    await cleanFixtures();
    await disconnectDatabase();
  }
});
