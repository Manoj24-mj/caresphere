"use strict";

const { getPrisma } = require("../../config/database");
const { evaluateResourceModule } = require("./sharedModuleHelper");

/**
 * Module 4: Medicine Demand Predictor.
 * Combines live CareSphere MedicineInventory snapshots with historical/uploaded MEDICINE consumption series.
 * Strict policy: forecasting & procurement planning ONLY — never prescribes medicines to patients.
 */
async function getMedicineDemandPredictorReport({ cityId = null, state = null, district = null } = {}) {
  const prisma = getPrisma();
  const where = cityId ? { cityId: String(cityId).toLowerCase() } : {};
  const liveStock = await prisma.medicineInventory.findMany({
    where,
    include: {
      medicine: true
    }
  });

  const liveSnapshot = liveStock.map(item => ({
    inventoryId: item.id,
    medicineId: item.medicine.id,
    medicineName: item.medicine.name,
    category: item.medicine.category || "Essential Medicine",
    strength: item.medicine.strength,
    dosageForm: item.medicine.dosageForm,
    providerName: item.providerName,
    providerType: item.providerType,
    cityId: item.cityId,
    stockStatus: item.stockStatus,
    quantityDescription: item.quantityDescription,
    updatedAt: item.updatedAt,
    dataTag: "LIVE_DATA"
  }));

  const report = await evaluateResourceModule({
    moduleType: "MEDICINE",
    liveSnapshot,
    cityId,
    state,
    district,
    shortageThresholdFn: (fc, latestObs) => {
      const nextDemand = fc.forecastPoints[0]?.upper80 || 0;
      const stock = latestObs?.usableStock;
      const lead = latestObs?.leadTimeDays || 7;
      if (Number.isFinite(stock) && nextDemand > 0 && stock < nextDemand * lead) {
        return {
          severity: "PROCUREMENT_REORDER_RECOMMENDED",
          itemKey: fc.itemKey,
          message: `Usable stock (${stock}) for ${fc.itemKey} is below ${lead}-day safety horizon at forecast upper demand (${nextDemand}/day). Plan Jan Aushadhi / HMS procurement.`
        };
      }
      return null;
    }
  });

  return {
    ...report,
    clinicalSafetyPolicy: "Administrator procurement and inventory planning only. PredictAI does not independently recommend or prescribe medicines to patients."
  };
}

module.exports = {
  getMedicineDemandPredictorReport
};
