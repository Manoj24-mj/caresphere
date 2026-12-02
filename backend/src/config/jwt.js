const MIN_JWT_SECRET_LENGTH = 32;

const DISALLOWED_DEV_FALLBACKS = new Set([
  "caresphere-dev-secret-key-32chars-min-security-test"
]);

const DISALLOWED_PRODUCTION_PLACEHOLDERS = new Set([
  "caresphere-dev-secret-key-32chars-min-security-test",
  "caresphere-super-secure-jwt-secret-replace-in-production-2026",
  "changeme",
  "secret",
  "default-secret",
  "your-secret-key",
  "jwt-secret",
  "replace-in-production"
]);

/**
 * Validates JWT configuration for the current runtime environment.
 * Fails safely if JWT_SECRET is missing, too short, or uses an insecure placeholder.
 * Never logs or exposes the secret value in error messages.
 */
function validateJwtConfig(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || "development").toLowerCase();
  const rawSecret = env.JWT_SECRET;

  if (typeof rawSecret !== "string" || rawSecret.trim().length === 0) {
    throw new Error(
      `JWT_SECRET environment variable is required (${nodeEnv} mode) and must be configured explicitly.`
    );
  }

  const trimmed = rawSecret.trim();
  const normalized = trimmed.toLowerCase();

  if (DISALLOWED_DEV_FALLBACKS.has(normalized)) {
    throw new Error(
      "JWT_SECRET must not use the removed hardcoded fallback secret."
    );
  }

  if (trimmed.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters long.`
    );
  }

  if (nodeEnv === "production") {
    if (DISALLOWED_PRODUCTION_PLACEHOLDERS.has(normalized)) {
      throw new Error(
        "JWT_SECRET uses an insecure example or placeholder value, which is forbidden in production."
      );
    }

    const uniqueChars = new Set(trimmed).size;
    if (uniqueChars < 8) {
      throw new Error(
        "JWT_SECRET has insufficient character diversity for production use."
      );
    }
  }

  return {
    secret: rawSecret,
    expiresIn: env.JWT_EXPIRES_IN || "7d",
    nodeEnv
  };
}

function getJwtSecret(env = process.env) {
  return validateJwtConfig(env).secret;
}

function getJwtExpiresIn(env = process.env) {
  return env.JWT_EXPIRES_IN || "7d";
}

module.exports = {
  MIN_JWT_SECRET_LENGTH,
  validateJwtConfig,
  getJwtSecret,
  getJwtExpiresIn
};
