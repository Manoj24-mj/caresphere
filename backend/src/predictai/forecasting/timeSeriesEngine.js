"use strict";

/**
 * CareSphere PredictAI — ENGINE B & Unified Chronological ML Forecasting Engine
 *
 * Connects:
 *   Historical Series + Engineered Features
 *   -> Walk-Forward Model Arena (Seasonal-Naive, Holt-Winters, Ridge-SARX, GBDT)
 *   -> ENGINE A (Current Disease Nowcasting)
 *   -> ENGINE B (Multi-Horizon Future Disease Prediction anchored past now/cutoff)
 *
 * Strictly enforces cadence honesty:
 * - Never fabricates monthly or weekly forecasts from annual datasets.
 * - Never returns negative case counts or negative uncertainty lower bounds.
 */

const {
  seasonPeriodForCadence,
  analyzeSeriesCompleteness,
  getDiseaseSeasonalPeriod
} = require("./featureEngineering");
const {
  evaluateAndSelectBestModel,
  fitPredictHoltWinters,
  fitPredictRidgeSarx,
  fitPredictGbdt,
  fitPredictSeasonalNaive,
  advanceSimpleDate
} = require("./modelArena");
const {
  runCurrentNowcast,
  classifyTrendDirection,
  plainExplanationForTrend
} = require("./nowcastEngine");

function advanceDate(dateObj, cadence, steps = 1) {
  return advanceSimpleDate(dateObj, cadence, steps);
}

function computeErrors(actuals, preds, lowers = [], uppers = []) {
  const { computeMetrics } = require("./modelArena");
  return computeMetrics(actuals, preds, lowers, uppers, actuals);
}

function seasonalNaivePredict(trainValues, horizonSteps, seasonLength) {
  const n = trainValues.length;
  if (n === 0) return Array(horizonSteps).fill(0);
  const preds = [];
  for (let h = 1; h <= horizonSteps; h += 1) {
    if (seasonLength > 1 && n >= seasonLength) {
      const idx = n - seasonLength + ((h - 1) % seasonLength);
      preds.push(Math.max(0, Number(trainValues[idx])));
    } else {
      preds.push(Math.max(0, Number(trainValues[n - 1])));
    }
  }
  return preds;
}

const MODEL_FITTERS_BY_KEY = Object.freeze({
  SEASONAL_NAIVE: fitPredictSeasonalNaive,
  HOLT_WINTERS: fitPredictHoltWinters,
  RIDGE_SARX: fitPredictRidgeSarx,
  GBDT: fitPredictGbdt
});

/**
 * Computes supported future horizons cleanly according to dataset cadence & historical depth.
 * Annual datasets support multi-year annual outlook ONLY and disable weekly/monthly disaggregation.
 */
