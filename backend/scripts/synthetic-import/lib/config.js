"use strict";

const path = require("node:path");
const fs = require("node:fs");

/**
 * Safety Lock for Phase 2 (Preparation & Hardening).
 * Even if `--execute` is supplied on the CLI, all database writes remain refused
 * until human review & explicit authorization unlocks this phase.
 */
const PREPARATION_PHASE_LOCK = true;

const REQUIRED_TARGET_DB = "caresphere_dev_db";
const REQUIRED_CONFIRM_TOKEN = "IMPORT_CARESPHERE_SYNTHETIC_DEV";
const DEFAULT_ZIP_PATH = process.env.SYNTHETIC_EXCEL_ZIP || "C:\\Users\\lenovo\\Downloads\\excel.zip";
const DEFAULT_BATCH_SIZE = 500;
const MAX_BATCH_SIZE = 1000;

const SYNTHETIC_USER_ID_REGEX = /^synthetic-patient-\d+$/;
const SYNTHETIC_EMAIL_REGEX = /^[^@\s]+@example\.test$/i;

const METADATA_ONLY_ACCESS_LEVEL = "METADATA_ONLY";
const METADATA_ONLY_STORAGE_PREFIX = "metadata-only/synthetic/";

const UNSUPPORTED_PATIENT_MEDICAL_PROFILE_COLUMNS = Object.freeze([
  "currentMedications",
  "previousSurgeries",
  "assistanceRequirements",
  "medicalNotes"
]);

const ALLOWED_PRISMA_ENUMS = Object.freeze({
  UserRole: new Set([
    "PATIENT",
    "DOCTOR",
    "NURSE",
    "HOSPITAL_STAFF",
    "BLOOD_BANK_STAFF",
    "AMBULANCE_STAFF",
    "SUPPLIER",
    "GOVERNMENT",
    "ADMINISTRATOR"
  ]),
  BedCategoryCode: new Set(["GENERAL", "ICU", "EMERGENCY", "PEDIATRIC", "MATERNITY", "ISOLATION"]),
  BloodGroup: new Set([
    "A_POSITIVE",
    "A_NEGATIVE",
    "B_POSITIVE",
    "B_NEGATIVE",
    "AB_POSITIVE",
    "AB_NEGATIVE",
    "O_POSITIVE",
    "O_NEGATIVE"
  ]),
  StockStatus: new Set(["AVAILABLE", "LIMITED", "UNAVAILABLE"]),
  AmbulanceType: new Set(["ADVANCED_LIFE_SUPPORT", "BASIC_LIFE_SUPPORT", "PATIENT_TRANSPORT"]),
  AmbulanceStatus: new Set(["AVAILABLE", "ON_TRIP", "MAINTENANCE", "OFFLINE"]),
  AppointmentStatus: new Set(["PENDING", "CONFIRMED", "CANCELLED", "COMPLETED"]),
  EmergencyRequestStatus: new Set([
    "REQUESTED",
    "DISPATCHED",
    "EN_ROUTE",
    "ARRIVED",
    "COMPLETED",
    "CANCELLED"
  ]),
  RecordType: new Set([
    "DIAGNOSIS",
    "PRESCRIPTION",
    "LAB_REPORT",
    "CONSULTATION",
    "DISCHARGE_SUMMARY",
    "IMMUNIZATION"
  ])
});

const MODEL_VARCHAR_LIMITS = Object.freeze({
  User: { email: 150, mobile: 20, passwordHash: 255, privacyPolicyVersion: 40 },
  UserProfile: { fullName: 150, gender: 30, pinCode: 10, profilePhotoUrl: 500, preferredLanguage: 20 },
  PatientMedicalProfile: {
    bloodGroup: 10,
    emergencyContactName: 150,
    emergencyContactPhone: 30,
    emergencyContactRelation: 50
  },
  MedicalRecord: { title: 200, facilityName: 200, doctorName: 150 },
  Prescription: { medicationName: 150, strength: 50, form: 50, dosage: 100, status: 30 },
  MedicalDocument: {
    title: 255,
    category: 100,
    storagePath: 500,
    fileSize: 50,
    mimeType: 100,
    accessLevel: 50
  },
  AppointmentRequest: { timeSlot: 50 }
});

