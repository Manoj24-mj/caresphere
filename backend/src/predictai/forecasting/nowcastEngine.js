"use strict";

/**
 * CareSphere PredictAI — ENGINE A: Current Disease Prediction (Nowcasting Engine)
 *
 * Purpose: Estimate present-day disease activity from historical records,
 * trained ML/time-series models, weather covariates, and reporting-delay analysis.
 * Strictly refuses to label stale annual totals (e.g., 2025) as current cases,
 * returning the honest insufficiency message when recent sub-annual ground-truth is absent.
 */

const INSUFFICIENT_CURRENT_MESSAGE = "Current disease activity cannot be reliably estimated because recent data is insufficient.";

function classifyTrendDirection(currentVal, recentHistoryVals = []) {
  const valid = recentHistoryVals.filter(Number.isFinite);
  if (valid.length === 0 || !Number.isFinite(currentVal)) return "insufficient";
  const refMean = valid.reduce((a, b) => a + b, 0) / valid.length;
  if (refMean <= 0) return currentVal > 0 ? "increasing" : "stable";
  const relChange = (currentVal - refMean) / refMean;
  if (relChange > 0.08) return "increasing";
  if (relChange < -0.08) return "decreasing";
  return "stable";
}

function classifyBurdenRiskLevel(estimatedVal, historicalVals = [], trendDir = "stable") {
  const valid = historicalVals.map(Number).filter(Number.isFinite);
  if (valid.length === 0 || estimatedVal === null || !Number.isFinite(estimatedVal)) {
    return "MODERATE";
  }
  const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
  const std = valid.length > 1
    ? Math.sqrt(valid.reduce((s, v) => s + ((v - mean) ** 2), 0) / valid.length)
    : Math.max(1, mean * 0.25);

  if (estimatedVal >= mean + 1.5 * std || (trendDir === "increasing" && estimatedVal >= mean + std)) {
    return "VERY_HIGH";
  }
  if (estimatedVal >= mean + 0.5 * std) {
    return "HIGH";
  }
  if (estimatedVal >= Math.max(1, mean * 0.6) || trendDir === "increasing") {
    return "MODERATE";
  }
  return "LOW";
}

function plainExplanationForTrend(trendDir, isReliable) {
  if (!isReliable) return "More information is needed for a reliable estimate right now.";
  if (trendDir === "increasing") return "Disease cases may increase based on recent local trends and seasonal patterns.";
  if (trendDir === "decreasing") return "Disease activity may decrease compared with recent periods.";
  return "Disease activity appears stable.";
}

/**
 * Estimates present-day disease activity (Engine A).
 */
