"use strict";

const path = require("node:path");
const who = require(path.join(__dirname, "vendor", "who-growth-standards.cjs"));

const WHO_GROWTH_SOURCE = "WHO Child Growth Standards (0–60 months MGRS LMS Tables via MIT who-growth-standards)";

function normalizeWhoSex(gender) {
  const g = String(gender || "").trim().toLowerCase();
  if (g === "f" || g === "female" || g === "girl") return "female";
  if (g === "m" || g === "male" || g === "boy") return "male";
  return null;
}

/**
 * Evaluates child growth measurements using validated WHO LMS tables.
 * Uses corrected age ONLY for growth (when premature <37 weeks and <24 months old),
 * never altering immunization timing. Never generates a clinical diagnosis.
 */
function evaluatePediatricGrowth({
  dateOfBirth,
  gender,
  measuredAt = new Date(),
  weightKg = null,
  heightCm = null,
  headCircumferenceCm = null,
  gestationalWeeks = null
}) {
  if (!dateOfBirth) {
    return {
      evaluable: false,
      reason: "MISSING_DATE_OF_BIRTH",
      message: "Child date of birth is required to evaluate WHO growth standards.",
      source: WHO_GROWTH_SOURCE
    };
  }

  const dob = new Date(dateOfBirth);
  const obsDate = new Date(measuredAt);
  if (Number.isNaN(dob.getTime()) || Number.isNaN(obsDate.getTime()) || obsDate < dob) {
    return {
      evaluable: false,
      reason: "INVALID_DATES",
      message: "Measurement date must be on or after the child's date of birth.",
      source: WHO_GROWTH_SOURCE
    };
  }

  const chronologicalDays = who.ageInDays(dob, obsDate);
  const sex = normalizeWhoSex(gender);
  if (!sex) {
    return {
      evaluable: false,
      chronologicalDays,
      reason: "MISSING_BIOLOGICAL_SEX",
      message: "Biological sex (male/female) is required to select sex-specific WHO LMS curves.",
      source: WHO_GROWTH_SOURCE
    };
  }

  // Apply preterm corrected age up to 24 months (730 days) for birth < 37 weeks
  let effectiveDays = chronologicalDays;
  let usedCorrectedAge = false;
  if (
    typeof gestationalWeeks === "number" &&
    Number.isFinite(gestationalWeeks) &&
    gestationalWeeks >= 22 &&
    gestationalWeeks < 37 &&
    chronologicalDays <= 730
  ) {
    effectiveDays = Math.max(0, who.correctedAgeInDays(chronologicalDays, gestationalWeeks));
    usedCorrectedAge = true;
  }

  if (effectiveDays > 1856) {
    return {
      evaluable: false,
      chronologicalDays,
      reason: "AGE_ABOVE_WHO_5Y_STANDARD",
      message: "Child is over 5 years (1,856 days); WHO 0–60 month MGRS standards apply to ages 0–5 years. Review school-age/adolescent growth percentiles with a pediatrician.",
      source: WHO_GROWTH_SOURCE
    };
  }

  const hasWeight = typeof weightKg === "number" && Number.isFinite(weightKg) && weightKg > 0 && weightKg < 80;
  const hasHeight = typeof heightCm === "number" && Number.isFinite(heightCm) && heightCm >= 25 && heightCm <= 160;
  const hasHead = typeof headCircumferenceCm === "number" && Number.isFinite(headCircumferenceCm) && headCircumferenceCm >= 20 && headCircumferenceCm <= 70;

  if (!hasWeight && !hasHeight && !hasHead) {
    return {
      evaluable: false,
      chronologicalDays,
      effectiveDays,
      usedCorrectedAge,
      reason: "MISSING_MEASUREMENTS",
      message: "No weight or length/height measurements recorded yet. Record measurements at your clinic or Anganwadi visit for WHO growth tracking.",
      source: WHO_GROWTH_SOURCE
    };
  }

  const results = {};
  const flags = [];

  if (hasWeight) {
    const wfa = who.weightForAge(weightKg, { sex, ageDays: effectiveDays, clamp: true });
    const band = who.classify(wfa.zScore);
    results.weightForAge = {
      valueKg: weightKg,
      zScore: Number(wfa.zScore.toFixed(2)),
      percentile: Number(wfa.percentile.toFixed(1)),
      medianKg: Number(wfa.median.toFixed(2)),
      classification: band
    };
    if (wfa.zScore < -2 || wfa.zScore > 2) {
      flags.push(`Weight-for-age Z-score (${wfa.zScore.toFixed(2)}) falls outside the typical -2 to +2 SD range (${band}). Review feeding and growth trend with a pediatrician.`);
    }
  }

  if (hasHeight) {
    const lhfa = who.heightForAge(heightCm, { sex, ageDays: effectiveDays, clamp: true });
    const band = who.classify(lhfa.zScore);
    results.lengthHeightForAge = {
      valueCm: heightCm,
      zScore: Number(lhfa.zScore.toFixed(2)),
      percentile: Number(lhfa.percentile.toFixed(1)),
      medianCm: Number(lhfa.median.toFixed(1)),
      classification: band
    };
    if (lhfa.zScore < -2 || lhfa.zScore > 2) {
      flags.push(`Length/height-for-age Z-score (${lhfa.zScore.toFixed(2)}) sits outside -2 to +2 SD (${band}). Discuss longitudinal linear growth with your pediatrician.`);
    }
  }

  if (hasHead) {
    const hcfa = who.headCircumferenceForAge(headCircumferenceCm, { sex, ageDays: effectiveDays, clamp: true });
    results.headCircumferenceForAge = {
      valueCm: headCircumferenceCm,
      zScore: Number(hcfa.zScore.toFixed(2)),
      percentile: Number(hcfa.percentile.toFixed(1)),
      medianCm: Number(hcfa.median.toFixed(1)),
      classification: who.classify(hcfa.zScore)
    };
  }

  return {
    evaluable: true,
    sex,
    chronologicalDays,
    effectiveDays,
    usedCorrectedAge,
    results,
    flags,
    disclaimer: "WHO growth Z-scores describe position relative to the 2006 MGRS reference population and are not a standalone medical diagnosis.",
    source: WHO_GROWTH_SOURCE
  };
}

module.exports = {
  WHO_GROWTH_SOURCE,
  normalizeWhoSex,
  evaluatePediatricGrowth
};
