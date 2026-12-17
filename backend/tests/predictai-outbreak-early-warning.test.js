"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { auditOutbreakEarlyWarning } = require("../src/predictai/outbreakEarlyWarningAudit");

test("PREDICTAI OUTBREAK EARLY-WARNING: reliability cannot be established; no labeled data; no future-data leakage", () => {
  const audit = auditOutbreakEarlyWarning();

  // 1. Overall conclusion is honest
  assert.equal(audit.overallConclusion, "EARLY_WARNING_RELIABILITY_CANNOT_BE_ESTABLISHED");
  assert.ok(audit.reason.includes("No labeled outbreak observations"));
  assert.ok(audit.reason.includes("sensitivity, specificity, precision, recall, and false-alarm rate cannot be computed"));

  // 2. All metrics are NOT_ESTABLISHED (not zeros, not defaults)
  assert.equal(audit.metrics.sensitivity, "NOT_ESTABLISHED");
  assert.equal(audit.metrics.specificity, "NOT_ESTABLISHED");
  assert.equal(audit.metrics.precision, "NOT_ESTABLISHED");
  assert.equal(audit.metrics.recall, "NOT_ESTABLISHED");
  assert.equal(audit.metrics.falseAlarmRate, "NOT_ESTABLISHED");
  assert.equal(audit.metrics.leadTimeDays, "NOT_ESTABLISHED");
  assert.ok(audit.metrics.note.includes("honestly unmeasured"));

  // 3. No manufactured labels
  assert.equal(audit.noManufacturedLabels, true);

  // 4. No future-data leakage in prevOutbreakFlag
  assert.equal(audit.noFutureDataLeakage, true);
  const prevFlagFinding = audit.findings.find(f => f.component.includes("prevOutbreakFlag"));
  assert.ok(prevFlagFinding);
  assert.equal(prevFlagFinding.temporalLeakage, "NONE — uses strictly past observations (historySlice.slice(0, idx)), never current or future");
  assert.equal(prevFlagFinding.dataLeakageCheck, "PASS — expanding mean/std computed only from observations strictly before the current index");

  // 5. Disease module has no outbreak alert logic
  const diseaseFinding = audit.findings.find(f => f.component === "diseasePredictor.js");
  assert.ok(diseaseFinding);
  assert.equal(diseaseFinding.outbreakAlertsDefined, false);
  assert.equal(diseaseFinding.status, "NO_OUTBREAK_ALERT_LOGIC");

  // 6. Findings array is non-empty and structured
  assert.ok(Array.isArray(audit.findings));
  assert.ok(audit.findings.length >= 3);
  audit.findings.forEach(f => {
    assert.ok(f.component);
    assert.ok(f.status);
  });

  // 7. Recommendations are present and do not claim reliability
  assert.ok(Array.isArray(audit.recommendations));
  assert.ok(audit.recommendations.length >= 3);
  audit.recommendations.forEach(rec => {
    assert.ok(!rec.includes("reliable"), `Recommendation must not claim reliability: ${rec}`);
    assert.ok(!rec.includes("proven"), `Recommendation must not claim proven: ${rec}`);
  });
});
