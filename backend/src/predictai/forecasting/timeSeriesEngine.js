"use strict";

/**
 * CareSphere PredictAI — Chronological Time-Series Forecasting & Evaluation Engine
 *
 * Implements:
 * 1. Seasonal-Naive baseline (y_{t-m} or persistence for non-seasonal annual data)
 * 2. Seasonal Decomposition + Damped Linear Trend + L2-Regularized Weather-Lag Adjustment
 * 3. Empirical Holdout Quantile Uncertainty Bands (80% interval: lower80 .. upper80)
 * 4. Strict Chronological Validation (MAE, RMSE, zero-guarded MAPE, interval coverage)
 *
 * NEVER invents metrics when historical points are insufficient.
 */

function seasonPeriodForCadence(cadence) {
  const c = String(cadence || "monthly").toLowerCase();
  if (c === "daily") return 7;
  if (c === "weekly") return 52;
  if (c === "monthly") return 12;
  return 1; // annual
}

function advanceDate(dateObj, cadence, steps = 1) {
  const d = new Date(dateObj.getTime());
  const c = String(cadence || "monthly").toLowerCase();
  if (c === "daily") d.setUTCDate(d.getUTCDate() + steps);
  else if (c === "weekly") d.setUTCDate(d.getUTCDate() + (steps * 7));
  else if (c === "monthly") d.setUTCMonth(d.getUTCMonth() + steps);
  else d.setUTCFullYear(d.getUTCFullYear() + steps);
  return d;
}

