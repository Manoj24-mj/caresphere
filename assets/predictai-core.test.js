const assert = require("node:assert/strict");
const test = require("node:test");
const predictAI = require("./predictai-core.js");

test("parses quoted CSV fields without fabricating health observations", () => {
  const rows = predictAI.parseCsv('name,description\nCareSphere,"health data, source pending"');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].values.description, "health data, source pending");
});

test("rejects CSV with no observations", () => {
  assert.throws(() => predictAI.parseCsv("date,area,cases"), /header and at least one data row/);
});

test("rejects malformed CSV quoting", () => {
  assert.throws(() => predictAI.parseCsv('name,description\nCareSphere,"unclosed'), /unclosed quoted field/);
});

test("validates required dataset columns", () => {
  const result = predictAI.validateDataset("name,description\nCareSphere,source pending", "disease");
  assert.match(result.errors[0], /Missing required columns: date, area, cases/);
  assert.equal(result.records.length, 0);
});

test("supports multi-disease discovery columns and generates safe SVG chart distinguishing historical vs forecast", () => {
  const csv = [
    "date,area,disease,category,cases",
    "2025-06-01,Bengaluru Urban,Dengue,VECTOR_BORNE,120",
    "2025-07-01,Bengaluru Urban,Leptospirosis,WATERBORNE,18"
  ].join("\n");
  const result = predictAI.validateDataset(csv, "disease");
  assert.equal(result.errors.length, 0);
  assert.equal(result.records.length, 2);
  assert.equal(result.records[1].disease, "Leptospirosis");

  const svg = predictAI.buildSvgTrendChart({
    historical: [{ date: "2025-06-01", cases: 120 }, { date: "2025-07-01", cases: 145 }],
    forecasts: [{ date: "2025-08-01", predictedCases: 160, lower80: 130, upper80: 195 }],
    title: "Bengaluru <script>xss</script> Trend"
  });
  assert.match(svg, /<svg/);
  assert.match(svg, /stroke-dasharray="5,4"/);
  assert.doesNotMatch(svg, /<script>xss<\/script>/);
});

