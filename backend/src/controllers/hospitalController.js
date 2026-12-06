const { success, error } = require("../utils/response");
const hospitalRepository = require("../repositories/hospitalRepository");

/**
 * List Hospitals with City Filtering
 * GET /api/hospitals?city=bengaluru&facility=ICU&query=victoria
 */
async function getHospitals(req, res, next) {
  try {
    const { city = "bengaluru", facility, status, query } = req.query;
    const hospitals = await hospitalRepository.listHospitals({ city, facility, status, query });
    return success(res, hospitals, `Found ${hospitals.length} hospitals in ${city}.`);
  } catch (err) {
    next(err);
  }
}

/**
 * Get Hospital Details
 * GET /api/hospitals/:id
 */
async function getHospitalById(req, res, next) {
  try {
    const { id } = req.params;
    const hospital = await hospitalRepository.getHospitalById(id);
    if (!hospital) {
      return error(res, `Hospital with ID '${id}' not found.`, 404);
    }
    return success(res, hospital);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getHospitals,
  getHospitalById
};
