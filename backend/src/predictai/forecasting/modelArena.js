"use strict";

/**
 * CareSphere PredictAI — Reproducible Multi-Model ML & Walk-Forward Validation Arena
 *
 * Evaluates four genuine, distinct time-series & supervised ML models:
 *   1. Seasonal-Naive Baseline (reference benchmark)
 *   2. Holt-Winters Damped Exponential Smoothing
 *   3. Ridge Autoregressive with Exogenous Weather Features (SARX-L2)
 *   4. Gradient Boosted Decision Trees (CART Ensemble on Lag/Rolling/Seasonal/Weather features)
 *
 * Strictly uses chronological walk-forward / rolling-origin validation, computes
 * MAE, RMSE, WAPE, MASE, sMAPE, zero-guarded MAPE, and 80% interval coverage,
 * and selects the lowest-RMSE/MASE model separately per series.
 */

const { seasonPeriodForCadence, buildFeatureVector } = require("./featureEngineering");

function computeMetrics(actuals, preds, lowers = [], uppers = [], inSampleTrainSeries = []) {
  const n = Math.min(actuals.length, preds.length);
  if (n === 0) {
    return {
      mae: null,
      rmse: null,
      wape: null,
      mase: null,
      smape: null,
      mape: null,
      mapeNote: "No walk-forward holdout points available.",
      calibrationCoverage: null
    };
  }

  let absSum = 0;
  let sqSum = 0;
  let actualSum = 0;
  let apeSum = 0;
  let apeCount = 0;
  let smapeSum = 0;
  let covered = 0;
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
    const denom = Math.abs(a) + Math.abs(p);
    smapeSum += denom > 0 ? ((2 * err) / denom) * 100 : 0;
    if (hasIntervals && a >= lowers[i] && a <= uppers[i]) covered += 1;
  }

  const mae = absSum / n;
  const rmse = Math.sqrt(sqSum / n);

  // MASE denominator: average naive 1-step in-sample absolute difference across training series
  let mase = null;
  if (inSampleTrainSeries.length >= 2) {
    let naiveErrSum = 0;
    for (let i = 1; i < inSampleTrainSeries.length; i += 1) {
      naiveErrSum += Math.abs(inSampleTrainSeries[i] - inSampleTrainSeries[i - 1]);
    }
    const naiveScale = naiveErrSum / (inSampleTrainSeries.length - 1);
    if (naiveScale > 0) {
      mase = Number((mae / naiveScale).toFixed(3));
    }
  }

  return {
    mae: Number(mae.toFixed(3)),
    rmse: Number(rmse.toFixed(3)),
    wape: actualSum > 0 ? Number(((absSum / actualSum) * 100).toFixed(2)) : null,
    mase,
    smape: Number((smapeSum / n).toFixed(2)),
    mape: apeCount > 0 ? Number((apeSum / apeCount).toFixed(2)) : null,
    mapeNote: apeCount === 0
      ? "MAPE omitted when all holdout observations are zero."
      : (apeCount < n ? `MAPE computed on ${apeCount}/${n} non-zero holdout points.` : null),
    calibrationCoverage: hasIntervals ? Number((covered / n).toFixed(3)) : null
  };
}

// =====================================================================
// Model 1: Seasonal-Naive Baseline
// =====================================================================
function fitPredictSeasonalNaive(trainObs, cadence) {
  const seasonLen = seasonPeriodForCadence(cadence);
  const vals = trainObs.map(p => Math.max(0, Number(p.value) || 0));
  return {
    modelName: seasonLen > 1 && vals.length >= seasonLen ? "Seasonal-Naive" : "Persistence-Naive",
    family: "BASELINE",
    featureImportance: [
      { feature: "lagSeason", splitCount: 1, relativeImportancePct: 100.0, method: "seasonal-lag-heuristic" },
      { feature: "level_trend", splitCount: 0, relativeImportancePct: 0.0, method: "seasonal-lag-heuristic" }
    ],
    predictHorizon(horizonSteps) {
      const out = [];
      for (let h = 1; h <= horizonSteps; h += 1) {
        const idx = (seasonLen > 1 && vals.length >= seasonLen)
          ? vals.length - seasonLen + ((h - 1) % seasonLen)
          : vals.length - 1;
        out.push(Math.max(0, vals[idx] ?? 0));
      }
      return out;
    }
  };
}