test("renders exact role-specific Predictor headings and workspaces without mixing roles", () => {
  const vm = require("node:vm");
  const fs = require("node:fs");
  const path = require("node:path");
  const sandbox = {
    CareSpherePredictAICore: predictAI,
    document: {
      documentElement: { lang: "en" },
      addEventListener: () => {},
      getElementById: () => null
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const code = fs.readFileSync(path.join(__dirname, "predictai.js"), "utf8");
  vm.runInNewContext(code, sandbox);

  const patientHtml = sandbox.CareSpherePredictAI.render("patient", { skipFetchIfSame: true });
  assert.match(patientHtml, /<strong>Disease Predictor<\/strong>/);
  assert.match(patientHtml, /data-predictai-view="patient"/);

  const doctorHtml = sandbox.CareSpherePredictAI.render("doctor", { skipFetchIfSame: true });
  assert.match(doctorHtml, /<strong>Predictor<\/strong>/);
  assert.match(doctorHtml, /Doctor Clinical Decision-Support/);
  assert.match(doctorHtml, /data-predictai-view="doctor"/);

  const hospHtml = sandbox.CareSpherePredictAI.render("hospital", { skipFetchIfSame: true });
  assert.match(hospHtml, /<strong>Predictor<\/strong>/);
  assert.match(hospHtml, /data-predictai-view="hospital"/);
  assert.doesNotMatch(hospHtml, /Dataset Ingestion & Provenance/);

  const adminHtml = sandbox.CareSpherePredictAI.render("admin", { skipFetchIfSame: true });
  assert.match(adminHtml, /<strong>Predictor<\/strong>/);
  assert.match(adminHtml, /Bed Availability Predictor/);
  assert.match(adminHtml, /Blood Demand Predictor/);
  assert.match(adminHtml, /Medicine Demand Predictor/);
  assert.match(adminHtml, /Hospital Demand Predictor/);
  assert.match(adminHtml, /Staff Requirement Predictor/);
  assert.match(adminHtml, /Data Quality &amp; Model Monitoring|Data Quality & Model Monitoring/);
  assert.match(adminHtml, /data-predictai-view="admin"/);
});

test("Patient Disease Predictor workspace renders multi-factor assessment controls and client API exposes assessPredictDiseaseRisk", () => {
  const vm = require("node:vm");
  const fs = require("node:fs");
  const path = require("node:path");
  const sandbox = {
    CareSpherePredictAICore: predictAI,
    CareSphereAPI: {
      getToken: () => "fake.jwt.tok",
      getUser: () => ({ id: "pat-1", role: "PATIENT", cityId: "bengaluru", profile: { fullName: "Test Citizen" } }),
      getAuthState: () => ({ authenticated: true, viewRole: "patient", role: "PATIENT" }),
      getPredictMySummary: async () => ({ success: false }),
      getPredictConsents: async () => ({ success: false }),
      listPredictDependents: async () => ({ success: false }),
      assessPredictDiseaseRisk: async () => ({ success: true, data: { assessment: {} } })
    },
    document: {
      documentElement: { lang: "en" },
      addEventListener: () => {},
      getElementById: () => null
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const code = fs.readFileSync(path.join(__dirname, "predictai.js"), "utf8");
  vm.runInNewContext(code, sandbox);

  const authPatientHtml = sandbox.CareSpherePredictAI.render("patient", { skipFetchIfSame: true });
  for (const expected of [
    'data-predictai-form="disease-assessment"',
    'name="populationGroup"',
    'name="gender"',
    'name="severity"',
    'name="durationDays"',
    'name="medicalHistory"',
    'name="riskFactor"',
    "Asymptomatic / Quick Submit"
  ]) {
    assert.ok(authPatientHtml.includes(expected), `Missing Disease Predictor UI control: ${expected}`);
  }

  const apiCode = fs.readFileSync(path.join(__dirname, "caresphere-api.js"), "utf8");
  assert.ok(apiCode.includes("assessPredictDiseaseRisk"), "CareSphereAPI must expose assessPredictDiseaseRisk");
});

test("renders modern Patient Disease Predictor overview cards, 7-step guided wizard, analytics charts, and qualitative assessment panels", () => {
  const vm = require("node:vm");
  const fs = require("node:fs");
  const path = require("node:path");
  const sandbox = {
    CareSpherePredictAICore: predictAI,
    CareSphereAPI: {
      getToken: () => "fake.jwt.tok",
      getUser: () => ({ id: "pat-2", role: "PATIENT", cityId: "bengaluru", profile: { fullName: "Test Patient" } }),
      getAuthState: () => ({ authenticated: true, viewRole: "patient", role: "PATIENT" }),
      getPredictMySummary: async () => ({ success: false }),
      getPredictConsents: async () => ({ success: false }),
      listPredictDependents: async () => ({ success: false })
    },
    document: {
      documentElement: { lang: "en" },
      addEventListener: () => {},
      getElementById: () => null
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const code = fs.readFileSync(path.join(__dirname, "predictai.js"), "utf8");
  vm.runInNewContext(code, sandbox);

  const html = sandbox.CareSpherePredictAI.render("patient", { skipFetchIfSame: true });
  for (const marker of [
    "Disease Prediction Trends",
    "See how diseases have changed over time and what may happen next.",
    'aria-label="AI Disease Intelligence Overview"',
    "Your Health Check",
    "Diseases in Your Area",
    "Seasonal Health Update",
    "Your Prevention Plan",
    'aria-label="Guided 7-Step Disease Assessment"',
    "Step 1 of 7",
    "Who are you checking for?",
    "data-predictai-action=\"pick-pop-group\"",
    "Explore More Health Trends",
    "data-predictai-analytics-tab=\"compare\"",
    "data-predictai-analytics-tab=\"heatmap\"",
    "data-predictai-analytics-tab=\"regional\"",
    "About this prediction",
    "PredictAI provides health guidance. It does not replace a doctor or confirm a medical diagnosis."
  ]) {
    assert.ok(html.includes(marker), `Missing upgraded Disease Predictor UI marker: ${marker}`);
  }

  // Section 9 Exact Citizen Dashboard Order: Graph -> Community/Regional Trends -> 4 Summary Cards -> Guided Assessment -> About Prediction
  const idxGraph = html.indexOf("Disease Prediction Trends");
  const idxCommunity = html.indexOf('aria-label="Community Health Trends"');
  const idxCards = html.indexOf('aria-label="AI Disease Intelligence Overview"');
  const idxWizard = html.indexOf('aria-label="Guided 7-Step Disease Assessment"');
  const idxAbout = html.indexOf("About this prediction");
  assert.ok(idxGraph > -1 && idxGraph < idxCommunity && idxCommunity < idxCards && idxCards < idxWizard && idxWizard < idxAbout, "Mandatory Section 9 layman-friendly dashboard order violated");

  // Negative lower80 forecast bound is clamped to >= 0 in SVG tooltip/band
  const clampedTrendSvg = predictAI.buildSvgTrendChart({
    historical: [{ date: "2024-01-01", cases: 10 }, { date: "2025-01-01", cases: 15 }],
    forecasts: [{ date: "2027-01-01", predictedCases: 12, lower80: -25, upper80: 30 }],
    title: "Clamp Test"
  });
  assert.ok(clampedTrendSvg.includes("Possible Range: 0–30"));
  assert.doesNotMatch(clampedTrendSvg, /Possible Range:\s*-/);

  // Test comparison chart, weather climate chart, and honest annual heatmap helpers
  const cmpSvg = predictAI.buildSvgComparisonChart({
    items: [
      { label: "Dengue", value: 420, meta: "2025-01-01" },
      { label: "Chikungunya <script>bad</script>", value: 180, meta: "2025-01-01" }
    ],
    title: "Disease Comparison"
  });
  assert.match(cmpSvg, /<svg/);
  assert.doesNotMatch(cmpSvg, /<script>bad<\/script>/);

  const weatherSvg = predictAI.buildSvgWeatherClimateChart({
    monthlyClimate: Array.from({ length: 12 }, (_, idx) => ({
      month: idx + 1,
      monthLabel: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][idx],
      meanTempC: 22 + (idx % 6),
      meanHumidityPct: 60 + idx,
      meanMonthlyPrecipMm: idx * 12 + 5
    })),
    title: "Seasonal Climate Pattern"
  });
  assert.match(weatherSvg, /<svg/);
  assert.match(weatherSvg, /Avg Rain .* mm/);
  assert.match(weatherSvg, /Mean Temp: .*°C/);

  const annualHeatmap = predictAI.buildSeasonalHeatmapHtml({
    trends: [
      {
        district: "Bengaluru Urban",
        diseaseName: "Dengue",
        cadence: "annual",
        historicalSeries: [
          { date: "2024-01-01", cases: 100 },
          { date: "2025-01-01", cases: 250 }
        ]
      }
    ]
  });
  assert.match(annualHeatmap, /Annual Granularity Disclosure/);
  assert.match(annualHeatmap, /<th>2024<\/th><th>2025<\/th>/);
  assert.match(annualHeatmap, /refuses to fabricate monthly\/weekly values from annual totals/i);
});

test("renders Engine A Nowcast + Engine B Future Horizon controls, Pulse Risk Scale, and Candidate Model Arena", async () => {
  const vm = require("node:vm");
  const fs = require("node:fs");
  const path = require("node:path");
  const sandbox = {
    CareSpherePredictAICore: predictAI,
    document: {
      documentElement: { lang: "en" },
      addEventListener: () => {},
      getElementById: () => null
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const code = fs.readFileSync(path.join(__dirname, "predictai.js"), "utf8");
  vm.runInNewContext(code, sandbox);

  // Dual-engine SVG rendering: verifies Engine A Now marker + pulse halo + Horizon UI cards
  const dualSvg = predictAI.buildSvgTrendChart({
    historical: [{ date: "2026-10-01", cases: 60 }, { date: "2026-11-01", cases: 85 }],
    currentEstimate: {
      reliable: true,
      estimatedCurrentCases: 92,
      estimatedAtDate: "2026-12-16",
      lower80: 74,
      upper80: 112
    },
    forecasts: [{ date: "2027-01-01", predictedCases: 104, lower80: 78, upper80: 132 }],
    title: "Dual Engine Nowcast + Forecast"
  });
  assert.match(dualSvg, /is-nowcast-line/);
  assert.match(dualSvg, /class="predictai-chart-pt is-nowcast"/);
  assert.match(dualSvg, /Current Estimate: 92 Cases/);

  sandbox.CareSphereAPI = {
    getToken: () => "fake.jwt.tok",
    getUser: () => ({ id: "pat-dual", role: "PATIENT", cityId: "bengaluru", profile: { fullName: "Dual Engine Tester" } }),
    getAuthState: () => ({ authenticated: true, viewRole: "patient", role: "PATIENT" }),
    getPredictMySummary: async () => ({
      success: true,
      data: {
        recommendations: [],
        regionalDiseaseTrends: [{
          diseaseName: "Dengue",
          diseaseCode: "dengue",
          district: "Bengaluru Urban",
          state: "Karnataka",
          cadence: "annual",
          observationsCount: 5,
          latestPeriod: "2025-01-01",
          latestObservedCases: 410,
          modelName: "Ridge-SARX",
          historicalSeries: [{ date: "2024-01-01", cases: 380 }, { date: "2025-01-01", cases: 410 }],
          forecastPoints: [{ date: "2027-01-01", predictedCases: 430, lower80: 360, upper80: 500 }],
          currentNowcast: {
            reliable: false,
            estimatedAtDate: "2026-12-16",
            latestObservedDate: "2025-01-01",
            riskLevel: "MODERATE",
            message: "Current disease activity cannot be reliably estimated because recent data is insufficient.",
            influencingFactors: ["Annual district records ending 2025-01-01."]
          },
          futurePrediction: {
            defaultHorizonKey: "2y",
            expectedTrend: "increasing",
            supportedHorizons: [
              { key: "7d", label: "Next 7 days", supported: false, unsupportedReason: "Annual records only", forecastPoints: [] },
              { key: "2y", label: "Next 2 years (Annual)", supported: true, forecastPoints: [{ date: "2027-01-01", predictedCases: 430, lower80: 360, upper80: 500 }] }
            ]
          },
          modelComparison: {
            selectedKey: "ridge_sarx",
            selectedModelName: "Ridge-SARX",
            baselineModelName: "Persistence-Naive",
            evaluatedModels: [
              { key: "ridge_sarx", modelName: "Ridge-SARX", mae: 14.2, rmse: 18.5, wape: 5.2, mase: 0.72, calibrationCoverage: 0.85 }
            ]
          }
        }]
      }
    }),
    getPredictConsents: async () => ({ success: true, data: { consents: [] } }),
    listPredictDependents: async () => ({ success: true, data: { dependents: [] } }),
    getPredictEnvironmentalOutlook: async () => ({ success: true, data: { city: { id: "bengaluru", name: "Bengaluru" } } })
  };
  sandbox.CareSpherePredictAI.render("patient");
  await new Promise(r => setTimeout(r, 20));
  const dualHtml = sandbox.CareSpherePredictAI.render("patient", { skipFetchIfSame: true });
  for (const expectedMarker of [
    "Current Disease Situation",
    "Current disease activity cannot be reliably estimated because recent data is insufficient.",
    "Future Disease Prediction",
    "Simple Risk Summary",
    "Why the Prediction Is Changing",
    "Technical Model Arena",
    "Ridge-SARX",
    "Prediction Window:"
  ]) {
    assert.ok(dualHtml.includes(expectedMarker), `Missing dual-engine UI section/text: ${expectedMarker}`);
  }
  const s1Graph = dualHtml.indexOf('aria-label="Disease Prediction Trends"');
  const s2Current = dualHtml.indexOf(">Current Disease Situation</h2>");
  const s3Future = dualHtml.indexOf(">Future Disease Prediction</h2>");
  const s4Pulse = dualHtml.indexOf('aria-label="Regional Disease Pulse Indicator"');
  const s5Drivers = dualHtml.indexOf('aria-label="Why the Prediction Is Changing"');
  const s6Regional = dualHtml.indexOf('aria-label="Community Health Trends"');
  const s7Guidance = dualHtml.indexOf('aria-label="Guided 7-Step Disease Assessment"');
  const s8About = dualHtml.indexOf('aria-label="About This Prediction"');
  assert.ok(
    s1Graph > -1 && s1Graph < s2Current && s2Current < s3Future && s3Future < s4Pulse && s4Pulse < s5Drivers && s5Drivers < s6Regional && s6Regional < s7Guidance && s7Guidance < s8About,
    "Full 8-step PredictAI Section 9 order violated"
  );
});
