"use strict";

const { AppError } = require("./errors");

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_PAGE = 100000;

/**
 * Validates positive integer query/pagination parameters strictly.
 * Rejects empty strings, floats, non-numeric values, <= 0, and values exceeding maxVal with 400.
 */
function parsePositiveIntParam(raw, name, defaultVal, maxVal = Infinity) {
  if (raw === undefined || raw === null) {
    return defaultVal;
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw new AppError(`${name} must be a positive integer.`, 400);
  }
  const parsed = Number(str);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new AppError(`${name} must be a positive integer.`, 400);
  }
  if (parsed > maxVal) {
    throw new AppError(`${name} must not exceed ${maxVal}.`, 400);
  }
  return parsed;
}

/**
 * Parses bounded pagination options (`page`, `limit`, `skip`) with deterministic limits.
 */
function parsePaginationOptions(options = {}, { defaultLimit = DEFAULT_LIMIT, maxLimit = MAX_LIMIT } = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const page = parsePositiveIntParam(opts.page, "page", DEFAULT_PAGE, MAX_PAGE);
  const limit = parsePositiveIntParam(opts.limit, "limit", defaultLimit, maxLimit);
  return {
    page,
    limit,
    skip: (page - 1) * limit
  };
}

/**
 * Builds standard list pagination headers without breaking array-shaped API responses.
 */
function setPaginationHeaders(res, pagination) {
  if (!res || !pagination || typeof res.setHeader !== "function") return;
  res.setHeader("X-Page", String(pagination.page));
  res.setHeader("X-Limit", String(pagination.limit));
  res.setHeader("X-Total-Count", String(pagination.total));
  res.setHeader("X-Has-More", String(Boolean(pagination.hasMore)));
}

module.exports = {
  DEFAULT_PAGE,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  parsePaginationOptions,
  setPaginationHeaders
};
