"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const { getPrisma } = require("../../config/database");
const { parseCsvObjects, isValidIsoDate, validateProvenanceMetadata } = require("./csvParser");
const {
  KARNATAKA_OFFICIAL_DISTRICTS,
  resolveDiseaseSpec,
  normalizeGeography,
  resolveKarnatakaDistrict,
  isNationalIndiaScope
} = require("./catalogMapper");

const VALID_DATA_TAGS = new Set(["LIVE_DATA", "HISTORICAL_DATA", "PUBLIC_DATA", "FORECAST", "DEMONSTRATION_DATA"]);
const VALID_MODULES = new Set(["DISEASE", "BED", "BLOOD", "MEDICINE", "HOSPITAL", "STAFF"]);
const VALID_CADENCES = new Set(["daily", "weekly", "monthly", "annual"]);

const KARNATAKA_SURVEILLANCE_TEMPLATE_HEADERS = Object.freeze([
  "observation_date",
  "reporting_frequency",
  "state",
  "district",
  "disease",
  "cases",
  "deaths",
  "population",
  "source_reference"
]);

const KARNATAKA_SURVEILLANCE_CSV_TEMPLATE =
  `${KARNATAKA_SURVEILLANCE_TEMPLATE_HEADERS.join(",")}\n`;

/**
 * Strict Administrator CSV parser & validator for authorized Karnataka IHIP / PRISM-H district exports.
 * Fails closed on any invalid date, unrecognized Karnataka district, non-integer count, duplicate row,
 * missing field, out-of-scope geography, or missing source authorization/provenance.
 */
