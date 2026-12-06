const crypto = require("node:crypto");
const { AppError } = require("../utils/errors");

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const KEY_LENGTH = 32;
const DEFAULT_KEY_ID = "env-kek-v1";
const FILE_AAD = Buffer.from("CareSphere-MedicalDocument-v1", "utf8");

const DISALLOWED_PRODUCTION_KEYS = new Set([
  "0000000000000000000000000000000000000000000000000000000000000000",
  "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
]);

function parseMasterKey(rawKey) {
  if (typeof rawKey !== "string" || rawKey.trim().length === 0) {
    return null;
  }
  const trimmed = rawKey.trim();

  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }

  // Fallback to base64 if decoded byte length equals 32
  const b64 = Buffer.from(trimmed, "base64");
  if (b64.length === KEY_LENGTH && b64.toString("base64").replace(/=+$/, "") === trimmed.replace(/=+$/, "")) {
    return b64;
  }

  return null;
}

/**
 * Validates encryption key configuration.
 * Fails fast in production when DOCUMENT_ENCRYPTION_KEY is missing, invalid, or weak.
 * Never logs or includes raw key material in error messages.
 */
function validateEncryptionConfig(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || "development").toLowerCase();
  const rawKey = env.DOCUMENT_ENCRYPTION_KEY;
  const keyId = String(env.DOCUMENT_ENCRYPTION_KEY_ID || DEFAULT_KEY_ID).trim() || DEFAULT_KEY_ID;

  if (typeof rawKey !== "string" || rawKey.trim().length === 0) {
    if (nodeEnv === "production") {
      throw new Error(
        "DOCUMENT_ENCRYPTION_KEY environment variable is required in production (32-byte hex or base64 key)."
      );
    }
    return { configured: false, keyId, nodeEnv };
  }

  const parsed = parseMasterKey(rawKey);
  if (!parsed || parsed.length !== KEY_LENGTH) {
    throw new Error(
      "DOCUMENT_ENCRYPTION_KEY must decode to exactly 32 bytes (64 hex characters or 44-character base64)."
    );
  }

  if (nodeEnv === "production") {
    const normalizedHex = parsed.toString("hex").toLowerCase();
    if (DISALLOWED_PRODUCTION_KEYS.has(normalizedHex)) {
      throw new Error(
        "DOCUMENT_ENCRYPTION_KEY uses an insecure example/repeating pattern, which is forbidden in production."
      );
    }
    if (new Set(parsed).size < 12) {
      throw new Error(
        "DOCUMENT_ENCRYPTION_KEY has insufficient byte entropy for production use."
      );
    }
  }

  return {
    configured: true,
    key: parsed,
    keyId,
    nodeEnv
  };
}

function getRequiredMasterKey(env = process.env) {
  const cfg = validateEncryptionConfig(env);
  if (!cfg.configured || !cfg.key) {
    throw new AppError(
      "Medical document encryption key is not configured on the server.",
      503
    );
  }
  return cfg;
}

/**
 * Envelope encrypts a binary document buffer using a fresh per-file 256-bit DEK
 * and wraps the DEK with the external KEK via AES-256-GCM.
 */
function encryptBuffer(plaintextBuffer, env = process.env) {
  if (!Buffer.isBuffer(plaintextBuffer)) {
    throw new AppError("Invalid buffer for encryption.", 400);
  }
  const { key: kek, keyId } = getRequiredMasterKey(env);
  const dek = crypto.randomBytes(KEY_LENGTH);

  try {
    const dataIv = crypto.randomBytes(IV_LENGTH);
    const dataCipher = crypto.createCipheriv(ALGORITHM, dek, dataIv);
    dataCipher.setAAD(FILE_AAD);
    const ciphertext = Buffer.concat([dataCipher.update(plaintextBuffer), dataCipher.final()]);
    const dataTag = dataCipher.getAuthTag();

    const wrapIv = crypto.randomBytes(IV_LENGTH);
    const wrapCipher = crypto.createCipheriv(ALGORITHM, kek, wrapIv);
    wrapCipher.setAAD(Buffer.from(keyId, "utf8"));
    const wrappedDekBytes = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()]);
    const wrapTag = wrapCipher.getAuthTag();

    const wrappedDek = `v1:${wrapIv.toString("base64")}:${wrapTag.toString("base64")}:${wrappedDekBytes.toString("base64")}`;

    return {
      ciphertext,
      encryptionAlgorithm: ALGORITHM,
      encryptionKeyId: keyId,
      encryptionIv: dataIv.toString("base64"),
      encryptionAuthTag: dataTag.toString("base64"),
      wrappedDek
    };
  } finally {
    dek.fill(0);
    kek.fill(0);
  }
}

/**
 * Envelope decrypts a document buffer after verifying authentication tags.
 */
function decryptBuffer(
  { ciphertext, encryptionAlgorithm, encryptionKeyId, encryptionIv, encryptionAuthTag, wrappedDek },
  env = process.env
) {
  if (encryptionAlgorithm !== ALGORITHM) {
    throw new AppError("Unsupported document encryption algorithm.", 500);
  }

  const { key: kek, keyId: configuredKeyId } = getRequiredMasterKey(env);
  const parts = String(wrappedDek || "").split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    kek.fill(0);
    throw new AppError("Malformed wrapped document encryption key.", 500);
  }

  let dek = null;
  try {
    const [, wrapIvB64, wrapTagB64, encDekB64] = parts;
    const effectiveKeyId = encryptionKeyId || configuredKeyId;
    const wrapDecipher = crypto.createDecipheriv(
      ALGORITHM,
      kek,
      Buffer.from(wrapIvB64, "base64")
    );
    wrapDecipher.setAAD(Buffer.from(effectiveKeyId, "utf8"));
    wrapDecipher.setAuthTag(Buffer.from(wrapTagB64, "base64"));
    dek = Buffer.concat([
      wrapDecipher.update(Buffer.from(encDekB64, "base64")),
      wrapDecipher.final()
    ]);

    const dataDecipher = crypto.createDecipheriv(
      ALGORITHM,
      dek,
      Buffer.from(String(encryptionIv || ""), "base64")
    );
    dataDecipher.setAAD(FILE_AAD);
    dataDecipher.setAuthTag(Buffer.from(String(encryptionAuthTag || ""), "base64"));

    return Buffer.concat([dataDecipher.update(ciphertext), dataDecipher.final()]);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("Unable to decrypt protected medical document.", 500);
  } finally {
    if (dek) dek.fill(0);
    kek.fill(0);
  }
}

module.exports = {
  ALGORITHM,
  KEY_LENGTH,
  validateEncryptionConfig,
  encryptBuffer,
  decryptBuffer
};
