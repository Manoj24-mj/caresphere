const { success, error } = require("../utils/response");
const { recordAudit } = require("../middleware/audit");
const bloodBankRepository = require("../repositories/bloodBankRepository");

/**
 * Get City Blood Bank Stock
 * GET /api/blood-inventory?city=bengaluru&group=O+
 */
async function getBloodInventory(req, res, next) {
  try {
    const { city = "bengaluru", group = "All" } = req.query;
    const items = await bloodBankRepository.listBloodInventory({ city, group });
    return success(res, items, `Retrieved ${items.length} blood stock listings in ${city}.`);
  } catch (err) {
    next(err);
  }
}

/**
 * Update Blood Stock Units (Blood Bank Staff Only)
 * PATCH /api/blood-inventory/update
 */
async function updateBloodInventory(req, res, next) {
  try {
    const { id, bloodBankId, units, status } = req.body || {};

    if (!id || units === undefined) {
      return error(res, "id and units are required.", 400);
    }

    const updated = await bloodBankRepository.updateBloodInventory({
      id,
      bloodBankId,
      units,
      status,
      changedByUserId: req.user?.id || null
    });

    if (!updated) {
      return error(res, `Blood inventory entry '${id}' not found.`, 404);
    }

    await recordAudit(req.user?.id, "UPDATE_BLOOD_STOCK", "BLOOD_INVENTORY", updated.id, req, { units: updated.units, status: updated.status });

    return success(res, updated, "Blood inventory stock updated successfully.");
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getBloodInventory,
  updateBloodInventory
};
