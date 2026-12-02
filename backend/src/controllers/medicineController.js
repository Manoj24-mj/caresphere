const { success, error } = require("../utils/response");
const { recordAudit } = require("../middleware/audit");
const medicineRepository = require("../repositories/medicineRepository");

/**
 * Search Essential Medicines
 * GET /api/medicines?city=bengaluru&query=Paracetamol
 */
async function getMedicines(req, res, next) {
  try {
    const { city = "bengaluru", query, availability, providerType } = req.query;
    const items = await medicineRepository.listMedicines({ city, query, availability, providerType });
    return success(res, items, `Retrieved ${items.length} medicines in ${city}.`);
  } catch (err) {
    next(err);
  }
}

/**
 * Update Medicine Inventory Stock (Pharmacy / Supplier Staff Only)
 * PATCH /api/medicine-inventory/update
 */
async function updateMedicineInventory(req, res, next) {
  try {
    const { id, availability, quantity } = req.body || {};

    if (!id) {
      return error(res, "id is required.", 400);
    }

    const updated = await medicineRepository.updateMedicineInventory({
      id,
      availability,
      quantity,
      changedByUserId: req.user?.id || null
    });

    if (!updated) {
      return error(res, `Medicine inventory '${id}' not found.`, 404);
    }

    await recordAudit(req.user?.id, "UPDATE_MEDICINE_STOCK", "MEDICINE_INVENTORY", updated.inventoryId, req, { availability: updated.availability, quantity: updated.quantity });

    return success(res, updated, "Medicine inventory updated successfully.");
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getMedicines,
  updateMedicineInventory
};
