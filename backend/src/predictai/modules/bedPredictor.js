"use strict";

const { getPrisma } = require("../../config/database");
const { evaluateResourceModule } = require("./sharedModuleHelper");

/**
 * Module 2: Hospital Bed Availability Predictor.
 * Combines live CareSphere BedAvailability + BedAvailabilityHistory + uploaded BED ResourceDemandSeries.
 */
async function getBedAvailabilityPredictorReport({ cityId = null, hospitalId = null, state = null, district = null } = {}) {
  const prisma = getPrisma();
  const hospWhere = {};
  if (cityId) hospWhere.cityId = String(cityId).toLowerCase();
  if (hospitalId) hospWhere.id = String(hospitalId);

  const liveBeds = await prisma.bedAvailability.findMany({
    where: { hospital: hospWhere },
    include: {
      hospital: { select: { id: true, name: true, cityId: true, locationArea: true } },
      category: { select: { code: true, name: true } }
    }
  });

  const liveSnapshot = liveBeds.map(b => ({
    hospitalId: b.hospital.id,
    hospitalName: b.hospital.name,
    cityId: b.hospital.cityId,
    categoryCode: b.category.code,
    categoryName: b.category.name,
    availableBeds: b.availableBeds,
    occupiedBeds: b.occupiedBeds,
    totalCapacity: b.totalCapacity,
    occupancyPct: b.totalCapacity > 0 ? Number(((b.occupiedBeds / b.totalCapacity) * 100).toFixed(1)) : 0,
    updatedAt: b.updatedAt,
    dataTag: "LIVE_DATA"
  }));

  const report = await evaluateResourceModule({
    moduleType: "BED",
    liveSnapshot,
    cityId,
    state,
    district,
    shortageThresholdFn: (fc, latestObs, snapshot) => {
      const matchingLive = snapshot.find(s => s.categoryCode.toUpperCase() === fc.itemKey.toUpperCase());
      const cap = latestObs?.capacityUnits || matchingLive?.totalCapacity || null;
      const maxPred = fc.forecastPoints.reduce((m, p) => Math.max(m, p.upper80 || p.predictedValue || 0), 0);
      if (cap && maxPred > cap * 0.85) {
        return {
          severity: maxPred > cap ? "HIGH_SHORTAGE_RISK" : "CAPACITY_WARNING",
          itemKey: fc.itemKey,
          message: `Projected ${fc.itemKey} upper-bound demand (${maxPred}) approaches or exceeds capacity (${cap}). Plan surge buffer beds.`
        };
      }
      return null;
    }
  });

  const highOccupancyLive = liveSnapshot.filter(b => b.totalCapacity > 0 && (b.availableBeds / b.totalCapacity) <= 0.2);

  return {
    ...report,
    liveLowAvailabilityCategories: highOccupancyLive
  };
}

module.exports = {
  getBedAvailabilityPredictorReport
};
