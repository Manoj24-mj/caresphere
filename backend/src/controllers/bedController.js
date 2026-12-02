const { success, error } = require("../utils/response");
const { recordAudit } = require("../middleware/audit");
const hospitalRepository = require("../repositories/hospitalRepository");

/**
 * Get City Bed Availability
 * GET /api/beds?city=bengaluru&type=ICU
 */
async function getBedAvailability(req, res, next) {
  try {
    const { city = "bengaluru", type = "All", availability = "All" } = req.query;
    const bedRecords = await hospitalRepository.listBedAvailability({ city, type, availability });
    return success(res, bedRecords, `Retrieved ${bedRecords.length} bed category listings for ${city}.`);
  } catch (err) {
    next(err);
  }
}

/**
 * Update Hospital Bed Availability (Staff Only)
 * PATCH /api/beds/update
 */
async function updateBedAvailability(req, res, next) {
  try {
    const { hospitalId, beds } = req.body || {};

    if (!hospitalId || !beds || typeof beds !== "object") {
      return error(res, "hospitalId and beds object are required.", 400);
    }

    const updated = await hospitalRepository.updateBedAvailability({
      hospitalId,
      beds,
      changedByUserId: req.user?.id || null
    });

    if (!updated) {
      return error(res, `Hospital '${hospitalId}' not found.`, 404);
    }

    await recordAudit(req.user?.id, "UPDATE_BED_AVAILABILITY", "HOSPITAL_BEDS", updated.hospitalId, req, beds);

    return success(res, updated, "Hospital bed availability updated successfully.");
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getBedAvailability,
  updateBedAvailability
};