function validateAndParseKarnatakaDistrictCsv(csvText, provenance = {}, { referenceNow = new Date() } = {}) {
  let parsed;
  try {
    parsed = parseCsvObjects(csvText);
  } catch (err) {
    return {
      strictMode: true,
      records: [],
      errors: [err.message || "Malformed CSV file."],
      warnings: [],
      rowCount: 0,
      missingValues: 0,
      duplicates: 0
    };
  }

  const requiredCols = ["observation_date", "reporting_frequency", "state", "district", "disease", "cases", "source_reference"];
  const missingCols = requiredCols.filter(c => !parsed.normalizedHeaders.includes(c));
  if (missingCols.length > 0) {
    return {
      strictMode: true,
      records: [],
      errors: [`Missing required Karnataka surveillance CSV columns: ${missingCols.join(", ")}. Expected headers: ${KARNATAKA_SURVEILLANCE_TEMPLATE_HEADERS.join(", ")}.`],
      warnings: [],
      rowCount: parsed.rows.length,
      missingValues: missingCols.length,
      duplicates: 0
    };
  }

  const errors = [];
  const warnings = [];
  const records = [];
  const seen = new Set();
  const frequenciesSeen = new Set();
  const sourceRefs = new Set();
  let missingValues = 0;
  let duplicates = 0;
  const todayIso = new Date(referenceNow).toISOString().slice(0, 10);

  // Require explicit institutional authorization provenance (CSV syntax validation alone is NOT verification)
  const authInst = String(provenance.authorizedInstitution || provenance.authorizationReference || "").trim();
  if (!authInst || authInst.length < 3) {
    errors.push("Institutional authorization provenance is required (provenance.authorizedInstitution or authorizationReference confirming IHIP / PRISM-H / DSO source authorization).");
  }
  if (provenance.geographicCoverage && isNationalIndiaScope({ state: provenance.geographicCoverage, district: provenance.geographicCoverage })) {
    errors.push("Geographic scope mismatch: Karnataka district template cannot declare India National (Admin0) coverage.");
  }

  const requestedCadence = provenance.cadence ? String(provenance.cadence).trim().toLowerCase() : null;
  if (requestedCadence && !VALID_CADENCES.has(requestedCadence)) {
    errors.push(`Unsupported provenance cadence '${requestedCadence}'. Expected daily, weekly, monthly, or annual.`);
  }

  for (const row of parsed.rows) {
    if (row.extraCells.length > 0) {
      errors.push(`Row ${row.line}: unexpected extra cell values beyond column headers.`);
      continue;
    }
    const v = row.values;
    const rawDate = String(v.observation_date || "").trim();
    const rawFreq = String(v.reporting_frequency || "").trim().toLowerCase();
    const rawState = String(v.state || "").trim();
    const rawDistrict = String(v.district || "").trim();
    const rawDisease = String(v.disease || "").trim();
    const rawCases = String(v.cases ?? "").trim();
    const rawDeaths = v.deaths !== undefined ? String(v.deaths).trim() : "";
    const rawPop = v.population !== undefined ? String(v.population).trim() : "";
    const rawSourceRef = String(v.source_reference || "").trim();

    const rowMissing = [];
    if (!rawDate) rowMissing.push("observation_date");
    if (!rawFreq) rowMissing.push("reporting_frequency");
    if (!rawState) rowMissing.push("state");
    if (!rawDistrict) rowMissing.push("district");
    if (!rawDisease) rowMissing.push("disease");
    if (rawCases === "") rowMissing.push("cases");
    if (!rawSourceRef) rowMissing.push("source_reference");
    if (rowMissing.length > 0) {
      missingValues += rowMissing.length;
      errors.push(`Row ${row.line}: missing mandatory field(s): ${rowMissing.join(", ")}.`);
      continue;
    }

    if (!isValidIsoDate(rawDate)) {
      errors.push(`Row ${row.line}: invalid observation_date '${rawDate}' (expected valid YYYY-MM-DD calendar date).`);
      continue;
    }
    if (rawDate < "1990-01-01" || rawDate > todayIso) {
      errors.push(`Row ${row.line}: observation_date '${rawDate}' must be between 1990-01-01 and today (${todayIso}).`);
      continue;
    }

    if (!VALID_CADENCES.has(rawFreq)) {
      errors.push(`Row ${row.line}: reporting_frequency '${rawFreq}' must be one of daily, weekly, monthly, or annual.`);
      continue;
    }
    if (requestedCadence && rawFreq !== requestedCadence) {
      errors.push(`Row ${row.line}: reporting_frequency '${rawFreq}' does not match selected provenance cadence '${requestedCadence}'.`);
      continue;
    }
    frequenciesSeen.add(rawFreq);
    if (frequenciesSeen.size > 1) {
      errors.push(`Row ${row.line}: mixed reporting frequencies in a single upload are rejected to prevent cadence corruption.`);
      continue;
    }

    if (rawState.toLowerCase() !== "karnataka") {
      errors.push(`Row ${row.line}: geographic scope error — state '${rawState}' rejected; Karnataka template accepts 'Karnataka' only.`);
      continue;
    }

    const districtMatch = resolveKarnatakaDistrict(rawDistrict);
    if (!districtMatch) {
      errors.push(`Row ${row.line}: unrecognized Karnataka district '${rawDistrict}'. Allowed districts include Bengaluru Urban, Bengaluru Urban (BBMP), Mysuru, and the 31 official Karnataka districts.`);
      continue;
    }

    if (!/[a-zA-Z]{2,}/.test(rawDisease) || /^(n\/a|na|null|none|unknown|test)$/i.test(rawDisease)) {
      errors.push(`Row ${row.line}: invalid disease identifier '${rawDisease}'.`);
      continue;
    }

    if (!/^\d+$/.test(rawCases)) {
      errors.push(`Row ${row.line}: cases '${rawCases}' must be a non-negative whole integer.`);
      continue;
    }
    const cases = Number(rawCases);
    if (!Number.isSafeInteger(cases) || cases < 0) {
      errors.push(`Row ${row.line}: cases must be a non-negative safe integer.`);
      continue;
    }

    let deaths = null;
    if (rawDeaths !== "") {
      if (!/^\d+$/.test(rawDeaths)) {
        errors.push(`Row ${row.line}: deaths '${rawDeaths}' must be a non-negative integer when provided.`);
        continue;
      }
      deaths = Number(rawDeaths);
    }

    let population = null;
    let incidencePer100k = null;
    if (rawPop !== "") {
      if (!/^\d+$/.test(rawPop) || Number(rawPop) <= 0) {
        errors.push(`Row ${row.line}: population '${rawPop}' must be a positive integer when provided.`);
        continue;
      }
      population = Number(rawPop);
      incidencePer100k = Number(((cases / population) * 100000).toFixed(2));
    }

    if (rawSourceRef.length < 4 || /^(n\/a|na|none|null|unknown)$/i.test(rawSourceRef)) {
      errors.push(`Row ${row.line}: source_reference '${rawSourceRef}' must identify the authorizing surveillance document/report (min 4 characters).`);
      continue;
    }
    sourceRefs.add(rawSourceRef);

    const diseaseSpec = resolveDiseaseSpec(rawDisease);
    const dedupeKey = `${diseaseSpec.canonicalCode}|${districtMatch.state}|${districtMatch.district}|${rawDate}|${rawFreq}`.toLowerCase();
    if (seen.has(dedupeKey)) {
      duplicates += 1;
      errors.push(`Row ${row.line}: duplicate entry for ${diseaseSpec.displayName} in ${districtMatch.district} on ${rawDate} (${rawFreq}).`);
      continue;
    }
    seen.add(dedupeKey);

    const periodStart = new Date(`${rawDate}T00:00:00.000Z`);
    records.push({
      diseaseSpec,
      cityId: districtMatch.cityId,
      state: districtMatch.state,
      district: districtMatch.district,
      periodStart,
      periodEnd: periodEndForCadence(periodStart, rawFreq),
      cadence: rawFreq,
      cases,
      deaths,
      population,
      incidencePer100k,
      sourceReference: rawSourceRef
    });
  }

  return {
    strictMode: true,
    records: errors.length > 0 ? [] : records,
    errors,
    warnings,
    rowCount: parsed.rows.length,
    missingValues,
    duplicates,
    sourceReferences: Array.from(sourceRefs),
    resolvedCadence: Array.from(frequenciesSeen)[0] || requestedCadence || null,
    authorizedInstitution: authInst || null
  };
}

function periodEndForCadence(startDate, cadence) {
  const end = new Date(startDate.getTime());
  if (cadence === "annual") {
    end.setUTCMonth(11, 31);
  } else if (cadence === "monthly") {
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
  } else if (cadence === "weekly") {
    end.setUTCDate(end.getUTCDate() + 6);
  }
  return end;
}

/**
 * Parses generic multi-disease CSVs supporting either:
 * - Multi-disease schema: `date,state,district,disease,category,cases,deaths`
 * - Minimal schema: `date,area,cases` (+ fallback provenance diseaseName/category)
 */
