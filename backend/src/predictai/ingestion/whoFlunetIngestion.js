"use strict";

const crypto = require("node:crypto");
const { getPrisma } = require("../../config/database");
const { resolveDiseaseSpec, normalizeGeography } = require("./catalogMapper");

const WHO_FLUNET_API_URL =
  "https://xmart-api-public.who.int/FLUMART/VIW_FNT?$filter=" +
  encodeURIComponent("COUNTRY_CODE eq 'IND' and ISO_YEAR ge 2022") +
  "&$orderby=" + encodeURIComponent("ISO_WEEKSTARTDATE asc") +
  "&$top=1000";

const WHO_FLUNET_PROVENANCE = Object.freeze({
  title: "WHO FluNet National Weekly Respiratory Surveillance — India",
  publisher: "World Health Organization (WHO Global Influenza Programme / FluNet)",
  sourceUrl: "https://xmart-api-public.who.int/FLUMART/VIW_FNT",
  licenseName: "CC BY 4.0 (WHO Public Health Data)",
  geographicCoverage: "India (Admin0 National)",
  cadence: "weekly",
  dataTag: "PUBLIC_DATA",
  limitationsNote:
    "India National (Admin0) weekly sentinel laboratory detections (INF_ALL Influenza & RSV; unit: positive lab detections). Strictly national scope — NOT city- or district-specific to Bengaluru or Mysuru."
});

function isoDateOnly(raw) {
  const s = String(raw || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const dt = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === s ? s : null;
}

/**
 * Parses and validates raw WHO FluNet India JSON payload into clean weekly surveillance records.
 * Uses strict ORIGIN_SOURCE === "SENTINEL" filtering to keep surveillance denominator consistent,
 * skips incomplete/future weeks without fabricating zeros, and deduplicates by disease + ISO week.
 */
function parseWhoFlunetIndiaJson(rawRows, { referenceNow = new Date() } = {}) {
  const rows = Array.isArray(rawRows) ? rawRows : (Array.isArray(rawRows?.value) ? rawRows.value : []);
  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      ok: false,
      records: [],
      errors: ["WHO FluNet response contained zero India rows."],
      warnings: [],
      rawRowCount: 0,
      sentinelWeeksEvaluated: 0,
      incompleteWeeks: 0,
      duplicates: 0,
      excludedChannelRows: 0,
      latestObservationDate: null,
      totalSpecimensProcessed: 0
    };
  }

  const todayIso = new Date(referenceNow).toISOString().slice(0, 10);
  const errors = [];
  const warnings = [];
  const records = [];
  const seenSentinelWeeks = new Set();
  let sentinelWeeksEvaluated = 0;
  let incompleteWeeks = 0;
  let duplicates = 0;
  let excludedChannelRows = 0;
  let totalSpecimensProcessed = 0;
  let latestObservationDate = null;

  const geo = normalizeGeography({ scope: "NATIONAL", state: "India", district: "India (National)" });

  const targets = [
    {
      field: "INF_ALL",
      diseaseSpec: resolveDiseaseSpec("Influenza", { category: "RESPIRATORY" })
    },
    {
      field: "RSV",
      diseaseSpec: {
        canonicalCode: "rsv",
        displayName: "Respiratory Syncytial Virus (RSV)",
        category: "RESPIRATORY",
        transmissionRoute: "Respiratory droplets & aerosols",
        climateDrivers: ["Seasonal cooler periods, monsoon humidity, and indoor crowding"],
        warningSigns: ["Fast or labored breathing, wheezing, chest indrawing, or lethargy in infants and elderly"]
      }
    }
  ];

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i] || {};
    const country = String(r.COUNTRY_CODE || "").trim().toUpperCase();
    if (country && country !== "IND") {
      errors.push(`Row ${i + 1}: unexpected COUNTRY_CODE '${country}' (expected IND).`);
      continue;
    }

    const origin = String(r.ORIGIN_SOURCE || "").trim().toUpperCase();
    if (origin !== "SENTINEL") {
      excludedChannelRows += 1;
      continue;
    }

    const weekStartIso = isoDateOnly(r.ISO_WEEKSTARTDATE);
    if (!weekStartIso) {
      incompleteWeeks += 1;
      warnings.push(`WHO FluNet row ${i + 1}: invalid or missing ISO_WEEKSTARTDATE skipped.`);
      continue;
    }
    if (weekStartIso > todayIso) {
      incompleteWeeks += 1;
      warnings.push(`WHO FluNet week ${weekStartIso} is in the future relative to ${todayIso}; skipped.`);
      continue;
    }

    if (seenSentinelWeeks.has(weekStartIso)) {
      duplicates += 1;
      warnings.push(`Duplicate SENTINEL row ignored for week ${weekStartIso}.`);
      continue;
    }
    seenSentinelWeeks.add(weekStartIso);
    sentinelWeeksEvaluated += 1;

    const specProcessed = Number(r.SPEC_PROCESSED_NB);
    if (!Number.isFinite(specProcessed) || specProcessed <= 0) {
      incompleteWeeks += 1;
      warnings.push(`Week ${weekStartIso}: zero or missing specimens processed (${r.SPEC_PROCESSED_NB}); treated as incomplete.`);
      continue;
    }
    totalSpecimensProcessed += specProcessed;

    const periodStart = new Date(`${weekStartIso}T00:00:00.000Z`);
    const periodEnd = new Date(periodStart.getTime());
    periodEnd.setUTCDate(periodEnd.getUTCDate() + 6);

    let weekHasValidSignal = false;
    for (const target of targets) {
      const rawVal = r[target.field];
      if (rawVal === null || rawVal === undefined || rawVal === "") {
        incompleteWeeks += 1;
        continue;
      }
      const valNum = Number(rawVal);
      if (!Number.isFinite(valNum) || valNum < 0) {
        incompleteWeeks += 1;
        warnings.push(`Week ${weekStartIso} (${target.field}): invalid count '${rawVal}' skipped.`);
        continue;
      }
      weekHasValidSignal = true;
      records.push({
        diseaseSpec: target.diseaseSpec,
        cityId: null,
        state: geo.state,
        district: geo.district,
        periodStart,
        periodEnd,
        cadence: "weekly",
        cases: Math.round(valNum),
        deaths: null,
        incidencePer100k: null,
        unit: "laboratory_confirmed_sentinel_detections",
        isoYear: Number(r.ISO_YEAR) || periodStart.getUTCFullYear(),
        isoWeek: Number(r.ISO_WEEK) || null,
        specimensProcessed: Math.round(specProcessed)
      });
    }

    if (weekHasValidSignal && (!latestObservationDate || weekStartIso > latestObservationDate)) {
      latestObservationDate = weekStartIso;
    }
  }

  return {
    ok: records.length > 0,
    records,
    errors,
    warnings,
    rawRowCount: rows.length,
    sentinelWeeksEvaluated,
    incompleteWeeks,
    duplicates,
    excludedChannelRows,
    latestObservationDate,
    totalSpecimensProcessed
  };
}

