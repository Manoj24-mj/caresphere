const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { AppError } = require("../utils/errors");
const encryption = require("../config/encryption");

const MAX_DOCUMENT_BYTES = Number(process.env.MAX_DOCUMENT_BYTES || 5 * 1024 * 1024); // 5 MB default

const ALLOWED_FILE_SPECS = {
  "application/pdf": {
    ext: "pdf",
    extensions: new Set([".pdf"]),
    matchSignature: (buf) => buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-"
  },
  "image/png": {
    ext: "png",
    extensions: new Set([".png"]),
    matchSignature: (buf) =>
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
  },
  "image/jpeg": {
    ext: "jpg",
    extensions: new Set([".jpg", ".jpeg"]),
    matchSignature: (buf) =>
      buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
  }
};

const SAFE_STORAGE_KEY_REGEX = /^[a-f0-9-]{36}\.(pdf|png|jpg)$/;

/**
 * Private local development storage directory, strictly outside public web roots.
 * Production deployments should configure an external object store (e.g. encrypted S3/MinIO
 * via STORAGE_BUCKET_NAME & STORAGE_REGION) with KMS/SSE-KMS encryption at rest.
 */
function getStorageRoot() {
  const configured = process.env.DOCUMENT_STORAGE_DIR;
  return path.resolve(
    configured || path.join(__dirname, "..", "..", "storage", "private-documents")
  );
}

function resolveSafePath(storageKey) {
  if (typeof storageKey !== "string" || !SAFE_STORAGE_KEY_REGEX.test(storageKey)) {
    throw new AppError("Invalid document storage reference.", 400);
  }
  const root = getStorageRoot();
  const resolved = path.resolve(root, storageKey);
  if (!resolved.startsWith(root + path.sep)) {
    throw new AppError("Invalid document storage path.", 400);
  }
  return resolved;
}

/**
 * Validates uploaded file bytes against allowed types, extensions, MIME type, size, and magic-byte signature.
 */
function validateDocumentFile({ buffer, mimeType, originalName }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new AppError("Uploaded file is empty.", 400);
  }

  if (buffer.length > MAX_DOCUMENT_BYTES) {
    throw new AppError(`File exceeds maximum allowed size of ${Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024))} MB.`, 413);
  }

  const normalizedMime = String(mimeType || "").split(";")[0].trim().toLowerCase();
  const spec = ALLOWED_FILE_SPECS[normalizedMime];
  if (!spec) {
    throw new AppError("Unsupported file type. Allowed formats: PDF, PNG, JPEG.", 415);
  }

  if (originalName) {
    const ext = path.extname(String(originalName)).toLowerCase();
    if (ext && !spec.extensions.has(ext)) {
      throw new AppError("File extension does not match declared file MIME type.", 400);
    }
  }

  if (!spec.matchSignature(buffer)) {
    throw new AppError("File signature validation failed. Content does not match declared file format.", 400);
  }

  return {
    mimeType: normalizedMime,
    ext: spec.ext,
    byteLength: buffer.length
  };
}

function formatByteSize(bytes) {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function savePrivateDocument({ buffer, mimeType, originalName }) {
  const validated = validateDocumentFile({ buffer, mimeType, originalName });
  const encrypted = encryption.encryptBuffer(buffer);
  const root = getStorageRoot();
  await fs.promises.mkdir(root, { recursive: true, mode: 0o700 });

  const storageKey = `${crypto.randomUUID()}.${validated.ext}`;
  const targetPath = resolveSafePath(storageKey);

  await fs.promises.writeFile(targetPath, encrypted.ciphertext, { flag: "wx", mode: 0o600 });

  return {
    storageKey,
    mimeType: validated.mimeType,
    fileSize: formatByteSize(validated.byteLength),
    byteLength: validated.byteLength,
    encryptionAlgorithm: encrypted.encryptionAlgorithm,
    encryptionKeyId: encrypted.encryptionKeyId,
    encryptionIv: encrypted.encryptionIv,
    encryptionAuthTag: encrypted.encryptionAuthTag,
    wrappedDek: encrypted.wrappedDek
  };
}

async function readPrivateDocument(storageKey, encryptionMeta = null) {
  const targetPath = resolveSafePath(storageKey);
  let diskBytes;
  try {
    diskBytes = await fs.promises.readFile(targetPath);
  } catch (err) {
    if (err.code === "ENOENT") {
      throw new AppError("Requested document file could not be found in private storage.", 404);
    }
    throw new AppError("Unable to retrieve document from private storage.", 500);
  }

  if (encryptionMeta?.encryptionAlgorithm) {
    return encryption.decryptBuffer({
      ciphertext: diskBytes,
      encryptionAlgorithm: encryptionMeta.encryptionAlgorithm,
      encryptionKeyId: encryptionMeta.encryptionKeyId,
      encryptionIv: encryptionMeta.encryptionIv,
      encryptionAuthTag: encryptionMeta.encryptionAuthTag,
      wrappedDek: encryptionMeta.wrappedDek
    });
  }

  // Legacy pre-Phase-15 unencrypted file fallback so existing records remain readable
  return diskBytes;
}

async function deletePrivateDocument(storageKey) {
  if (typeof storageKey !== "string" || !SAFE_STORAGE_KEY_REGEX.test(storageKey)) {
    return false;
  }
  const targetPath = resolveSafePath(storageKey);
  try {
    await fs.promises.unlink(targetPath);
    return true;
  } catch (err) {
    if (err.code === "ENOENT") {
      return false;
    }
    throw err;
  }
}

module.exports = {
  MAX_DOCUMENT_BYTES,
  ALLOWED_FILE_SPECS,
  getStorageRoot,
  resolveSafePath,
  validateDocumentFile,
  savePrivateDocument,
  readPrivateDocument,
  deletePrivateDocument
};
