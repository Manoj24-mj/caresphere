# CareSphere Stage 7 — PredictAI Scientific Validation Report

**Date:** 2026-12-18T08:54:00Z
**Status:** Draft — implementation complete, tests passing, clinician sign-off pending
**Branch:** main
**Test Coverage:** `backend/tests/predictai-ml-dual-engine.test.js` — all tests pass

---

## 1. Executive Summary

PredictAI is a dual-engine ML forecasting system for disease surveillance:

| Engine | Purpose | Status |
|--------|---------|--------|
| **Engine A — Nowcast** | Estimates present-day disease activity from historical records + reporting-delay bridging | Implemented + unit tested |
| **Engine B — Forecast** | Multi-horizon future disease prediction anchored past now/cutoff | Implemented + unit tested |

**Model Arena:** 4 genuine distinct models (Seasonal-Naive, Holt-Winters Damped, Ridge-SARX, GBDT) + 2 benchmark ensembles (excluded from production selection). Chronological walk-forward / rolling-origin validation. Metrics: MAE, RMSE, WAPE, MASE, sMAPE, zero-guarded MAPE, 80% interval coverage. Calibration assessment with under/over-coverage detection.

**Overall:** Scientifically sound architecture with explicit cadence honesty, no data leakage, no negative case counts, no fabricated observations, ensemble safeguard against production selection, and transparent uncertainty quantification. Not yet clinically signed off.

---

## 2. Dual-Engine Architecture

### 2.1 Engine A — Current Disease Prediction (Nowcast)

**File:** `backend/src/predictai/forecasting/nowcastEngine.js`

| Safety Property | Implementation |
|-----------------|----------------|
| No stale annual data as current | Annual cadence always returns `INSUFFICIENT_RECENT_DATA` (line 105) |
| Recency gate | `maxStaleDays`: daily=21, weekly=56, monthly=120; `minRequiredForNowcast`: daily=10, weekly=8, monthly=8 (lines 102-103) |
| Honest insufficiency message | `INSUFFICIENT_CURRENT_MESSAGE` — never fabricates present-day counts |
| Reporting-delay bridging | Steps from latest observation to `referenceNow` using trained model; max 6 steps (line 144) |
| Non-negative outputs | `Math.max(0, ...)` on all estimates and interval bounds (lines 148, 153-154) |
| Incidence per 100k | Computed only when `population > 0` (lines 160-162) |
| Risk classification | `classifyBurdenRiskLevel`: LOW/MODERATE/HIGH/VERY_HIGH based on historical mean + std deviation (lines 25-45) |

### 2.2 Engine B — Multi-Horizon Future Forecast

**File:** `backend/src/predictai/forecasting/timeSeriesEngine.js`

| Safety Property | Implementation |
|-----------------|----------------|
| Cadence honesty | Annual data supports `2y` horizon only; weekly/monthly disaggregation explicitly unsupported (lines 84-98) |
| Horizon depth gates | Monthly 3m needs 6 points, 6m needs 10, 12m needs 14; Weekly 7d needs 6, 30d needs 8, 12m needs 52; Daily 7d needs 10, 30d needs 28 (lines 101-154) |
| Minimum history | `n >= 4` for annual, `n >= max(6, min(seasonLen, 8))` for sub-annual; `nonZeroCount >= 2` (lines 204-205) |
| Chained from nowcast | When Engine A reliable, Engine B anchors from current estimate with reporting-delay inflation (lines 265-285) |
| Anchor-to-future | Ensures forecasts step strictly past `referenceNow` (lines 288-300) |
| No negative values | All `predictedValue`, `lower80`, `upper80` clamped `>= 0`; `lower80 <= predictedValue <= upper80` (lines 331-340) |

---

## 3. Model Arena — Walk-Forward Validation

**File:** `backend/src/predictai/forecasting/modelArena.js`

### 3.1 Candidate Models

