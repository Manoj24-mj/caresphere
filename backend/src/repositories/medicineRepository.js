const { getPrisma } = require("../config/database");
const { AppError, withDb } = require("../utils/errors");

const STATUS_TO_DISPLAY = {
  AVAILABLE: "Available",
  LIMITED: "Limited",
  UNAVAILABLE: "Unavailable"
};

function toStockStatusEnum(raw) {
  if (!raw) return null;
  const upper = String(raw).trim().toUpperCase();
  return STATUS_TO_DISPLAY[upper] ? upper : null;
}

function formatMedicineEntry(row) {
  return {
    id: row.medicineId,
    inventoryId: row.id,
    cityId: row.cityId,
    name: row.medicine.name,
    strength: row.medicine.strength,
    dosageForm: row.medicine.dosageForm,
    availability: STATUS_TO_DISPLAY[row.stockStatus] || row.stockStatus,
    quantity: row.quantityDescription,
    provider: row.providerName,
    providerType: row.providerType,
    location: row.locationArea,
    distanceKm: row.distanceKm,
    updated: row.updatedAt.toISOString()
  };
}

async function listMedicines({ city = "bengaluru", query, availability, providerType } = {}) {
  return withDb(async () => {
    const prisma = getPrisma();
    const where = {
      cityId: { equals: String(city), mode: "insensitive" }
    };

    if (availability && availability !== "All") {
      const statusEnum = toStockStatusEnum(availability);
      if (!statusEnum) return [];
      where.stockStatus = statusEnum;
    }

    if (providerType && providerType !== "All") {
      where.providerType = { equals: String(providerType), mode: "insensitive" };
    }

    if (query) {
      const q = String(query);
      where.OR = [
        { providerName: { contains: q, mode: "insensitive" } },
        { medicine: { name: { contains: q, mode: "insensitive" } } },
        { medicine: { strength: { contains: q, mode: "insensitive" } } }
      ];
    }

    const rows = await prisma.medicineInventory.findMany({
      where,
      orderBy: { distanceKm: "asc" },
      include: { medicine: true }
    });

    return rows.map(formatMedicineEntry);
  });
}

async function updateMedicineInventory({ id, availability, quantity, changedByUserId = null }) {
  return withDb(async () => {
    const prisma = getPrisma();

    return prisma.$transaction(async tx => {
      const existing = await tx.medicineInventory.findFirst({
        where: {
          OR: [
            { id: String(id) },
            { medicineId: String(id) }
          ]
        },
        include: { medicine: true }
      });

      if (!existing) return null;

      let nextStatus = existing.stockStatus;
      if (availability) {
        const mapped = toStockStatusEnum(availability);
        if (!mapped) {
          throw new AppError(`Invalid availability status '${availability}'.`, 400);
        }
        nextStatus = mapped;
      }

      const nextQuantity = quantity !== undefined ? String(quantity) : existing.quantityDescription;

      const updated = await tx.medicineInventory.update({
        where: { id: existing.id },
        data: {
          stockStatus: nextStatus,
          quantityDescription: nextQuantity,
          updatedByUserId: changedByUserId
        },
        include: { medicine: true }
      });

      await tx.medicineInventoryHistory.create({
        data: {
          inventoryId: existing.id,
          stockStatus: nextStatus,
          quantityDescription: nextQuantity,
          changedByUserId
        }
      });

      return formatMedicineEntry(updated);
    });
  });
}

module.exports = {
  listMedicines,
  updateMedicineInventory
};
