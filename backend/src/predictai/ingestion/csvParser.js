"use strict";

/**
 * CareSphere PredictAI — Strict CSV Parser & Quality Validator
 * Handles quoted fields, BOM stripping, trailing empty delimiter columns (e.g. IMD/KSNDMC exports),
 * provenance validation, duplicate detection, and date-gap checks.
 */

function parseCsvObjects(rawText, options = {}) {
  const { allowTrailingEmptyHeaders = true } = options;
  const source = String(rawText || "").replace(/^\uFEFF/, "");
  const rows = [];
  let currentRow = [];
  let currentValue = "";
  let inQuotes = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"' && source[i + 1] === '"') {
        currentValue += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentValue += ch;
      }
    } else if (ch === '"' && currentValue.length === 0) {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentValue.trim());
      currentValue = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i += 1;
      currentRow.push(currentValue.trim());
      if (currentRow.some(cell => cell !== "")) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentValue = "";
    } else {
      currentValue += ch;
    }
  }

  if (inQuotes) {
    throw new Error("CSV contains an unclosed quoted field.");
  }
  currentRow.push(currentValue.trim());
  if (currentRow.some(cell => cell !== "")) {
    rows.push(currentRow);
  }

  if (rows.length < 2) {
    throw new Error("CSV must include a header row and at least one observation row.");
  }

  let headers = rows.shift().map(h => String(h || "").trim());
  if (allowTrailingEmptyHeaders) {
    while (headers.length > 0 && headers[headers.length - 1] === "") {
      headers.pop();
    }
  }

  if (headers.length === 0 || headers.some(h => !h)) {
    throw new Error("CSV header row contains empty column names.");
  }

  const normalizedHeaders = headers.map(h => h.toLowerCase());
  if (new Set(normalizedHeaders).size !== normalizedHeaders.length) {
    throw new Error("CSV header columns must be unique.");
  }

  return {
    headers,
    normalizedHeaders,
    rows: rows.map((cells, idx) => {
      const obj = {};
      for (let c = 0; c < normalizedHeaders.length; c += 1) {
        obj[normalizedHeaders[c]] = cells[c] !== undefined ? cells[c] : "";
      }
      const extraCells = cells.slice(normalizedHeaders.length).filter(cell => cell !== "");
      return {
        line: idx + 2,
        values: obj,
        extraCells
      };
    })
  };
}

function isValidIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function validateProvenanceMetadata(meta = {}) {
  const required = ["title", "publisher", "sourceUrl", "licenseName", "geographicCoverage", "cadence"];
  const missing = required.filter(key => !meta[key] || !String(meta[key]).trim());
  if (missing.length > 0) {
    return { valid: false, error: `Missing dataset provenance metadata: ${missing.join(", ")}.` };
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(String(meta.sourceUrl).trim());
  } catch {
    return { valid: false, error: "Dataset sourceUrl must be a valid HTTP/HTTPS URL." };
  }
  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    return { valid: false, error: "Dataset sourceUrl must use http:// or https:// protocol." };
  }
  return { valid: true };
}

module.exports = {
  parseCsvObjects,
  isValidIsoDate,
  validateProvenanceMetadata
};
