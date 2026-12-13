"use strict";

const path = require("node:path");
const fs = require("node:fs");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const { getPrisma, disconnectDatabase } = require("../../src/config/database");
const {
  PREPARATION_PHASE_LOCK,
  DEFAULT_ZIP_PATH,
  REQUIRED_TARGET_DB,
  SYNTHETIC_INSERT_ORDER,
  ExecutionBlockedError,
  parseCliArgs,
  parseDatabaseTarget,
  validateExecutionGuards
} = require("./lib/config");
const { loadDatasetFromZip } = require("./lib/zipXlsxReader");
const { createEmptySnapshot, loadDatabaseSnapshot } = require("./lib/dbSnapshot");
const { getSyntheticPasswordConfig, generateSyntheticPasswordHash } = require("./lib/passwordHelper");
const { inspectDataset } = require("./inspect-dataset");
const { validateDataset } = require("./validate-dataset");
const { transformDataset } = require("./transform-dataset");

const PRISMA_DELEGATE_BY_MODEL = Object.freeze({
  User: "user",
  UserProfile: "userProfile",
  PatientMedicalProfile: "patientMedicalProfile",
  MedicalRecord: "medicalRecord",
  MedicalDocument: "medicalDocument",
  Prescription: "prescription",
  AppointmentRequest: "appointmentRequest"
});

class BatchInsertMismatchError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "BatchInsertMismatchError";
    this.code = "BATCH_INSERT_COUNT_MISMATCH";
    this.details = details;
  }
}