function resolveHorizonDefinitions(cadence, totalPoints) {
  const c = String(cadence || "monthly").toLowerCase();
  const defs = [
    { key: "7d", label: "Next 7 days" },
    { key: "14d", label: "Next 14 days" },
    { key: "30d", label: "Next 30 days" },
    { key: "3m", label: "Next 3 months" },
    { key: "6m", label: "Next 6 months" },
    { key: "12m", label: "Next 12 months" },
    { key: "2y", label: "Next 2 years (Annual)" }
  ];

  return defs.map(d => {
    if (c === "annual") {
      if (d.key === "2y") {
        return {
          ...d,
          supported: totalPoints >= 4,
          steps: 2,
          unsupportedReason: totalPoints >= 4 ? null : "Requires at least 4 yearly records."
        };
      }
      return {
        ...d,
        supported: false,
        steps: 0,
        unsupportedReason: "Annual totals cannot be broken down into reliable days, weeks, or months without sub-annual surveillance data."
      };
    }

    if (c === "monthly") {
      if (["7d", "14d", "30d"].includes(d.key)) {
        return {
          ...d,
          supported: false,
          steps: 0,
          unsupportedReason: "Monthly dataset supports month-level horizons (3, 6, 12 months) rather than daily windows."
        };
      }
      if (d.key === "2y") return { ...d, supported: false, steps: 0, unsupportedReason: "Use 3–12 month horizons for monthly series." };
      const req = d.key === "3m" ? 6 : (d.key === "6m" ? 10 : 14);
      const steps = d.key === "3m" ? 3 : (d.key === "6m" ? 6 : 12);
      return {
        ...d,
        supported: totalPoints >= req,
        steps,
        unsupportedReason: totalPoints >= req ? null : `Requires at least ${req} monthly observations (currently ${totalPoints}).`
      };
    }

    if (c === "weekly") {
      if (d.key === "2y") return { ...d, supported: false, steps: 0, unsupportedReason: "Weekly surveillance focuses on 7 days through 12 months." };
      const spec = {
        "7d": { steps: 1, req: 6 },
        "14d": { steps: 2, req: 6 },
        "30d": { steps: 4, req: 8 },
        "3m": { steps: 12, req: 16 },
        "6m": { steps: 26, req: 30 },
        "12m": { steps: 52, req: 52 }
      }[d.key];
      return {
        ...d,
        supported: totalPoints >= spec.req,
        steps: spec.steps,
        unsupportedReason: totalPoints >= spec.req ? null : `Requires at least ${spec.req} weekly observations (currently ${totalPoints}).`
      };
    }

    // Daily cadence
    if (d.key === "2y") return { ...d, supported: false, steps: 0, unsupportedReason: "Daily series focuses on 7–90 day horizons." };
    const dSpec = {
      "7d": { steps: 7, req: 10 },
      "14d": { steps: 14, req: 14 },
      "30d": { steps: 30, req: 28 },
      "3m": { steps: 90, req: 60 },
      "6m": { steps: 180, req: 180 },
      "12m": { steps: 365, req: 365 }
    }[d.key];
    return {
      ...d,
      supported: totalPoints >= dSpec.req,
      steps: dSpec.steps,
      unsupportedReason: totalPoints >= dSpec.req ? null : `Requires at least ${dSpec.req} daily observations (currently ${totalPoints}).`
    };
  });
}

function summarizeFutureHorizon(points, baselineRecentVals, isReliableSeries) {
  if (!Array.isArray(points) || points.length === 0) {
    return { expectedTrend: "insufficient", peakActivityWindow: null, summaryPlainText: "More information is needed for a reliable prediction." };
  }
  const peak = points.reduce((best, cur) => (cur.predictedValue > best.predictedValue ? cur : best), points[0]);
  const lastVal = points[points.length - 1].predictedValue;
  const trendDir = classifyTrendDirection(lastVal, baselineRecentVals);
  return {
    expectedTrend: trendDir,
    peakActivityWindow: {
      date: peak.targetDate.toISOString().slice(0, 10),
      predictedValue: peak.predictedValue,
      lower80: peak.lower80,
      upper80: peak.upper80
    },
    summaryPlainText: plainExplanationForTrend(trendDir, isReliableSeries)
  };
}

/**
 * Runs complete ML pipeline: Completeness Check -> Walk-Forward Validation ->
 * Engine A (Current Nowcast) -> Engine B (Connected Multi-Horizon Future Forecast).
 */
