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

function validateWeatherObsBounds(obs) {
  if (!(obs.observedDate instanceof Date) || Number.isNaN(obs.observedDate.getTime())) return false;
  if (obs.tempMeanC !== null && (obs.tempMeanC < -45 || obs.tempMeanC > 60)) return false;
  if (obs.tempMaxC !== null && (obs.tempMaxC < -45 || obs.tempMaxC > 62)) return false;
  if (obs.tempMinC !== null && (obs.tempMinC < -50 || obs.tempMinC > 55)) return false;
  if (obs.tempMaxC !== null && obs.tempMinC !== null && obs.tempMaxC < obs.tempMinC) return false;
  if (obs.precipMm !== null && (obs.precipMm < 0 || obs.precipMm > 2000)) return false;
  if (obs.rhMeanPct !== null && (obs.rhMeanPct < 0 || obs.rhMeanPct > 100)) return false;
  return true;
}

function isoDateFromCompact(yyyymmdd) {
  const s = String(yyyymmdd || "").trim();
  if (!/^\d{8}$/.test(s)) return null;
  const iso = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const d = new Date(`${iso}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? d : null;
}

function parseNasaPowerJson(rawJsonText, { cityId, state, district, referenceNow = new Date() }) {
  const parsed = typeof rawJsonText === "string" ? JSON.parse(rawJsonText) : rawJsonText;
  const coords = parsed?.geometry?.coordinates;
  if (Array.isArray(coords) && coords.length >= 2) {
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
      return { observations: [], missingCount: 0, invalidCount: 1, startDate: null, endDate: null };
    }
  }
  const params = parsed?.properties?.parameter || {};
  const t2m = params.T2M || {};
  const tmax = params.T2M_MAX || {};
  const tmin = params.T2M_MIN || {};
  const rain = params.PRECTOTCORR || {};
  const rh = params.RH2M || {};

  const todayEnd = new Date(new Date(referenceNow).toISOString().slice(0, 10) + "T23:59:59.999Z");
  const dates = Object.keys(t2m).sort();
  const observations = [];
  let missingCount = 0;
  let invalidCount = 0;

  for (const key of dates) {
    const dt = isoDateFromCompact(key);
    if (!dt) {
      invalidCount += 1;
      continue;
    }
    if (dt > todayEnd) {
      // Never allow future dates to be labeled as HISTORICAL_DATA observed weather
      invalidCount += 1;
      continue;
    }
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
    if (!validateWeatherObsBounds(obs)) {
      invalidCount += 1;
      continue;
    }
    observations.push(obs);
  }

  return {
    observations,
    missingCount,
    invalidCount,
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
  titleOverride = null,
  uploadedByUserId = null,
  referenceNow = new Date()
}) {
  const prisma = getPrisma();
  const payload = rawJson || fs.readFileSync(filePath, "utf8");
  const normalizedPayloadStr = typeof payload === "string" ? payload : JSON.stringify(payload);
  const sha256 = crypto.createHash("sha256").update(normalizedPayloadStr).digest("hex");

  const parsed = format === "open_meteo_forecast"
    ? parseOpenMeteoForecastJson(payload, { cityId, state, district })
    : parseNasaPowerJson(payload, { cityId, state, district, referenceNow });

  if (parsed.observations.length === 0) {
    return {
      ok: false,
      inserted: 0,
      parsedCount: 0,
      missingCount: parsed.missingCount || 0,
      invalidCount: parsed.invalidCount || 0,
      message: "No valid weather observations found."
    };
  }

  const dataTag = format === "open_meteo_forecast" ? "FORECAST" : "HISTORICAL_DATA";
  const resolvedTitle = titleOverride || (format === "open_meteo_forecast"
    ? `Open-Meteo 14-Day Weather Forecast — ${district}`
    : `NASA POWER Daily Weather Archive — ${district}`);

  const txResult = await prisma.$transaction(async tx => {
    const existingSource = await tx.predictDatasetSource.findFirst({
      where: {
        module: "DISEASE",
        title: resolvedTitle,
        sha256
      }
    });

    const existingDatesRes = await tx.weatherObservation.findMany({
      where: {
        cityId,
        dataTag,
        observedDate: { gte: parsed.startDate, lte: parsed.endDate }
      },
      select: { observedDate: true }
    });
    const existingSet = new Set(existingDatesRes.map(r => r.observedDate.toISOString().slice(0, 10)));
    const newObservations = parsed.observations.filter(
      o => !existingSet.has(o.observedDate.toISOString().slice(0, 10))
    );

    if (existingSource && newObservations.length === 0) {
      return {
        idempotentSkipped: true,
        datasetSourceId: existingSource.id,
        inserted: 0,
        skippedExisting: parsed.observations.length
      };
    }

    if (newObservations.length === 0) {
      return {
        idempotentSkipped: true,
        datasetSourceId: existingSource?.id || null,
        inserted: 0,
        skippedExisting: parsed.observations.length
      };
    }

    const datasetSource = await tx.predictDatasetSource.create({
      data: {
        title: resolvedTitle,
        module: "DISEASE",
        publisher: format === "open_meteo_forecast" ? "Open-Meteo (ECMWF)" : "NASA Langley Research Center",
        sourceUrl: sourceUrl || (format === "open_meteo_forecast"
          ? "https://api.open-meteo.com/v1/forecast"
          : "https://power.larc.nasa.gov/api/temporal/daily/point"),
        licenseName: format === "open_meteo_forecast" ? "CC BY 4.0 (Non-Commercial Free Tier)" : "U.S. Gov Open Data / Public Domain",
        geographicCoverage: `${state} / ${district}`,
        cadence: "daily",
        dataTag,
        startDate: newObservations[0].observedDate,
        endDate: newObservations[newObservations.length - 1].observedDate,
        rowCount: newObservations.length,
        sha256,
        qualityReportJson: JSON.stringify({
          parsedValidCount: parsed.observations.length,
          newInsertedTargetCount: newObservations.length,
          skippedExistingCount: parsed.observations.length - newObservations.length,
          missingCount: parsed.missingCount || 0,
          invalidCount: parsed.invalidCount || 0
        }),
        limitationsNote: format === "open_meteo_forecast" ? OPEN_METEO_ATTRIBUTION : NASA_POWER_ATTRIBUTION,
        uploadedByUserId
      }
    });

    const rows = newObservations.map(o => ({ ...o, datasetSourceId: datasetSource.id }));
    const result = await tx.weatherObservation.createMany({
      data: rows,
      skipDuplicates: true
    });

    return {
      idempotentSkipped: false,
      datasetSourceId: datasetSource.id,
      inserted: result.count,
      skippedExisting: parsed.observations.length - newObservations.length
    };
  });

  return {
    ok: true,
    ...txResult,
    parsedCount: parsed.observations.length,
    missingCount: parsed.missingCount || 0,
    invalidCount: parsed.invalidCount || 0,
    startDate: parsed.startDate ? parsed.startDate.toISOString().slice(0, 10) : null,
    endDate: parsed.endDate ? parsed.endDate.toISOString().slice(0, 10) : null
  };
}

/**
 * Fetches live NASA POWER daily meteorological observations (`T2M, T2M_MAX, T2M_MIN, PRECTOTCORR, RH2M`)
 * for a registered CareSphere City coordinate. Rejects missing coordinates cleanly.
 */
async function fetchLiveNasaPowerBackfill(city, {
  startYyyymmdd = "20260101",
  endYyyymmdd = null,
  fetchImpl = fetch,
  referenceNow = new Date()
} = {}) {
  if (!city || !Number.isFinite(city.latitude) || !Number.isFinite(city.longitude)) {
    return { ok: false, reason: "MISSING_CITY_COORDINATES" };
  }
  if (city.latitude < -90 || city.latitude > 90 || city.longitude < -180 || city.longitude > 180) {
    return { ok: false, reason: "INVALID_CITY_COORDINATES" };
  }
  const endCompact = endYyyymmdd || new Date(referenceNow).toISOString().slice(0, 10).replace(/-/g, "");
  if (String(startYyyymmdd) > String(endCompact)) {
    return { ok: false, reason: "INVALID_DATE_RANGE" };
  }

  const url = `https://power.larc.nasa.gov/api/temporal/daily/point?parameters=T2M,T2M_MAX,T2M_MIN,PRECTOTCORR,RH2M&community=RE&longitude=${encodeURIComponent(city.longitude)}&latitude=${encodeURIComponent(city.latitude)}&start=${encodeURIComponent(startYyyymmdd)}&end=${encodeURIComponent(endCompact)}&format=JSON`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { "User-Agent": "CareSphere-PredictAI/1.0", Accept: "application/json" }
    });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, reason: `HTTP_${res.status}`, sourceUrl: url };
    const json = await res.json();
    const parsed = parseNasaPowerJson(json, {
      cityId: city.id,
      state: city.state,
      district: city.district,
      referenceNow
    });
    return {
      ok: true,
      sourceUrl: url,
      retrievedAt: new Date().toISOString(),
      rawJson: json,
      parsed
    };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, reason: err.message || "NASA_POWER_FETCH_FAILED", sourceUrl: url };
  }
}