/**
 * Fetches all pages (up to safety cap) of India surveillance rows from the public WHO FluNet API.
 */
async function fetchWhoFlunetIndia({ fetchImpl = fetch, apiUrl = WHO_FLUNET_API_URL } = {}) {
  const rows = [];
  let nextUrl = apiUrl;
  let pages = 0;

  while (nextUrl && pages < 10) {
    pages += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetchImpl(nextUrl, {
        signal: controller.signal,
        headers: { "User-Agent": "CareSphere-PredictAI/1.0", Accept: "application/json" }
      });
      clearTimeout(timer);
      if (!res.ok) {
        return { ok: false, error: `WHO FluNet HTTP ${res.status}`, rows: [] };
      }
      const payload = await res.json();
      if (Array.isArray(payload?.value)) {
        rows.push(...payload.value);
      }
      nextUrl = typeof payload?.["@odata.nextLink"] === "string" ? payload["@odata.nextLink"] : null;
    } catch (err) {
      clearTimeout(timer);
      return { ok: false, error: err.message || "WHO_FLUNET_FETCH_FAILED", rows: [] };
    }
  }

  return { ok: true, rows, fetchedAt: new Date().toISOString(), sourceUrl: apiUrl };
}

/**
 * Idempotently ingests parsed WHO FluNet India records inside a PostgreSQL transaction.
 */
