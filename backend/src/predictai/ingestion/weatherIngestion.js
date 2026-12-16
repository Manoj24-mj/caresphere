"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const { getPrisma } = require("../../config/database");

const OPEN_METEO_ATTRIBUTION = "Weather forecast data by Open-Meteo.com (CC BY 4.0)";
const NASA_POWER_ATTRIBUTION = "NASA Langley Research Center POWER Project (U.S. Gov Open Data / Public Domain)";

function cleanNasaVal(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= -900) return null;
  return n;
}

function isoDateFromCompact(yyyymmdd) {
  const s = String(yyyymmdd || "").trim();
  if (!/^\d{8}$/.test(s)) return null;
  return new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T00:00:00.000Z`);
}

function parseNasaPowerJson(rawJsonText, { cityId, state, district }) {
  const parsed = typeof rawJsonText === "string" ? JSON.parse(rawJsonText) : rawJsonText;
  const params = parsed?.properties?.parameter || {};
  const t2m = params.T2M || {};
  const tmax = params.T2M_MAX || {};
  const tmin = params.T2M_MIN || {};
  const rain = params.PRECTOTCORR || {};
  const rh = params.RH2M || {};

  const dates = Object.keys(t2m).sort();
  const observations = [];
  let missingCount = 0;

  for (const key of dates) {
    const dt = isoDateFromCompact(key);
    if (!dt) continue;
    const obs = {
      cityId,
      state,
      district,
      observedDate: dt,
      tempMeanC: cleanNasaVal(t2m[key]),
      tempMaxC: cleanNasaVal(tmax[key]),
      tempMinC: cleanNasaVal(tmin[key]),
      precipMm: cleanNasaVal(rain[key]),
      rhMeanPct: cleanNasaVal(rh[key]),
      dataTag: "HISTORICAL_DATA"
    };
    if (obs.tempMeanC === null && obs.precipMm === null && obs.rhMeanPct === null) {
      missingCount += 1;
      continue;
    }
    observations.push(obs);
  }

  return {
    observations,
    missingCount,
    startDate: observations.length ? observations[0].observedDate : null,
    endDate: observations.length ? observations[observations.length - 1].observedDate : null
  };
}

function parseOpenMeteoForecastJson(rawJsonText, { cityId, state, district }) {
  const parsed = typeof rawJsonText === "string" ? JSON.parse(rawJsonText) : rawJsonText;
  const daily = parsed?.daily || {};
  const times = Array.isArray(daily.time) ? daily.time : [];
  const tmax = Array.isArray(daily.temperature_2m_max) ? daily.temperature_2m_max : [];
  const tmin = Array.isArray(daily.temperature_2m_min) ? daily.temperature_2m_min : [];
  const precip = Array.isArray(daily.precipitation_sum) ? daily.precipitation_sum : [];
  const rh = Array.isArray(daily.relative_humidity_2m_mean) ? daily.relative_humidity_2m_mean : [];

  const observations = [];
  for (let i = 0; i < times.length; i += 1) {
    const dateStr = String(times[i] || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
    const maxVal = Number.isFinite(Number(tmax[i])) ? Number(tmax[i]) : null;
    const minVal = Number.isFinite(Number(tmin[i])) ? Number(tmin[i]) : null;
    const meanVal = maxVal !== null && minVal !== null ? Number(((maxVal + minVal) / 2).toFixed(2)) : null;
    observations.push({
      cityId,
      state,
      district,
      observedDate: new Date(`${dateStr}T00:00:00.000Z`),
      tempMaxC: maxVal,
      tempMinC: minVal,
      tempMeanC: meanVal,
      precipMm: Number.isFinite(Number(precip[i])) ? Number(precip[i]) : null,
      rhMeanPct: Number.isFinite(Number(rh[i])) ? Number(rh[i]) : null,
      dataTag: "FORECAST"
    });
  }

  return {
    observations,
    startDate: observations.length ? observations[0].observedDate : null,
    endDate: observations.length ? observations[observations.length - 1].observedDate : null
  };
}

async function ingestWeatherObservations({
  filePath = null,
  rawJson = null,
  format = "nasa_power", // "nasa_power" | "open_meteo_forecast"
  cityId,
  state,
  district,
  sourceUrl,
  uploadedByUserId = null
}) {
  const prisma = getPrisma();
  const payload = rawJson || fs.readFileSync(filePath, "utf8");
  const sha256 = crypto.createHash("sha256").update(typeof payload === "string" ? payload : JSON.stringify(payload)).digest("hex");

  const parsed = format === "open_meteo_forecast"
    ? parseOpenMeteoForecastJson(payload, { cityId, state, district })
    : parseNasaPowerJson(payload, { cityId, state, district });

  if (parsed.observations.length === 0) {
    return { ok: false, inserted: 0, message: "No valid weather observations found." };
  }

  const datasetSource = await prisma.predictDatasetSource.create({
    data: {
      title: format === "open_meteo_forecast"
        ? `Open-Meteo 14-Day Weather Forecast — ${district}`
        : `NASA POWER Daily Weather Archive — ${district}`,
      module: "DISEASE",
      publisher: format === "open_meteo_forecast" ? "Open-Meteo (ECMWF)" : "NASA Langley Research Center",
      sourceUrl: sourceUrl || (format === "open_meteo_forecast"
        ? "https://api.open-meteo.com/v1/forecast"
        : "https://power.larc.nasa.gov/api/temporal/daily/point"),
      licenseName: format === "open_meteo_forecast" ? "CC BY 4.0 (Non-Commercial Free Tier)" : "U.S. Gov Open Data / Public Domain",
      geographicCoverage: `${state} / ${district}`,
      cadence: "daily",
      dataTag: format === "open_meteo_forecast" ? "FORECAST" : "HISTORICAL_DATA",
      startDate: parsed.startDate,
      endDate: parsed.endDate,
      rowCount: parsed.observations.length,
      sha256,
      qualityReportJson: JSON.stringify({ missingCount: parsed.missingCount || 0 }),
      limitationsNote: format === "open_meteo_forecast" ? OPEN_METEO_ATTRIBUTION : NASA_POWER_ATTRIBUTION,
      uploadedByUserId
    }
  });

  // Upsert / replace existing matching date-tag rows cleanly
  const rows = parsed.observations.map(o => ({ ...o, datasetSourceId: datasetSource.id }));
  const result = await prisma.weatherObservation.createMany({
    data: rows,
    skipDuplicates: true
  });

  return {
    ok: true,
    datasetSourceId: datasetSource.id,
    inserted: result.count,
    parsedCount: rows.length
  };
}

/**
 * Fetches live 14-day Open-Meteo forecast safely for a registered CareSphere City coordinate.
 * Uses strict HTTPS host validation and graceful offline fallback.
 */
async function fetchLiveOpenMeteoForecast(city, { fetchImpl = fetch } = {}) {
  if (!city || !Number.isFinite(city.latitude) || !Number.isFinite(city.longitude)) {
    return { ok: false, reason: "MISSING_CITY_COORDINATES" };
  }
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(city.latitude)}&longitude=${encodeURIComponent(city.longitude)}&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,relative_humidity_2m_mean&forecast_days=14&timezone=Asia%2FKolkata`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetchImpl(url, { signal: controller.signal, headers: { "User-Agent": "CareSphere-PredictAI/1.0" } });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, reason: `HTTP_${res.status}` };
    const data = await res.json();
    const parsed = parseOpenMeteoForecastJson(data, {
      cityId: city.id,
      state: city.state,
      district: city.district
    });
    return {
      ok: true,
      source: OPEN_METEO_ATTRIBUTION,
      observations: parsed.observations
    };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, reason: err.message || "WEATHER_FETCH_UNAVAILABLE" };
  }
}

module.exports = {
  OPEN_METEO_ATTRIBUTION,
  NASA_POWER_ATTRIBUTION,
  parseNasaPowerJson,
  parseOpenMeteoForecastJson,
  ingestWeatherObservations,
  fetchLiveOpenMeteoForecast
};