async function backfillNasaPowerForCities({
  cityIds = ["bengaluru", "mysuru"],
  startYyyymmdd = "20260101",
  endYyyymmdd = null,
  fetchImpl = fetch,
  referenceNow = new Date()
} = {}) {
  const prisma = getPrisma();
  const results = [];
  for (const cid of cityIds) {
    const city = await prisma.city.findFirst({ where: { id: { equals: String(cid).toLowerCase(), mode: "insensitive" } } });
    if (!city) {
      results.push({ cityId: cid, ok: false, error: "CITY_NOT_FOUND" });
      continue;
    }
    const fetched = await fetchLiveNasaPowerBackfill(city, { startYyyymmdd, endYyyymmdd, fetchImpl, referenceNow });
    if (!fetched.ok) {
      results.push({ cityId: city.id, ok: false, error: fetched.reason });
      continue;
    }
    const ing = await ingestWeatherObservations({
      rawJson: fetched.rawJson,
      format: "nasa_power",
      cityId: city.id,
      state: city.state,
      district: city.district,
      sourceUrl: fetched.sourceUrl,
      titleOverride: `NASA POWER Daily Weather Backfill 2026 — ${city.district}`,
      referenceNow
    });
    results.push({
      cityId: city.id,
      district: city.district,
      state: city.state,
      retrievedAt: fetched.retrievedAt,
      sourceUrl: fetched.sourceUrl,
      ...ing
    });
  }
  return { ok: results.every(r => r.ok), results };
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
  validateWeatherObsBounds,
  parseNasaPowerJson,
  parseOpenMeteoForecastJson,
  ingestWeatherObservations,
  fetchLiveNasaPowerBackfill,
  backfillNasaPowerForCities,
  fetchLiveOpenMeteoForecast
};
