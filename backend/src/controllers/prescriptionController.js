const { success } = require("../utils/response");
const { setPaginationHeaders } = require("../utils/pagination");
const medicalRecordRepository = require("../repositories/medicalRecordRepository");

/**
 * Get Patient Active Prescriptions
 * GET /api/prescriptions
 */
async function getMyPrescriptions(req, res, next) {
  try {
    const userId = req.user.id;
    const result = await medicalRecordRepository.listPrescriptionsPaginated(userId, {
      page: req.query?.page,
      limit: req.query?.limit
    });
    setPaginationHeaders(res, result.pagination);
    return success(res, result.items, `Retrieved ${result.items.length} prescriptions.`);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getMyPrescriptions
};