function computeErrors(actuals, preds, lowers = [], uppers = []) {
  const n = Math.min(actuals.length, preds.length);
  if (n === 0) {
    return {
      mae: null,
      rmse: null,
      mape: null,
      smape: null,
      wape: null,
      mapeNote: "No holdout observations.",
      calibrationCoverage: null
    };
  }

  let absSum = 0;
  let sqSum = 0;
  let actualSum = 0;
  let apeSum = 0;
  let apeCount = 0;
  let smapeSum = 0;
  let coveredCount = 0;
  const hasIntervals = lowers.length >= n && uppers.length >= n;

  for (let i = 0; i < n; i += 1) {
    const a = Number(actuals[i]);
    const p = Number(preds[i]);
    const err = Math.abs(a - p);
    absSum += err;
    sqSum += err * err;
    actualSum += Math.max(0, a);
    if (a > 0) {
      apeSum += (err / a) * 100;
      apeCount += 1;
    }
    const smapeDenom = Math.abs(a) + Math.abs(p);
    smapeSum += smapeDenom > 0 ? ((2 * err) / smapeDenom) * 100 : 0;
    if (hasIntervals && a >= lowers[i] && a <= uppers[i]) {
      coveredCount += 1;
    }
  }

  return {
    mae: Number((absSum / n).toFixed(3)),
    rmse: Number(Math.sqrt(sqSum / n).toFixed(3)),
    mape: apeCount > 0 ? Number((apeSum / apeCount).toFixed(2)) : null,
    smape: Number((smapeSum / n).toFixed(2)),
    wape: actualSum > 0 ? Number(((absSum / actualSum) * 100).toFixed(2)) : null,
    mapeNote: apeCount === 0
      ? "MAPE omitted: holdout actuals are all zero (zero-guarded metric)."
      : (apeCount < n ? `MAPE computed over ${apeCount}/${n} non-zero holdout observations.` : null),
    calibrationCoverage: hasIntervals ? Number((coveredCount / n).toFixed(3)) : null
  };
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

/**
 * Fits damped linear trend + additive seasonal indices + optional weather sensitivity on residuals.
 */
function fitSeasonalTrendModel(trainSeries, seasonLength) {
  const n = trainSeries.length;
  const values = trainSeries.map(p => Number(p.value));
  const meanVal = values.reduce((a, b) => a + b, 0) / Math.max(1, n);

  // Additive seasonal components if >= 2 full seasons available
  const hasSeasonalCycles = seasonLength > 1 && n >= seasonLength * 2;
  const seasonalOffsets = Array(seasonLength).fill(0);
  if (hasSeasonalCycles) {
    const sums = Array(seasonLength).fill(0);
    const counts = Array(seasonLength).fill(0);
    for (let i = 0; i < n; i += 1) {
      const slot = i % seasonLength;
      sums[slot] += values[i] - meanVal;
      counts[slot] += 1;
    }
    for (let s = 0; s < seasonLength; s += 1) {
      seasonalOffsets[s] = counts[s] > 0 ? sums[s] / counts[s] : 0;
    }
  }

  // Deseasonalized series for OLS damped trend fit
  const deseason = values.map((v, i) => v - (hasSeasonalCycles ? seasonalOffsets[i % seasonLength] : 0));
  let xMean = (n - 1) / 2;
  let yMean = deseason.reduce((a, b) => a + b, 0) / Math.max(1, n);
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i += 1) {
    num += (i - xMean) * (deseason[i] - yMean);
    den += (i - xMean) * (i - xMean);
  }
  const rawSlope = den > 0 ? num / den : 0;
  // Shrink slope gently for short series to prevent runaway extrapolation
  const shrinkage = Math.min(1, n / 24);
  const slope = rawSlope * shrinkage;
  const intercept = yMean - slope * xMean;

  // Optional Ridge-regularized rainfall/humidity adjustment on residuals
  let rainCoef = 0;
  let rainMean = 0;
  const rainPoints = trainSeries.filter(p => Number.isFinite(p.precipMm));
  if (rainPoints.length >= Math.max(6, Math.floor(n * 0.7))) {
    rainMean = rainPoints.reduce((s, p) => s + p.precipMm, 0) / rainPoints.length;
    let rNum = 0;
    let rDen = 10; // L2 Ridge penalty lambda=10
    for (let i = 0; i < n; i += 1) {
      if (!Number.isFinite(trainSeries[i].precipMm)) continue;
      const basePred = intercept + slope * i + (hasSeasonalCycles ? seasonalOffsets[i % seasonLength] : 0);
      const resid = values[i] - basePred;
      const dx = trainSeries[i].precipMm - rainMean;
      rNum += dx * resid;
      rDen += dx * dx;
    }
    rainCoef = rDen > 0 ? rNum / rDen : 0;
  }

  // Compute in-sample residuals for empirical uncertainty scale
  const inSampleResids = values.map((v, i) => {
    const seasonal = hasSeasonalCycles ? seasonalOffsets[i % seasonLength] : 0;
    const rainAdj = Number.isFinite(trainSeries[i].precipMm) ? rainCoef * (trainSeries[i].precipMm - rainMean) : 0;
    const fit = Math.max(0, intercept + slope * i + seasonal + rainAdj);
    return Math.abs(v - fit);
  });
  const sortedResids = inSampleResids.slice().sort((a, b) => a - b);
  const q80Idx = Math.min(sortedResids.length - 1, Math.floor(sortedResids.length * 0.8));
  const baseBand = Math.max(sortedResids[q80Idx] || 0, meanVal * 0.12);

  function predictStep(stepOffset, futureCovariate = null) {
    const idx = n + (stepOffset - 1);
    const seasonal = hasSeasonalCycles ? seasonalOffsets[idx % seasonLength] : 0;
    const dampedStep = slope * (n - 1 + Math.min(stepOffset, 6) * 0.85);
    const trendVal = intercept + dampedStep;
    const rainAdj = futureCovariate && Number.isFinite(futureCovariate.precipMm)
      ? rainCoef * (futureCovariate.precipMm - rainMean)
      : 0;
    const point = Math.max(0, Number((trendVal + seasonal + rainAdj).toFixed(2)));
    const horizonExpand = 1 + (stepOffset - 1) * 0.08;
    const band = baseBand * horizonExpand;
    return {
      predictedValue: point,
      lower80: Math.max(0, Number((point - band).toFixed(2))),
      upper80: Number((point + band).toFixed(2))
    };
  }

  return {
    modelName: hasSeasonalCycles
      ? (rainCoef !== 0 ? "SeasonalDecomposition+DampedTrend+WeatherLagRidge" : "SeasonalDecomposition+DampedTrend")
      : "DampedLinearTrend+EmpiricalInterval",
    hasSeasonalCycles,
    weatherCovariateActive: rainCoef !== 0,
    predictStep
  };
}

