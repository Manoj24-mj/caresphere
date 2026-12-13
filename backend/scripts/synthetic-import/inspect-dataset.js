"use strict";

const path = require("node:path");
const {
  DEFAULT_ZIP_PATH,
  UNSUPPORTED_PATIENT_MEDICAL_PROFILE_COLUMNS,
  SYNTHETIC_USER_ID_REGEX,
  SYNTHETIC_EMAIL_REGEX,
  WORKBOOK_TO_PRISMA_MAP,
  parseCliArgs
} = require("./lib/config");
const { loadDatasetFromZip } = require("./lib/zipXlsxReader");

/**
 * Computes a safe, read-only, non-PII structural & risk summary of excel.zip.
 */
function inspectDataset(dataset) {
  const workbooksSummary = [];
  const mappedWorkbookNames = new Set(WORKBOOK_TO_PRISMA_MAP.map((m) => m.workbook));

  for (const wbName of dataset.workbookFiles) {
    const wb = dataset.workbooks[wbName];
    const mapping = WORKBOOK_TO_PRISMA_MAP.find((m) => m.workbook === wbName) || null;
    const missingCounts = {};
    for (const h of wb.headers) {
      let emptyCount = 0;
      for (const row of wb.rows) {
        if (row[h] === undefined || row[h] === null || String(row[h]).trim() === "") {
          emptyCount++;
        }
      }
      if (emptyCount > 0) missingCounts[h] = emptyCount;
    }

    workbooksSummary.push({
      workbook: wbName,
      sheetName: wb.sheetName,
      prismaModel: mapping ? mapping.model : "UNMAPPED",
      tier: mapping ? mapping.tier : null,
      targetAction: mapping ? mapping.targetAction : "UNMAPPED",
      rowCount: wb.rows.length,
      columnCount: wb.headers.length,
      headers: wb.headers,
      missingCounts
    });
  }

  const usersRows = dataset.workbooks["users.xlsx"]?.rows || [];
  let syntheticUsers = 0;
  let baselineUsers = 0;
  let bcryptHashes = 0;
  let nonBcryptHashes = 0;
  const emailDomains = {};
  const syntheticIds = new Set();

  for (const u of usersRows) {
    const id = String(u.id || "").trim();
    const em = String(u.email || "").trim().toLowerCase();
    const role = String(u.role || "").trim();
    const pw = String(u.passwordHash || "");
    const domain = em.includes("@") ? em.split("@")[1] : "(none)";
    emailDomains[domain] = (emailDomains[domain] || 0) + 1;

    if (/^\$2[aby]\$\d{2}\$/.test(pw)) bcryptHashes++;
    else nonBcryptHashes++;

    if (SYNTHETIC_USER_ID_REGEX.test(id) && SYNTHETIC_EMAIL_REGEX.test(em) && role === "PATIENT") {
      syntheticUsers++;
      syntheticIds.add(id);
    } else {
      baselineUsers++;
    }
  }

  const pmpRows = dataset.workbooks["patient_medical_profiles.xlsx"]?.rows || [];
  const unsupportedColumnsNonEmpty = {};
  for (const col of UNSUPPORTED_PATIENT_MEDICAL_PROFILE_COLUMNS) {
    unsupportedColumnsNonEmpty[col] = { total: 0, synthetic: 0, baseline: 0 };
  }
  let unicodeMinusBloodGroups = 0;

  for (const r of pmpRows) {
    const isSyn = syntheticIds.has(String(r.userId || "").trim());
    for (const col of UNSUPPORTED_PATIENT_MEDICAL_PROFILE_COLUMNS) {
      if (r[col] && String(r[col]).trim() !== "") {
        unsupportedColumnsNonEmpty[col].total++;
        if (isSyn) unsupportedColumnsNonEmpty[col].synthetic++;
        else unsupportedColumnsNonEmpty[col].baseline++;
      }
    }
    if (String(r.bloodGroup || "") === "O\u2212") {
      unicodeMinusBloodGroups++;
    }
  }

  const mdRows = dataset.workbooks["medical_documents.xlsx"]?.rows || [];
  const docHeaders = new Set(dataset.workbooks["medical_documents.xlsx"]?.headers || []);
  const hasEncryptionCols = docHeaders.has("encryptionAlgorithm") && docHeaders.has("wrappedDek");

  const splitByUserRef = (wbName, col) => {
    const rows = dataset.workbooks[wbName]?.rows || [];
    let synthetic = 0;
    let baseline = 0;
    let nullable = 0;
    let orphan = 0;
    for (const r of rows) {
      const ref = String(r[col] || "").trim();
      if (!ref) nullable++;
      else if (syntheticIds.has(ref)) synthetic++;
      else if (usersRows.some((u) => String(u.id || "").trim() === ref)) baseline++;
      else orphan++;
    }
    return { total: rows.length, synthetic, baseline, nullCount: nullable, orphan };
  };

  return {
    zipPath: dataset.zipPath,
    archiveSizeBytes: dataset.archiveSizeBytes,
    workbookCount: dataset.workbookFiles.length,
    unmappedWorkbooks: dataset.workbookFiles.filter((w) => !mappedWorkbookNames.has(w)),
    missingPrismaModelsInArchive: ["EmergencyAccessGrant"],
    workbooks: workbooksSummary,
    userBreakdown: {
      total: usersRows.length,
      syntheticIncluded: syntheticUsers,
      baselineExcluded: baselineUsers,
      bcryptHashes,
      nonBcryptHashes,
      emailDomains
    },
    dependentSplits: {
      UserProfile: splitByUserRef("user_profiles.xlsx", "userId"),
      PatientMedicalProfile: splitByUserRef("patient_medical_profiles.xlsx", "userId"),
      MedicalRecord: splitByUserRef("medical_records.xlsx", "patientId"),
      Prescription: splitByUserRef("prescriptions.xlsx", "patientId"),
      MedicalDocument: splitByUserRef("medical_documents.xlsx", "patientId"),
      AppointmentRequest: splitByUserRef("appointment_requests.xlsx", "patientId"),
      MedicalRecordAccess: splitByUserRef("medical_record_accesses.xlsx", "patientId"),
      AuditLog: splitByUserRef("audit_logs.xlsx", "userId")
    },
    sanitizationFindings: {
      patientMedicalProfileUnsupportedColumns: unsupportedColumnsNonEmpty,
      unicodeMinusBloodGroups,
      medicalDocumentsMissingEncryptionColumns: !hasEncryptionCols,
      medicalDocumentsSyntheticCount: mdRows.filter((r) => syntheticIds.has(String(r.patientId || "").trim())).length,
      medicalRecordAccessesPresentInZip: (dataset.workbooks["medical_record_accesses.xlsx"]?.rows || []).length,
      auditLogsPresentInZip: (dataset.workbooks["audit_logs.xlsx"]?.rows || []).length
    }
  };
}

if (require.main === module) {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    const dataset = loadDatasetFromZip(args.zipPath || DEFAULT_ZIP_PATH);
    const report = inspectDataset(dataset);
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`=== CareSphere Dataset Inspection (${path.basename(report.zipPath)}) ===`);
      console.log(`Workbooks: ${report.workbookCount} | Archive Size: ${report.archiveSizeBytes} bytes`);
      console.log(`Users -> Total: ${report.userBreakdown.total}, Synthetic Eligible: ${report.userBreakdown.syntheticIncluded}, Baseline Excluded: ${report.userBreakdown.baselineExcluded}`);
      console.log(`Email Domains: ${JSON.stringify(report.userBreakdown.emailDomains)}`);
      console.log(`Password Hashes: bcrypt=${report.userBreakdown.bcryptHashes}, nonBcrypt=${report.userBreakdown.nonBcryptHashes}`);
      console.log(`Dependent Splits (Synthetic vs Baseline): ${JSON.stringify(report.dependentSplits)}`);
      console.log(`Sanitization Findings: ${JSON.stringify(report.sanitizationFindings)}`);
    }
  } catch (err) {
    console.error("[inspect-dataset] Error:", err.message);
    process.exit(1);
  }
}

module.exports = {
  inspectDataset
};
