const { AppError } = require("../utils/errors");
const { MAX_DOCUMENT_BYTES } = require("../services/documentStorage");

const MAX_MULTIPART_OVERHEAD_BYTES = 128 * 1024; // Form fields + boundaries

function extractBoundary(contentType) {
  const match = String(contentType || "").match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  return match ? (match[1] || match[2]) : null;
}

function parseMultipartBody(rawBuffer, boundary) {
  const boundaryBuf = Buffer.from(`--${boundary}`, "utf8");
  const headerSep = Buffer.from("\r\n\r\n", "utf8");
  const fields = {};
  let file = null;

  let pos = rawBuffer.indexOf(boundaryBuf);
  while (pos !== -1) {
    const partStart = pos + boundaryBuf.length;
    // Check closing boundary "--"
    if (rawBuffer[partStart] === 0x2d && rawBuffer[partStart + 1] === 0x2d) {
      break;
    }
    // Skip CRLF after boundary
    const contentStart = rawBuffer[partStart] === 0x0d && rawBuffer[partStart + 1] === 0x0a
      ? partStart + 2
      : partStart;

    const nextBoundary = rawBuffer.indexOf(boundaryBuf, contentStart);
    if (nextBoundary === -1) break;

    // Strip trailing CRLF before next boundary
    let partEnd = nextBoundary;
    if (partEnd >= 2 && rawBuffer[partEnd - 2] === 0x0d && rawBuffer[partEnd - 1] === 0x0a) {
      partEnd -= 2;
    }

    const partBuf = rawBuffer.subarray(contentStart, partEnd);
    const sepIdx = partBuf.indexOf(headerSep);
    if (sepIdx !== -1) {
      const headerText = partBuf.subarray(0, sepIdx).toString("utf8");
      const bodyBuf = partBuf.subarray(sepIdx + 4);

      const dispMatch = headerText.match(/content-disposition:\s*form-data;[^\r\n]*/i);
      if (dispMatch) {
        const nameMatch = dispMatch[0].match(/name="([^"]+)"/i);
        const fileMatch = dispMatch[0].match(/filename="([^"]*)"/i);
        const typeMatch = headerText.match(/content-type:\s*([^\r\n]+)/i);

        const fieldName = nameMatch ? nameMatch[1] : null;
        if (fieldName && fileMatch) {
          file = {
            fieldName,
            originalName: fileMatch[1] || "",
            mimeType: typeMatch ? typeMatch[1].trim() : "application/octet-stream",
            buffer: Buffer.from(bodyBuf)
          };
        } else if (fieldName) {
          fields[fieldName] = bodyBuf.toString("utf8");
        }
      }
    }

    pos = nextBoundary;
  }

  return { fields, file };
}

/**
 * Bounded RFC 7578 multipart/form-data ingestion middleware for single medical document upload.
 */
function ingestSingleDocument(req, res, next) {
  const contentType = req.headers["content-type"] || "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    return next(new AppError("Multipart file upload (multipart/form-data) is required.", 400));
  }

  const boundary = extractBoundary(contentType);
  if (!boundary) {
    return next(new AppError("Invalid multipart/form-data request: missing boundary.", 400));
  }

  const maxAllowedPayload = MAX_DOCUMENT_BYTES + MAX_MULTIPART_OVERHEAD_BYTES;
  const declaredLen = Number(req.headers["content-length"] || 0);
  if (declaredLen > maxAllowedPayload) {
    return next(new AppError(`File exceeds maximum allowed size of ${Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024))} MB.`, 413));
  }

  const chunks = [];
  let totalBytes = 0;
  let aborted = false;

  req.on("data", chunk => {
    if (aborted) return;
    totalBytes += chunk.length;
    if (totalBytes > maxAllowedPayload) {
      aborted = true;
      req.pause();
      return next(new AppError(`File exceeds maximum allowed size of ${Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024))} MB.`, 413));
    }
    chunks.push(chunk);
  });

  req.on("error", err => {
    if (!aborted) {
      aborted = true;
      next(err);
    }
  });

  req.on("end", () => {
    if (aborted) return;
    try {
      const rawBuffer = Buffer.concat(chunks, totalBytes);
      const { fields, file } = parseMultipartBody(rawBuffer, boundary);
      req.uploadFields = fields;
      req.uploadedFile = file;
      next();
    } catch {
      next(new AppError("Malformed multipart upload payload.", 400));
    }
  });
}

module.exports = {
  ingestSingleDocument
};
