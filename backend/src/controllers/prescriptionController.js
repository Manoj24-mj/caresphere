const { success } = require("../utils/response");
const medicalRecordRepository = require("../repositories/medicalRecordRepository");

/**
 * Get Patient Active Prescriptions
 * GET /api/prescriptions
 */
async function getMyPrescriptions(req, res, next) {
  try {
    const userId = req.user.id;
    const prescriptions = await medicalRecordRepository.listPrescriptionsByPatient(userId);
    return success(res, prescriptions, `Retrieved ${prescriptions.length} prescriptions.`);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getMyPrescriptions
};