function parseDiseaseSurveillanceCsv(csvText, defaults = {}) {
  const parsed = parseCsvObjects(csvText);
  const headers = parsed.normalizedHeaders;

  const dateCol = headers.includes("date") ? "date" : (headers.includes("period_start") ? "period_start" : null);
  const areaCol = headers.includes("district") ? "district" : (headers.includes("area") ? "area" : null);
  if (!dateCol || !areaCol || !headers.includes("cases")) {
    return {
      records: [],
      errors: ["Disease CSV must include columns: date (or period_start), district (or area), and cases."],
      warnings: [],
      rowCount: parsed.rows.length,
      missingValues: 0,
      duplicates: 0
    };
  }

  const errors = [];
  const warnings = [];
  const records = [];
  const seen = new Set();
  let missingValues = 0;
  let duplicates = 0;
  const cadence = defaults.cadence || "monthly";

  for (const row of parsed.rows) {
    if (row.extraCells.length > 0) {
      errors.push(`Row ${row.line}: unexpected trailing cell values without matching header columns.`);
      continue;
    }
    const v = row.values;
    const rawDate = v[dateCol];
    const rawArea = v[areaCol];
    const rawCases = v.cases;

    if (!rawDate || !rawArea || rawCases === "") {
      missingValues += 1;
      errors.push(`Row ${row.line}: missing date, location, or cases.`);
      continue;
    }
    if (!isValidIsoDate(rawDate)) {
      errors.push(`Row ${row.line}: invalid ISO date '${rawDate}' (expected YYYY-MM-DD).`);
      continue;
    }
    const cases = Number(rawCases);
    if (!Number.isFinite(cases) || cases < 0) {
      errors.push(`Row ${row.line}: cases must be a non-negative number.`);
      continue;
    }
    const deaths = v.deaths !== undefined && v.deaths !== "" ? Number(v.deaths) : null;
    if (deaths !== null && (!Number.isFinite(deaths) || deaths < 0)) {
      errors.push(`Row ${row.line}: deaths must be a non-negative number when provided.`);
      continue;
    }

    const diseaseName = v.disease || v.condition || defaults.defaultDiseaseName || "Unspecified Infectious Surveillance";
    const diseaseSpec = resolveDiseaseSpec(diseaseName, { category: v.category || defaults.defaultCategory || "" });
    const geo = normalizeGeography({
      area: rawArea,
      state: v.state || defaults.state || "",
      district: rawArea
    });

    const dedupeKey = `${diseaseSpec.canonicalCode}|${geo.state}|${geo.district}|${rawDate}`.toLowerCase();
    if (seen.has(dedupeKey)) {
      duplicates += 1;
      warnings.push(`Row ${row.line}: duplicate observation for ${diseaseSpec.displayName} in ${geo.district} on ${rawDate} ignored.`);
      continue;
    }
    seen.add(dedupeKey);

    const periodStart = new Date(`${rawDate}T00:00:00.000Z`);
    records.push({
      diseaseSpec,
      cityId: geo.cityId,
      state: geo.state,
      district: geo.district,
      periodStart,
      periodEnd: periodEndForCadence(periodStart, cadence),
      cadence,
      cases,
      deaths
    });
  }

  return {
    records,
    errors,
    warnings,
    rowCount: parsed.rows.length,
    missingValues,
    duplicates
  };
}

/**
 * Parses JSON disease surveillance records (`[{ date, district|area, state?, disease?, category?, cases, deaths?, incidencePer100k? }]`).
 */
function parseDiseaseSurveillanceJson(jsonInput, defaults = {}) {
  let rows = jsonInput;
  if (typeof jsonInput === "string") {
    try {
      rows = JSON.parse(jsonInput);
    } catch (err) {
      return {
        records: [],
        errors: [`Invalid JSON dataset payload: ${err.message}`],
        warnings: [],
        rowCount: 0,
        missingValues: 0,
        duplicates: 0
      };
    }
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      records: [],
      errors: ["JSON dataset must be a non-empty array of observation objects."],
      warnings: [],
      rowCount: 0,
      missingValues: 0,
      duplicates: 0
    };
  }

  const errors = [];
  const warnings = [];
  const records = [];
  const seen = new Set();
  let missingValues = 0;
  let duplicates = 0;
  const cadence = defaults.cadence || "monthly";

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i] || {};
    const rawDate = String(r.date || r.periodStart || r.period_start || "").trim().slice(0, 10);
    const rawArea = String(r.district || r.area || "").trim();
    const rawCases = r.cases;

    if (!rawDate || !rawArea || rawCases === undefined || rawCases === null || rawCases === "") {
      missingValues += 1;
      errors.push(`Record ${i + 1}: missing date, district/area, or cases.`);
      continue;
    }
    if (!isValidIsoDate(rawDate)) {
      errors.push(`Record ${i + 1}: invalid ISO date '${rawDate}' (expected YYYY-MM-DD).`);
      continue;
    }
    const cases = Number(rawCases);
    if (!Number.isFinite(cases) || cases < 0) {
      errors.push(`Record ${i + 1}: cases must be a non-negative number.`);
      continue;
    }
    const deaths = r.deaths !== undefined && r.deaths !== null && r.deaths !== "" ? Number(r.deaths) : null;
    if (deaths !== null && (!Number.isFinite(deaths) || deaths < 0)) {
      errors.push(`Record ${i + 1}: deaths must be a non-negative number when provided.`);
      continue;
    }
    const inc = r.incidencePer100k !== undefined && r.incidencePer100k !== null && r.incidencePer100k !== ""
      ? Number(r.incidencePer100k)
      : null;

    const diseaseName = r.disease || r.condition || defaults.defaultDiseaseName || "Unspecified Infectious Surveillance";
    const diseaseSpec = resolveDiseaseSpec(diseaseName, { category: r.category || defaults.defaultCategory || "" });
    const geo = normalizeGeography({
      area: rawArea,
      state: r.state || defaults.state || "",
      district: rawArea
    });

    const dedupeKey = `${diseaseSpec.canonicalCode}|${geo.state}|${geo.district}|${rawDate}`.toLowerCase();
    if (seen.has(dedupeKey)) {
      duplicates += 1;
      warnings.push(`Record ${i + 1}: duplicate observation for ${diseaseSpec.displayName} in ${geo.district} on ${rawDate} ignored.`);
      continue;
    }
    seen.add(dedupeKey);

    const periodStart = new Date(`${rawDate}T00:00:00.000Z`);
    records.push({
      diseaseSpec,
      cityId: geo.cityId,
      state: geo.state,
      district: geo.district,
      periodStart,
      periodEnd: periodEndForCadence(periodStart, cadence),
      cadence,
      cases,
      deaths,
      incidencePer100k: Number.isFinite(inc) && inc >= 0 ? inc : null
    });
  }

  return {
    records,
    errors,
    warnings,
    rowCount: rows.length,
    missingValues,
    duplicates
  };
}

