"use strict";

const { getPrisma } = require("../../config/database");
const { runChronologicalForecast } = require("../forecasting/timeSeriesEngine");
const { getMlWorkerStatus } = require("../forecasting/mlWorkerClient");
const { getIndianSeasonLabel, resolveGeographicScopeMeta } = require("../ingestion/catalogMapper");
const { loadVerifiedDistrictCovariates, normalizeDistrictKey, getIsoWeekOfYear } = require("../forecasting/featureEngineering");

function isoWeekKey(dateObj) {
  const d = new Date(Date.UTC(dateObj.getUTCFullYear(), dateObj.getUTCMonth(), dateObj.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const isoYear = d.getUTCFullYear();
  const wk = getIsoWeekOfYear(dateObj);
  return `${isoYear}-W${String(wk).padStart(2, "0")}`;
}

function buildObservedWeatherBuckets(weatherRows = []) {
  const buckets = {
    year: new Map(),
    month: new Map(),
    week: new Map()
  };
  const upcomingWeatherForecast = [];
  let histTempSum = 0;
  let histTempCount = 0;
  let histRhSum = 0;
  let histRhCount = 0;
  let histPrecipSum = 0;
  const todayUtcStart = new Date(new Date().toISOString().slice(0, 10) + "T00:00:00.000Z");

  const addSample = (map, key, w) => {
    const cur = map.get(key) || { precipSum: 0, hasPrecip: false, tempSum: 0, tempCount: 0, rhSum: 0, rhCount: 0 };
    if (Number.isFinite(w.precipMm)) {
      cur.precipSum += w.precipMm;
      cur.hasPrecip = true;
    }
    if (Number.isFinite(w.tempMeanC)) {
      cur.tempSum += w.tempMeanC;
      cur.tempCount += 1;
    }
    if (Number.isFinite(w.rhMeanPct)) {
      cur.rhSum += w.rhMeanPct;
      cur.rhCount += 1;
    }
    map.set(key, cur);
  };

  for (const w of weatherRows) {
    if (w.dataTag === "FORECAST") {
      // Strictly keep forecast weather isolated from historical observations and ignore expired forecast dates
      if (w.observedDate >= todayUtcStart) {
        upcomingWeatherForecast.push({
          date: w.observedDate.toISOString().slice(0, 10),
          tempMaxC: w.tempMaxC,
          tempMinC: w.tempMinC,
          tempMeanC: w.tempMeanC,
          precipMm: w.precipMm,
          rhMeanPct: w.rhMeanPct,
          dataTag: "FORECAST"
        });
      }
      continue;
    }
    const iso = w.observedDate.toISOString();
    addSample(buckets.year, iso.slice(0, 4), w);
    addSample(buckets.month, iso.slice(0, 7), w);
    addSample(buckets.week, isoWeekKey(w.observedDate), w);

    if (Number.isFinite(w.precipMm)) histPrecipSum += w.precipMm;
    if (Number.isFinite(w.tempMeanC)) { histTempSum += w.tempMeanC; histTempCount += 1; }
    if (Number.isFinite(w.rhMeanPct)) { histRhSum += w.rhMeanPct; histRhCount += 1; }
  }

  return {
    buckets,
    upcomingWeatherForecast,
    histTempSum,
    histTempCount,
    histRhSum,
    histRhCount,
    histPrecipSum
  };
}

function resolvePeriodWeather(buckets, cadence, periodStart, panelCov = null) {
  const c = String(cadence || "monthly").toLowerCase();
  const iso = periodStart.toISOString();
  let bucket = null;
  if (c === "weekly") bucket = buckets.week.get(isoWeekKey(periodStart)) || null;
  else if (c === "monthly") bucket = buckets.month.get(iso.slice(0, 7)) || null;
  else if (c === "annual") bucket = buckets.year.get(iso.slice(0, 4)) || null;

  return {
    precipMm: bucket?.hasPrecip ? Number(bucket.precipSum.toFixed(1)) : (c === "annual" ? (panelCov?.rainMm ?? undefined) : undefined),
    tempMeanC: bucket?.tempCount ? Number((bucket.tempSum / bucket.tempCount).toFixed(1)) : undefined,
    rhMeanPct: bucket?.rhCount ? Number((bucket.rhSum / bucket.rhCount).toFixed(1)) : undefined
  };
}

/**
 * Module 1: Comprehensive Seasonal & Geographical Disease Predictor.
 * Discovers ALL diseases dynamically from ingested DiseaseCatalog & DiseaseSurveillanceSeries.
 * Strictly separates India/Admin0 national series from Karnataka/district Admin2 series,
 * and never uses future weather forecasts as historical observed features.
 */
async function getDiseasePredictorReport({
  cityId = null,
  state = null,
  district = null,
  category = null,
  diseaseCode = null,
  scope = "REGIONAL", // "REGIONAL" | "NATIONAL" | "ALL"
  includeNational = true,
  limit = 40
} = {}) {
  const prisma = getPrisma();
  const requestedScope = String(scope || "REGIONAL").toUpperCase();

  const where = {};
  if (cityId) where.cityId = String(cityId).toLowerCase();
  if (state) {
    where.state = { equals: String(state), mode: "insensitive" };
  } else if (requestedScope === "NATIONAL") {
    where.state = "India";
    where.cityId = null;
  } else if (requestedScope === "REGIONAL") {
    where.state = { not: "India" };
  }
  if (district) where.district = { equals: String(district), mode: "insensitive" };
  if (category) {
    where.disease = { category: String(category).toUpperCase() };
  }
  if (diseaseCode) {
    where.disease = { ...(where.disease || {}), canonicalCode: String(diseaseCode).toLowerCase() };
  }

  const nationalWhere = {
    state: "India",
    cityId: null,
    ...(where.disease ? { disease: where.disease } : {})
  };

  const [seriesRows, nationalRows] = await Promise.all([
    prisma.diseaseSurveillanceSeries.findMany({
      where,
      include: { disease: true, datasetSource: true },
      orderBy: [{ periodStart: "asc" }]
    }),
    includeNational && requestedScope !== "NATIONAL"
      ? prisma.diseaseSurveillanceSeries.findMany({
          where: nationalWhere,
          include: { disease: true, datasetSource: true },
          orderBy: [{ periodStart: "asc" }]
        })
      : Promise.resolve([])
  ]);

  // Load city weather summary (historical + 14-day forecast) ONLY when city, district, or non-India state applies
  const weatherWhere = {};
  if (cityId) weatherWhere.cityId = String(cityId).toLowerCase();
  else if (district && requestedScope !== "NATIONAL") weatherWhere.district = { equals: String(district), mode: "insensitive" };
  else if (state && !/^india$/i.test(String(state).trim())) weatherWhere.state = { equals: String(state), mode: "insensitive" };

  const weatherRows = Object.keys(weatherWhere).length > 0
    ? await prisma.weatherObservation.findMany({
        where: weatherWhere,
        orderBy: { observedDate: "asc" }
      })
    : [];

  const {
    buckets: weatherBuckets,
    upcomingWeatherForecast,
    histTempSum,
    histTempCount,
    histRhSum,
    histRhCount,
    histPrecipSum
  } = buildObservedWeatherBuckets(weatherRows);

  const covariatesMap = loadVerifiedDistrictCovariates();

  function evaluateSeriesRows(rowsToEval, { allowWeatherCovariates = true } = {}) {
    const groups = new Map();
    const categoriesSet = new Set();
    const diseasesMap = new Map();

    for (const row of rowsToEval) {
      categoriesSet.add(row.disease.category);
      if (!diseasesMap.has(row.disease.canonicalCode)) {
        diseasesMap.set(row.disease.canonicalCode, {
          canonicalCode: row.disease.canonicalCode,
          displayName: row.disease.displayName,
          category: row.disease.category,
          transmissionRoute: row.disease.transmissionRoute
        });
      }

      const scopeMeta = resolveGeographicScopeMeta({ state: row.state, district: row.district, cityId: row.cityId });
      const gKey = `${row.disease.canonicalCode}|${row.state}|${row.district}|${row.cadence}`;
      if (!groups.has(gKey)) {
        groups.set(gKey, {
          disease: row.disease,
          state: row.state,
          district: row.district,
          cityId: row.cityId,
          cadence: row.cadence,
          dataTag: row.dataTag,
          geographicScope: scopeMeta.geographicScope,
          adminLevel: scopeMeta.adminLevel,
          scopeLabel: scopeMeta.scopeLabel,
          population: null,
          source: row.datasetSource ? {
            title: row.datasetSource.title,
            publisher: row.datasetSource.publisher,
            licenseName: row.datasetSource.licenseName,
            sourceUrl: row.datasetSource.sourceUrl
          } : null,
          points: []
        });
      }

      const isNational = groups.get(gKey).geographicScope === "NATIONAL";
      const yr = String(row.periodStart.getUTCFullYear());
      const panelCov = !isNational ? (covariatesMap.get(`${normalizeDistrictKey(row.district)}|${yr}`) || null) : null;
      if (panelCov?.population && !groups.get(gKey).population) {
        groups.get(gKey).population = panelCov.population;
      }

      const wx = allowWeatherCovariates && !isNational
        ? resolvePeriodWeather(weatherBuckets, row.cadence, row.periodStart, panelCov)
        : { precipMm: undefined, tempMeanC: undefined, rhMeanPct: undefined };

      const incRate = row.incidencePer100k
        ?? (panelCov?.population ? Number(((row.cases / panelCov.population) * 100000).toFixed(2)) : null);

      groups.get(gKey).points.push({
        date: row.periodStart.toISOString(),
        periodEnd: row.periodEnd.toISOString().slice(0, 10),
        value: row.cases,
        deaths: row.deaths,
        population: panelCov?.population ?? null,
        incidencePer100k: incRate,
        precipMm: wx.precipMm,
        tempMeanC: wx.tempMeanC,
        rhMeanPct: wx.rhMeanPct
      });
    }

    const trends = [];
    for (const g of groups.values()) {
      const pts = g.points;
      const latest = pts[pts.length - 1];
      const prev = pts.length >= 2 ? pts[pts.length - 2] : null;
      const changePct = prev && prev.value > 0
        ? Number((((latest.value - prev.value) / prev.value) * 100).toFixed(1))
        : null;

      // Never pass city-level future weather forecast covariates into national (Admin0) models
      const fcFutureCovariates = g.geographicScope !== "NATIONAL" && upcomingWeatherForecast.length > 0
        ? upcomingWeatherForecast.slice(0, 14)
        : [];

      const fc = runChronologicalForecast(pts, {
        cadence: g.cadence,
        population: latest.population || g.population || null,
        futureCovariates: fcFutureCovariates,
        diseaseCategory: g.disease.category
      });

      trends.push({
        diseaseCode: g.disease.canonicalCode,
        diseaseName: g.disease.displayName,
        category: g.disease.category,
        transmissionRoute: g.disease.transmissionRoute,
        state: g.state,
        district: g.district,
        cityId: g.cityId,
        geographicScope: g.geographicScope,
        adminLevel: g.adminLevel,
        scopeLabel: g.scopeLabel,
        cadence: g.cadence,
        dataTag: g.dataTag,
        source: g.source,
        population: latest.population || g.population || null,
        observationsCount: pts.length,
        latestPeriod: latest.date.slice(0, 10),
        latestObservedCases: latest.value,
        latestObservedDeaths: latest.deaths,
        latestIncidencePer100k: latest.incidencePer100k ?? null,
        previousPeriodCases: prev ? prev.value : null,
        periodOverPeriodChangePct: changePct,
        historicalSeries: pts.slice(-36).map(p => ({
          date: p.date.slice(0, 10),
          cases: p.value,
          deaths: p.deaths,
          incidencePer100k: p.incidencePer100k ?? null,
          dataTag: g.dataTag
        })),
        completeness: fc.completeness,
        forecastStatus: fc.status,
        modelName: fc.modelName,
        modelFamily: fc.modelFamily,
        modelVersion: fc.modelVersion,
        baselineModel: fc.baselineModel,
        beatsBaseline: fc.beatsBaseline,
        evaluation: fc.evaluation,
        modelComparison: fc.modelComparison,
        currentNowcast: fc.currentNowcast,
        futurePrediction: fc.futurePrediction,
        forecastPoints: fc.forecasts.map(f => ({
          date: f.targetDate.toISOString().slice(0, 10),
          predictedCases: f.predictedValue,
          lower80: f.lower80,
          upper80: f.upper80,
          baselineCases: f.baselineValue,
          isFromCurrentEstimate: Boolean(f.isFromCurrentEstimate),
          dataTag: "FORECAST"
        })),
        limitations: g.geographicScope === "NATIONAL"
          ? [
              "India National (Admin0) surveillance signal — NOT city- or district-specific to Bengaluru or Mysuru.",
              ...(fc.limitations || [])
            ]
          : fc.limitations
      });
    }

    trends.sort((a, b) => (b.latestObservedCases || 0) - (a.latestObservedCases || 0));
    return { trends, categoriesSet, diseasesMap };
  }

  const primaryEval = evaluateSeriesRows(seriesRows, { allowWeatherCovariates: true });
  const nationalEval = nationalRows.length > 0
    ? evaluateSeriesRows(nationalRows, { allowWeatherCovariates: false })
    : { trends: [], categoriesSet: new Set(), diseasesMap: new Map() };

  const diseaseTrends = primaryEval.trends;
  const nationalTrends = requestedScope === "NATIONAL" ? diseaseTrends : nationalEval.trends;
  const discoveredDiseasesMap = primaryEval.diseasesMap;
  const discoveredCategories = primaryEval.categoriesSet;

  // Query persisted dataset sources for quality, freshness & monitoring transparency
  const datasetSources = await prisma.predictDatasetSource.findMany({
    where: { module: "DISEASE" },
    orderBy: { ingestedAt: "desc" },
    take: 15
  });

  const dataQualityAndFreshness = datasetSources.map(src => {
    let qualityReport = {};
    try { qualityReport = JSON.parse(src.qualityReportJson || "{}"); } catch { qualityReport = {}; }
    return {
      id: src.id,
      title: src.title,
      publisher: src.publisher,
      licenseName: src.licenseName,
      dataTag: src.dataTag,
      cadence: src.cadence,
      geographicCoverage: src.geographicCoverage,
      startDate: src.startDate ? src.startDate.toISOString().slice(0, 10) : null,
      endDate: src.endDate ? src.endDate.toISOString().slice(0, 10) : null,
      rowCount: src.rowCount,
      ingestedAt: src.ingestedAt,
      qualityIndicators: {
        missingValues: qualityReport.missingValues ?? 0,
        duplicates: qualityReport.duplicates ?? 0,
        errorCount: qualityReport.errorCount ?? 0,
        warnings: qualityReport.warnings || []
      },
      limitationsNote: src.limitationsNote
    };
  });

  const monitoringSummary = {
    totalSeriesEvaluated: diseaseTrends.length,
    fullSeasonalModels: diseaseTrends.filter(t => t.forecastStatus === "EVALUATED").length,
    limitedHistoryModels: diseaseTrends.filter(t => t.forecastStatus === "LIMITED_HISTORY_EVALUATED").length,
    experimentalBelowBaselineModels: diseaseTrends.filter(t => t.forecastStatus === "EXPERIMENTAL_BELOW_BASELINE").length,
    insufficientHistorySeries: diseaseTrends.filter(t => t.forecastStatus === "INSUFFICIENT_HISTORY").length,
    latestObservationDate: diseaseTrends.reduce((max, t) => (!max || t.latestPeriod > max ? t.latestPeriod : max), null),
    latestDatasetIngestedAt: datasetSources[0]?.ingestedAt || null
  };

  return {
    module: "DISEASE",
    scope: requestedScope,
    generatedAt: new Date().toISOString(),
    currentSeason: getIndianSeasonLabel(),
    engine: getMlWorkerStatus(),
    discoveredDiseasesCount: discoveredDiseasesMap.size,
    discoveredDiseases: Array.from(discoveredDiseasesMap.values()),
    discoveredCategories: Array.from(discoveredCategories),
    weatherOutlook: {
      hasHistoricalWeather: weatherRows.some(w => w.dataTag !== "FORECAST"),
      historicalClimateSummary: histTempCount > 0 || histRhCount > 0 ? {
        meanTempC: histTempCount > 0 ? Number((histTempSum / histTempCount).toFixed(1)) : null,
        meanHumidityPct: histRhCount > 0 ? Number((histRhSum / histRhCount).toFixed(1)) : null,
        totalObservedPrecipMm: Number(histPrecipSum.toFixed(1)),
        observedYears: weatherBuckets.year.size,
        observedMonths: weatherBuckets.month.size,
        observedWeeks: weatherBuckets.week.size
      } : null,
      upcoming14DayForecast: upcomingWeatherForecast.slice(0, 14),
      attribution: upcomingWeatherForecast.length ? "Open-Meteo.com (CC BY 4.0) & NASA POWER" : "NASA POWER (where ingested)"
    },
    trends: diseaseTrends.slice(0, Math.max(1, Math.min(Number(limit) || 40, 100))),
    nationalTrends,
    totalMatchingSeries: diseaseTrends.length,
    totalNationalSeries: nationalTrends.length,
    dataQualityAndFreshness,
    monitoringSummary,
    liveSurveillanceStatus: {
      ihipLivePortal: "BLOCKED_EXTERNAL_ACCESS",
      note: "Real-time IHIP/IDSP automated feed requires government institutional authorization; trends displayed reflect ingested historical/public surveillance records strictly labeled by source date."
    }
  };
}

/**
 * Administrator Cross-Module Model Monitoring & Error/Freshness Diagnostic Report.
 */
async function getAdminMonitoringReport() {
  const prisma = getPrisma();
  const [sources, modelRuns, diseaseCount, resourceCount, weatherCount] = await Promise.all([
    prisma.predictDatasetSource.findMany({ orderBy: { ingestedAt: "desc" }, take: 25 }),
    prisma.forecastModelRun.findMany({ orderBy: { evaluatedAt: "desc" }, take: 25 }),
    prisma.diseaseSurveillanceSeries.count(),
    prisma.resourceDemandSeries.count(),
    prisma.weatherObservation.count()
  ]);

  const qualityIssues = [];
  for (const s of sources) {
    let q = {};
    try { q = JSON.parse(s.qualityReportJson || "{}"); } catch { q = {}; }
    if ((q.errorCount || 0) > 0 || (q.missingValues || 0) > 0 || (q.duplicates || 0) > 0 || (q.warnings || []).length > 0) {
      qualityIssues.push({
        sourceId: s.id,
        title: s.title,
        module: s.module,
        missingValues: q.missingValues || 0,
        duplicates: q.duplicates || 0,
        errorCount: q.errorCount || 0,
        warnings: q.warnings || []
      });
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    engine: getMlWorkerStatus(),
    totals: {
      datasetSources: sources.length,
      diseaseObservations: diseaseCount,
      resourceObservations: resourceCount,
      weatherObservations: weatherCount,
      persistedModelRuns: modelRuns.length
    },
    sources: sources.map(s => ({
      id: s.id,
      title: s.title,
      module: s.module,
      dataTag: s.dataTag,
      cadence: s.cadence,
      rowCount: s.rowCount,
      ingestedAt: s.ingestedAt
    })),
    qualityIssues,
    modelRuns
  };
}

module.exports = {
  getDiseasePredictorReport,
  getAdminMonitoringReport,
  isoWeekKey,
  buildObservedWeatherBuckets,
  resolvePeriodWeather
};
