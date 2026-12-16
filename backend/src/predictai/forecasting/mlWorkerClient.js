"use strict";

const { assertSafeProviderUrl, IntegrationStatus } = require("../../integrations/status");

/**
 * Optional Pluggable External Python / FastAPI ML Sidecar Client.
 * When PREDICTAI_ML_SERVICE_URL is unset, returns explicit NOT_CONFIGURED status
 * and CareSphere relies solely on its verified in-process Node.js statistical engine.
 */
function getMlWorkerStatus(env = process.env) {
  const rawUrl = String(env.PREDICTAI_ML_SERVICE_URL || "").trim();
  if (!rawUrl) {
    return {
      id: "predictai_python_ml",
      name: "External Python/FastAPI ML Forecasting Sidecar",
      status: IntegrationStatus.NOT_CONFIGURED,
      configured: false,
      activeEngine: "builtin-nodejs-statistical",
      supportedExternalModels: ["SARIMAX", "Prophet", "RandomForest", "XGBoost"],
      note: "Built-in Node.js chronological seasonal decomposition & Ridge weather regression is active. Python sidecar is optional."
    };
  }

  try {
    const safeUrl = assertSafeProviderUrl(rawUrl, { allowHttpInDev: true, env });
    return {
      id: "predictai_python_ml",
      name: "External Python/FastAPI ML Forecasting Sidecar",
      status: IntegrationStatus.CONFIGURED,
      configured: true,
      endpointHost: new URL(safeUrl).host,
      activeEngine: "python-fastapi-sidecar"
    };
  } catch (err) {
    return {
      id: "predictai_python_ml",
      name: "External Python/FastAPI ML Forecasting Sidecar",
      status: IntegrationStatus.UNAVAILABLE,
      configured: false,
      reason: err.message
    };
  }
}

async function tryExternalForecast(payload, { env = process.env, fetchImpl = fetch } = {}) {
  const status = getMlWorkerStatus(env);
  if (!status.configured) {
    return { used: false, reason: "EXTERNAL_ML_NOT_CONFIGURED" };
  }
  const baseUrl = assertSafeProviderUrl(env.PREDICTAI_ML_SERVICE_URL, { allowHttpInDev: true, env });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetchImpl(`${baseUrl}/forecast`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        ...(env.PREDICTAI_ML_SERVICE_TOKEN ? { Authorization: `Bearer ${env.PREDICTAI_ML_SERVICE_TOKEN}` } : {})
      },
      body: JSON.stringify(payload)
    });
    clearTimeout(timer);
    if (!res.ok) return { used: false, reason: `ML_WORKER_HTTP_${res.status}` };
    const json = await res.json();
    return { used: true, result: json };
  } catch (err) {
    clearTimeout(timer);
    return { used: false, reason: err.message };
  }
}

module.exports = {
  getMlWorkerStatus,
  tryExternalForecast
};
