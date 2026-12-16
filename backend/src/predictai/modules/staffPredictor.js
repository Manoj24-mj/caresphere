"use strict";

const { getPrisma } = require("../../config/database");
const { evaluateResourceModule } = require("./sharedModuleHelper");

/**
 * Module 6: Healthcare Staff Requirement Predictor.
 * Combines Doctor/Schedule/HospitalStaff registry snapshots with STAFF workload series & WHO GHO physician benchmarks.
 */
async function getStaffRequirementPredictorReport({ cityId = null, state = null, district = null } = {}) {
  const prisma = getPrisma();
  const hospWhere = cityId ? { cityId: String(cityId).toLowerCase() } : {};
  const hospitals = await prisma.hospital.findMany({
    where: hospWhere,
    include: {
      doctors: {
        include: {
          specialization: true,
          schedules: true
        }
      },
      staff: true,
      beds: true
    }
  });

  const liveSnapshot = hospitals.map(h => {
    const totalBeds = h.beds.reduce((s, b) => s + (b.totalCapacity || 0), 0);
    const totalWeeklyAppointmentsCap = h.doctors.reduce(
      (sum, d) => sum + d.schedules.reduce((ss, sc) => ss + (sc.maxAppointments || 0), 0),
      0
    );
    return {
      hospitalId: h.id,
      hospitalName: h.name,
      cityId: h.cityId,
      registeredDoctors: h.doctors.length,
      registeredHospitalStaff: h.staff.length,
      weeklyAppointmentSlotCapacity: totalWeeklyAppointmentsCap,
      totalBeds,
      specializations: Array.from(new Set(h.doctors.map(d => d.specialization?.name).filter(Boolean))),
      dataTag: "LIVE_DATA"
    };
  });

  return evaluateResourceModule({
    moduleType: "STAFF",
    liveSnapshot,
    cityId,
    state,
    district,
    shortageThresholdFn: (fc, latestObs) => {
      const cap = latestObs?.capacityUnits || latestObs?.usableStock || null;
      const peak = fc.forecastPoints.reduce((m, p) => Math.max(m, p.upper80 || 0), 0);
      if (cap && peak > cap) {
        return {
          severity: "STAFFING_SHIFT_GAP_WARNING",
          itemKey: fc.itemKey,
          message: `Projected ${fc.itemKey} workload (${peak}) exceeds scheduled staffing capacity (${cap}). Plan rotational nursing/doctor roster reinforcement.`
        };
      }
      return null;
    }
  });
}

module.exports = {
  getStaffRequirementPredictorReport
};
