"use strict";

const bcrypt = require("bcryptjs");

const DEFAULT_BCRYPT_ROUNDS = 10;
const MIN_PASSWORD_LENGTH = 8;

class SyntheticPasswordError extends Error {
  constructor(message, code = "SYNTHETIC_PASSWORD_ERROR") {
    super(message);
    this.name = "SyntheticPasswordError";
    this.code = code;
  }
}

/**
 * Reads and validates SYNTHETIC_TEST_PASSWORD from environment variables.
 * Never defaults to a hardcoded string and never exposes secret or exact length.
 */
function getSyntheticPasswordConfig(env = process.env) {
  const raw = env && typeof env.SYNTHETIC_TEST_PASSWORD === "string" ? env.SYNTHETIC_TEST_PASSWORD : "";
  if (!raw || raw.length < MIN_PASSWORD_LENGTH) {
    throw new SyntheticPasswordError(
      `SYNTHETIC_TEST_PASSWORD environment variable is required and must meet minimum length requirements.`
    );
  }

  let rounds = DEFAULT_BCRYPT_ROUNDS;
  if (env.SYNTHETIC_BCRYPT_ROUNDS !== undefined && String(env.SYNTHETIC_BCRYPT_ROUNDS).trim() !== "") {
    const parsed = Number.parseInt(String(env.SYNTHETIC_BCRYPT_ROUNDS), 10);
    if (!Number.isFinite(parsed) || parsed < 10 || parsed > 12) {
      throw new SyntheticPasswordError("SYNTHETIC_BCRYPT_ROUNDS must be an integer between 10 and 12.");
    }
    rounds = parsed;
  }

  const cfg = {
    configured: true,
    meetsMinLength: true,
    rounds
  };
  Object.defineProperty(cfg, "_secret", {
    value: raw,
    enumerable: false,
    writable: false,
    configurable: false
  });
  return cfg;
}

/**
 * Generates a bcryptjs password hash compatible with authController login verification.
 * Uses CareSphere's established bcryptjs library and work factor >= 10.
 */
async function generateSyntheticPasswordHash(env = process.env) {
  const cfg = getSyntheticPasswordConfig(env);
  const hash = await bcrypt.hash(cfg._secret, cfg.rounds);
  if (typeof hash !== "string" || !/^\$2[aby]\$\d{2}\$/.test(hash)) {
    throw new SyntheticPasswordError("Generated bcrypt hash did not match expected format.");
  }
  return hash;
}

async function verifySyntheticPasswordHash(candidatePassword, passwordHash) {
  return bcrypt.compare(String(candidatePassword || ""), String(passwordHash || ""));
}

module.exports = {
  DEFAULT_BCRYPT_ROUNDS,
  MIN_PASSWORD_LENGTH,
  SyntheticPasswordError,
  getSyntheticPasswordConfig,
  generateSyntheticPasswordHash,
  verifySyntheticPasswordHash
};