// =====================================================================
// Model 2: Holt-Winters Damped Exponential Smoothing
// =====================================================================
function fitPredictHoltWinters(trainObs, cadence) {
  const seasonLen = seasonPeriodForCadence(cadence);
  const vals = trainObs.map(p => Math.max(0, Number(p.value) || 0));
  const n = vals.length;
  const useSeason = seasonLen > 1 && n >= seasonLen * 2;
  const alpha = 0.42;
  const beta = 0.16;
  const phi = 0.85;
  const gamma = 0.24;

  const seasonal = Array(useSeason ? seasonLen : 1).fill(0);
  let level = vals[0] || 0;
  let trend = n >= 2 ? (vals[1] - vals[0]) * 0.5 : 0;

  if (useSeason) {
    const firstSeasonMean = vals.slice(0, seasonLen).reduce((a, b) => a + b, 0) / seasonLen;
    level = firstSeasonMean;
    for (let i = 0; i < seasonLen; i += 1) {
      seasonal[i] = vals[i] - firstSeasonMean;
    }
    if (n >= seasonLen + 2) {
      trend = (vals[seasonLen] - vals[0]) / seasonLen;
    }
  }

  for (let i = useSeason ? seasonLen : 1; i < n; i += 1) {
    const slot = useSeason ? (i % seasonLen) : 0;
    const prevS = seasonal[slot];
    const prevL = level;
    const prevT = trend;
    level = alpha * (vals[i] - (useSeason ? prevS : 0)) + (1 - alpha) * (prevL + phi * prevT);
    trend = beta * (level - prevL) + (1 - beta) * (phi * prevT);
    if (useSeason) {
      seasonal[slot] = gamma * (vals[i] - level) + (1 - gamma) * prevS;
    }
  }

  return {
    modelName: useSeason ? "Holt-Winters Additive Damped" : "Damped Exponential Smoothing",
    family: "EXPONENTIAL_SMOOTHING",
    featureImportance: [
      { feature: "level", splitCount: 1, relativeImportancePct: useSeason ? 50.0 : 70.0, method: "component-weight-heuristic" },
      { feature: "trend", splitCount: 1, relativeImportancePct: useSeason ? 30.0 : 30.0, method: "component-weight-heuristic" },
      { feature: "seasonal", splitCount: useSeason ? 1 : 0, relativeImportancePct: useSeason ? 20.0 : 0.0, method: "component-weight-heuristic" }
    ],
    predictHorizon(horizonSteps) {
      const out = [];
      let dampedAccum = 0;
      for (let h = 1; h <= horizonSteps; h += 1) {
        dampedAccum += phi ** h;
        const slot = useSeason ? ((n + h - 1) % seasonLen) : 0;
        const s = useSeason ? seasonal[slot] : 0;
        out.push(Math.max(0, Number((level + dampedAccum * trend + s).toFixed(2))));
      }
      return out;
    }
  };
}

// =====================================================================
// Linear Solver Utility (Gaussian Elimination with Partial Pivoting)
// =====================================================================
function solveLinearSystem(A, b) {
  const m = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < m; col += 1) {
    let pivotRow = col;
    for (let r = col + 1; r < m; r += 1) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivotRow][col])) pivotRow = r;
    }
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const diag = M[col][col];
    if (Math.abs(diag) < 1e-10) continue;
    for (let r = col + 1; r < m; r += 1) {
      const factor = M[r][col] / diag;
      for (let k = col; k <= m; k += 1) {
        M[r][k] -= factor * M[col][k];
      }
    }
  }
  const x = Array(m).fill(0);
  for (let r = m - 1; r >= 0; r -= 1) {
    let s = M[r][m];
    for (let c = r + 1; c < m; c += 1) s -= M[r][c] * x[c];
    x[r] = Math.abs(M[r][r]) > 1e-10 ? s / M[r][r] : 0;
  }
  return x;
}