/**
 * Dependency-ordered mapping between excel.zip workbooks and Prisma models.
 */
const WORKBOOK_TO_PRISMA_MAP = Object.freeze([
  { workbook: "cities.xlsx", model: "City", tier: 0, targetAction: "BASELINE_MAP_AND_SKIP" },
  { workbook: "bed_categories.xlsx", model: "BedCategory", tier: 0, targetAction: "BASELINE_REMAP_BY_CODE_AND_SKIP" },
  { workbook: "specializations.xlsx", model: "Specialization", tier: 0, targetAction: "BASELINE_REMAP_BY_NAME_AND_SKIP" },
  { workbook: "medicines.xlsx", model: "Medicine", tier: 0, targetAction: "BASELINE_MAP_AND_SKIP" },

  { workbook: "users.xlsx", model: "User", tier: 1, targetAction: "FILTER_SYNTHETIC_AND_INSERT_NEW" },
  { workbook: "hospitals.xlsx", model: "Hospital", tier: 1, targetAction: "BASELINE_MAP_AND_SKIP" },
  { workbook: "ambulance_providers.xlsx", model: "AmbulanceProvider", tier: 1, targetAction: "BASELINE_MAP_AND_SKIP" },
  { workbook: "medicine_inventories.xlsx", model: "MedicineInventory", tier: 1, targetAction: "BASELINE_SKIP" },

  { workbook: "user_profiles.xlsx", model: "UserProfile", tier: 2, targetAction: "FILTER_SYNTHETIC_AND_INSERT_NEW" },
  { workbook: "patient_medical_profiles.xlsx", model: "PatientMedicalProfile", tier: 2, targetAction: "FILTER_SYNTHETIC_AND_INSERT_NEW" },
  { workbook: "hospital_facilities.xlsx", model: "HospitalFacility", tier: 2, targetAction: "BASELINE_SKIP" },
  { workbook: "hospital_staff.xlsx", model: "HospitalStaff", tier: 2, targetAction: "EMPTY_SKIP" },
  { workbook: "bed_availabilities.xlsx", model: "BedAvailability", tier: 2, targetAction: "BASELINE_SKIP" },
  { workbook: "bed_availability_histories.xlsx", model: "BedAvailabilityHistory", tier: 2, targetAction: "BASELINE_SKIP" },
  { workbook: "blood_banks.xlsx", model: "BloodBank", tier: 2, targetAction: "BASELINE_MAP_AND_SKIP" },
  { workbook: "ambulances.xlsx", model: "Ambulance", tier: 2, targetAction: "BASELINE_MAP_AND_SKIP" },
  { workbook: "doctors.xlsx", model: "Doctor", tier: 2, targetAction: "BASELINE_MAP_AND_SKIP" },
  { workbook: "medical_records.xlsx", model: "MedicalRecord", tier: 2, targetAction: "FILTER_SYNTHETIC_AND_INSERT_NEW" },
  { workbook: "medical_documents.xlsx", model: "MedicalDocument", tier: 2, targetAction: "FILTER_SYNTHETIC_METADATA_ONLY_INSERT" },
  { workbook: "audit_logs.xlsx", model: "AuditLog", tier: 2, targetAction: "BASELINE_SKIP" },
  { workbook: "medicine_inventory_histories.xlsx", model: "MedicineInventoryHistory", tier: 2, targetAction: "BASELINE_SKIP" },

  { workbook: "doctor_schedules.xlsx", model: "DoctorSchedule", tier: 3, targetAction: "EMPTY_SKIP" },
  { workbook: "appointment_requests.xlsx", model: "AppointmentRequest", tier: 3, targetAction: "FILTER_SYNTHETIC_AND_INSERT_NEW" },
  { workbook: "blood_inventories.xlsx", model: "BloodInventory", tier: 3, targetAction: "BASELINE_SKIP" },
  { workbook: "blood_inventory_histories.xlsx", model: "BloodInventoryHistory", tier: 3, targetAction: "BASELINE_SKIP" },
  { workbook: "prescriptions.xlsx", model: "Prescription", tier: 3, targetAction: "FILTER_SYNTHETIC_AND_INSERT_NEW" },
  { workbook: "medical_record_accesses.xlsx", model: "MedicalRecordAccess", tier: 3, targetAction: "BASELINE_SKIP" },
  { workbook: "ambulance_requests.xlsx", model: "AmbulanceRequest", tier: 3, targetAction: "EMPTY_SKIP" }
]);

