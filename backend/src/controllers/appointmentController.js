const { success, error } = require("../utils/response");
const { recordAudit } = require("../middleware/audit");
const doctorRepository = require("../repositories/doctorRepository");

/**
 * Request an Appointment
 * POST /api/appointments
 */
async function requestAppointment(req, res, next) {
  try {
    const { doctorId, hospitalId, appointmentDate, timeSlot, reason } = req.body || {};

    if (!doctorId || !appointmentDate || !timeSlot) {
      return error(res, "doctorId, appointmentDate, and timeSlot are required.", 400);
    }

    const patientId = req.user?.id;
    const appointment = await doctorRepository.createAppointment({
      patientId,
      doctorId,
      hospitalId,
      appointmentDate,
      timeSlot,
      reason
    });

    if (!appointment) {
      return error(res, `Doctor '${doctorId}' not found.`, 404);
    }

    await recordAudit(patientId, "REQUEST_APPOINTMENT", "APPOINTMENT", appointment.id, req, { doctorId, timeSlot });

    return success(res, appointment, "Appointment consultation request confirmed.", 201);
  } catch (err) {
    next(err);
  }
}

/**
 * Get Patient's Appointments
 * GET /api/appointments/my
 */
async function getMyAppointments(req, res, next) {
  try {
    const patientId = req.user?.id;
    const list = await doctorRepository.listAppointmentsByPatient(patientId);
    return success(res, list, `Retrieved ${list.length} appointments.`);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  requestAppointment,
  getMyAppointments
};
