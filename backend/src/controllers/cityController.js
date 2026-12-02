const { success, error } = require("../utils/response");
const cityRepository = require("../repositories/cityRepository");

/**
 * List all cities
 * GET /api/cities
 */
async function getCities(req, res, next) {
  try {
    const { status } = req.query;
    const enriched = await cityRepository.listCities({ status });
    return success(res, enriched, "Cities retrieved successfully.");
  } catch (err) {
    next(err);
  }
}

/**
 * Get City by ID with Resource Summary
 * GET /api/cities/:cityId
 */
async function getCityById(req, res, next) {
  try {
    const { cityId } = req.params;
    const city = await cityRepository.getCityById(cityId);
    if (!city) {
      return error(res, `City with ID '${cityId}' is not registered in CareSphere.`, 404);
    }
    return success(res, city);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getCities,
  getCityById
};