const SYNTHETIC_INSERT_ORDER = Object.freeze([
  "User",
  "UserProfile",
  "PatientMedicalProfile",
  "MedicalRecord",
  "MedicalDocument",
  "Prescription",
  "AppointmentRequest"
]);

/**
 * Parses PostgreSQL URL safely without returning credentials or raw connection string.
 * Handles trailing slashes, URI-encoded database names, and scheme checks robustly.
 */
function parseDatabaseTarget(databaseUrl) {
  if (!databaseUrl || typeof databaseUrl !== "string") {
    return { valid: false, error: "DATABASE_URL is not configured." };
  }
  try {
    const parsed = new URL(databaseUrl.trim());
    const protocol = parsed.protocol.replace(/:$/, "").toLowerCase();
    if (protocol !== "postgresql" && protocol !== "postgres") {
      return { valid: false, error: "DATABASE_URL must use postgresql:// or postgres:// protocol." };
    }
    const rawPath = parsed.pathname.replace(/^\/+|\/+$/g, "");
    if (!rawPath || rawPath.includes("/")) {
      return { valid: false, error: "DATABASE_URL path must contain a single valid database name." };
    }
    const dbName = decodeURIComponent(rawPath).trim();
    if (!dbName) {
      return { valid: false, error: "DATABASE_URL database name is empty." };
    }
    return {
      valid: true,
      protocol,
      host: parsed.hostname || "localhost",
      port: parsed.port || "5432",
      database: dbName,
      schema: parsed.searchParams.get("schema") || "public",
      sslmode: parsed.searchParams.get("sslmode") || "default"
    };
  } catch {
    return { valid: false, error: "DATABASE_URL could not be parsed as a valid URL." };
  }
}