/**
 * Runs chronological holdout evaluation and generates future horizon forecasts cleanly.
 * Refuses to invent reliability scores when history is insufficient.
 */
function runChronologicalForecast(observations, options = {}) {
  const {
    cadence = "monthly",
    horizonSteps = cadence === "annual" ? 2 : (cadence === "monthly" ? 3 : 4),
    futureCovariates = [],
    referenceNow = new Date(),
    anchorToFuture = true
  } = options;

  const sorted = (observations || [])
    .filter(o => o && o.date && Number.isFinite(Number(o.value)))
    .map(o => ({ ...o, dateObj: new Date(o.date), value: Number(o.value) }))
    .sort((a, b) => a.dateObj.getTime() - b.dateObj.getTime());

  const n = sorted.length;
  const seasonLen = seasonPeriodForCadence(cadence);
  const nonZeroCount = sorted.filter(p => p.value > 0).length;

  const minRequired = cadence === "annual" ? 4 : Math.max(6, seasonLen);
  if (n < minRequired || nonZeroCount < 2) {
    return {
      status: "INSUFFICIENT_HISTORY",
      cadence,
      totalPoints: n,
      nonZeroPoints: nonZeroCount,
      modelName: "None (Insufficient Historical Depth)",
      baselineModel: "Seasonal-Naive",
      evaluation: null,
      forecasts: [],
      limitations: [
        `Only ${n} historical point(s) (${nonZeroCount} non-zero) are available for ${cadence} forecasting; at least ${minRequired} chronological points are required before generating quantitative forecasts.`
      ]
    };
  }

  // Chronological holdout split: 20% holdout (minimum 1 point for annual, >=2 for finer cadences)
  const holdoutSize = cadence === "annual"
    ? 1
    : Math.max(2, Math.min(seasonLen, Math.floor(n * 0.2)));
  const splitIdx = n - holdoutSize;
  const trainSlice = sorted.slice(0, splitIdx);
  const testSlice = sorted.slice(splitIdx);

  const evalModel = fitSeasonalTrendModel(trainSlice, seasonLen);
  const modelPreds = [];
  const modelLowers = [];
  const modelUppers = [];
  for (let h = 1; h <= testSlice.length; h += 1) {
    const fc = evalModel.predictStep(h, testSlice[h - 1]);
    modelPreds.push(fc.predictedValue);
    modelLowers.push(fc.lower80);
    modelUppers.push(fc.upper80);
  }

  const baselinePreds = seasonalNaivePredict(trainSlice.map(p => p.value), testSlice.length, seasonLen);
  const actuals = testSlice.map(p => p.value);
  const modelMetrics = computeErrors(actuals, modelPreds, modelLowers, modelUppers);
  const baselineMetrics = computeErrors(actuals, baselinePreds);

  // Refit on full available history to generate future forecasts
  const fullModel = fitSeasonalTrendModel(sorted, seasonLen);
  const fullBaseline = seasonalNaivePredict(sorted.map(p => p.value), horizonSteps, seasonLen);
  const lastDate = sorted[n - 1].dateObj;
  const nowRef = referenceNow instanceof Date ? referenceNow : new Date(referenceNow);
  const forecasts = [];

  // Advance step offset cleanly so forecast timestamps are genuinely in the future relative to current date
  let stepOffsetStart = 1;
  if (anchorToFuture && !Number.isNaN(nowRef.getTime())) {
    const curYear = nowRef.getUTCFullYear();
    const cadenceNorm = String(cadence || "monthly").toLowerCase();
    while (stepOffsetStart <= 24) {
      const candidate = advanceDate(lastDate, cadence, stepOffsetStart);
      if (cadenceNorm === "annual") {
        if (candidate.getUTCFullYear() > curYear) break;
      } else if (candidate.getTime() > nowRef.getTime()) {
        break;
      }
      stepOffsetStart += 1;
    }
  }

  for (let i = 0; i < horizonSteps; i += 1) {
    const stepOffset = stepOffsetStart + i;
    const fc = fullModel.predictStep(stepOffset, futureCovariates[i] || null);
    const baselineVal = fullBaseline[i % fullBaseline.length];
    forecasts.push({
      horizonStep: i + 1,
      targetDate: advanceDate(lastDate, cadence, stepOffset),
      predictedValue: fc.predictedValue,
      lower80: fc.lower80,
      upper80: fc.upper80,
      baselineValue: baselineVal
    });
  }

  const baselineLabel = seasonLen > 1 && trainSlice.length >= seasonLen ? "Seasonal-Naive" : "Persistence-Naive";
  const beatsBaseline = (modelMetrics.mae !== null && baselineMetrics.mae !== null)
    ? modelMetrics.mae <= baselineMetrics.mae
    : null;

  const limitations = [];
  if (cadence === "annual") {
    limitations.push("Annual cadence captures multi-year direction only; sub-annual monsoon/seasonal peaks require weekly or monthly surveillance records.");
  } else if (!fullModel.hasSeasonalCycles) {
    limitations.push(`Fewer than 2 complete ${cadence} seasonal cycles (${n} points); seasonal amplitude estimates are uncalibrated.`);
  }
  if (!fullModel.weatherCovariateActive) {
    limitations.push("Weather lag covariates were not statistically dense enough across this series; forecast reflects historical time trend & seasonality only.");
  }
  if (beatsBaseline === false) {
    limitations.push(`Backtest MAE (${modelMetrics.mae}) did not outperform ${baselineLabel} baseline MAE (${baselineMetrics.mae}); marked experimental until finer-grained observations are ingested.`);
  }

  return {
    status: beatsBaseline === false
      ? "EXPERIMENTAL_BELOW_BASELINE"
      : (fullModel.hasSeasonalCycles ? "EVALUATED" : "LIMITED_HISTORY_EVALUATED"),
    cadence,
    totalPoints: n,
    nonZeroPoints: nonZeroCount,
    modelName: fullModel.modelName,
    modelVersion: "predictai-stat-v1.1",
    baselineModel: baselineLabel,
    beatsBaseline,
    evaluation: {
      trainPoints: trainSlice.length,
      holdoutPoints: testSlice.length,
      trainStart: trainSlice[0].dateObj,
      trainEnd: trainSlice[trainSlice.length - 1].dateObj,
      testStart: testSlice[0].dateObj,
      testEnd: testSlice[testSlice.length - 1].dateObj,
      mae: modelMetrics.mae,
      rmse: modelMetrics.rmse,
      mape: modelMetrics.mape,
      smape: modelMetrics.smape,
      wape: modelMetrics.wape,
      mapeNote: modelMetrics.mapeNote,
      calibrationCoverage: modelMetrics.calibrationCoverage,
      baselineMae: baselineMetrics.mae,
      baselineRmse: baselineMetrics.rmse,
      baselineSmape: baselineMetrics.smape,
      baselineWape: baselineMetrics.wape,
      beatsBaseline
    },
    forecasts,
    limitations
  };
}

module.exports = {
  seasonPeriodForCadence,
  computeErrors,
  seasonalNaivePredict,
  runChronologicalForecast
};
