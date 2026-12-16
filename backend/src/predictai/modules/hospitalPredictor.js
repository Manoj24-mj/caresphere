"use strict";

const { getPrisma } = require("../../config/database");
const { evaluateResourceModule } = require("./sharedModuleHelper");
const { getDiseasePredictorReport } = require("./diseasePredictor");

/**
 * Module 5: Hospital Demand Predictor.
 * Combines hospital capacity, active appointment/ambulance counts (`LIVE_DATA`), and HOSPITAL historical inflow series.
 */
async function getHospitalDemandPredictorReport({ cityId = null, state = null, district = null } = {}) {
  const prisma = getPrisma();
  const hospWhere = cityId ? { cityId: String(cityId).toLowerCase() } : {};
  const hospitals = await prisma.hospital.findMany({
    where: hospWhere,
    include: {
      beds: { include: { category: true } },
      _count: {
        select: {
          appointments: true,
          doctors: true,
          destinedAmbulances: true
        }
      }
    }
  });

  const liveSnapshot = hospitals.map(h => {
    const totalBeds = h.beds.reduce((s, b) => s + (b.totalCapacity || 0), 0);
    const occupiedBeds = h.beds.reduce((s, b) => s + (b.occupiedBeds || 0), 0);
    return {
      hospitalId: h.id,
      hospitalName: h.name,
      hospitalType: h.hospitalType,
      cityId: h.cityId,
      status: h.status,
      totalBeds,
      occupiedBeds,
      utilizationPct: totalBeds > 0 ? Number(((occupiedBeds / totalBeds) * 100).toFixed(1)) : 0,
      loggedAppointmentsCount: h._count.appointments,
      doctorsCount: h._count.doctors,
      ambulanceTransfersCount: h._count.destinedAmbulances,
      dataTag: "LIVE_DATA"
    };
  });

  const report = await evaluateResourceModule({
    moduleType: "HOSPITAL",
    liveSnapshot,
    cityId,
    state,
    district,
    shortageThresholdFn: (fc, latestObs) => {
      const cap = latestObs?.capacityUnits || null;
      const peak = fc.forecastPoints.reduce((m, p) => Math.max(m, p.upper80 || 0), 0);
      if (cap && peak > cap * 0.9) {
        return {
          severity: "HOSPITAL_CAPACITY_PRESSURE",
          itemKey: fc.itemKey,
          message: `Projected hospital demand (${peak}) approaches capacity (${cap}) for ${fc.itemKey}. Coordinate regional surge referrals.`
        };
      }
      return null;
    }
  });

  return {
    ...report,
    regionalComparison: liveSnapshot
  };
}

/**
 * Dedicated Hospital Member — Predictor workspace payload.
 * Combines hospital-relevant disease activity, geographic/seasonal trends, patient-demand
 * utilization snapshots, and links to authorized hospital modules — zero patient PII.
 */
async function getHospitalPredictorWorkspace({ cityId = "bengaluru", hospitalId = null } = {}) {
  const normalizedCity = String(cityId || "bengaluru").trim().toLowerCase();
  const [hospitalDemand, diseaseOverview] = await Promise.all([
    getHospitalDemandPredictorReport({ cityId: normalizedCity }),
    getDiseasePredictorReport({ cityId: normalizedCity, limit: 15 })
  ]);

  const scopedHospitals = hospitalId
    ? hospitalDemand.liveSnapshot.filter(h => h.hospitalId === String(hospitalId))
    : hospitalDemand.liveSnapshot;

  const demandInsights = diseaseOverview.trends.slice(0, 5).map(t => {
    const fc = t.forecastPoints[0];
    return {
      diseaseName: t.diseaseName,
      category: t.category,
      district: t.district,
      latestObservedCases: t.latestObservedCases,
      latestPeriod: t.latestPeriod,
      forecastNextPeriod: fc?.date || null,
      forecastNextCases: fc?.predictedCases ?? null,
      hospitalPrepFocus: t.category === "VECTOR_BORNE"
        ? "Monitor fever triage, platelet/blood component readiness, and isolation/general ward allocation."
        : t.category === "RESPIRATORY"
          ? "Review ICU/isolation capacity and oxygen/inhalation medicine buffer."
          : "Monitor outpatient load and oral rehydration / essential medicine inventory."
    };
  });

  return {
    roleView: "HOSPITAL_MEMBER_PREDICTOR",
    cityId: normalizedCity,
    generatedAt: new Date().toISOString(),
    hospitalFacilitiesSnapshot: scopedHospitals,
    regionalDiseaseTrends: diseaseOverview.trends,
    weatherOutlook: diseaseOverview.weatherOutlook,
    currentSeason: diseaseOverview.currentSeason,
    hospitalDemandForecasts: hospitalDemand.forecasts,
    diseaseLinkedDemandInsights: demandInsights,
    authorizedHospitalModules: [
      { key: "hospital", label: "Hospital Demand Predictor", endpoint: "/api/predictai/admin/modules/hospital" },
      { key: "beds", label: "Bed Availability Predictor", endpoint: "/api/predictai/admin/modules/beds" },
      { key: "blood", label: "Blood Demand Predictor", endpoint: "/api/predictai/admin/modules/blood" },
      { key: "medicine", label: "Medicine Demand Predictor", endpoint: "/api/predictai/admin/modules/medicine" },
      { key: "staff", label: "Staff Requirement Predictor", endpoint: "/api/predictai/admin/modules/staff" }
    ],
    privacyNotice: "Facility-level operational intelligence only. Patient Health Vault records are never exposed to Hospital Staff."
  };
}

module.exports = {
  getHospitalDemandPredictorReport,
  getHospitalPredictorWorkspace
};
