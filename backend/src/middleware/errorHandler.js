const { error } = require("../utils/response");
const { DatabaseUnavailableError } = require("../utils/errors");

/**
 * 404 Not Found Route Handler
 */
function notFoundHandler(req, res) {
  return error(res, `API route not found: ${req.method} ${req.originalUrl}`, 404);
}

/**
 * Global Error Handling Middleware
 */
function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  if (process.env.NODE_ENV !== "production") {
    console.error("💥 [CareSphere Error]:", err.message);
  }

  if (err instanceof DatabaseUnavailableError || err?.name === "PrismaClientInitializationError") {
    return error(res, "Database service is temporarily unavailable. Please try again later.", 503);
  }

  // Prisma Known Request Error handling
  if (err.code && err.code.startsWith("P")) {
    if (/^P1\d{3}$/.test(err.code)) {
      return error(res, "Database service is temporarily unavailable. Please try again later.", 503);
    }
    if (err.code === "P2002") {
      const target = err.meta?.target || "Field";
      return error(res, `Unique constraint violation on: ${target}`, 409);
    }
    if (err.code === "P2025") {
      return error(res, "Requested record was not found.", 404);
    }
  }

  // Joi / express-validator schema errors
  if (err.name === "ValidationError") {
    return error(res, "Validation failed for request parameters.", 400, err.errors || err.message);
  }

  const statusCode = err.statusCode || 500;
  const message = process.env.NODE_ENV === "production" && statusCode === 500
    ? "Internal server error. Please try again later."
    : err.message || "An unexpected error occurred.";

  return error(res, message, statusCode);
}

module.exports = {
  notFoundHandler,
  errorHandler
};
