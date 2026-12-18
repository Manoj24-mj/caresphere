"use strict";

/**
 * CareSphere PredictAI — Feature Engineering & Panel Enrichment Pipeline
 *
 * Extracts reproducible, leak-free chronological features for Engine A (Current Nowcasting)
 * and Engine B (Future Forecasting) strictly from observed historical rows, aligned
 * meteorological observations, and optional verified district population covariates.
 * Never fabricates missing observations or disaggregates annual counts into fake months.
 */

const fs = require("node:fs");
const path = require("node:path");

const PANEL_CSV_PATH = path.resolve(__dirname, "..", "..", "..", "data", "predictai", "raw", "karnataka_analysis_panel.csv");
let cachedDistrictCovariates = null;

function seasonPeriodForCadence(cadence) {
  const c = String(cadence || "monthly").toLowerCase();
  if (c === "daily") return 7;
  if (c === "weekly") return 52;
  if (c === "monthly") return 12;
  return 1;
}

function normalizeDistrictKey(name = "") {
  const raw = String(name || "").toLowerCase().trim();
  const hasBbmp = /\(bbmp\)/.test(raw);
  const stripped = raw
    .replace(/\(bbmp\)/g, "")
    .replace(/bengaluru/g, "bangaluru")
    .replace(/[^a-z0-9]/g, "");
  return hasBbmp ? `${stripped}bbmp` : stripped;
}

/**
 * Loads verified Karnataka district covariates (population, improved water/sanitation, rain departure)
 * once from `karnataka_analysis_panel.csv` cleanly without mutating DB tables.
 */
function loadVerifiedDistrictCovariates() {
  if (cachedDistrictCovariates) return cachedDistrictCovariates;
  const map = new Map();
  try {
    if (!fs.existsSync(PANEL_CSV_PATH)) {
      cachedDistrictCovariates = map;
      return map;
    }
    const lines = fs.readFileSync(PANEL_CSV_PATH, "utf8").split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) {
      cachedDistrictCovariates = map;
      return map;
    }
    const headers = lines[0].split(",").map(h => h.trim());
    const idx = col => headers.indexOf(col);

    for (let i = 1; i < lines.length; i += 1) {
      const cols = lines[i].split(",");
      const dist = normalizeDistrictKey(cols[idx("d")]);
      const yr = String(cols[idx("Year")] || "").trim();
      if (!dist || !yr) continue;
      const pop = Number(cols[idx("Population")]);
      const water = Number(cols[idx("Water_Improved")]);
      const sanit = Number(cols[idx("Sanitation_Improved")]);
      const rainMm = Number(cols[idx("Rain_mm")]);
      const rainDep = Number(cols[idx("Rain_dep")]);
      const incidence = Number(cols[idx("Incidence")]);
      map.set(`${dist}|${yr}`, {
        population: Number.isFinite(pop) && pop > 0 ? pop : null,
        waterImprovedPct: Number.isFinite(water) ? water : null,
        sanitationImprovedPct: Number.isFinite(sanit) ? sanit : null,
        rainMm: Number.isFinite(rainMm) ? rainMm : null,
        rainDepPct: Number.isFinite(rainDep) ? rainDep : null,
        panelIncidencePer100k: Number.isFinite(incidence) ? incidence : null
      });
    }
  } catch {
    // Non-fatal: models operate cleanly even without external panel file
  }
  cachedDistrictCovariates = map;
  return map;
}

