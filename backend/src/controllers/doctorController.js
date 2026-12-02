const { success, error } = require("../utils/response");
const doctorRepository = require("../repositories/doctorRepository");

/**
 * List Doctors with Specialty and City Filtering
 * GET /api/doctors?city=bengaluru&specialty=Cardiology
 */
async function getDoctors(req, res, next) {
  try {
    const { city = "bengaluru", specialty = "All", query } = req.query;
    const doctors = await doctorRepository.listDoctors({ city, specialty, query });
    return success(res, doctors, `Found ${doctors.length} doctors in ${city}.`);
  } catch (err) {
    next(err);
  }
}

/**
 * Get Doctor Details
 * GET /api/doctors/:id
 */
async function getDoctorById(req, res, next) {
  try {
    const { id } = req.params;
    const doctor = await doctorRepository.getDoctorById(id);
    if (!doctor) {
      return error(res, `Doctor '${id}' not found.`, 404);
    }
    return success(res, doctor);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getDoctors,
  getDoctorById
};