function runCurrentNowcast({
  sortedObs = [],
  cadence = "monthly",
  completeness = {},
  arenaResult = null,
  futureCovariates = [],
  referenceNow = new Date(),
  population = null
} = {}) {
  const c = String(cadence || "monthly").toLowerCase();
  const n = sortedObs.length;
  const nowDate = referenceNow instanceof Date ? referenceNow : new Date(referenceNow);
  const nowIsoDate = nowDate.toISOString().slice(0, 10);

  if (n === 0) {
    return {
      engine: "ENGINE_A_NOWCAST",
      reliable: false,
      status: "INSUFFICIENT_RECENT_DATA",
      estimatedAtDate: nowIsoDate,
      latestObservedDate: null,
      latestObservedCases: null,
      reportingDelayDays: null,
      reportingDelaySteps: null,
      estimatedCurrentCases: null,
      lower80: null,
      upper80: null,
      estimatedIncidencePer100k: null,
      activityTrend: "insufficient",
      riskLevel: "UNKNOWN",
      message: INSUFFICIENT_CURRENT_MESSAGE,
      explanationPlain: "No disease surveillance records are available for this selection yet.",
      influencingFactors: [],
      confidenceNote: "No historical observations available."
    };
  }

  const latest = sortedObs[n - 1];
  const latestObsDate = latest.dateObj.toISOString().slice(0, 10);
  const latestEndDate = (latest.periodEnd ? new Date(latest.periodEnd) : latest.dateObj).toISOString().slice(0, 10);
  const gapDays = completeness.daysSinceLastObservation ?? 0;
  const histVals = sortedObs.map(o => Math.max(0, Number(o.value) || 0));
  const historicalTrend = classifyTrendDirection(histVals[n - 1], histVals.slice(Math.max(0, n - 4), n - 1));

  // Recency & cadence gate: annual data or severely stale sub-annual data MUST NOT claim reliable present-day counts
  const maxStaleDays = c === "daily" ? 21 : (c === "weekly" ? 56 : (c === "monthly" ? 120 : 0));
  const minRequiredForNowcast = c === "daily" ? 10 : (c === "weekly" ? 8 : (c === "monthly" ? 8 : 999));

  if (c === "annual" || n < minRequiredForNowcast || gapDays > maxStaleDays || !arenaResult?.fullTrainedModel) {
    const burdenTier = classifyBurdenRiskLevel(histVals[n - 1], histVals, historicalTrend);
    const factors = [
      `Last recorded public total: ${Math.round(histVals[n - 1])} cases (${latestObsDate}, ${c} report).`,
      `Reporting gap: ${gapDays} days since latest record ended (${latestEndDate}); current weekly/monthly data is not yet available.`,
      `Past historical pattern looks ${historicalTrend}.`
    ];
    if (completeness.hasWeatherFeatures) {
      factors.push("Weather and seasonal temperature/rain records are used only as environmental context, not as case counts.");
    }

    return {
      engine: "ENGINE_A_NOWCAST",
      reliable: false,
      status: "INSUFFICIENT_RECENT_DATA",
      estimatedAtDate: nowIsoDate,
      latestObservedDate: latestObsDate,
      latestObservedPeriodEnd: latestEndDate,
      latestObservedCases: Number(histVals[n - 1].toFixed(2)),
      reportingDelayDays: gapDays,
      reportingDelaySteps: null,
      estimatedCurrentCases: null,
      lower80: null,
      upper80: null,
      estimatedIncidencePer100k: null,
      activityTrend: historicalTrend,
      riskLevel: burdenTier,
      message: INSUFFICIENT_CURRENT_MESSAGE,
      explanationPlain: `${INSUFFICIENT_CURRENT_MESSAGE} Latest verified total was from ${latestObsDate} (${c}).`,
      influencingFactors: factors,
      confidenceNote: c === "annual"
        ? "Annual data only tracks multi-year levels; weekly or monthly updates are required to estimate current present-day activity."
        : `Latest observation (${latestObsDate}) is ${gapDays} days old, exceeding the ${maxStaleDays}-day recency limit for reliable ${c} nowcasting.`
    };
  }

  // Sub-annual recent ground truth exists -> run model-driven reporting-delay nowcasting up to referenceNow
  const stepDays = c === "daily" ? 1 : (c === "weekly" ? 7 : 30.4375);
  const rawSteps = Math.max(0, Math.round(gapDays / stepDays));
  const delaySteps = Math.min(6, Math.max(1, rawSteps));

  const model = arenaResult.fullTrainedModel;
  const preds = model.predictHorizon(delaySteps, futureCovariates);
  const currentEst = Math.max(0, Number(preds[preds.length - 1] ?? histVals[n - 1]));

  const baseQ80 = Math.max(arenaResult.residualQuantile80 || 0, currentEst * 0.12);
  const lagMultiplier = 1 + Math.max(0, delaySteps - 1) * 0.18;
  const halfWidth = baseQ80 * lagMultiplier;
  const lower80 = Math.max(0, Number((currentEst - halfWidth).toFixed(2)));
  const upper80 = Number((currentEst + halfWidth).toFixed(2));

  const recentSlice = histVals.slice(Math.max(0, n - 3));
  const trendDir = classifyTrendDirection(currentEst, recentSlice);
  const riskLevel = classifyBurdenRiskLevel(currentEst, histVals, trendDir);

  const estPer100k = population && population > 0
    ? Number(((currentEst / population) * 100000).toFixed(2))
    : null;

  const factors = [
    `Trained model (${arenaResult.winnerModelName}) learned from ${n} ${c} records ending ${latestObsDate}.`,
    `Reporting delay bridges ${delaySteps} ${c} step(s) (~${gapDays} days) up to ${nowIsoDate}.`,
    `Recent baseline average was ${Math.round(recentSlice.reduce((a, b) => a + b, 0) / recentSlice.length)} cases; current direction is ${trendDir}.`
  ];
  if (completeness.hasWeatherFeatures) {
    factors.push("Recent weather (rainfall & temperature covariates) participated in nowcast estimation.");
  }

  return {
    engine: "ENGINE_A_NOWCAST",
    reliable: true,
    status: arenaResult.beatsBaseline === false ? "NOWCAST_BASELINE_FALLBACK" : "ESTIMATED_RELIABLY",
    estimatedAtDate: nowIsoDate,
    latestObservedDate: latestObsDate,
    latestObservedPeriodEnd: latestEndDate,
    latestObservedCases: Number(histVals[n - 1].toFixed(2)),
    reportingDelayDays: gapDays,
    reportingDelaySteps: delaySteps,
    modelUsed: arenaResult.winnerModelName,
    estimatedCurrentCases: Number(currentEst.toFixed(2)),
    lower80,
    upper80,
    estimatedIncidencePer100k: estPer100k,
    activityTrend: trendDir,
    riskLevel,
    message: null,
    explanationPlain: plainExplanationForTrend(trendDir, true),
    influencingFactors: factors,
    confidenceNote: arenaResult.validationWindow
      ? `Validated over ${arenaResult.validationWindow.originsEvaluated} chronological walk-forward origins (${c} RMSE: ${arenaResult.selectedMetrics?.rmse ?? "N/A"}).`
      : "Nowcast uncertainty accounts for reporting delay and holdout residual spread."
  };
}

module.exports = {
  INSUFFICIENT_CURRENT_MESSAGE,
  runCurrentNowcast,
  classifyTrendDirection,
  classifyBurdenRiskLevel,
  plainExplanationForTrend
};