function getIsoWeekOfYear(dateObj) {
  const d = new Date(Date.UTC(dateObj.getUTCFullYear(), dateObj.getUTCMonth(), dateObj.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
}

/**
 * Builds deterministic supervised feature vectors for index `idx` within a strictly
 * chronological history slice, preventing future data leakage.
 */
function buildFeatureVector(historySlice, idx, cadence, extra = {}, diseaseCategory = null) {
  const period = diseaseCategory ? getDiseaseSeasonalPeriod(diseaseCategory, cadence) : seasonPeriodForCadence(cadence);
  const cur = historySlice[idx];
  const dateObj = cur?.dateObj instanceof Date ? cur.dateObj : new Date(cur?.date || extra.targetDate || Date.now());
  const prev1 = idx >= 1 ? Number(historySlice[idx - 1].value) : null;
  const prev2 = idx >= 2 ? Number(historySlice[idx - 2].value) : prev1;
  const prev3 = idx >= 3 ? Number(historySlice[idx - 3].value) : prev2;
  const lagSeason = period > 1 && idx >= period ? Number(historySlice[idx - period].value) : prev1;

  const winStart = Math.max(0, idx - 3);
  const winSlice = historySlice.slice(winStart, idx).map(p => Number(p.value)).filter(Number.isFinite);
  const rollingMean3 = winSlice.length ? winSlice.reduce((a, b) => a + b, 0) / winSlice.length : (prev1 ?? 0);
  const rollingVar3 = winSlice.length > 1
    ? winSlice.reduce((s, v) => s + ((v - rollingMean3) ** 2), 0) / winSlice.length
    : 0;
  const rollingStd3 = Math.sqrt(rollingVar3);
  const momentum = prev1 !== null ? prev1 - rollingMean3 : 0;

  // Expanding historical mean/std strictly up to idx - 1 for outbreak indicator
  const priorVals = historySlice.slice(0, idx).map(p => Number(p.value)).filter(Number.isFinite);
  const priorMean = priorVals.length ? priorVals.reduce((a, b) => a + b, 0) / priorVals.length : 0;
  const priorStd = priorVals.length > 1
    ? Math.sqrt(priorVals.reduce((s, v) => s + ((v - priorMean) ** 2), 0) / priorVals.length)
    : 0;
  const prevOutbreakFlag = prev1 !== null && priorVals.length >= 3 && prev1 > (priorMean + 1.15 * priorStd) ? 1 : 0;

  const monthIdx = dateObj.getUTCMonth(); // 0..11
  const weekIdx = getIsoWeekOfYear(dateObj) - 1; // 0..52
  const seasonalPhase = cadence === "weekly"
    ? (2 * Math.PI * (weekIdx % 52)) / 52
    : (cadence === "daily"
      ? (2 * Math.PI * (dateObj.getUTCDay())) / 7
      : (2 * Math.PI * monthIdx) / 12);

  const precipMm = Number.isFinite(Number(extra.precipMm ?? cur?.precipMm))
    ? Number(extra.precipMm ?? cur?.precipMm)
    : null;
  const tempMeanC = Number.isFinite(Number(extra.tempMeanC ?? cur?.tempMeanC))
    ? Number(extra.tempMeanC ?? cur?.tempMeanC)
    : null;
  const rhMeanPct = Number.isFinite(Number(extra.rhMeanPct ?? cur?.rhMeanPct))
    ? Number(extra.rhMeanPct ?? cur?.rhMeanPct)
    : null;

  return {
    index: idx,
    month: monthIdx + 1,
    weekOfYear: weekIdx + 1,
    lag1: prev1 ?? 0,
    lag2: prev2 ?? 0,
    lag3: prev3 ?? 0,
    lagSeason: lagSeason ?? 0,
    rollingMean3,
    rollingStd3,
    momentum,
    prevOutbreakFlag,
    sinSeason: period > 1 ? Math.sin(seasonalPhase) : 0,
    cosSeason: period > 1 ? Math.cos(seasonalPhase) : 1,
    precipMm,
    tempMeanC,
    rhMeanPct
  };
}

/**
 * Summarizes dataset structure, cadence, recency gap, missing intervals, and engineered stats.
 */
function analyzeSeriesCompleteness(sortedObs, cadence, referenceNow = new Date()) {
  const n = sortedObs.length;
  if (n === 0) {
    return {
      totalPoints: 0,
      nonZeroPoints: 0,
      firstDate: null,
      latestDate: null,
      daysSinceLastObservation: null,
      missingStepCount: 0,
      hasWeatherFeatures: false,
      hasPopulationRate: false,
      cadence
    };
  }

  const c = String(cadence || "monthly").toLowerCase();
  const expectedGapDays = c === "daily" ? 1.5 : (c === "weekly" ? 10 : (c === "monthly" ? 35 : 400));
  let missingStepCount = 0;
  for (let i = 1; i < n; i += 1) {
    const gapDays = (sortedObs[i].dateObj.getTime() - sortedObs[i - 1].dateObj.getTime()) / 86400000;
    if (gapDays > expectedGapDays) {
      missingStepCount += Math.max(1, Math.round(gapDays / expectedGapDays) - 1);
    }
  }

  const latest = sortedObs[n - 1];
  const latestEndObj = latest.periodEnd ? new Date(latest.periodEnd) : latest.dateObj;
  const refObj = referenceNow instanceof Date ? referenceNow : new Date(referenceNow);
  const daysSinceLastObservation = Math.max(0, Math.round((refObj.getTime() - latestEndObj.getTime()) / 86400000));

  return {
    totalPoints: n,
    nonZeroPoints: sortedObs.filter(p => Number(p.value) > 0).length,
    firstDate: sortedObs[0].dateObj.toISOString().slice(0, 10),
    latestDate: latest.dateObj.toISOString().slice(0, 10),
    latestPeriodEnd: latestEndObj.toISOString().slice(0, 10),
    daysSinceLastObservation,
    missingStepCount,
    hasWeatherFeatures: sortedObs.filter(p => Number.isFinite(Number(p.precipMm))).length >= Math.max(3, Math.floor(n * 0.5)),
    hasPopulationRate: sortedObs.some(p => Number.isFinite(Number(p.population)) && Number(p.population) > 0),
    cadence: c
  };
}

const DISEASE_SEASONAL_PERIODS = Object.freeze({
  VECTOR_BORNE: 12,
  RESPIRATORY: 12,
  WATERBORNE: 12,
  GENERAL_CLINICAL: 12,
  PREVENTIVE_SEASONAL: 12,
  PREVENTIVE_BASELINE: 12,
  ENDEMIC: 12
});

function getDiseaseSeasonalPeriod(diseaseCategory, cadence) {
  const basePeriod = seasonPeriodForCadence(cadence);
  const diseasePeriod = DISEASE_SEASONAL_PERIODS[String(diseaseCategory || "").toUpperCase()];
  return diseasePeriod && diseasePeriod > basePeriod ? diseasePeriod : basePeriod;
}

/**
 * Generates a district-level data quality report from ingested disease surveillance series.
 * Identifies covered districts, observation completeness, cadence distribution, data freshness,
 * and districts with insufficient coverage for reliable forecasting.
 *
 * @param {Array} series - Array of surveillance series objects with district, cadence, points, latestPeriod
 * @param {Array} expectedDistricts - Optional list of district names expected to have coverage
 * @returns {Object} District data quality report
 */
function generateDistrictDataQualityReport(series = [], expectedDistricts = []) {
  const districtMap = new Map();
  const now = new Date();

  for (const s of series) {
    const district = String(s.district || "UNKNOWN").trim();
    const key = normalizeDistrictKey(district);
    if (!districtMap.has(key)) {
      districtMap.set(key, {
        district,
        normalizedKey: key,
        state: s.state || null,
        cadences: new Set(),
        observationCount: 0,
        latestPeriod: null,
        seriesCount: 0,
        diseases: new Set(),
        hasWeatherFeatures: false,
        minDate: null,
        maxDate: null
      });
    }
    const entry = districtMap.get(key);
    entry.seriesCount += 1;
    entry.observationCount += (s.points && s.points.length) || 0;
    entry.cadences.add(s.cadence || "unknown");
    if (s.disease) entry.diseases.add(s.disease);
    if (s.latestPeriod) {
      const lp = new Date(s.latestPeriod);
      if (!entry.latestPeriod || lp > new Date(entry.latestPeriod)) entry.latestPeriod = lp.toISOString().slice(0, 10);
    }
    if (s.minDate) {
      const md = new Date(s.minDate);
      if (!entry.minDate || md < new Date(entry.minDate)) entry.minDate = md.toISOString().slice(0, 10);
    }
    if (s.maxDate) {
      const md = new Date(s.maxDate);
      if (!entry.maxDate || md > new Date(entry.maxDate)) entry.maxDate = md.toISOString().slice(0, 10);
    }
    if (s.hasWeatherFeatures !== undefined) entry.hasWeatherFeatures = entry.hasWeatherFeatures || s.hasWeatherFeatures;
  }

  const districts = Array.from(districtMap.values()).map(entry => ({
    ...entry,
    cadences: Array.from(entry.cadences),
    diseases: Array.from(entry.diseases),
    daysSinceLatest: entry.latestPeriod
      ? Math.max(0, Math.round((now.getTime() - new Date(entry.latestPeriod).getTime()) / 86400000))
      : null,
    adequacy: entry.observationCount >= 8
      ? "ADEQUATE"
      : entry.observationCount >= 4
        ? "LIMITED"
        : "INSUFFICIENT"
  }));

  const coveredDistrictKeys = new Set(districts.map(d => d.normalizedKey));
  const missingDistricts = expectedDistricts
    .filter(d => !coveredDistrictKeys.has(normalizeDistrictKey(d)))
    .map(d => ({ district: d, normalizedKey: normalizeDistrictKey(d), observationCount: 0, adequacy: "MISSING" }));

  const totalDistricts = districts.length + missingDistricts.length;
  const adequateDistricts = districts.filter(d => d.adequacy === "ADEQUATE").length;
  const limitedDistricts = districts.filter(d => d.adequacy === "LIMITED").length;
  const insufficientDistricts = districts.filter(d => d.adequacy === "INSUFFICIENT").length;

  return {
    generatedAt: now.toISOString(),
    summary: {
      totalExpectedDistricts: totalDistricts,
      coveredDistricts: districts.length,
      missingDistricts: missingDistricts.length,
      adequateCoverage: adequateDistricts,
      limitedCoverage: limitedDistricts,
      insufficientCoverage: insufficientDistricts,
      coveragePct: totalDistricts > 0 ? Number(((districts.length / totalDistricts) * 100).toFixed(1)) : 0
    },
    districts: districts.sort((a, b) => b.observationCount - a.observationCount),
    missingDistricts,
    recommendations: [
      missingDistricts.length > 0
        ? `Ingest surveillance data for ${missingDistricts.length} missing district(s): ${missingDistricts.map(d => d.district).join(", ")}.`
        : "All expected districts have at least some surveillance coverage.",
      insufficientDistricts > 0
        ? `${insufficientDistricts} district(s) have fewer than 4 observations — insufficient for reliable forecasting.`
        : "All covered districts have at least minimal observation depth.",
      limitedDistricts > 0
        ? `${limitedDistricts} district(s) have 4–7 observations — consider augmenting before production forecasts.`
        : "No districts in limited coverage range.",
      districts.some(d => !d.hasWeatherFeatures)
        ? "Some districts lack weather covariates; forecasts rely on temporal patterns only."
        : "Weather covariates available across all covered districts."
    ]
  };
}

module.exports = {
  seasonPeriodForCadence,
  normalizeDistrictKey,
  getIsoWeekOfYear,
  loadVerifiedDistrictCovariates,
  buildFeatureVector,
  analyzeSeriesCompleteness,
  generateDistrictDataQualityReport,
  DISEASE_SEASONAL_PERIODS,
  getDiseaseSeasonalPeriod
};