async function ingestWhoFlunetIndiaToDb({ rawPayload = null, fetchImpl = fetch, referenceNow = new Date() } = {}) {
  const prisma = getPrisma();
  const fetched = rawPayload
    ? { ok: true, rows: rawPayload, fetchedAt: new Date().toISOString(), sourceUrl: WHO_FLUNET_API_URL }
    : await fetchWhoFlunetIndia({ fetchImpl });

  if (!fetched.ok) {
    return { ok: false, inserted: 0, error: fetched.error, sourceUrl: WHO_FLUNET_API_URL };
  }

  const parsed = parseWhoFlunetIndiaJson(fetched.rows, { referenceNow });
  if (!parsed.ok || parsed.records.length === 0) {
    return {
      ok: false,
      inserted: 0,
      errors: parsed.errors.length ? parsed.errors : ["No valid WHO FluNet India sentinel records found."],
      warnings: parsed.warnings
    };
  }

  const normalizedFingerprint = parsed.records
    .map(r => `${r.diseaseSpec.canonicalCode}|${r.periodStart.toISOString().slice(0, 10)}|${r.cases}`)
    .sort()
    .join("\n");
  const sha256 = crypto.createHash("sha256").update(normalizedFingerprint).digest("hex");

  const sortedDates = parsed.records.map(r => r.periodStart.getTime()).sort((a, b) => a - b);

  const txResult = await prisma.$transaction(async tx => {
    const existingExact = await tx.predictDatasetSource.findFirst({
      where: {
        module: "DISEASE",
        title: WHO_FLUNET_PROVENANCE.title,
        sha256
      }
    });

    const diseaseIdMap = new Map();
    for (const r of parsed.records) {
      const spec = r.diseaseSpec;
      if (!diseaseIdMap.has(spec.canonicalCode)) {
        const cat = await tx.diseaseCatalog.upsert({
          where: { canonicalCode: spec.canonicalCode },
          update: {
            displayName: spec.displayName,
            category: spec.category
          },
          create: {
            canonicalCode: spec.canonicalCode,
            displayName: spec.displayName,
            category: spec.category,
            transmissionRoute: spec.transmissionRoute,
            climateDriversJson: JSON.stringify(spec.climateDrivers || []),
            warningSignsJson: JSON.stringify(spec.warningSigns || [])
          }
        });
        diseaseIdMap.set(spec.canonicalCode, cat.id);
      }
    }

    if (existingExact) {
      return {
        idempotentSkipped: true,
        datasetSourceId: existingExact.id,
        inserted: 0,
        discoveredDiseases: Array.from(diseaseIdMap.keys())
      };
    }

    const src = await tx.predictDatasetSource.create({
      data: {
        title: WHO_FLUNET_PROVENANCE.title,
        module: "DISEASE",
        publisher: WHO_FLUNET_PROVENANCE.publisher,
        sourceUrl: WHO_FLUNET_PROVENANCE.sourceUrl,
        licenseName: WHO_FLUNET_PROVENANCE.licenseName,
        geographicCoverage: WHO_FLUNET_PROVENANCE.geographicCoverage,
        cadence: "weekly",
        dataTag: "PUBLIC_DATA",
        startDate: new Date(sortedDates[0]),
        endDate: new Date(sortedDates[sortedDates.length - 1]),
        rowCount: parsed.records.length,
        sha256,
        qualityReportJson: JSON.stringify({
          rawRowsReceived: parsed.rawRowCount,
          sentinelWeeksEvaluated: parsed.sentinelWeeksEvaluated,
          validRecords: parsed.records.length,
          incompleteWeeks: parsed.incompleteWeeks,
          duplicates: parsed.duplicates,
          excludedNonSentinelRows: parsed.excludedChannelRows,
          totalSpecimensProcessed: parsed.totalSpecimensProcessed,
          latestObservationDate: parsed.latestObservationDate,
          retrievedAt: fetched.fetchedAt,
          unit: "laboratory_confirmed_sentinel_detections",
          warnings: parsed.warnings.slice(0, 15)
        }),
        limitationsNote: WHO_FLUNET_PROVENANCE.limitationsNote
      }
    });

    const dbRows = parsed.records.map(r => ({
      diseaseId: diseaseIdMap.get(r.diseaseSpec.canonicalCode),
      cityId: null,
      state: "India",
      district: "India (National)",
      periodStart: r.periodStart,
      periodEnd: r.periodEnd,
      cadence: "weekly",
      cases: r.cases,
      deaths: null,
      incidencePer100k: null,
      dataTag: "PUBLIC_DATA",
      datasetSourceId: src.id
    }));

    const insertedRes = await tx.diseaseSurveillanceSeries.createMany({
      data: dbRows,
      skipDuplicates: true
    });

    return {
      idempotentSkipped: false,
      datasetSourceId: src.id,
      inserted: insertedRes.count,
      discoveredDiseases: Array.from(diseaseIdMap.keys())
    };
  });

  return {
    ok: true,
    ...txResult,
    sourceUrl: WHO_FLUNET_PROVENANCE.sourceUrl,
    retrievedAt: fetched.fetchedAt,
    latestObservationDate: parsed.latestObservationDate,
    validRecords: parsed.records.length,
    duplicates: parsed.duplicates,
    incompleteWeeks: parsed.incompleteWeeks,
    errors: parsed.errors,
    warnings: parsed.warnings
  };
}

module.exports = {
  WHO_FLUNET_API_URL,
  WHO_FLUNET_PROVENANCE,
  parseWhoFlunetIndiaJson,
  fetchWhoFlunetIndia,
  ingestWhoFlunetIndiaToDb
};