function runChronologicalForecast(observations, options = {}) {
  const {
    cadence = "monthly",
    horizonSteps = null,
    futureCovariates = [],
    referenceNow = new Date(),
    anchorToFuture = true,
    population = null,
    diseaseCategory = null
  } = options;

  const sorted = (observations || [])
    .filter(o => o && o.date && Number.isFinite(Number(o.value)))
    .map(o => ({ ...o, dateObj: new Date(o.date), value: Math.max(0, Number(o.value)) }))
    .sort((a, b) => a.dateObj.getTime() - b.dateObj.getTime());

  const n = sorted.length;
  const c = String(cadence || "monthly").toLowerCase();
  const seasonLen = diseaseCategory ? getDiseaseSeasonalPeriod(diseaseCategory, c) : seasonPeriodForCadence(c);
  const nonZeroCount = sorted.filter(p => p.value > 0).length;
  const nowRef = referenceNow instanceof Date ? referenceNow : new Date(referenceNow);
  const completeness = analyzeSeriesCompleteness(sorted, c, nowRef);

  const minRequired = c === "annual" ? 4 : Math.max(6, Math.min(seasonLen, 8));
  if (n < minRequired || nonZeroCount < 2) {
    const emptyNowcast = runCurrentNowcast({
      sortedObs: sorted,
      cadence: c,
      completeness,
      arenaResult: null,
      futureCovariates,
      referenceNow: nowRef,
      population
    });
    const limitations = [
      `Only ${n} historical point(s) (${nonZeroCount} non-zero) are available for ${c} forecasting; at least ${minRequired} chronological points are required before generating quantitative predictions.`
    ];
    return {
      status: "INSUFFICIENT_HISTORY",
      cadence: c,
      totalPoints: n,
      nonZeroPoints: nonZeroCount,
      modelName: "None (Insufficient Historical Depth)",
      modelVersion: "predictai-ml-v2.0",
      baselineModel: seasonLen > 1 ? "Seasonal-Naive" : "Persistence-Naive",
      beatsBaseline: null,
      evaluation: null,
      completeness,
      modelComparison: null,
      currentNowcast: emptyNowcast,
      futurePrediction: {
        supportedHorizons: resolveHorizonDefinitions(c, n),
        defaultHorizonKey: null,
        expectedTrend: "insufficient",
        peakActivityWindow: null,
        summaryPlainText: "More information is needed for a reliable prediction."
      },
      forecasts: [],
      limitations
    };
  }

  // 1. Chronological Walk-Forward Evaluation & Best Model Selection
  const arena = evaluateAndSelectBestModel(sorted, c, diseaseCategory);
  const selectedMetrics = arena.selectedMetrics;
  const baselineMetrics = arena.baselineMetrics;

  // 2. ENGINE A: Current Disease Prediction (Nowcasting)
  const currentNowcast = runCurrentNowcast({
    sortedObs: sorted,
    cadence: c,
    completeness,
    arenaResult: arena,
    futureCovariates,
    referenceNow: nowRef,
    population
  });

  // 3. Prepare Engine B starting anchor cleanly:
  // If Engine A reliably estimated current activity at nowRef, chain Engine B from currentNowcast!
  let baseSeriesForForecast = sorted;
  let anchorDate = sorted[n - 1].dateObj;
  let delayInflation = 0;

  if (currentNowcast.reliable && currentNowcast.reportingDelaySteps >= 1) {
    const bridgedObs = [];
    const fitter = MODEL_FITTERS_BY_KEY[arena.winnerKey] || fitPredictHoltWinters;
    const bridgeModel = fitter(sorted, c, diseaseCategory);
    const bridgePreds = bridgeModel.predictHorizon(currentNowcast.reportingDelaySteps, futureCovariates);
    for (let s = 1; s <= currentNowcast.reportingDelaySteps; s += 1) {
      const dt = advanceDate(sorted[n - 1].dateObj, c, s);
      const cov = futureCovariates[s - 1] || {};
      bridgedObs.push({
        dateObj: dt,
        date: dt.toISOString(),
        value: Math.max(0, bridgePreds[s - 1] ?? currentNowcast.estimatedCurrentCases),
        precipMm: cov.precipMm,
        tempMeanC: cov.tempMeanC,
        rhMeanPct: cov.rhMeanPct
      });
    }
    baseSeriesForForecast = [...sorted, ...bridgedObs];
    anchorDate = bridgedObs[bridgedObs.length - 1].dateObj;
    delayInflation = currentNowcast.reportingDelaySteps;
  }

  // Ensure future forecasts step strictly past current reference year/time when requested
  let stepOffsetStart = 1;
  if (anchorToFuture && !currentNowcast.reliable && !Number.isNaN(nowRef.getTime())) {
    const curYear = nowRef.getUTCFullYear();
    while (stepOffsetStart <= 24) {
      const candidate = advanceDate(anchorDate, c, stepOffsetStart);
      if (c === "annual") {
        if (candidate.getUTCFullYear() > curYear) break;
      } else if (candidate.getTime() > nowRef.getTime()) {
        break;
      }
      stepOffsetStart += 1;
    }
  }

  // 4. Generate Supported Multi-Horizon Forecasts cleanly from Engine B
  const horizonDefs = resolveHorizonDefinitions(c, n);
  const supportedHorizons = horizonDefs.filter(h => h.supported);
  const defaultHorizonKey = c === "annual"
    ? (horizonDefs.find(h => h.key === "2y" && h.supported)?.key || null)
    : (horizonDefs.find(h => h.key === "30d" && h.supported)?.key
      || horizonDefs.find(h => h.key === "3m" && h.supported)?.key
      || supportedHorizons[0]?.key
      || null);

  const maxNeededSteps = Math.max(
    horizonSteps || (c === "annual" ? 2 : (c === "monthly" ? 3 : 4)),
    ...supportedHorizons.map(h => h.steps),
    1
  );

  const fitter = MODEL_FITTERS_BY_KEY[arena.winnerKey] || fitPredictHoltWinters;
  const connectedModel = fitter(baseSeriesForForecast, c, diseaseCategory);
  const allHorizonPreds = connectedModel.predictHorizon(stepOffsetStart - 1 + maxNeededSteps, futureCovariates);
  const connectedValues = baseSeriesForForecast.map(o => o.value);
  const baselineAll = seasonalNaivePredict(connectedValues, stepOffsetStart - 1 + maxNeededSteps, seasonLen);
  const recentHistVals = sorted.slice(Math.max(0, n - 4)).map(o => o.value);
  const meanHistVal = sorted.reduce((s, o) => s + o.value, 0) / Math.max(1, n);
  const baseBand = Math.max(arena.residualQuantile80 || 0, meanHistVal * 0.12);

  function sliceFutureHorizon(stepsCount) {
    const pts = [];
    for (let i = 0; i < stepsCount; i += 1) {
      const modelStepIdx = (stepOffsetStart - 1) + i;
      const val = Math.max(0, Number(allHorizonPreds[modelStepIdx] ?? 0));
      const baseVal = Math.max(0, Number(baselineAll[modelStepIdx] ?? 0));
      const horizonExpand = 1 + (i + delayInflation) * 0.1;
      const width = baseBand * horizonExpand;
      pts.push({
        horizonStep: i + 1,
        targetDate: advanceDate(anchorDate, c, stepOffsetStart + i),
        predictedValue: val,
        lower80: Math.max(0, Number((val - width).toFixed(2))),
        upper80: Number((val + width).toFixed(2)),
        baselineValue: baseVal,
        isFromCurrentEstimate: Boolean(currentNowcast.reliable)
      });
    }
    return pts;
  }

  const horizonsWithOutputs = horizonDefs.map(def => {
    if (!def.supported) {
      return {
        key: def.key,
        label: def.label,
        supported: false,
        unsupportedReason: def.unsupportedReason,
        forecastPoints: []
      };
    }
    const pts = sliceFutureHorizon(def.steps);
    const hSummary = summarizeFutureHorizon(pts, recentHistVals, arena.beatsBaseline !== false);
    return {
      key: def.key,
      label: def.label,
      supported: true,
      unsupportedReason: null,
      stepsCount: def.steps,
      ...hSummary,
      forecastPoints: pts.map(p => ({
        date: p.targetDate.toISOString().slice(0, 10),
        horizonStep: p.horizonStep,
        predictedCases: p.predictedValue,
        lower80: p.lower80,
        upper80: p.upper80,
        baselineCases: p.baselineValue,
        isFromCurrentEstimate: p.isFromCurrentEstimate,
        dataTag: "FORECAST"
      }))
    };
  });

  const defaultSteps = horizonSteps || (c === "annual" ? 2 : (c === "monthly" ? 3 : 4));
  const forecasts = sliceFutureHorizon(defaultSteps);
  const futureSummary = summarizeFutureHorizon(forecasts, recentHistVals, arena.beatsBaseline !== false);

  const hasSeasonalCycles = seasonLen > 1 && n >= seasonLen * 2;
  const limitations = [];
  if (c === "annual") {
    limitations.push("Annual cadence captures multi-year levels only; sub-annual monsoon/seasonal peaks require weekly or monthly surveillance records.");
  } else if (!hasSeasonalCycles) {
    limitations.push(`Fewer than 2 full ${c} seasonal cycles (${n} points); seasonal amplitude cannot be fully calibrated.`);
  }
  if (!completeness.hasWeatherFeatures) {
    limitations.push("Aligned weather covariates were not dense enough across historical dates; prediction relies primarily on historical temporal patterns.");
  }
  if (arena.beatsBaseline === false) {
    limitations.push(`Walk-forward RMSE of selected model (${selectedMetrics.rmse}) did not improve over ${arena.baselineModelName} (${baselineMetrics.rmse}); marked experimental.`);
  }
  if (!currentNowcast.reliable) {
    limitations.push(currentNowcast.message);
  }
  if (arena.calibrationSummary?.selectedAssessment?.status === "UNDERCOVERAGE") {
    limitations.push(`80% prediction intervals show undercoverage (empirical hit rate ${(arena.calibrationSummary.selectedCoverage * 100).toFixed(1)}%); intervals may be too narrow — not a guaranteed range.`);
  } else if (arena.calibrationSummary?.selectedAssessment?.status === "OVERCOVERAGE") {
    limitations.push(`80% prediction intervals show overcoverage (empirical hit rate ${(arena.calibrationSummary.selectedCoverage * 100).toFixed(1)}%); intervals may be overly wide — not a guaranteed range.`);
  } else if (arena.calibrationSummary?.selectedCoverage !== null) {
    limitations.push(`80% prediction intervals are an empirical uncertainty band (hit rate ${(arena.calibrationSummary.selectedCoverage * 100).toFixed(1)}%), not a guaranteed range — future observations may fall outside.`);
  }

  const evalStatus = arena.beatsBaseline === false
    ? "EXPERIMENTAL_BELOW_BASELINE"
    : (hasSeasonalCycles ? "EVALUATED" : "LIMITED_HISTORY_EVALUATED");

  return {
    status: evalStatus,
    cadence: c,
    totalPoints: n,
    nonZeroPoints: nonZeroCount,
    modelName: arena.winnerModelName,
    modelFamily: arena.winnerFamily,
    modelVersion: "predictai-ml-v2.0",
    baselineModel: arena.baselineModelName,
    beatsBaseline: arena.beatsBaseline,
    isBaselineWinner: arena.isBaselineWinner,
    evaluation: {
      trainPoints: Math.max(1, n - (arena.validationWindow?.originsEvaluated || 1)),
      holdoutPoints: arena.validationWindow?.originsEvaluated || 0,
      trainStart: arena.validationWindow ? new Date(arena.validationWindow.trainStart) : sorted[0].dateObj,
      trainEnd: arena.validationWindow ? new Date(arena.validationWindow.initialTrainEnd) : sorted[Math.max(0, n - 2)].dateObj,
      testStart: arena.validationWindow ? new Date(arena.validationWindow.validationStart) : sorted[n - 1].dateObj,
      testEnd: arena.validationWindow ? new Date(arena.validationWindow.validationEnd) : sorted[n - 1].dateObj,
      mae: selectedMetrics?.mae ?? null,
      rmse: selectedMetrics?.rmse ?? null,
      wape: selectedMetrics?.wape ?? null,
      mase: selectedMetrics?.mase ?? null,
      mape: selectedMetrics?.mape ?? null,
      smape: selectedMetrics?.smape ?? null,
      mapeNote: selectedMetrics?.mapeNote ?? null,
      calibrationCoverage: selectedMetrics?.calibrationCoverage ?? null,
      calibrationSummary: arena.calibrationSummary ?? null,
      baselineMae: baselineMetrics?.mae ?? null,
      baselineRmse: baselineMetrics?.rmse ?? null,
      baselineWape: baselineMetrics?.wape ?? null,
      baselineMase: baselineMetrics?.mase ?? null
    },
    completeness,
    modelComparison: {
      selectedKey: arena.winnerKey,
      selectedModelName: arena.winnerModelName,
      baselineModelName: arena.baselineModelName,
      validationWindow: arena.validationWindow,
      evaluatedModels: arena.evaluatedModels
    },
    currentNowcast,
    futurePrediction: {
      defaultHorizonKey,
      supportedHorizons: horizonsWithOutputs,
      ...futureSummary
    },
    forecasts,
    limitations
  };
}

module.exports = {
  seasonPeriodForCadence,
  advanceDate,
  computeErrors,
  seasonalNaivePredict,
  runChronologicalForecast,
  resolveHorizonDefinitions
};
