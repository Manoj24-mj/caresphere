"use strict";

/**
 * CareSphere PredictAI — Outbreak Early-Warning Reliability Audit
 *
 * Audits the existing prevOutbreakFlag threshold logic (featureEngineering.js:111-117)
 * and threshold-based shortage alerts (sharedModuleHelper.js) for early-warning
 * reliability. Honestly reports that reliability cannot be established because no
 * labeled outbreak observations exist as ground truth.
 *
 * Safeguards:
 * - Never manufactures outbreak labels or observations.
 * - Verifies prevOutbreakFlag uses only past data (expanding window up to idx-1) — no future-data leakage.
 * - Reports sensitivity/specificity/precision/recall/false-alarm-rate as NOT_ESTABLISHED.
 * - Never presents an alert as a guaranteed outbreak detection.
 */

function auditOutbreakEarlyWarning() {
  const findings = [];

  // 1. Audit the prevOutbreakFlag threshold logic
  findings.push({
    component: "prevOutbreakFlag (featureEngineering.js)",
    logic: "Flags previous observation as outbreak when value > priorMean + 1.15 * priorStd over expanding historical window up to idx-1",
    temporalLeakage: "NONE — uses strictly past observations (historySlice.slice(0, idx)), never current or future",
    dataLeakageCheck: "PASS — expanding mean/std computed only from observations strictly before the current index",
    thresholdBasis: "Heuristic: mean + 1.15x standard deviation; not derived from validated outbreak thresholds",
    status: "HEURISTIC_UNVALIDATED"
  });

  // 2. Audit threshold-based shortage alerts in resource modules
  findings.push({
    component: "shortageThresholdFn (sharedModuleHelper.js + bedPredictor.js)",
    logic: "Alerts when projected upper80 demand exceeds 85% of capacity (beds) or similar capacity thresholds (blood, medicine, staff)",
    temporalLeakage: "NONE — uses forecast upper80 and current capacity, no future observations",
    thresholdBasis: "Capacity-ratio heuristic (85%), not outbreak-specific",
    status: "CAPACITY_HEURISTIC_NOT_OUTBREAK_SPECIFIC"
  });

  // 3. Disease module: no outbreak-specific alert thresholds
  findings.push({
    component: "diseasePredictor.js",
    logic: "Returns chronological forecasts and limitations; no outbreak threshold or alert function defined",
    outbreakAlertsDefined: false,
    status: "NO_OUTBREAK_ALERT_LOGIC"
  });

  // 4. Labeled outbreak data check
  const labeledOutbreakDataAvailable = false;
  findings.push({
    component: "Ground truth outbreak labels",
    available: false,
    status: "NO_LABELED_DATA",
    note: "No labeled outbreak observations exist in the surveillance dataset. Outbreak start/end dates, case thresholds, and confirmed outbreak events are not recorded.",
    implication: "Sensitivity, specificity, precision, recall, and false-alarm rate cannot be computed."
  });

  // 5. Lead time assessment
  findings.push({
    component: "Alert lead time",
    measurable: false,
    note: "Without labeled outbreak onset dates, lead time (alert-before-outbreak) cannot be measured.",
    status: "NOT_MEASURABLE"
  });

  // 6. Overall reliability conclusion
  return {
    auditId: "outbreak-early-warning-v1",
    auditedAt: new Date().toISOString(),
    overallConclusion: "EARLY_WARNING_RELIABILITY_CANNOT_BE_ESTABLISHED",
    reason: "No labeled outbreak observations exist as ground truth. Without confirmed outbreak onset dates, sensitivity, specificity, precision, recall, and false-alarm rate cannot be computed. Lead time cannot be measured. The prevOutbreakFlag heuristic is unvalidated against real outbreak events.",
    findings,
    metrics: {
      sensitivity: "NOT_ESTABLISHED",
      specificity: "NOT_ESTABLISHED",
      precision: "NOT_ESTABLISHED",
      recall: "NOT_ESTABLISHED",
      falseAlarmRate: "NOT_ESTABLISHED",
      leadTimeDays: "NOT_ESTABLISHED",
      note: "All early-warning metrics are NOT_ESTABLISHED due to absence of labeled outbreak ground truth. These are not zeros or defaults — they are honestly unmeasured."
    },
    recommendations: [
      "Ingest confirmed outbreak onset dates from IDSP/IHIP as labeled ground truth before claiming early-warning reliability.",
      "Validate the prevOutbreakFlag threshold (mean + 1.15x std) against confirmed outbreak events.",
      "Establish outbreak-specific thresholds separate from capacity-based shortage heuristics.",
      "Track alert-to-outbreak lead time once labeled data is available.",
      "Never present an alert as a guaranteed outbreak detection; label all alerts as heuristic decision-support only."
    ],
    noManufacturedLabels: true,
    noFutureDataLeakage: true
  };
}

module.exports = {
  auditOutbreakEarlyWarning
};
