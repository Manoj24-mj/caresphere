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
    "See estimated current disease activity (NOW) and predicted future trends.",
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

  // Main Graph Redesign: buildSvgCurrentFutureChart starts at NOW and plots ONLY Current + Future (no historical lines)
  const cfReliableSvg = predictAI.buildSvgCurrentFutureChart({
    currentEstimate: {
      reliable: true,
      estimatedCurrentCases: 92,
      estimatedAtDate: "2026-12-16",
      lower80: -10,
      upper80: 112
    },
    forecasts: [
      { date: "2026-12-23", predictedCases: 104, lower80: 78, upper80: 132 },
      { date: "2026-12-30", predictedCases: 118, lower80: 84, upper80: 155 }
    ],
    horizonLabel: "Next 14 days",
    title: "Current Disease Detection (NOW) to Future Prediction"
  });
  assert.match(cfReliableSvg, />NOW</);
  assert.match(cfReliableSvg, /NOW · 2026-12-16/);
  assert.match(cfReliableSvg, /FUTURE \(Next 14 days\)/);
  assert.match(cfReliableSvg, /Current Estimated Activity: 92 Cases \(Possible Range: 0–112\)/);
  assert.match(cfReliableSvg, /FUTURE \(2026-12-23\) · Predicted Activity: 104 Cases/);
  assert.doesNotMatch(cfReliableSvg, /Past Record:/);

  const cfStaleSvg = predictAI.buildSvgCurrentFutureChart({
    currentEstimate: { reliable: false, estimatedAtDate: "2026-12-16", message: "Stale" },
    forecasts: [{ date: "2027-01-01", predictedCases: 430, lower80: 360, upper80: 500 }],
    horizonLabel: "Next 2 years (Annual)"
  });
  assert.match(cfStaleSvg, /NOW unavailable/);
  assert.match(cfStaleSvg, /FUTURE \(2027-01-01\) · Predicted Activity: 430 Cases/);
  assert.doesNotMatch(cfStaleSvg, /Current Estimated Activity:/);

  const cfMissingHtml = predictAI.buildSvgCurrentFutureChart({
    currentEstimate: { reliable: false },
    forecasts: []
  });
  assert.ok(cfMissingHtml.includes("Current detection unavailable — recent data is insufficient."));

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
    "Current detection unavailable — recent data is insufficient.",
    "Future Disease Prediction",
    "Simple Risk Summary",
    "Why the Prediction Is Changing",
    "Technical Model Arena",
    "Ridge-SARX",
    "Prediction Window:"
  ]) {
    assert.ok(dualHtml.includes(expectedMarker), `Missing dual-engine UI section/text: ${expectedMarker}`);
  }
  // Verify Main Graph excludes historical legend & historical series dropdowns
  const mainSection = dualHtml.slice(dualHtml.indexOf('aria-label="Disease Prediction Trends"'), dualHtml.indexOf('aria-label="Current and Future Disease Predictions"'));
  assert.ok(!mainSection.includes("Past Records"), "Main graph must NOT render Past Records legend or dropdown");
  assert.ok(!mainSection.includes("analytics-range"), "Main graph must remove historical range dropdown");
  assert.ok(!mainSection.includes("analytics-series"), "Main graph must remove Past/Future comparison dropdown");
  assert.ok(!mainSection.includes("Past Record:"), "Main graph SVG must not contain plotted historical data points");

  // Also test reliable recent current data + unlocked multi-horizon view inside Main Graph
  sandbox.CareSphereAPI.getPredictMySummary = async () => ({
    success: true,
    data: {
      recommendations: [],
      regionalDiseaseTrends: [{
        diseaseName: "Influenza",
        diseaseCode: "influenza_ili",
        district: "Bengaluru Urban",
        state: "Karnataka",
        cadence: "weekly",
        observationsCount: 60,
        latestPeriod: "2026-12-09",
        latestObservedCases: 88,
        modelName: "Gradient Boosted Trees (GBDT)",
        historicalSeries: [{ date: "2026-12-02", cases: 80 }, { date: "2026-12-09", cases: 88 }],
        forecastPoints: [{ date: "2026-12-23", predictedCases: 102, lower80: 84, upper80: 120 }],
        currentNowcast: {
          reliable: true,
          estimatedCurrentCases: 95,
          estimatedAtDate: "2026-12-16",
          lower80: 80,
          upper80: 112,
          activityTrend: "increasing",
          riskLevel: "HIGH",
          explanationPlain: "Rising seasonal influenza activity estimated from recent weekly surveillance.",
          influencingFactors: ["Recent weekly surveillance rose to 88 cases."]
        },
        futurePrediction: {
          defaultHorizonKey: "14d",
          expectedTrend: "increasing",
          supportedHorizons: [
            { key: "7d", label: "Next 7 days", supported: true, forecastPoints: [{ date: "2026-12-23", predictedCases: 102, lower80: 84, upper80: 120 }] },
            { key: "14d", label: "Next 14 days", supported: true, forecastPoints: [{ date: "2026-12-23", predictedCases: 102, lower80: 84, upper80: 120 }, { date: "2026-12-30", predictedCases: 110, lower80: 88, upper80: 134 }] }
          ]
        },
        completeness: { totalPoints: 60, cadence: "weekly", hasWeatherFeatures: true }
      }]
    }
  });
  sandbox.CareSpherePredictAI.resetSessionState();
  sandbox.CareSpherePredictAI.render("patient");
  await new Promise(r => setTimeout(r, 20));
  const reliableHtml = sandbox.CareSpherePredictAI.render("patient", { skipFetchIfSame: true });
  const reliableMain = reliableHtml.slice(reliableHtml.indexOf('aria-label="Disease Prediction Trends"'), reliableHtml.indexOf('aria-label="Current and Future Disease Predictions"'));
  assert.ok(reliableMain.includes("NOW: ~95 cases"));
  assert.ok(reliableMain.includes("Current Estimated Activity (NOW)"));
  assert.ok(reliableMain.includes("Future Predicted Activity"));
  assert.ok(reliableMain.includes("Next 14 days"));
  assert.ok(!reliableMain.includes("Past Records"));
  assert.ok(!reliableMain.includes("Current detection unavailable"));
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

  // Verify Karnataka Admin CSV Template Validator (strict district, scope, integer, duplicates)
  assert.ok(predictAI.KARNATAKA_SURVEILLANCE_CSV_TEMPLATE.includes("observation_date,reporting_frequency,state,district,disease,cases,deaths,population,source_reference"));
  const badKa = predictAI.validateKarnatakaSurveillanceCsv([
    "observation_date,reporting_frequency,state,district,disease,cases,deaths,population,source_reference",
    "2026-11-30,weekly,India,India,Dengue,5,0,1000,REF-1",
    "2026-11-30,weekly,Karnataka,BBMP,Dengue,5.5,0,1000,REF-2"
  ].join("\n"), { authorizedInstitution: "IHIP Karnataka" });
  assert.equal(badKa.records.length, 0);
  assert.ok(badKa.errors.length >= 2);

  const okKa = predictAI.validateKarnatakaSurveillanceCsv([
    "observation_date,reporting_frequency,state,district,disease,cases,deaths,population,source_reference",
    "2026-11-30,weekly,Karnataka,Mysuru,Dengue,14,0,3000000,IHIP-KA-W49"
  ].join("\n"), { authorizedInstitution: "IHIP Karnataka" });
  assert.equal(okKa.errors.length, 0);
  assert.equal(okKa.records.length, 1);

  // Verify National vs District Scope Switching keeps Bengaluru District NOW unavailable while India Weekly National renders NOW -> FUTURE
  sandbox.CareSphereAPI.getPredictMySummary = async () => ({
    success: true,
    data: {
      recommendations: [],
      regionalDiseaseTrends: [{
        diseaseName: "Dengue",
        diseaseCode: "dengue",
        district: "Bengaluru Urban",
        state: "Karnataka",
        geographicScope: "DISTRICT",
        cadence: "annual",
        observationsCount: 5,
        latestPeriod: "2025-01-01",
        latestObservedCases: 410,
        modelName: "Ridge-SARX",
        historicalSeries: [{ date: "2025-01-01", cases: 410 }],
        forecastPoints: [{ date: "2027-01-01", predictedCases: 430, lower80: 360, upper80: 500 }],
        currentNowcast: { reliable: false, latestObservedDate: "2025-01-01", riskLevel: "MODERATE", message: "Current detection unavailable — recent data is insufficient." },
        futurePrediction: { defaultHorizonKey: "2y", supportedHorizons: [{ key: "2y", label: "Next 2 years (Annual)", supported: true, forecastPoints: [{ date: "2027-01-01", predictedCases: 430, lower80: 360, upper80: 500 }] }] }
      }],
      nationalDiseaseTrends: [{
        diseaseName: "Influenza / Respiratory Illness (ILI)",
        diseaseCode: "influenza_ili",
        district: "India (National)",
        state: "India",
        cityId: null,
        geographicScope: "NATIONAL",
        adminLevel: "Admin0",
        cadence: "weekly",
        observationsCount: 60,
        latestPeriod: "2026-11-30",
        latestObservedCases: 30,
        modelName: "Holt-Winters Seasonal",
        historicalSeries: [{ date: "2026-11-30", cases: 30 }],
        forecastPoints: [{ date: "2026-12-21", predictedCases: 34, lower80: 25, upper80: 44 }],
        currentNowcast: { reliable: true, estimatedCurrentCases: 32, estimatedAtDate: "2026-12-17", lower80: 24, upper80: 41, activityTrend: "stable", riskLevel: "LOW", explanationPlain: "Estimated India-level weekly respiratory activity." },
        futurePrediction: { defaultHorizonKey: "30d", expectedTrend: "stable", supportedHorizons: [{ key: "30d", label: "Next 30 days", supported: true, forecastPoints: [{ date: "2026-12-21", predictedCases: 34, lower80: 25, upper80: 44 }] }] },
        completeness: { totalPoints: 60, cadence: "weekly", hasWeatherFeatures: false }
      }]
    }
  });
  sandbox.CareSpherePredictAI.resetSessionState();
  sandbox.CareSpherePredictAI.render("patient");
  await new Promise(r => setTimeout(r, 20));
  const distScopeHtml = sandbox.CareSpherePredictAI.render("patient", { skipFetchIfSame: true });
  assert.ok(distScopeHtml.includes("Karnataka District"));
  assert.ok(distScopeHtml.includes("India National (Weekly)"));
  assert.ok(distScopeHtml.includes("Current detection unavailable — recent data is insufficient."));
});
