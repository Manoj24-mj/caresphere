"use strict";

const { getPrisma } = require("../../config/database");
const { runChronologicalForecast } = require("../forecasting/timeSeriesEngine");
const { getMlWorkerStatus } = require("../forecasting/mlWorkerClient");

/**
 * Shared chronological resource forecasting pipeline for Admin Prediction Centre Modules 2–6.
 * Keeps live CareSphere inventory strictly separated from historical/demonstration series & forecasts.
 */
async function evaluateResourceModule({
  moduleType,
  liveSnapshot = [],
  cityId = null,
  state = null,
  district = null,
  liveBlockedReason = null,
  shortageThresholdFn = null
}) {
  const prisma = getPrisma();
  const where = { module: moduleType };
  if (cityId) where.cityId = String(cityId).toLowerCase();
  if (state) where.state = { equals: String(state), mode: "insensitive" };
  if (district) where.district = { equals: String(district), mode: "insensitive" };

  const seriesRows = await prisma.resourceDemandSeries.findMany({
    where,
    include: { datasetSource: true },
    orderBy: { periodStart: "asc" }
  });

  // Also include external/public national benchmarks (e.g., WHO GHO) separately if city filter yielded only sub-national
  const benchmarkRows = cityId
    ? await prisma.resourceDemandSeries.findMany({
        where: { module: moduleType, cityId: null, state: "India" },
        include: { datasetSource: true },
        orderBy: { periodStart: "asc" }
      })
    : [];

  const grouped = new Map();
  for (const row of seriesRows) {
    const key = `${row.itemKey}|${row.state}|${row.district}|${row.cadence}|${row.dataTag}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        itemKey: row.itemKey,
        state: row.state,
        district: row.district,
        cadence: row.cadence,
        dataTag: row.dataTag,
        source: row.datasetSource ? {
          title: row.datasetSource.title,
          publisher: row.datasetSource.publisher,
          licenseName: row.datasetSource.licenseName,
          sourceUrl: row.datasetSource.sourceUrl
        } : null,
        points: []
      });
    }
    grouped.get(key).points.push({
      date: row.periodStart.toISOString(),
      value: row.demandUnits,
      usableStock: row.usableStockUnits,
      capacityUnits: row.capacityUnits,
      leadTimeDays: row.leadTimeDays
    });
  }

  const forecasts = [];
  const alerts = [];

  for (const entry of grouped.values()) {
    const evalOut = runChronologicalForecast(entry.points, { cadence: entry.cadence });
    const latestObs = entry.points[entry.points.length - 1] || null;
    const itemForecast = {
      itemKey: entry.itemKey,
      geography: `${entry.district}, ${entry.state}`,
      cadence: entry.cadence,
      dataTag: entry.dataTag,
      source: entry.source,
      historicalObservationsCount: entry.points.length,
      latestObservedDate: latestObs ? latestObs.date.slice(0, 10) : null,
      latestObservedDemand: latestObs ? latestObs.value : null,
      historicalSeries: entry.points.slice(-18).map(p => ({ date: p.date.slice(0, 10), value: p.value, dataTag: entry.dataTag })),
      forecastStatus: evalOut.status,
      modelName: evalOut.modelName,
      modelVersion: evalOut.modelVersion,
      baselineModel: evalOut.baselineModel,
      beatsBaseline: evalOut.beatsBaseline,
      evaluation: evalOut.evaluation,
      forecastPoints: evalOut.forecasts.map(f => ({
        date: f.targetDate.toISOString().slice(0, 10),
        predictedValue: f.predictedValue,
        lower80: f.lower80,
        upper80: f.upper80,
        baselineValue: f.baselineValue,
        dataTag: "FORECAST"
      })),
      limitations: evalOut.limitations
    };
    forecasts.push(itemForecast);

    if (typeof shortageThresholdFn === "function") {
      const alert = shortageThresholdFn(itemForecast, latestObs, liveSnapshot);
      if (alert) alerts.push(alert);
    }
  }

  return {
    module: moduleType,
    generatedAt: new Date().toISOString(),
    engine: getMlWorkerStatus(),
    liveDataStatus: liveBlockedReason
      ? { available: false, dataTag: "LIVE_DATA", status: "BLOCKED_EXTERNAL_ACCESS", reason: liveBlockedReason }
      : { available: liveSnapshot.length > 0, dataTag: "LIVE_DATA", count: liveSnapshot.length },
    liveSnapshot,
    forecasts,
    nationalBenchmarks: benchmarkRows.slice(-8).map(b => ({
      itemKey: b.itemKey,
      year: b.periodStart.getUTCFullYear(),
      value: b.demandUnits,
      dataTag: b.dataTag,
      source: b.datasetSource?.title || "WHO GHO"
    })),
    shortageAlerts: alerts,
    hasForecastData: forecasts.some(f => f.forecastPoints.length > 0),
    insufficientDataNotice: forecasts.length === 0
      ? `No historical ${moduleType.toLowerCase()} demand series has been ingested for this region yet. Live inventory snapshot is displayed separately; upload validated historical CSV records to unlock quantitative forecasting.`
      : null
  };
}

module.exports = {
  evaluateResourceModule
};
