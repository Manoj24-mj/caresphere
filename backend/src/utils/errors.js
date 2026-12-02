class AppError extends Error {
  constructor(message, statusCode = 500) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
  }
}

class DatabaseUnavailableError extends AppError {
  constructor(message = "Database service is temporarily unavailable. Please try again later.") {
    super(message, 503);
  }
}

/**
 * Inspects an error thrown during Prisma execution.
 * Converts database connectivity/initialization failures into a safe 503 error
 * without leaking credentials, hostnames, or raw SQL strings.
 */
function rethrowDatabaseError(err) {
  if (!err) {
    throw new DatabaseUnavailableError();
  }
  if (err instanceof AppError) {
    throw err;
  }

  const code = typeof err.code === "string" ? err.code : "";
  const msg = typeof err.message === "string" ? err.message : "";
  const isConnError =
    err.name === "PrismaClientInitializationError" ||
    err.name === "PrismaClientRustPanicError" ||
    /^P1\d{3}$/.test(code) ||
    /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|Can't reach database server/i.test(msg);

  if (isConnError) {
    throw new DatabaseUnavailableError();
  }

  throw err;
}

/**
 * Wraps an async repository operation with safe database error normalization.
 */
async function withDb(operation) {
  try {
    return await operation();
  } catch (err) {
    rethrowDatabaseError(err);
  }
}

module.exports = {
  AppError,
  DatabaseUnavailableError,
  rethrowDatabaseError,
  withDb
};