/**
 * Parses Karnataka verified multi-disease panel (`District,Year,Dengue_Cases,Dengue_Deaths,Chik_Cases,Chik_Deaths`).
 */
function parseKarnatakaVectorAnnualCsv(csvText) {
  const parsed = parseCsvObjects(csvText);
  const reqCols = ["district", "year", "dengue_cases", "dengue_deaths", "chik_cases", "chik_deaths"];
  const missing = reqCols.filter(c => !parsed.normalizedHeaders.includes(c));
  if (missing.length > 0) {
    throw new Error(`Missing required Karnataka panel columns: ${missing.join(", ")}`);
  }

  const records = [];
  const warnings = [];
  const seen = new Set();

  for (const row of parsed.rows) {
    const v = row.values;
    const yearNum = Number.parseInt(v.year, 10);
    if (!Number.isFinite(yearNum) || yearNum < 1990 || yearNum > 2100) {
      warnings.push(`Row ${row.line}: skipped invalid year '${v.year}'.`);
      continue;
    }
    const geo = normalizeGeography({ area: v.district, state: "Karnataka", district: v.district });
    const periodStart = new Date(`${yearNum}-01-01T00:00:00.000Z`);
    const periodEnd = new Date(`${yearNum}-12-31T00:00:00.000Z`);

    const entries = [
      { rawName: "Dengue", cases: Number(v.dengue_cases), deaths: Number(v.dengue_deaths) },
      { rawName: "Chikungunya", cases: Number(v.chik_cases), deaths: Number(v.chik_deaths) }
    ];

    for (const item of entries) {
      if (!Number.isFinite(item.cases) || item.cases < 0) continue;
      const spec = resolveDiseaseSpec(item.rawName);
      const dedupeKey = `${spec.canonicalCode}|${geo.district}|${yearNum}`.toLowerCase();
      if (seen.has(dedupeKey)) {
        warnings.push(`Row ${row.line}: duplicate normalized entry for ${spec.displayName} in ${geo.district} (${yearNum}) skipped.`);
        continue;
      }
      seen.add(dedupeKey);
      records.push({
        diseaseSpec: spec,
        cityId: geo.cityId,
        state: geo.state,
        district: geo.district,
        periodStart,
        periodEnd,
        cadence: "annual",
        cases: item.cases,
        deaths: Number.isFinite(item.deaths) && item.deaths >= 0 ? item.deaths : null
      });
    }
  }

  return { records, warnings, rowCount: parsed.rows.length };
}

/**
 * Parses resource demand CSVs (`date,area,item,daily_demand,usable_stock,lead_time_days[,capacity_units,module]`).
 */
function parseResourceDemandCsv(csvText, defaults = {}) {
  const parsed = parseCsvObjects(csvText);
  const req = ["date", "area", "item", "daily_demand"];
  const missing = req.filter(c => !parsed.normalizedHeaders.includes(c));
  if (missing.length > 0) {
    return {
      records: [],
      errors: [`Missing required resource columns: ${missing.join(", ")}.`],
      warnings: [],
      rowCount: parsed.rows.length,
      missingValues: 0,
      duplicates: 0
    };
  }

  const errors = [];
  const warnings = [];
  const records = [];
  const seen = new Set();
  let missingValues = 0;
  let duplicates = 0;
  const defaultModule = VALID_MODULES.has(String(defaults.module || "").toUpperCase())
    ? String(defaults.module).toUpperCase()
    : "BED";

  for (const row of parsed.rows) {
    const v = row.values;
    if (!v.date || !v.area || !v.item || v.daily_demand === "") {
      missingValues += 1;
      errors.push(`Row ${row.line}: missing date, area, item, or daily_demand.`);
      continue;
    }
    if (!isValidIsoDate(v.date)) {
      errors.push(`Row ${row.line}: invalid ISO date '${v.date}'.`);
      continue;
    }
    const demand = Number(v.daily_demand);
    const stock = v.usable_stock !== undefined && v.usable_stock !== "" ? Number(v.usable_stock) : null;
    const lead = v.lead_time_days !== undefined && v.lead_time_days !== "" ? Number(v.lead_time_days) : null;
    const cap = v.capacity_units !== undefined && v.capacity_units !== "" ? Number(v.capacity_units) : null;

    if (!Number.isFinite(demand) || demand < 0) {
      errors.push(`Row ${row.line}: daily_demand must be a non-negative number.`);
      continue;
    }

    const rowMod = VALID_MODULES.has(String(v.module || "").toUpperCase())
      ? String(v.module).toUpperCase()
      : defaultModule;
    const geo = normalizeGeography({ area: v.area, state: v.state || defaults.state || "" });
    const dedupeKey = `${rowMod}|${geo.district}|${v.item}|${v.date}`.toLowerCase();
    if (seen.has(dedupeKey)) {
      duplicates += 1;
      warnings.push(`Row ${row.line}: duplicate resource record skipped.`);
      continue;
    }
    seen.add(dedupeKey);

    records.push({
      module: rowMod,
      cityId: geo.cityId,
      hospitalId: v.hospital_id || null,
      state: geo.state,
      district: geo.district,
      itemKey: String(v.item).trim().slice(0, 120),
      periodStart: new Date(`${v.date}T00:00:00.000Z`),
      cadence: defaults.cadence || "daily",
      demandUnits: demand,
      usableStockUnits: Number.isFinite(stock) ? stock : null,
      capacityUnits: Number.isFinite(cap) ? cap : null,
      leadTimeDays: Number.isFinite(lead) ? lead : null
    });
  }

  return {
    records,
    errors,
    warnings,
    rowCount: parsed.rows.length,
    missingValues,
    duplicates
  };
}

