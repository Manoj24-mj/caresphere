const { success, error } = require("../utils/response");
const { recordAudit } = require("../middleware/audit");
const ambulanceRepository = require("../repositories/ambulanceRepository");

/**
 * List Ambulance Units in City
 * GET /api/ambulances?city=bengaluru&type=ADVANCED_LIFE_SUPPORT
 */
async function getAmbulances(req, res, next) {
  try {
    const { city = "bengaluru", type = "All", status = "All" } = req.query;
    const list = await ambulanceRepository.listAmbulances({ city, type, status });
    return success(res, list, `Retrieved ${list.length} ambulance units in ${city}.`);
  } catch (err) {
    next(err);
  }
}

/**
 * Request Emergency Ambulance Dispatch
 * POST /api/ambulance-requests
 */
async function requestAmbulance(req, res, next) {
  try {
    const { pickup, emergencyType, contact, destination, patientName, notes } = req.body || {};

    if (!pickup || !contact) {
      return error(res, "pickup address and contact phone number are required.", 400);
    }

    const dispatchRequest = await ambulanceRepository.createDispatchRequest({
      patientId: req.user?.id || null,
      pickup,
      emergencyType,
      contact,
      destination,
      patientName,
      notes
    });

    await recordAudit(req.user?.id, "EMERGENCY_AMBULANCE_REQUEST", "AMBULANCE", dispatchRequest.id, req, { emergencyType: dispatchRequest.emergencyType });

    return success(res, dispatchRequest, "Emergency ambulance dispatch order transmitted to response fleet.", 201);
  } catch (err) {
    next(err);
  }
}

/**
 * Track Emergency Ambulance Dispatch
 * GET /api/ambulance-requests/:id/tracking
 * Public access returns minimal status only (no PII).
 * Full dispatch details require authenticated owner, AMBULANCE_STAFF, or valid scoped tracking token.
 */
async function getAmbulanceTracking(req, res, next) {
  try {
    const { id } = req.params;
    const trackingToken = req.headers["x-tracking-token"] || req.query.token || null;
    const request = await ambulanceRepository.getDispatchTrackingById(id, {
      user: req.user || null,
      trackingToken: trackingToken ? String(trackingToken) : null
    });
    if (!request) {
      return error(res, `Emergency request '${id}' not found.`, 404);
    }

    return success(res, request, "Active dispatch tracking status retrieved.");
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getAmbulances,
  requestAmbulance,
  getAmbulanceTracking
};