// =====================================================================
// Model 3: Ridge Autoregressive + Exogenous Weather Model (SARX-L2)
// =====================================================================
function fitPredictRidgeSarx(trainObs, cadence, diseaseCategory = null) {
  const n = trainObs.length;
  const minLagStart = n >= 8 ? 3 : 1;
  const rawRows = [];
  const targets = [];

  // Normalize weather inputs from training set only (zero leakage)
  const precips = trainObs.map(p => Number(p.precipMm)).filter(Number.isFinite);
  const temps = trainObs.map(p => Number(p.tempMeanC)).filter(Number.isFinite);
  const rainMean = precips.length ? precips.reduce((a, b) => a + b, 0) / precips.length : 0;
  const rainStd = precips.length > 1
    ? Math.max(1, Math.sqrt(precips.reduce((s, v) => s + ((v - rainMean) ** 2), 0) / precips.length))
    : 1;
  const tempMean = temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : 0;
  const tempStd = temps.length > 1
    ? Math.max(1, Math.sqrt(temps.reduce((s, v) => s + ((v - tempMean) ** 2), 0) / temps.length))
    : 1;
  const useWeather = precips.length >= Math.max(3, Math.floor(n * 0.6));

  const yVals = trainObs.slice(minLagStart).map(p => Number(p.value));
  const yScale = Math.max(1, ...trainObs.map(p => Math.abs(Number(p.value) || 0)));

  function vectorForFeat(feat) {
    const v = [
      1,
      feat.lag1 / yScale,
      feat.rollingMean3 / yScale
    ];
    if (n >= 8) {
      v.push(feat.lag2 / yScale, feat.lagSeason / yScale, feat.sinSeason, feat.cosSeason);
    }
    if (useWeather) {
      const rn = feat.precipMm !== null ? (feat.precipMm - rainMean) / rainStd : 0;
      const tn = feat.tempMeanC !== null ? (feat.tempMeanC - tempMean) / tempStd : 0;
      v.push(rn, tn);
    }
    return v;
  }

  for (let i = minLagStart; i < n; i += 1) {
    const feat = buildFeatureVector(trainObs, i, cadence, {}, diseaseCategory);
    rawRows.push(vectorForFeat(feat));
    targets.push(Number(trainObs[i].value) / yScale);
  }

  const pDim = rawRows[0]?.length || 3;
  const XtX = Array.from({ length: pDim }, () => Array(pDim).fill(0));
  const Xty = Array(pDim).fill(0);
  const lambda = 2.5; // L2 shrinkage to stabilize short epidemiological panels
  for (let i = 0; i < rawRows.length; i += 1) {
    const row = rawRows[i];
    const y = targets[i];
    for (let j = 0; j < pDim; j += 1) {
      Xty[j] += row[j] * y;
      for (let k = 0; k < pDim; k += 1) XtX[j][k] += row[j] * row[k];
    }
  }
  for (let j = 1; j < pDim; j += 1) XtX[j][j] += lambda;
      const weights = rawRows.length >= 2 ? solveLinearSystem(XtX, Xty) : [0.5, 0.5];

  // Build feature importance from absolute normalized ridge coefficients
  const featureNames = buildRidgeFeatureNames(n, useWeather);
  const coefficientImportance = weights.map((w, idx) => ({
    feature: featureNames[idx] || `coef_${idx}`,
    coefficient: Number(w.toFixed(4)),
    absContribution: Math.abs(w),
    method: "ridge-coefficient-magnitude"
  })).sort((a, b) => b.absContribution - a.absContribution);

  const totalAbs = coefficientImportance.reduce((s, c) => s + c.absContribution, 0) || 1;
  coefficientImportance.forEach(c => {
    c.relativeImportancePct = Number(((c.absContribution / totalAbs) * 100).toFixed(1));
  });

  return {
    modelName: useWeather ? "Ridge-SARX (AR+Seasonal+Weather)" : "Ridge-ARX Autoregressive",
    family: "AUTOREGRESSIVE_ML",
    weights,
    useWeather,
    featureImportance: coefficientImportance,
    predictHorizon(horizonSteps, futureCovariates = []) {
      const sim = trainObs.map(o => ({ ...o }));
      const out = [];
      const lastDate = sim[sim.length - 1].dateObj;
      for (let h = 1; h <= horizonSteps; h += 1) {
        const nextDate = advanceSimpleDate(lastDate, cadence, h);
        const cov = futureCovariates[h - 1] || {};
        const feat = buildFeatureVector(sim, sim.length, cadence, {
          targetDate: nextDate,
          precipMm: cov.precipMm,
          tempMeanC: cov.tempMeanC,
          rhMeanPct: cov.rhMeanPct
        }, diseaseCategory);
        const x = vectorForFeat(feat);
        let rawPred = 0;
        for (let j = 0; j < Math.min(x.length, weights.length); j += 1) rawPred += x[j] * weights[j];
        const pred = Math.max(0, Number((rawPred * yScale).toFixed(2)));
        out.push(pred);
        sim.push({ dateObj: nextDate, date: nextDate.toISOString(), value: pred, precipMm: cov.precipMm, tempMeanC: cov.tempMeanC });
      }
      return out;
    }
  };
}

// =====================================================================
// Model 4: Gradient Boosted Regression Trees (CART Stumps/Depth-2 Ensemble)
// =====================================================================
const GBDT_KEYS = ["lag1", "lag2", "lagSeason", "rollingMean3", "momentum", "sinSeason", "cosSeason", "precipMm", "tempMeanC", "rhMeanPct"];

