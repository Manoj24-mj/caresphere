"use strict";

const { getPrisma } = require("../../config/database");
const { evaluateResourceModule } = require("./sharedModuleHelper");

/**
 * Module 3: Blood Demand Predictor.
 * Combines CareSphere BloodInventory snapshots with historical/uploaded BLOOD demand series.
 * Explicitly flags e-RaktKosh external telemetry as blocked when unconfigured.
 */
async function getBloodDemandPredictorReport({ cityId = null, state = null, district = null } = {}) {
  const prisma = getPrisma();
  const where = cityId ? { bloodBank: { cityId: String(cityId).toLowerCase() } } : {};
  const liveStock = await prisma.bloodInventory.findMany({
    where,
    include: {
      bloodBank: { select: { id: true, name: true, cityId: true, locationArea: true } }
    }
  });

  const liveSnapshot = liveStock.map(item => ({
    bloodBankId: item.bloodBank.id,
    bloodBankName: item.bloodBank.name,
    cityId: item.bloodBank.cityId,
    bloodGroup: item.bloodGroup,
    availableUnits: item.availableUnits,
    status: item.status,
    updatedAt: item.updatedAt,
    dataTag: "LIVE_DATA"
  }));

  const report = await evaluateResourceModule({
    moduleType: "BLOOD",
    liveSnapshot,
    cityId,
    state,
    district,
    shortageThresholdFn: (fc, _latest, snapshot) => {
      const liveUnits = snapshot
        .filter(s => s.bloodGroup.toUpperCase() === fc.itemKey.toUpperCase())
        .reduce((sum, s) => sum + (s.availableUnits || 0), 0);
      const nextDemand = fc.forecastPoints[0]?.upper80 || 0;
      if (nextDemand > 0 && liveUnits > 0 && nextDemand > liveUnits) {
        return {
          severity: "REGIONAL_BLOOD_SHORTFALL_WARNING",
          itemKey: fc.itemKey,
          message: `Forecast upper-bound demand (${nextDemand} units) for ${fc.itemKey} exceeds current logged bank units (${liveUnits}). Schedule voluntary donor camp.`
        };
      }
      return null;
    }
  });

  return {
    ...report,
    externalRegistryStatus: {
      eraktkoshLiveTelemetry: "BLOCKED_EXTERNAL_ACCESS",
      note: "National e-RaktKosh API telemetry is not connected; forecasts reflect logged CareSphere stock and explicitly ingested historical blood demand files."
    }
  };
}

module.exports = {
  getBloodDemandPredictorReport
};