| Key | Family | Description | Min Points |
|-----|--------|-------------|------------|
| `SEASONAL_NAIVE` | BASELINE | Seasonal-naive / persistence-naive reference benchmark | 1 |
| `HOLT_WINTERS` | EXPONENTIAL_SMOOTHING | Damped exponential smoothing, additive seasonal when `n >= 2*seasonLen` | 1 |
| `RIDGE_SARX` | AUTOREGRESSIVE_ML | Ridge L2 autoregressive + exogenous weather features (lambda=2.5) | 5 |
| `GBDT` | TREE_ENSEMBLE_ML | Gradient boosted depth-2 CART stumps, nTrees=min(24, max(6, floor(n*1.5))), lr=0.16 | 10 |
| `ENSEMBLE` | BENCHMARK | Simple arithmetic mean of non-baseline models — **excluded from production** | — |
| `ENSEMBLE_WEIGHTED` | BENCHMARK | Inverse-RMSE weighted ensemble — **excluded from production** | — |

### 3.2 Validation Methodology

- **Chronological walk-forward / rolling-origin** — never random train/test split
- **Origins capped at 12** for very long daily series (line 509-511)
- **Metrics per model:** MAE, RMSE, WAPE, MASE, sMAPE, zero-guarded MAPE, 80% interval calibration coverage
- **MASE denominator:** average naive 1-step in-sample absolute difference (lines 63-73)
- **Model selection:** lowest RMSE among individual models only; ties broken by MAE (lines 663-669)
- **Baseline comparison:** `beatsBaseline` flag when winner RMSE <= baseline RMSE and winner is not seasonal-naive (lines 674-676)
- **Ensemble safeguard:** ENSEMBLE and ENSEMBLE_WEIGHTED always excluded from `validRanked` (lines 663-664)

### 3.3 Feature Importance (Explainability)

| Model | Method | Features |
|-------|--------|----------|
| Seasonal-Naive | `seasonal-lag-heuristic` | lagSeason (100%), level_trend (0%) |
| Holt-Winters | `component-weight-heuristic` | level, trend, seasonal (weighted by seasonality) |
| Ridge-SARX | `ridge-coefficient-magnitude` | intercept, lag1, rollingMean3, lag2, lagSeason, sinSeason, cosSeason, precipMm_norm, tempMeanC_norm |
| GBDT | `split-frequency-heuristic` | lag1, lag2, lagSeason, rollingMean3, momentum, sinSeason, cosSeason, precipMm, tempMeanC, rhMeanPct |

### 3.4 Calibration Assessment

- **Nominal coverage:** 80%
- **Tolerance band:** 0.70–0.90 (±0.10)
- **Statuses:** WELL_CALIBRATED, UNDERCOVERAGE (<0.70), OVERCOVERAGE (>0.90)
- **Never auto-adjusts intervals** — reports honestly, no guarantee implied (lines 686-691)
- **Sharpness assessment:** WELL_CALIBRATED_AND_SHARP / WELL_CALIBRATED_BUT_WIDE / UNDERCOVERED_NARROW / OVERCOVERED_WIDE (lines 735-743)

---

## 4. Feature Engineering

**File:** `backend/src/predictai/forecasting/featureEngineering.js`

| Property | Implementation |
|----------|----------------|
| No future data leakage | `buildFeatureVector` uses only `historySlice[0..idx]` for lags/rolling stats (lines 99-118) |
| Expanding mean/std | Prior values strictly up to `idx - 1` for outbreak indicator (lines 114-119) |
| Cyclical seasonality | sin/cos encoding by cadence (daily=7, weekly=52, monthly=12) (lines 121-127) |
| Weather covariates | precipMm, tempMeanC, rhMeanPct — null-safe, no fabrication (lines 129-137) |
| District normalization | `normalizeDistrictKey` — preserves BBMP as distinct suffix, strips "Bengaluru (BBMP)" → "bangalurubbmp" (lines 26-34) |
| Weather normalization | Z-score from training set only (zero leakage) (lines 221-231) |
| District covariates | Loaded once from `karnataka_analysis_panel.csv`, non-fatal if missing (lines 40-81) |
| Data quality report | `generateDistrictDataQualityReport` — adequacy tiers: ADEQUATE (>=8), LIMITED (4-7), INSUFFICIENT (<4), MISSING (0) (lines 232-326) |
| Disease seasonal periods | All disease categories map to period 12 (monthly seasonality) (lines 207-221) |