function trainBestTreeSplit(samples, residuals, keys) {
  let bestErr = Infinity;
  let bestSplit = null;

  for (const key of keys) {
    const vals = samples.map(s => s[key]).filter(v => v !== null && Number.isFinite(v));
    if (vals.length < 4) continue;
    const uniq = Array.from(new Set(vals)).sort((a, b) => a - b);
    if (uniq.length < 2) continue;

    // Sample candidate thresholds across unique midpoints cleanly
    const step = Math.max(1, Math.floor(uniq.length / 8));
    for (let u = 0; u < uniq.length - 1; u += step) {
      const thresh = (uniq[u] + uniq[u + 1]) / 2;
      let leftSum = 0;
      let leftCnt = 0;
      let rightSum = 0;
      let rightCnt = 0;
      for (let i = 0; i < samples.length; i += 1) {
        const fv = samples[i][key];
        if (fv !== null && Number.isFinite(fv) && fv <= thresh) {
          leftSum += residuals[i];
          leftCnt += 1;
        } else {
          rightSum += residuals[i];
          rightCnt += 1;
        }
      }
      if (leftCnt < 2 || rightCnt < 2) continue;
      const leftMean = leftSum / leftCnt;
      const rightMean = rightSum / rightCnt;
      let sse = 0;
      for (let i = 0; i < samples.length; i += 1) {
        const fv = samples[i][key];
        const pred = (fv !== null && Number.isFinite(fv) && fv <= thresh) ? leftMean : rightMean;
        const d = residuals[i] - pred;
        sse += d * d;
      }
      if (sse < bestErr) {
        bestErr = sse;
        bestSplit = { key, thresh, leftMean, rightMean };
      }
    }
  }
  return bestSplit;
}

function fitPredictGbdt(trainObs, cadence, diseaseCategory = null) {
  const n = trainObs.length;
  const startIdx = n >= 10 ? 3 : 1;
  const samples = [];
  const targets = [];
  for (let i = startIdx; i < n; i += 1) {
    samples.push(buildFeatureVector(trainObs, i, cadence, {}, diseaseCategory));
    targets.push(Math.max(0, Number(trainObs[i].value) || 0));
  }

  const baseMean = targets.length ? targets.reduce((a, b) => a + b, 0) / targets.length : 0;
  const preds = Array(targets.length).fill(baseMean);
  const trees = [];
  const learningRate = 0.16;
  const nTrees = Math.min(24, Math.max(6, Math.floor(samples.length * 1.5)));

  if (samples.length >= 6) {
    for (let t = 0; t < nTrees; t += 1) {
      const resids = targets.map((y, idx) => y - preds[idx]);
      const split = trainBestTreeSplit(samples, resids, GBDT_KEYS);
      if (!split) break;
      trees.push(split);
      for (let idx = 0; idx < samples.length; idx += 1) {
        const fv = samples[idx][split.key];
        const leaf = (fv !== null && Number.isFinite(fv) && fv <= split.thresh) ? split.leftMean : split.rightMean;
        preds[idx] += learningRate * leaf;
      }
    }
  }

  function scoreVector(feat) {
    let val = baseMean;
    for (const tr of trees) {
      const fv = feat[tr.key];
      val += learningRate * ((fv !== null && Number.isFinite(fv) && fv <= tr.thresh) ? tr.leftMean : tr.rightMean);
    }
    return Math.max(0, Number(val.toFixed(2)));
  }

  // GBDT feature importance: frequency of each feature as a split key across all trees
  const gbdtFeatureCounts = {};
  GBDT_KEYS.forEach(k => { gbdtFeatureCounts[k] = 0; });
  for (const tr of trees) {
    if (gbdtFeatureCounts[tr.key] !== undefined) gbdtFeatureCounts[tr.key] += 1;
  }
  const gbdtTotalSplits = trees.length || 1;
  const gbdtFeatureImportance = Object.entries(gbdtFeatureCounts)
    .map(([feature, count]) => ({
      feature,
      splitCount: count,
      method: "split-frequency-heuristic",
      relativeImportancePct: Number(((count / gbdtTotalSplits) * 100).toFixed(1))
    }))
    .sort((a, b) => b.splitCount - a.splitCount);

  return {
    modelName: "Gradient Boosted Trees (GBDT)",
    family: "TREE_ENSEMBLE_ML",
    treesCount: trees.length,
    featureImportance: gbdtFeatureImportance,
    predictHorizon(horizonSteps, futureCovariates = []) {
      const sim = trainObs.map(o => ({ ...o }));
      const out = [];
      const lastDate = sim[sim.length - 1].dateObj;
      for (let h = 1; h <= horizonSteps; h += 1) {
        const nextDate = advanceSimpleDate(lastDate, cadence, h);
        const cov = futureCovariates[h - 1] || {};
        const feat = buildFeatureVector(sim, sim.length, cadence, {
          targetDate: nextDate,
          precipMm: cov.precipMm,
          tempMeanC: cov.tempMeanC,
          rhMeanPct: cov.rhMeanPct
        }, diseaseCategory);
        const p = scoreVector(feat);
        out.push(p);
        sim.push({ dateObj: nextDate, date: nextDate.toISOString(), value: p, precipMm: cov.precipMm, tempMeanC: cov.tempMeanC });
      }
      return out;
    }
  };
}