/**
 * Parses JSON disease surveillance records (`[{ date, district|area, state?, disease?, category?, cases, deaths?, incidencePer100k? }]`).
 */
function parseDiseaseSurveillanceJson(jsonInput, defaults = {}) {
  let rows = jsonInput;
  if (typeof jsonInput === "string") {
    try {
      rows = JSON.parse(jsonInput);
    } catch (err) {
      return {
        records: [],
        errors: [`Invalid JSON dataset payload: ${err.message}`],
        warnings: [],
        rowCount: 0,
        missingValues: 0,
        duplicates: 0
      };
    }
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      records: [],
      errors: ["JSON dataset must be a non-empty array of observation objects."],
      warnings: [],
      rowCount: 0,
      missingValues: 0,
      duplicates: 0
    };
  }

  const errors = [];
  const warnings = [];
  const records = [];
  const seen = new Set();
  let missingValues = 0;
  let duplicates = 0;
  const cadence = defaults.cadence || "monthly";

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i] || {};
    const rawDate = String(r.date || r.periodStart || r.period_start || "").trim().slice(0, 10);
    const rawArea = String(r.district || r.area || "").trim();
    const rawCases = r.cases;

    if (!rawDate || !rawArea || rawCases === undefined || rawCases === null || rawCases === "") {
      missingValues += 1;
      errors.push(`Record ${i + 1}: missing date, district/area, or cases.`);
      continue;
    }
    if (!isValidIsoDate(rawDate)) {
      errors.push(`Record ${i + 1}: invalid ISO date '${rawDate}' (expected YYYY-MM-DD).`);
      continue;
    }
    const cases = Number(rawCases);
    if (!Number.isFinite(cases) || cases < 0) {
      errors.push(`Record ${i + 1}: cases must be a non-negative number.`);
      continue;
    }
    const deaths = r.deaths !== undefined && r.deaths !== null && r.deaths !== "" ? Number(r.deaths) : null;
    if (deaths !== null && (!Number.isFinite(deaths) || deaths < 0)) {
      errors.push(`Record ${i + 1}: deaths must be a non-negative number when provided.`);
      continue;
    }
    const inc = r.incidencePer100k !== undefined && r.incidencePer100k !== null && r.incidencePer100k !== ""
      ? Number(r.incidencePer100k)
      : null;

    const diseaseName = r.disease || r.condition || defaults.defaultDiseaseName || "Unspecified Infectious Surveillance";
    const diseaseSpec = resolveDiseaseSpec(diseaseName, { category: r.category || defaults.defaultCategory || "" });
    const geo = normalizeGeography({
      area: rawArea,
      state: r.state || defaults.state || "",
      district: rawArea
    });

    const dedupeKey = `${diseaseSpec.canonicalCode}|${geo.state}|${geo.district}|${rawDate}`.toLowerCase();
    if (seen.has(dedupeKey)) {
      duplicates += 1;
      warnings.push(`Record ${i + 1}: duplicate observation for ${diseaseSpec.displayName} in ${geo.district} on ${rawDate} ignored.`);
      continue;
    }
    seen.add(dedupeKey);

    const periodStart = new Date(`${rawDate}T00:00:00.000Z`);
    records.push({
      diseaseSpec,
      cityId: geo.cityId,
      state: geo.state,
      district: geo.district,
      periodStart,
      periodEnd: periodEndForCadence(periodStart, cadence),
      cadence,
      cases,
      deaths,
      incidencePer100k: Number.isFinite(inc) && inc >= 0 ? inc : null
    });
  }

  return {
    records,
    errors,
    warnings,
    rowCount: rows.length,
    missingValues,
    duplicates
  };
}

function isKarnatakaTemplateCsv(csvText) {
  try {
    const firstLine = String(csvText || "").replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0].toLowerCase();
    return firstLine.includes("observation_date") || firstLine.includes("source_reference") || firstLine.includes("reporting_frequency");
  } catch {
    return false;
  }
}

/**
 * Persists validated disease observations + dynamic DiseaseCatalog entries into PostgreSQL inside a safe transaction.
 */