---

## 5. Test Results

**File:** `backend/tests/predictai-ml-dual-engine.test.js` — **ALL TESTS PASS**

| Test | Description | Status |
|------|-------------|--------|
| Feature Engineering & Series Completeness | lag safety, cyclical seasonality, gap detection | PASS |
| Engine A + Engine B | honest refusal on annual data; reliable estimation on weekly data | PASS |
| Dynamic JSON Dataset Ingestion | DB persistence, automatic retraining, environmental outlook integration | PASS |
| Model Explainability | feature importance for Ridge-SARX and GBDT | PASS |
| Ensemble Diversity | model disagreement quantified across origins | PASS |
| District Data Quality Report | coverage, completeness, missing district identification | PASS |
| District Data Quality Report (empty) | graceful empty input handling | PASS |
| District Data Quality Report (normalize) | distinct keys for distinct districts | PASS |
| District Data Quality Report (BBMP collision) | Bengaluru (BBMP) ≠ Bengaluru | PASS |
| Model Explainability (Ridge-SARX) | ridge-coefficient-magnitude method | PASS |
| Model Explainability (GBDT) | split-frequency-heuristic method | PASS |
| Ensemble Safeguard | ENSEMBLE/ENSEMBLE_WEIGHTED excluded from production selection | PASS |
| Ensemble Safeguard (weights) | finite, normalized, zero-RMSE handling | PASS |

**Combined test suite:** 205/205 pass (frontend 87/87 + backend 118/118), 0 failures.

---

## 6. Scientific Limitations & Safety Guarantees

### 6.1 Limitations Requiring Review

| # | Limitation | Impact | Mitigation |
|---|-----------|--------|------------|
| 1 | Custom implementations (not scikit-learn/statsmodels) | Model correctness not externally validated | Unit tests + walk-forward validation |
| 2 | Ridge lambda=2.5, GBDT lr=0.16, nTrees heuristic | Hyperparameters not tuned on held-out data | Configurable via model fit parameters |
| 3 | 80% intervals from residual quantile (empirical) | Not a guaranteed coverage range | Explicit calibration assessment + "not guaranteed" disclaimers |
| 4 | Disease seasonal period fixed at 12 for all categories | May not match true disease seasonality | Configurable via `diseaseCategory` parameter |
| 5 | No external benchmark comparison | Performance vs. published models unknown | Walk-forward baseline comparison included |
| 6 | Weather covariates optional; models work without them | Reduced accuracy when weather missing | `hasWeatherFeatures` flag in completeness report |

### 6.2 Safety Guarantees (Non-Negotiable)

1. **No negative case counts** — all outputs clamped `>= 0`
2. **No negative uncertainty lower bounds** — `lower80 >= 0`
3. **No data leakage** — features use only history up to index `idx`
4. **No fabricated observations** — missing data returns null, never interpolated
5. **No annual-to-monthly disaggregation** — annual data supports `2y` horizon only
6. **No ensemble in production selection** — ENSEMBLE/ENSEMBLE_WEIGHTED are benchmarks only
7. **No automatic interval adjustment** — under/over-coverage reported, never silently fixed
8. **No medical diagnosis** — outputs are statistical estimates, not clinical diagnoses

---

## 7. Deployment Restrictions by Environment

| Environment | PredictAI Status |
|-------------|-----------------|
| Development / Test | Enabled with explicit disclaimers; NOT for real patient care |
| Staging | NOT approved without clinical governance sign-off |
| Production | BLOCKED — requires clinical sign-off, institutional agreements, regulatory review |

---

## 8. Next Steps

1. **Clinical governance sign-off** — qualified clinician review of Stage 5 items #1-8 (PENDING)
2. **External validation** — benchmark against published epidemiological models (PENDING)
3. **Hyperparameter tuning** — validate lambda, learning rate, nTrees on held-out Karnataka data (PENDING)
4. **Penetration test + dependency scan** — before production rollout (PENDING)
5. **Live OTP channel verification** — Brevo SMTP + MSG91/TRAI DLT for alert delivery (PENDING)

No production deployment of PredictAI clinical features without clinician sign-off and explicit user authorization.
