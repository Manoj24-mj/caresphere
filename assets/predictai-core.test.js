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
    'aria-label="AI Disease Intelligence Overview"',
    "Personal Assessment Status",
    "Regional Disease Activity",
    "Current Seasonal Awareness",
    "Preventive Health Status",
    'aria-label="Guided 7-Step Disease Assessment"',
    "Step 1 of 7",
    "data-predictai-action=\"pick-pop-group\"",
    "data-predictai-analytics-tab=\"trend\"",
    "data-predictai-analytics-tab=\"compare\"",
    "data-predictai-analytics-tab=\"heatmap\"",
    "data-predictai-analytics-tab=\"regional\"",
    "data-predictai-analytics-tab=\"weather\"",
    'id="predictaiChartTooltip"'
  ]) {
    assert.ok(html.includes(marker), `Missing upgraded Disease Predictor UI marker: ${marker}`);
  }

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