function chunkArray(items, chunkSize) {
  const chunks = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Main entrypoint supporting --dry-run (default) and strictly gated --execute.
 * During Phase 2, EXECUTION IS HARD-BLOCKED even if --execute is supplied.
 * Note: Batched execution uses per-batch transactions (PER_BATCH_ATOMIC_NOT_GLOBALLY_ATOMIC).
 */
async function runSyntheticImport(argv = [], deps = {}) {
  const env = deps.env || process.env;
  const fsModule = deps.fsModule || fs;
  const opts = typeof argv === "object" && !Array.isArray(argv) ? { ...argv } : parseCliArgs(argv);

  // Enforce execution guards BEFORE loading or touching database writes
  if (opts.mode === "execute") {
    validateExecutionGuards(opts, env, {
      fsModule,
      preparationPhaseLock:
        deps.preparationPhaseLock !== undefined ? deps.preparationPhaseLock : PREPARATION_PHASE_LOCK
    });
  }

  const effectiveTargetDb = opts.targetDb || REQUIRED_TARGET_DB;
  const dataset = deps.dataset || loadDatasetFromZip(opts.zipPath || DEFAULT_ZIP_PATH);

  let prisma = deps.prisma || null;
  let shouldDisconnect = false;
  let snapshot;

  if (opts.noDb) {
    snapshot = deps.dbSnapshot || createEmptySnapshot(effectiveTargetDb);
  } else {
    if (!prisma) {
      prisma = getPrisma();
      shouldDisconnect = true;
    }
    snapshot =
      deps.dbSnapshot ||
      (await loadDatabaseSnapshot({ prisma, targetDb: effectiveTargetDb, env }));
  }

  try {
    const inspection = inspectDataset(dataset);
    const validation = validateDataset(dataset, snapshot);
    const transformed = transformDataset(dataset, snapshot);

    let passwordStatus = {
      configured: false,
      reason: "SYNTHETIC_TEST_PASSWORD is missing or does not meet minimum requirements."
    };
    try {
      const pwCfg = getSyntheticPasswordConfig(env);
      passwordStatus = {
        configured: true,
        meetsMinLength: pwCfg.meetsMinLength,
        bcryptRounds: pwCfg.rounds
      };
    } catch {
      passwordStatus = {
        configured: false,
        reason: "SYNTHETIC_TEST_PASSWORD is missing or does not meet minimum requirements."
      };
    }

    const dbTarget = opts.noDb
      ? { valid: true, database: effectiveTargetDb, host: "offline", port: "-", schema: "public" }
      : parseDatabaseTarget(env.DATABASE_URL);

    // Dry-run stops here with ZERO writes
    if (opts.mode !== "execute") {
      return {
        status: "DRY_RUN_COMPLETE",
        mode: "dry-run",
        preparationPhaseLock: PREPARATION_PHASE_LOCK,
        transactionSemantics: "DRY_RUN_NO_DATABASE_WRITES",
        databaseTarget: dbTarget,
        dbSnapshotSource: snapshot.source,
        existingDbCounts: snapshot.tableCounts,
        validation: {
          valid: validation.valid,
          validationMode: validation.validationMode,
          errors: validation.errors,
          warnings: validation.warnings,
          summary: validation.summary
        },
        passwordReadiness: passwordStatus,
        sanitization: transformed.sanitization,
        plannedInserts: transformed.counts.toInsert,
        skipReasons: transformed.skipReasons,
        skipSamples: transformed.skipSamples,
        baselineLookupRemaps: validation.conflicts.baselineLookupRemaps,
        dependencyOrder: SYNTHETIC_INSERT_ORDER,
        rollbackScopePreview: {
          targetUserIdPattern: "synthetic-patient-%",
          targetDocumentAccessLevel: "METADATA_ONLY",
          targetDocumentStoragePrefix: "metadata-only/synthetic/",
          protectedTablesUntouched: [
            "City",
            "Hospital",
            "HospitalFacility",
            "BedCategory",
            "BedAvailability",
            "Specialization",
            "Doctor",
            "BloodBank",
            "BloodInventory",
            "Medicine",
            "MedicineInventory",
            "AmbulanceProvider",
            "Ambulance",
            "MedicalRecordAccess",
            "EmergencyAccessGrant",
            "AuditLog"
          ]
        },
        inspectionSummary: {
          workbookCount: inspection.workbookCount,
          missingPrismaModelsInArchive: inspection.missingPrismaModelsInArchive
        }
      };
    }

    // Defense-in-depth second phase-lock check before any write path
    if (
      (deps.preparationPhaseLock !== undefined ? deps.preparationPhaseLock : PREPARATION_PHASE_LOCK) === true
    ) {
      throw new ExecutionBlockedError(
        "Refusing database write: PREPARATION_PHASE_LOCK is enabled."
      );
    }

    if (!validation.valid) {
      throw new ExecutionBlockedError(
        `Refusing execution because dataset validation failed (${validation.errors.length} error(s)).`
      );
    }

    const runtimePasswordHash = await generateSyntheticPasswordHash(env);
    const insertedCounts = {};
    const manifestIds = {};
    const completedBatches = [];
    const batchSize = opts.batchSize || 500;
    let failedBatch = null;

    const persistManifest = (status) => {
      if (!opts.manifestOut) return;
      const manifestPayload = {
        status,
        mode: "execute",
        transactionSemantics: "PER_BATCH_ATOMIC_NOT_GLOBALLY_ATOMIC",
        runId: opts.runId,
        targetDb: dbTarget.database,
        batchSize,
        insertedCounts,
        completedBatchesCount: completedBatches.length,
        completedBatches,
        failedBatch,
        manifestRecordCounts: Object.fromEntries(
          Object.entries(manifestIds).map(([k, v]) => [k, v.length])
        ),
        manifestIds
      };
      fsModule.writeFileSync(opts.manifestOut, JSON.stringify(manifestPayload, null, 2), { mode: 0o600 });
    };

    try {
      for (const modelName of SYNTHETIC_INSERT_ORDER) {
        const delegateName = PRISMA_DELEGATE_BY_MODEL[modelName];
        const rows = transformed.records[modelName].map((row) =>
          modelName === "User" ? { ...row, passwordHash: runtimePasswordHash } : { ...row }
        );
        insertedCounts[modelName] = 0;
        manifestIds[modelName] = [];

        const batches = chunkArray(rows, batchSize);
        for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
          const batch = batches[batchIndex];
          if (batch.length === 0) continue;

          try {
            const result = await prisma.$transaction(
              async (tx) => tx[delegateName].createMany({ data: batch }),
              { timeout: 60000 }
            );
            const actualCount = Number(result?.count ?? -1);
            if (actualCount !== batch.length) {
              throw new BatchInsertMismatchError(
                `Batch insert count mismatch for ${modelName} batch ${batchIndex + 1}/${batches.length}: expected ${batch.length}, got ${actualCount}.`,
                {
                  model: modelName,
                  batchIndex: batchIndex + 1,
                  totalBatches: batches.length,
                  expected: batch.length,
                  actual: actualCount
                }
              );
            }

            // Record IDs and checkpoint ONLY AFTER transaction commit and strict count match
            insertedCounts[modelName] += actualCount;
            for (const r of batch) {
              if (r.id) manifestIds[modelName].push(r.id);
            }
            completedBatches.push({
              model: modelName,
              batchIndex: batchIndex + 1,
              totalBatches: batches.length,
              insertedCount: actualCount,
              committed: true
            });
          } catch (batchErr) {
            failedBatch = {
              model: modelName,
              batchIndex: batchIndex + 1,
              totalBatches: batches.length,
              attemptedCount: batch.length,
              errorMessage: batchErr.message
            };
            persistManifest("FAILED_MID_RUN");
            throw batchErr;
          }
        }
      }
    } catch (execErr) {
      execErr.recoveryState = {
        transactionSemantics: "PER_BATCH_ATOMIC_NOT_GLOBALLY_ATOMIC",
        completedBatches,
        failedBatch,
        insertedCounts,
        manifestIds
      };
      throw execErr;
    }

    const runSummary = {
      status: "EXECUTE_COMPLETE",
      mode: "execute",
      transactionSemantics: "PER_BATCH_ATOMIC_NOT_GLOBALLY_ATOMIC",
      runId: opts.runId,
      targetDb: dbTarget.database,
      batchSize,
      insertedCounts,
      completedBatchesCount: completedBatches.length,
      completedBatches,
      passwordHashApplied: "bcryptjs (runtime-only, not logged)",
      manifestRecordCounts: Object.fromEntries(
        Object.entries(manifestIds).map(([k, v]) => [k, v.length])
      ),
      manifestIds
    };

    persistManifest("EXECUTE_COMPLETE");
    return runSummary;
  } finally {
    if (shouldDisconnect) {
      await disconnectDatabase().catch(() => {});
    }
  }
}

if (require.main === module) {
  (async () => {
    try {
      const opts = parseCliArgs(process.argv.slice(2));
      const report = await runSyntheticImport(opts);
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.validation?.valid === false ? 1 : 0;
    } catch (err) {
      if (err instanceof ExecutionBlockedError) {
        console.error(`[import-synthetic-data] BLOCKED (${err.code}): ${err.message}`);
        process.exitCode = 2;
      } else {
        console.error(`[import-synthetic-data] Error: ${err.message}`);
        process.exitCode = 1;
      }
    }
  })();
}

module.exports = {
  runSyntheticImport,
  chunkArray,
  BatchInsertMismatchError,
  PRISMA_DELEGATE_BY_MODEL
};