/**
 * Builds human-readable feature names for the Ridge-SARX design matrix,
 * matching the column order produced by `vectorForFeat()` in fitPredictRidgeSarx.
 */
function buildRidgeFeatureNames(n, useWeather) {
  const minLagStart = n >= 8 ? 3 : 1;
  const names = ["intercept", "lag1", "rollingMean3"];
  if (n >= 8) {
    names.push("lag2", "lagSeason", "sinSeason", "cosSeason");
  }
  if (useWeather) {
    names.push("precipMm_norm", "tempMeanC_norm");
  }
  return names;
}

function advanceSimpleDate(dateObj, cadence, steps = 1) {
  const d = new Date(dateObj.getTime());
  const c = String(cadence || "monthly").toLowerCase();
  if (c === "daily") d.setUTCDate(d.getUTCDate() + steps);
  else if (c === "weekly") d.setUTCDate(d.getUTCDate() + (steps * 7));
  else if (c === "monthly") d.setUTCMonth(d.getUTCMonth() + steps);
  else d.setUTCFullYear(d.getUTCFullYear() + steps);
  return d;
}

/**
 * Runs chronological walk-forward / rolling-origin validation across candidate models
 * for a single time-series, returning every model's metrics and the winning model spec.
 */
function evaluateAndSelectBestModel(sortedObs, cadence, diseaseCategory = null) {
  const n = sortedObs.length;
  const seasonLen = seasonPeriodForCadence(cadence);
  const c = String(cadence || "monthly").toLowerCase();

  // Candidate model builders eligible for this dataset depth
  const candidates = [
    { key: "SEASONAL_NAIVE", label: seasonLen > 1 && n >= seasonLen ? "Seasonal-Naive" : "Persistence-Naive", fit: fitPredictSeasonalNaive },
    { key: "HOLT_WINTERS", label: seasonLen > 1 && n >= seasonLen * 2 ? "Holt-Winters Additive Damped" : "Damped Exponential Smoothing", fit: fitPredictHoltWinters }
  ];
  if (n >= 5) {
    candidates.push({ key: "RIDGE_SARX", label: "Ridge-SARX Autoregressive", fit: fitPredictRidgeSarx });
  }
  if (n >= 10) {
    candidates.push({ key: "GBDT", label: "Gradient Boosted Trees (GBDT)", fit: fitPredictGbdt });
  }

  // Rolling-origin validation window
  const minTrain = c === "annual"
    ? Math.max(3, n - 2)
    : Math.max(seasonLen > 1 ? Math.min(n - 2, Math.max(6, seasonLen)) : 6, Math.floor(n * 0.6));
  const origins = [];
  for (let split = minTrain; split < n; split += 1) {
    origins.push(split);
  }
  // Cap origins cleanly at max 12 rolling origins on very long daily series for fast deterministic inference
  const sampledOrigins = origins.length > 12
    ? origins.filter((_, i) => i % Math.ceil(origins.length / 12) === 0 || i === origins.length - 1)
    : origins;

  const evaluations = [];
  const perOriginPreds = sampledOrigins.map(() => Array(candidates.length).fill(0));
  const perOriginActuals = [];

  for (let ci = 0; ci < candidates.length; ci += 1) {
    const cand = candidates[ci];
    const actuals = [];
    const preds = [];
    const absErrs = [];

    for (let oi = 0; oi < sampledOrigins.length; oi += 1) {
      const splitIdx = sampledOrigins[oi];
      const trainSlice = sortedObs.slice(0, splitIdx);
      const nextActual = sortedObs[splitIdx];
      if (ci === 0) perOriginActuals.push(Math.max(0, Number(nextActual.value) || 0));
      const model = cand.fit(trainSlice, cadence, diseaseCategory);
      const [p] = model.predictHorizon(1, [{
        precipMm: nextActual.precipMm,
        tempMeanC: nextActual.tempMeanC,
        rhMeanPct: nextActual.rhMeanPct
      }]);
      const aVal = Math.max(0, Number(nextActual.value) || 0);
      const pVal = Math.max(0, Number(p) || 0);
      actuals.push(aVal);
      preds.push(pVal);
      absErrs.push(Math.abs(aVal - pVal));
      perOriginPreds[oi][ci] = pVal;
    }

    // Capture feature importance from the last walk-forward origin's trained model
    const lastModel = cand.fit(sortedObs.slice(0, sampledOrigins[sampledOrigins.length - 1] || sortedObs.length), cadence, diseaseCategory);

    // Empirical 80% error quantile from walk-forward residuals
    const sortedAbs = absErrs.slice().sort((a, b) => a - b);
    const q80 = sortedAbs.length ? sortedAbs[Math.min(sortedAbs.length - 1, Math.floor(sortedAbs.length * 0.8))] : 0;
    const lowers = preds.map(p => Math.max(0, Number((p - q80).toFixed(2))));
    const uppers = preds.map(p => Number((p + q80).toFixed(2)));
    const metrics = computeMetrics(
      actuals,
      preds,
      lowers,
      uppers,
      sortedObs.slice(0, sampledOrigins[0] || n).map(o => Number(o.value) || 0)
    );

    evaluations.push({
      key: cand.key,
      modelName: cand.label,
      walkForwardOrigins: sampledOrigins.length,
      residualQuantile80: Number(q80.toFixed(2)),
      featureImportance: lastModel.featureImportance || null,
      ...metrics
    });
  }

  // =====================================================================
  // Ensemble: simple arithmetic mean of walk-forward predictions across non-baseline models
  // Validated on the same chronological holdout origins — never random-split.
  // Used as benchmark comparison only; excluded from production model selection.
  // =====================================================================
  const ensemblePreds = perOriginPreds.map(preds => {
    const valid = preds.filter(p => Number.isFinite(p) && p >= 0);
    if (valid.length === 0) return 0;
    return Number((valid.reduce((a, b) => a + b, 0) / valid.length).toFixed(2));
  });
  const ensembleAbsErrs = perOriginActuals.map((a, i) => Math.abs(a - ensemblePreds[i]));
  const sortedEnsAbs = ensembleAbsErrs.slice().sort((a, b) => a - b);
  const ensQ80 = sortedEnsAbs.length ? sortedEnsAbs[Math.min(sortedEnsAbs.length - 1, Math.floor(sortedEnsAbs.length * 0.8))] : 0;
  const ensLowers = ensemblePreds.map(p => Math.max(0, Number((p - ensQ80).toFixed(2))));
  const ensUppers = ensemblePreds.map(p => Number((p + ensQ80).toFixed(2)));
  const ensMetrics = computeMetrics(
    perOriginActuals,
    ensemblePreds,
    ensLowers,
    ensUppers,
    sortedObs.slice(0, sampledOrigins[0] || n).map(o => Number(o.value) || 0)
  );

  evaluations.push({
    key: "ENSEMBLE",
    modelName: "Walk-Forward Ensemble (Mean of Candidate Models)",
    walkForwardOrigins: sampledOrigins.length,
    residualQuantile80: Number(ensQ80.toFixed(2)),
    ...ensMetrics,
    isEnsemble: true
  });

  // =====================================================================
  // Weighted Ensemble (Inverse-RMSE): benchmark comparison only — excluded from production selection
  // Weights derived from each non-baseline model's walk-forward RMSE; lower RMSE = higher weight.
  // Diversity = standard deviation of model predictions at each origin (disagreement measure).
  // =====================================================================
  const nonEnsembleEvals = evaluations.filter(e => e.key !== "ENSEMBLE" && e.rmse !== null);
  const invRmseWeights = nonEnsembleEvals.length > 0
    ? nonEnsembleEvals.map(e => ({ key: e.key, weight: e.rmse > 0 ? 1 / e.rmse : 1 }))
    : [];
  const weightSum = invRmseWeights.reduce((s, w) => s + w.weight, 0) || 1;
  invRmseWeights.forEach(w => { w.normalizedWeight = Number((w.weight / weightSum).toFixed(4)); });

  const weightedEnsemblePreds = perOriginPreds.map(preds => {
    const validIdx = preds.map((p, i) => ({ p, i })).filter(({ p }) => Number.isFinite(p) && p >= 0);
    if (validIdx.length === 0) return 0;
    let weightedSum = 0;
    let weightUsed = 0;
    for (const { p, i } of validIdx) {
      const wEntry = invRmseWeights.find(w => candidates[i]?.key === w.key);
      const w = wEntry ? wEntry.normalizedWeight : 1 / validIdx.length;
      weightedSum += p * w;
      weightUsed += w;
    }
    return weightUsed > 0 ? Number((weightedSum / weightUsed).toFixed(2)) : 0;
  });

  const weightedAbsErrs = perOriginActuals.map((a, i) => Math.abs(a - weightedEnsemblePreds[i]));
  const sortedWeightedAbs = weightedAbsErrs.slice().sort((a, b) => a - b);
  const weightedQ80 = sortedWeightedAbs.length ? sortedWeightedAbs[Math.min(sortedWeightedAbs.length - 1, Math.floor(sortedWeightedAbs.length * 0.8))] : 0;
  const weightedLowers = weightedEnsemblePreds.map(p => Math.max(0, Number((p - weightedQ80).toFixed(2))));
  const weightedUppers = weightedEnsemblePreds.map(p => Number((p + weightedQ80).toFixed(2)));
  const weightedEnsMetrics = computeMetrics(
    perOriginActuals,
    weightedEnsemblePreds,
    weightedLowers,
    weightedUppers,
    sortedObs.slice(0, sampledOrigins[0] || n).map(o => Number(o.value) || 0)
  );

  evaluations.push({
    key: "ENSEMBLE_WEIGHTED",
    modelName: "Walk-Forward Ensemble (Inverse-RMSE Weighted)",
    walkForwardOrigins: sampledOrigins.length,
    residualQuantile80: Number(weightedQ80.toFixed(2)),
    ensembleWeights: invRmseWeights,
    ...weightedEnsMetrics,
    isEnsemble: true
  });

  // Ensemble diversity: std dev of model predictions at each origin (disagreement measure)
  const ensembleDiversity = perOriginPreds.map(preds => {
    const valid = preds.filter(p => Number.isFinite(p) && p >= 0);
    if (valid.length < 2) return 0;
    const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
    const variance = valid.reduce((s, v) => s + (v - mean) ** 2, 0) / valid.length;
    return Number(Math.sqrt(variance).toFixed(3));
  });
  const meanDiversity = ensembleDiversity.length
    ? Number((ensembleDiversity.reduce((a, b) => a + b, 0) / ensembleDiversity.length).toFixed(3))
    : 0;

  const baselineEval = evaluations.find(e => e.key === "SEASONAL_NAIVE") || evaluations[0];
  // Select lowest walk-forward RMSE among individual models only (ensemble is a benchmark comparison)
  const validRanked = evaluations
    .filter(e => e.rmse !== null && e.key !== "ENSEMBLE" && e.key !== "ENSEMBLE_WEIGHTED")
    .slice()
    .sort((a, b) => {
      if (Math.abs(a.rmse - b.rmse) > 1e-6) return a.rmse - b.rmse;
      return (a.mae ?? Infinity) - (b.mae ?? Infinity);
    });
  const winnerEval = validRanked[0] || baselineEval;
  const winnerDef = candidates.find(c => c.key === winnerEval.key) || candidates[0];
  const fullTrainedModel = winnerDef.fit(sortedObs, cadence, diseaseCategory);

  const beatsBaseline = baselineEval?.rmse !== null && winnerEval?.rmse !== null
    ? winnerEval.rmse <= baselineEval.rmse && winnerEval.key !== "SEASONAL_NAIVE"
    : null;

  const isBaselineWinner = winnerEval.key === "SEASONAL_NAIVE";

  // =====================================================================
  // Calibration assessment: classify 80% interval empirical coverage
  // Target nominal coverage = 0.80. Tolerance band +/-0.10 (0.70-0.90).
  // Outside band = undercoverage (<0.70) or overcoverage (>0.90).
  // Never adjust intervals automatically — report honestly, do not imply guarantee.
  // =====================================================================
  function assessCalibration(coverage) {
    if (coverage === null || coverage === undefined) return { status: "UNKNOWN", note: "No walk-forward intervals available for calibration assessment." };
    if (coverage < 0.70) return { status: "UNDERCOVERAGE", note: `Empirical 80% interval coverage (${(coverage * 100).toFixed(1)}%) is below nominal 80%; intervals may be too narrow.` };
    if (coverage > 0.90) return { status: "OVERCOVERAGE", note: `Empirical 80% interval coverage (${(coverage * 100).toFixed(1)}%) is above nominal 80%; intervals may be overly wide.` };
    return { status: "WELL_CALIBRATED", note: `Empirical 80% interval coverage (${(coverage * 100).toFixed(1)}%) is within tolerance of nominal 80%.` };
  }

  const calibrationSummary = {
    nominalCoverage: 0.80,
    toleranceLow: 0.70,
    toleranceHigh: 0.90,
    selectedCoverage: winnerEval?.calibrationCoverage ?? null,
    selectedAssessment: assessCalibration(winnerEval?.calibrationCoverage),
    allModelCoverage: evaluations.map(e => ({
      key: e.key,
      modelName: e.modelName,
      coverage: e.calibrationCoverage,
      assessment: assessCalibration(e.calibrationCoverage).status
    })),
    intervalNotGuarantee: "The 80% prediction interval is an empirical uncertainty band from walk-forward residuals, not a guaranteed range. Future observations may fall outside it.",
    intervalWidthStats: null,
    calibrationDeviation: winnerEval?.calibrationCoverage !== null
      ? Number(Math.abs(winnerEval.calibrationCoverage - 0.80).toFixed(3))
      : null,
    sharpnessAssessment: null
  };

  // Interval width statistics from the winner's walk-forward intervals
  if (winnerEval && winnerEval.calibrationCoverage !== null) {
    const q = winnerEval.residualQuantile80 || 0;
    const meanPred = perOriginActuals.length > 0
      ? perOriginActuals.reduce((a, b) => a + b, 0) / perOriginActuals.length
      : 0;
    const widthRelToVal = meanPred > 0 ? Number(((2 * q) / meanPred) * 100).toFixed(1) : null;
    calibrationSummary.intervalWidthStats = {
      meanHalfWidth: Number(q.toFixed(2)),
      meanFullWidth: Number((2 * q).toFixed(2)),
      widthRelativeToMeanValuePct: widthRelToVal,
      interpretation: widthRelToVal !== null
        ? widthRelToVal > 50
          ? "Intervals are wide relative to typical values — high uncertainty."
          : widthRelToVal > 20
            ? "Intervals are moderately wide — meaningful uncertainty band."
            : "Intervals are relatively narrow — tighter uncertainty band."
        : "Cannot compute relative width (no meaningful value baseline)."
    };

    const coverage = winnerEval.calibrationCoverage;
    const dev = Math.abs(coverage - 0.80);
    if (coverage >= 0.70 && coverage <= 0.90 && widthRelToVal !== null && widthRelToVal <= 50) {
      calibrationSummary.sharpnessAssessment = "WELL_CALIBRATED_AND_SHARP";
    } else if (coverage >= 0.70 && coverage <= 0.90) {
      calibrationSummary.sharpnessAssessment = "WELL_CALIBRATED_BUT_WIDE";
    } else if (coverage < 0.70) {
      calibrationSummary.sharpnessAssessment = "UNDERCOVERED_NARROW";
    } else {
      calibrationSummary.sharpnessAssessment = "OVERCOVERED_WIDE";
    }
  }

  // Annotate each evaluation with its calibration assessment
  for (const ev of evaluations) {
    ev.calibrationAssessment = assessCalibration(ev.calibrationCoverage);
  }

  return {
    winnerKey: winnerEval.key,
    winnerModelName: fullTrainedModel.modelName,
    winnerFamily: fullTrainedModel.family,
    baselineModelName: baselineEval.modelName,
    beatsBaseline,
    isBaselineWinner,
    residualQuantile80: winnerEval.residualQuantile80 || 0,
    ensembleDiversity: {
      perOrigin: ensembleDiversity,
      meanDiversity,
      interpretation: meanDiversity > 0
        ? meanDiversity > 20
          ? "High model disagreement — forecasts vary significantly across candidate models."
          : meanDiversity > 5
            ? "Moderate model disagreement — ensemble spread is meaningful."
            : "Low model disagreement — models largely agree."
        : "Insufficient models for diversity assessment."
    },
    calibrationSummary,
    validationWindow: sampledOrigins.length ? {
      trainStart: sortedObs[0].dateObj.toISOString().slice(0, 10),
      initialTrainEnd: sortedObs[sampledOrigins[0] - 1].dateObj.toISOString().slice(0, 10),
      validationStart: sortedObs[sampledOrigins[0]].dateObj.toISOString().slice(0, 10),
      validationEnd: sortedObs[sampledOrigins[sampledOrigins.length - 1]].dateObj.toISOString().slice(0, 10),
      originsEvaluated: sampledOrigins.length
    } : null,
    selectedMetrics: winnerEval,
    baselineMetrics: baselineEval,
    evaluatedModels: evaluations,
    fullTrainedModel
  };
}

module.exports = {
  computeMetrics,
  fitPredictSeasonalNaive,
  fitPredictHoltWinters,
  fitPredictRidgeSarx,
  fitPredictGbdt,
  evaluateAndSelectBestModel,
  advanceSimpleDate
};