function parseCliArgs(argv = []) {
  const opts = {
    mode: "dry-run",
    explicitDryRun: false,
    explicitExecute: false,
    explicitTargetDb: false,
    zipPath: DEFAULT_ZIP_PATH,
    targetDb: "",
    confirmToken: "",
    runId: "",
    backupVerified: "",
    batchSize: DEFAULT_BATCH_SIZE,
    noDb: false,
    json: false,
    manifestOut: ""
  };

  for (const rawArg of argv) {
    const arg = String(rawArg || "");
    if (arg === "--dry-run") {
      opts.explicitDryRun = true;
      opts.mode = "dry-run";
    } else if (arg === "--execute") {
      opts.explicitExecute = true;
      opts.mode = "execute";
    } else if (arg === "--resume-idempotent") {
      throw new Error(
        "--resume-idempotent is disabled. Partial batch resume requires full verification and explicit approval."
      );
    } else if (arg === "--no-db") {
      opts.noDb = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg.startsWith("--zip=")) {
      opts.zipPath = path.resolve(arg.slice("--zip=".length));
    } else if (arg.startsWith("--target-db=")) {
      opts.explicitTargetDb = true;
      opts.targetDb = arg.slice("--target-db=".length).trim();
    } else if (arg.startsWith("--confirm-token=")) {
      opts.confirmToken = arg.slice("--confirm-token=".length).trim();
    } else if (arg.startsWith("--run-id=")) {
      opts.runId = arg.slice("--run-id=".length).trim();
    } else if (arg.startsWith("--backup-verified=")) {
      opts.backupVerified = arg.slice("--backup-verified=".length).trim();
    } else if (arg.startsWith("--batch-size=")) {
      const parsed = Number.parseInt(arg.slice("--batch-size=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        opts.batchSize = Math.min(parsed, MAX_BATCH_SIZE);
      }
    } else if (arg.startsWith("--manifest-out=")) {
      opts.manifestOut = path.resolve(arg.slice("--manifest-out=".length));
    }
  }

  if (opts.explicitDryRun && opts.explicitExecute) {
    throw new Error("Conflicting flags: specify either --dry-run or --execute, not both.");
  }

  return opts;
}

class ExecutionBlockedError extends Error {
  constructor(message, code = "EXECUTION_BLOCKED") {
    super(message);
    this.name = "ExecutionBlockedError";
    this.code = code;
  }
}

/**
 * Enforces mandatory dry-run and execution safety guards.
 * Fail-closed during Phase 2 preparation even if `--execute` is accidentally supplied.
 */
function validateExecutionGuards(opts, env = process.env, options = {}) {
  const {
    fsModule = fs,
    preparationPhaseLock = PREPARATION_PHASE_LOCK
  } = options;

  if (opts.mode !== "execute") {
    return { allowed: true, mode: "dry-run", reasons: [] };
  }

  const reasons = [];

  if (preparationPhaseLock) {
    reasons.push(
      "PREPARATION_PHASE_LOCK is active: database writes are disabled during Phase 2. Only --dry-run inspection is permitted until human approval."
    );
  }

  if (opts.noDb) {
    reasons.push("--no-db cannot be used with --execute.");
  }

  if (!opts.explicitTargetDb || opts.targetDb !== REQUIRED_TARGET_DB) {
    reasons.push(
      `--target-db=${REQUIRED_TARGET_DB} must be explicitly supplied for execution (default target DB is disallowed in execute mode).`
    );
  }

  const dbTarget = parseDatabaseTarget(env.DATABASE_URL);
  if (!dbTarget.valid || dbTarget.database !== REQUIRED_TARGET_DB) {
    reasons.push(
      `Target database verification failed: configured DB must strictly equal '${REQUIRED_TARGET_DB}'.`
    );
  }

  if (opts.confirmToken !== REQUIRED_CONFIRM_TOKEN) {
    reasons.push(
      `Missing or invalid --confirm-token (must match '${REQUIRED_CONFIRM_TOKEN}').`
    );
  }

  if (!opts.runId || !/^[a-zA-Z0-9_-]{6,64}$/.test(opts.runId)) {
    reasons.push(
      "--run-id is required (6-64 chars of [a-zA-Z0-9_-]) to uniquely scope this import run."
    );
  }

  if (!opts.backupVerified) {
    reasons.push("--backup-verified=<path-to-pg-dump-file> is required before any execution.");
  } else {
    try {
      const stat = fsModule.statSync(opts.backupVerified);
      if (!stat.isFile() || stat.size <= 0) {
        reasons.push("--backup-verified must point to an existing non-empty backup file.");
      }
    } catch {
      reasons.push("--backup-verified backup file does not exist or is unreadable.");
    }
  }

  const testPw = typeof env.SYNTHETIC_TEST_PASSWORD === "string" ? env.SYNTHETIC_TEST_PASSWORD : "";
  if (testPw.length < 8) {
    reasons.push("SYNTHETIC_TEST_PASSWORD environment variable is required (>= 8 characters).");
  }

  if (reasons.length > 0) {
    throw new ExecutionBlockedError(reasons.join(" | "));
  }

  return { allowed: true, mode: "execute", target: dbTarget, reasons: [] };
}

module.exports = {
  PREPARATION_PHASE_LOCK,
  REQUIRED_TARGET_DB,
  REQUIRED_CONFIRM_TOKEN,
  DEFAULT_ZIP_PATH,
  DEFAULT_BATCH_SIZE,
  MAX_BATCH_SIZE,
  SYNTHETIC_USER_ID_REGEX,
  SYNTHETIC_EMAIL_REGEX,
  METADATA_ONLY_ACCESS_LEVEL,
  METADATA_ONLY_STORAGE_PREFIX,
  UNSUPPORTED_PATIENT_MEDICAL_PROFILE_COLUMNS,
  ALLOWED_PRISMA_ENUMS,
  MODEL_VARCHAR_LIMITS,
  WORKBOOK_TO_PRISMA_MAP,
  SYNTHETIC_INSERT_ORDER,
  ExecutionBlockedError,
  parseDatabaseTarget,
  parseCliArgs,
  validateExecutionGuards
};