async function ingestDiseaseCsvToDb({ csvText, provenance, uploadedByUserId = null, preParsed = null }) {
  const prisma = getPrisma();
  const provCheck = validateProvenanceMetadata(provenance);
  if (!provCheck.valid) {
    return { ok: false, errors: [provCheck.error], warnings: [], inserted: 0 };
  }

  const requestedTag = String(provenance.dataTag || "").trim().toUpperCase();
  const useStrictKarnatakaTemplate =
    provenance?.templateMode === "karnataka_surveillance" || (!preParsed && isKarnatakaTemplateCsv(csvText));

  // Passing CSV validation NEVER turns static/uploaded records into "LIVE_DATA" live telemetry
  let dataTag = VALID_DATA_TAGS.has(requestedTag) ? requestedTag : "PUBLIC_DATA";
  if (dataTag === "LIVE_DATA" && (useStrictKarnatakaTemplate || !preParsed)) {
    dataTag = "PUBLIC_DATA";
  }

  const parsed = preParsed || (useStrictKarnatakaTemplate
    ? validateAndParseKarnatakaDistrictCsv(csvText, provenance)
    : parseDiseaseSurveillanceCsv(csvText, {
        cadence: provenance.cadence || "monthly",
        state: provenance.state || "",
        defaultDiseaseName: provenance.defaultDiseaseName || "",
        defaultCategory: provenance.defaultCategory || ""
      }));

  if (parsed.strictMode && parsed.errors?.length > 0) {
    return {
      ok: false,
      errors: parsed.errors,
      warnings: parsed.warnings || [],
      duplicates: parsed.duplicates || 0,
      missingValues: parsed.missingValues || 0,
      inserted: 0
    };
  }

  if (parsed.records.length === 0) {
    return {
      ok: false,
      errors: parsed.errors.length ? parsed.errors : ["No valid disease surveillance rows to ingest."],
      warnings: parsed.warnings,
      inserted: 0
    };
  }

  const resolvedCadence = String(parsed.resolvedCadence || provenance.cadence || "monthly").trim().slice(0, 50);
  const sha256 = crypto.createHash("sha256").update(String(csvText || "")).digest("hex");
  const sortedDates = parsed.records.map(r => r.periodStart.getTime()).sort((a, b) => a - b);

  const txResult = await prisma.$transaction(async tx => {
    const existingSource = await tx.predictDatasetSource.findFirst({
      where: {
        module: "DISEASE",
        title: String(provenance.title).trim().slice(0, 200),
        sha256
      }
    });

    const diseaseIdMap = new Map();
    for (const row of parsed.records) {
      const spec = row.diseaseSpec;
      if (!diseaseIdMap.has(spec.canonicalCode)) {
        const catalog = await tx.diseaseCatalog.upsert({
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
        diseaseIdMap.set(spec.canonicalCode, catalog.id);
      }
    }

    if (existingSource) {
      return {
        idempotentSkipped: true,
        datasetSourceId: existingSource.id,
        discoveredDiseases: Array.from(diseaseIdMap.keys()),
        inserted: 0
      };
    }

    const sourceRecord = await tx.predictDatasetSource.create({
      data: {
        title: String(provenance.title).trim().slice(0, 200),
        module: "DISEASE",
        publisher: String(provenance.publisher).trim().slice(0, 180),
        sourceUrl: String(provenance.sourceUrl).trim().slice(0, 500),
        licenseName: String(provenance.licenseName).trim().slice(0, 150),
        geographicCoverage: String(provenance.geographicCoverage).trim().slice(0, 200),
        cadence: resolvedCadence,
        dataTag,
        startDate: new Date(sortedDates[0]),
        endDate: new Date(sortedDates[sortedDates.length - 1]),
        rowCount: parsed.records.length,
        sha256,
        qualityReportJson: JSON.stringify({
          totalRowsReceived: parsed.rowCount,
          validRows: parsed.records.length,
          missingValues: parsed.missingValues || 0,
          duplicates: parsed.duplicates || 0,
          errorCount: (parsed.errors || []).length,
          warnings: (parsed.warnings || []).slice(0, 15),
          strictKarnatakaTemplate: Boolean(useStrictKarnatakaTemplate),
          authorizedInstitution: parsed.authorizedInstitution || provenance.authorizedInstitution || null,
          sourceReferences: parsed.sourceReferences || []
        }),
        limitationsNote: provenance.limitationsNote ? String(provenance.limitationsNote).slice(0, 1000) : null,
        uploadedByUserId
      }
    });

    const dbRows = parsed.records.map(r => ({
      diseaseId: diseaseIdMap.get(r.diseaseSpec.canonicalCode),
      cityId: r.cityId,
      state: r.state,
      district: r.district,
      periodStart: r.periodStart,
      periodEnd: r.periodEnd,
      cadence: r.cadence,
      cases: r.cases,
      deaths: r.deaths,
      incidencePer100k: r.incidencePer100k ?? null,
      dataTag,
      datasetSourceId: sourceRecord.id
    }));

    const insertResult = await tx.diseaseSurveillanceSeries.createMany({
      data: dbRows,
      skipDuplicates: true
    });

    return {
      idempotentSkipped: false,
      datasetSourceId: sourceRecord.id,
      discoveredDiseases: Array.from(diseaseIdMap.keys()),
      inserted: insertResult.count
    };
  });

  return {
    ok: true,
    ...txResult,
    dataTag,
    validRows: parsed.records.length,
    errors: parsed.errors || [],
    warnings: parsed.warnings || []
  };
}

async function ingestResourceCsvToDb({ csvText, provenance, uploadedByUserId = null }) {
  const prisma = getPrisma();
  const provCheck = validateProvenanceMetadata(provenance);
  if (!provCheck.valid) {
    return { ok: false, errors: [provCheck.error], warnings: [], inserted: 0 };
  }

  const moduleType = VALID_MODULES.has(String(provenance.module || "").toUpperCase())
    ? String(provenance.module).toUpperCase()
    : "BED";
  const dataTag = VALID_DATA_TAGS.has(String(provenance.dataTag || "").toUpperCase())
    ? String(provenance.dataTag).toUpperCase()
    : "HISTORICAL_DATA";

  const parsed = parseResourceDemandCsv(csvText, {
    module: moduleType,
    cadence: provenance.cadence || "daily",
    state: provenance.state || ""
  });

  if (parsed.records.length === 0) {
    return {
      ok: false,
      errors: parsed.errors.length ? parsed.errors : ["No valid resource observations to ingest."],
      warnings: parsed.warnings,
      inserted: 0
    };
  }

  const sha256 = crypto.createHash("sha256").update(String(csvText || "")).digest("hex");
  const sortedDates = parsed.records.map(r => r.periodStart.getTime()).sort((a, b) => a - b);

  const txResult = await prisma.$transaction(async tx => {
    const existingSource = await tx.predictDatasetSource.findFirst({
      where: {
        module: moduleType,
        title: String(provenance.title).trim().slice(0, 200),
        sha256
      }
    });
    if (existingSource) {
      return {
        idempotentSkipped: true,
        datasetSourceId: existingSource.id,
        inserted: 0
      };
    }

    const sourceRecord = await tx.predictDatasetSource.create({
      data: {
        title: String(provenance.title).trim().slice(0, 200),
        module: moduleType,
        publisher: String(provenance.publisher).trim().slice(0, 180),
        sourceUrl: String(provenance.sourceUrl).trim().slice(0, 500),
        licenseName: String(provenance.licenseName).trim().slice(0, 150),
        geographicCoverage: String(provenance.geographicCoverage).trim().slice(0, 200),
        cadence: String(provenance.cadence || "daily").trim().slice(0, 50),
        dataTag,
        startDate: new Date(sortedDates[0]),
        endDate: new Date(sortedDates[sortedDates.length - 1]),
        rowCount: parsed.records.length,
        sha256,
        qualityReportJson: JSON.stringify({
          totalRowsReceived: parsed.rowCount,
          validRows: parsed.records.length,
          missingValues: parsed.missingValues,
          duplicates: parsed.duplicates
        }),
        limitationsNote: provenance.limitationsNote ? String(provenance.limitationsNote).slice(0, 1000) : null,
        uploadedByUserId
      }
    });

    const dbRows = parsed.records.map(r => ({
      ...r,
      dataTag,
      datasetSourceId: sourceRecord.id
    }));

    const insertResult = await tx.resourceDemandSeries.createMany({
      data: dbRows,
      skipDuplicates: true
    });

    return {
      idempotentSkipped: false,
      datasetSourceId: sourceRecord.id,
      inserted: insertResult.count
    };
  });

  return {
    ok: true,
    ...txResult,
    module: moduleType,
    dataTag,
    validRows: parsed.records.length,
    errors: parsed.errors,
    warnings: parsed.warnings
  };
}

/**
 * Ingests downloaded WHO GHO OData JSON (`WHS6_102` beds / `HWF_0001` physicians) into ResourceDemandSeries (`PUBLIC_DATA`).
 */
async function ingestWhoGhoResourceJson({ filePath, moduleType, itemKey, title, sourceUrl }) {
  const prisma = getPrisma();
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw);
  const values = (Array.isArray(parsed.value) ? parsed.value : [])
    .filter(row => row && row.TimeDim && Number.isFinite(Number(row.NumericValue)))
    .sort((a, b) => Number(a.TimeDim) - Number(b.TimeDim));

  if (values.length === 0) return { ok: false, inserted: 0 };

  const sha256 = crypto.createHash("sha256").update(raw).digest("hex");
  const sourceRecord = await prisma.predictDatasetSource.create({
    data: {
      title,
      module: moduleType,
      publisher: "World Health Organization (WHO GHO)",
      sourceUrl,
      licenseName: "CC BY 4.0",
      geographicCoverage: "India (National IND)",
      cadence: "annual",
      dataTag: "PUBLIC_DATA",
      startDate: new Date(`${values[0].TimeDim}-01-01T00:00:00.000Z`),
      endDate: new Date(`${values[values.length - 1].TimeDim}-01-01T00:00:00.000Z`),
      rowCount: values.length,
      sha256,
      limitationsNote: "National annual WHO GHO benchmark per 10,000 population; insufficient for sub-annual district surge forecasting alone."
    }
  });

  const rows = values.map(v => ({
    module: moduleType,
    cityId: null,
    hospitalId: null,
    state: "India",
    district: "National (IND)",
    itemKey,
    periodStart: new Date(`${v.TimeDim}-01-01T00:00:00.000Z`),
    cadence: "annual",
    demandUnits: Number(v.NumericValue),
    usableStockUnits: Number(v.NumericValue),
    capacityUnits: null,
    leadTimeDays: null,
    dataTag: "PUBLIC_DATA",
    datasetSourceId: sourceRecord.id
  }));

  const insertResult = await prisma.resourceDemandSeries.createMany({
    data: rows,
    skipDuplicates: true
  });

  return { ok: true, datasetSourceId: sourceRecord.id, inserted: insertResult.count };
}

/**
 * Retrains/re-evaluates disease models after a verified dataset update and persists
 * validated ForecastModelRun + ForecastOutput version history records.
 * Strictly separates India national series from district series & weather features.
 */
async function evaluateAndPersistDiseaseModels({ datasetSourceId = null, diseaseCodes = [] } = {}) {
  const prisma = getPrisma();
  const { runChronologicalForecast } = require("../forecasting/timeSeriesEngine");
  const { loadVerifiedDistrictCovariates, normalizeDistrictKey } = require("../forecasting/featureEngineering");
  const { buildObservedWeatherBuckets, resolvePeriodWeather } = require("../modules/diseasePredictor");

  const where = Array.isArray(diseaseCodes) && diseaseCodes.length > 0
    ? { disease: { canonicalCode: { in: diseaseCodes } } }
    : {};

  const [rows, allObsWeather] = await Promise.all([
    prisma.diseaseSurveillanceSeries.findMany({
      where,
      include: { disease: true },
      orderBy: { periodStart: "asc" }
    }),
    prisma.weatherObservation.findMany({
      where: { dataTag: { not: "FORECAST" } },
      orderBy: { observedDate: "asc" }
    })
  ]);

  // Index observed historical weather per cityId cleanly (never mix forecast or national series)
  const weatherByCity = new Map();
  for (const w of allObsWeather) {
    if (!weatherByCity.has(w.cityId)) weatherByCity.set(w.cityId, []);
    weatherByCity.get(w.cityId).push(w);
  }
  const weatherBucketsByCity = new Map();
  for (const [cid, list] of weatherByCity.entries()) {
    weatherBucketsByCity.set(cid, buildObservedWeatherBuckets(list).buckets);
  }

  const covariates = loadVerifiedDistrictCovariates();
  const groups = new Map();
  for (const r of rows) {
    const key = `${r.disease.canonicalCode}|${r.state}|${r.district}|${r.cadence}`;
    if (!groups.has(key)) {
      groups.set(key, {
        diseaseCode: r.disease.canonicalCode,
        category: r.disease.category,
        cityId: r.cityId,
        state: r.state,
        district: r.district,
        cadence: r.cadence,
        isNational: !r.cityId && isNationalIndiaScope({ state: r.state, district: r.district }),
        pts: []
      });
    }
    const g = groups.get(key);
    const yr = String(r.periodStart.getUTCFullYear());
    const cov = !g.isNational ? (covariates.get(`${normalizeDistrictKey(r.district)}|${yr}`) || null) : null;
    const cityBuckets = !g.isNational && r.cityId ? weatherBucketsByCity.get(r.cityId) : null;
    const wx = cityBuckets
      ? resolvePeriodWeather(cityBuckets, r.cadence, r.periodStart, cov)
      : { precipMm: cov?.rainMm ?? undefined, tempMeanC: undefined, rhMeanPct: undefined };

    g.pts.push({
      date: r.periodStart.toISOString(),
      periodEnd: r.periodEnd.toISOString().slice(0, 10),
      value: r.cases,
      precipMm: wx.precipMm,
      tempMeanC: wx.tempMeanC,
      rhMeanPct: wx.rhMeanPct
    });
  }

  const runs = [];
  for (const g of groups.values()) {
    const fc = runChronologicalForecast(g.pts, { cadence: g.cadence, diseaseCategory: g.category });
    const published = fc.status !== "INSUFFICIENT_HISTORY";
    const runRec = await prisma.$transaction(async tx => {
      const created = await tx.forecastModelRun.create({
        data: {
          module: "DISEASE",
          regionKey: `${g.state}|${g.district}`,
          targetKey: g.diseaseCode,
          modelName: String(fc.modelName || "None").slice(0, 100),
          baselineModel: String(fc.baselineModel || "Seasonal-Naive").slice(0, 100),
          cadence: g.cadence,
          status: fc.status,
          trainPoints: fc.evaluation?.trainPoints ?? g.pts.length,
          holdoutPoints: fc.evaluation?.holdoutPoints ?? 0,
          trainStart: fc.evaluation?.trainStart ?? null,
          trainEnd: fc.evaluation?.trainEnd ?? null,
          testStart: fc.evaluation?.testStart ?? null,
          testEnd: fc.evaluation?.testEnd ?? null,
          mae: fc.evaluation?.mae ?? null,
          rmse: fc.evaluation?.rmse ?? null,
          mape: fc.evaluation?.mape ?? null,
          mapeNote: fc.evaluation?.mapeNote ? String(fc.evaluation.mapeNote).slice(0, 180) : null,
          baselineMae: fc.evaluation?.baselineMae ?? null,
          baselineRmse: fc.evaluation?.baselineRmse ?? null,
          calibrationCoverage: fc.evaluation?.calibrationCoverage ?? null,
          limitationsJson: JSON.stringify(fc.limitations || []),
          datasetSourceId
        }
      });

      if (published && Array.isArray(fc.forecasts) && fc.forecasts.length > 0) {
        await tx.forecastOutput.createMany({
          data: fc.forecasts.map(f => ({
            modelRunId: created.id,
            targetDate: f.targetDate,
            horizonStep: f.horizonStep,
            predictedValue: f.predictedValue,
            lower80: f.lower80,
            upper80: f.upper80,
            baselineValue: f.baselineValue ?? null
          })),
          skipDuplicates: true
        });
      }
      return created;
    });

    runs.push({
      id: runRec.id,
      targetKey: g.diseaseCode,
      regionKey: `${g.state}|${g.district}`,
      cadence: g.cadence,
      modelName: fc.modelName,
      status: fc.status,
      mae: fc.evaluation?.mae ?? null,
      baselineMae: fc.evaluation?.baselineMae ?? null,
      wape: fc.evaluation?.wape ?? null,
      mase: fc.evaluation?.mase ?? null,
      published
    });
  }
  return { evaluatedSeriesCount: runs.length, runs };
}

module.exports = {
  KARNATAKA_OFFICIAL_DISTRICTS,
  KARNATAKA_SURVEILLANCE_TEMPLATE_HEADERS,
  KARNATAKA_SURVEILLANCE_CSV_TEMPLATE,
  parseDiseaseSurveillanceCsv,
  parseDiseaseSurveillanceJson,
  parseKarnatakaVectorAnnualCsv,
  validateAndParseKarnatakaDistrictCsv,
  parseResourceDemandCsv,
  ingestDiseaseCsvToDb,
  ingestResourceCsvToDb,
  ingestWhoGhoResourceJson,
  evaluateAndPersistDiseaseModels
};
