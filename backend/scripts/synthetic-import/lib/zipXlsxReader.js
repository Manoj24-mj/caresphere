"use strict";

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

/**
 * Pure-Node read-only PKZIP parser (Store & Deflate methods) using built-in node:zlib.
 * Avoids external spreadsheet/zip dependencies and never modifies the source archive.
 */
function readZipArchive(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error("Invalid ZIP buffer.");
  }

  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("ZIP End of Central Directory signature not found.");
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let ptr = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map();

  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error("Invalid ZIP Central Directory header.");
    }
    const method = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const uncompressedSize = buf.readUInt32LE(ptr + 24);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);
    const fileName = buf.toString("utf8", ptr + 46, ptr + 46 + nameLen);

    ptr += 46 + nameLen + extraLen + commentLen;
    entries.set(fileName, {
      fileName,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset
    });
  }

  return {
    listEntries() {
      return Array.from(entries.keys());
    },
    hasEntry(fileName) {
      return entries.has(fileName);
    },
    getBuffer(fileName) {
      const entry = entries.get(fileName);
      if (!entry) return null;
      if (buf.readUInt32LE(entry.localHeaderOffset) !== 0x04034b50) {
        throw new Error(`Invalid local ZIP header for entry: ${fileName}`);
      }
      const fnLen = buf.readUInt16LE(entry.localHeaderOffset + 26);
      const exLen = buf.readUInt16LE(entry.localHeaderOffset + 28);
      const dataStart = entry.localHeaderOffset + 30 + fnLen + exLen;
      const slice = buf.subarray(dataStart, dataStart + entry.compressedSize);
      if (entry.method === 0) return Buffer.from(slice);
      if (entry.method === 8) return zlib.inflateRawSync(slice);
      throw new Error(`Unsupported ZIP compression method (${entry.method}) for ${fileName}`);
    }
  };
}

function decodeXmlEntities(str) {
  if (!str || str.indexOf("&") === -1) return str;
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (full, ent) => {
    if (ent === "amp") return "&";
    if (ent === "lt") return "<";
    if (ent === "gt") return ">";
    if (ent === "quot") return "\"";
    if (ent === "apos") return "'";
    if (ent.startsWith("#x")) return String.fromCodePoint(Number.parseInt(ent.slice(2), 16));
    if (ent.startsWith("#")) return String.fromCodePoint(Number.parseInt(ent.slice(1), 10));
    return full;
  });
}

function parseSharedStrings(xml) {
  const strings = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let siMatch;
  while ((siMatch = siRe.exec(xml)) !== null) {
    let value = "";
    tRe.lastIndex = 0;
    let tMatch;
    while ((tMatch = tRe.exec(siMatch[1])) !== null) {
      value += decodeXmlEntities(tMatch[1]);
    }
    strings.push(value);
  }
  return strings;
}

function parseSheetNames(workbookXml) {
  if (!workbookXml) return [];
  const names = [];
  const sheetRe = /<sheet\b([^>]*?)\/?>/g;
  let match;
  while ((match = sheetRe.exec(workbookXml)) !== null) {
    const nameMatch = /\bname="([^"]+)"/.exec(match[1]);
    if (nameMatch) names.push(decodeXmlEntities(nameMatch[1]));
  }
  return names;
}

function colRefToIndex(cellRef) {
  let idx = 0;
  for (let i = 0; i < cellRef.length; i++) {
    const code = cellRef.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      idx = idx * 26 + (code - 64);
    } else {
      break;
    }
  }
  return Math.max(0, idx - 1);
}

function parseWorksheetXml(sheetXml, sharedStrings) {
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  const cellRe = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let headers = null;
  const rows = [];
  let rm;

  while ((rm = rowRe.exec(sheetXml)) !== null) {
    const cells = [];
    cellRe.lastIndex = 0;
    let cm;
    while ((cm = cellRe.exec(rm[1])) !== null) {
      const attrs = cm[1];
      const body = cm[2] || "";
      const rMatch = /\br="([^"]+)"/.exec(attrs);
      const tMatch = /\bt="([^"]+)"/.exec(attrs);
      const colIdx = rMatch ? colRefToIndex(rMatch[1]) : cells.length;
      const cellType = tMatch ? tMatch[1] : "";

      let val = "";
      if (cellType === "inlineStr") {
        const tm = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/.exec(body);
        val = tm ? decodeXmlEntities(tm[1]) : "";
      } else {
        const vm = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
        if (vm) {
          val = cellType === "s" ? (sharedStrings[Number.parseInt(vm[1], 10)] ?? "") : decodeXmlEntities(vm[1]);
        }
      }
      cells[colIdx] = val;
    }

    if (headers === null) {
      headers = cells.map((h) => String(h || "").trim());
    } else {
      const record = {};
      for (let i = 0; i < headers.length; i++) {
        const key = headers[i] || `COL_${i}`;
        record[key] = cells[i] !== undefined ? cells[i] : "";
      }
      rows.push(record);
    }
  }

  return { headers: headers || [], rows };
}

function readXlsxBuffer(xlsxBuf) {
  const zip = readZipArchive(xlsxBuf);
  const workbookBuf = zip.getBuffer("xl/workbook.xml");
  const sheetNames = workbookBuf ? parseSheetNames(workbookBuf.toString("utf8")) : ["Sheet1"];
  const ssBuf = zip.getBuffer("xl/sharedStrings.xml");
  const sharedStrings = ssBuf ? parseSharedStrings(ssBuf.toString("utf8")) : [];
  const sheetBuf = zip.getBuffer("xl/worksheets/sheet1.xml");
  if (!sheetBuf) {
    throw new Error("Worksheet xl/worksheets/sheet1.xml not found inside workbook.");
  }
  const { headers, rows } = parseWorksheetXml(sheetBuf.toString("utf8"), sharedStrings);
  return {
    sheetName: sheetNames[0] || "Sheet1",
    sheetNames,
    headers,
    rows
  };
}

/**
 * Loads all .xlsx workbooks from excel.zip strictly read-only into memory.
 */
function loadDatasetFromZip(zipPath) {
  const resolved = path.resolve(zipPath);
  const archiveBuf = fs.readFileSync(resolved);
  const outer = readZipArchive(archiveBuf);
  const workbooks = {};
  const workbookFiles = [];

  for (const entryName of outer.listEntries()) {
    if (entryName.toLowerCase().endsWith(".xlsx")) {
      const baseName = path.posix.basename(entryName);
      const wbBuf = outer.getBuffer(entryName);
      const parsed = readXlsxBuffer(wbBuf);
      workbooks[baseName] = {
        fileName: baseName,
        entryPath: entryName,
        sheetName: parsed.sheetName,
        sheetCount: parsed.sheetNames.length,
        headers: parsed.headers,
        rows: parsed.rows
      };
      workbookFiles.push(baseName);
    }
  }

  return {
    zipPath: resolved,
    archiveSizeBytes: archiveBuf.length,
    workbookFiles: workbookFiles.sort(),
    workbooks
  };
}

module.exports = {
  readZipArchive,
  readXlsxBuffer,
  loadDatasetFromZip,
  decodeXmlEntities,
  parseSharedStrings,
  colRefToIndex
};
