const { getPrisma } = require("../config/database");
const { AppError, withDb } = require("../utils/errors");

const GROUP_ENUM_TO_DISPLAY = {
  A_POSITIVE: "A+",
  A_NEGATIVE: "A−",
  B_POSITIVE: "B+",
  B_NEGATIVE: "B−",
  AB_POSITIVE: "AB+",
  AB_NEGATIVE: "AB−",
  O_POSITIVE: "O+",
  O_NEGATIVE: "O−"
};

const DISPLAY_TO_GROUP_ENUM = {
  "A+": "A_POSITIVE",
  "A-": "A_NEGATIVE",
  "A−": "A_NEGATIVE",
  "B+": "B_POSITIVE",
  "B-": "B_NEGATIVE",
  "B−": "B_NEGATIVE",
  "AB+": "AB_POSITIVE",
  "AB-": "AB_NEGATIVE",
  "AB−": "AB_NEGATIVE",
  "O+": "O_POSITIVE",
  "O-": "O_NEGATIVE",
  "O−": "O_NEGATIVE"
};

const COMPATIBLE_MAP = {
  O_POSITIVE: ["O+", "A+", "B+", "AB+"],
  O_NEGATIVE: ["Universal Donor (All groups)"],
  A_POSITIVE: ["A+", "AB+"],
  A_NEGATIVE: ["A+", "A−", "AB+", "AB−"],
  B_POSITIVE: ["B+", "AB+"],
  B_NEGATIVE: ["B+", "B−", "AB+", "AB−"],
  AB_POSITIVE: ["AB+ only"],
  AB_NEGATIVE: ["AB+", "AB−"]
};

const STATUS_TO_DISPLAY = {
  AVAILABLE: "Available",
  LIMITED: "Limited",
  UNAVAILABLE: "Unavailable"
};

function toGroupEnum(rawGroup) {
  if (!rawGroup) return null;
  const cleaned = String(rawGroup).replace(/\s+/g, "+").trim().toUpperCase();
  return DISPLAY_TO_GROUP_ENUM[cleaned] || (GROUP_ENUM_TO_DISPLAY[cleaned] ? cleaned : null);
}

function toStockStatusEnum(statusText, units) {
  if (statusText) {
    const upper = String(statusText).trim().toUpperCase();
    if (STATUS_TO_DISPLAY[upper]) return upper;
  }
  return units === 0 ? "UNAVAILABLE" : units <= 3 ? "LIMITED" : "AVAILABLE";
}

function formatBloodEntry(row) {
  return {
    id: row.id,
    group: GROUP_ENUM_TO_DISPLAY[row.bloodGroup] || row.bloodGroup,
    cityId: row.bloodBank.cityId,
    facility: row.bloodBank.name,
    location: row.bloodBank.locationArea,
    phone: row.bloodBank.phone,
    distanceKm: row.bloodBank.distanceKm,
    units: row.availableUnits,
    status: STATUS_TO_DISPLAY[row.status] || row.status,
    updated: row.updatedAt.toISOString(),
    compatible: COMPATIBLE_MAP[row.bloodGroup] || [GROUP_ENUM_TO_DISPLAY[row.bloodGroup]]
  };
}

async function listBloodInventory({ city = "bengaluru", group = "All" } = {}) {
  return withDb(async () => {
    const prisma = getPrisma();
    const where = {
      bloodBank: {
        cityId: { equals: String(city), mode: "insensitive" }
      }
    };

    if (group && group !== "All") {
      const mappedEnum = toGroupEnum(group);
      if (!mappedEnum) {
        return [];
      }
      where.bloodGroup = mappedEnum;
    }

    const rows = await prisma.bloodInventory.findMany({
      where,
      orderBy: [{ bloodBank: { distanceKm: "asc" } }, { bloodGroup: "asc" }],
      include: { bloodBank: true }
    });

    return rows.map(formatBloodEntry);
  });
}

async function updateBloodInventory({ id, bloodBankId = null, units, status, changedByUserId = null }) {
  return withDb(async () => {
    const prisma = getPrisma();
    const parsedUnits = Number(units);
    if (!Number.isInteger(parsedUnits) || parsedUnits < 0 || parsedUnits > 500) {
      throw new AppError("units must be an integer between 0 and 500.", 400);
    }

    return prisma.$transaction(async tx => {
      let existing = await tx.bloodInventory.findUnique({
        where: { id: String(id) },
        include: { bloodBank: true }
      });

      if (!existing) {
        const groupEnum = toGroupEnum(id);
        if (groupEnum && bloodBankId) {
          existing = await tx.bloodInventory.findFirst({
            where: { bloodGroup: groupEnum, bloodBankId: String(bloodBankId) },
            include: { bloodBank: true }
          });
        } else if (groupEnum) {
          const matches = await tx.bloodInventory.findMany({
            where: { bloodGroup: groupEnum },
            take: 2,
            include: { bloodBank: true }
          });
          if (matches.length === 1) {
            existing = matches[0];
          } else if (matches.length > 1) {
            throw new AppError("Multiple blood banks hold this blood group; specify the exact inventory record id or bloodBankId.", 400);
          }
        }
      }

      if (!existing) return null;

      const nextStatus = toStockStatusEnum(status, parsedUnits);
      const updated = await tx.bloodInventory.update({
        where: { id: existing.id },
        data: {
          availableUnits: parsedUnits,
          status: nextStatus,
          updatedByUserId: changedByUserId
        },
        include: { bloodBank: true }
      });

      await tx.bloodInventoryHistory.create({
        data: {
          bloodBankId: existing.bloodBankId,
          bloodGroup: existing.bloodGroup,
          units: parsedUnits,
          action: "VERIFY",
          changedByUserId
        }
      });

      return formatBloodEntry(updated);
    });
  });
}

module.exports = {
  listBloodInventory,
  updateBloodInventory
};
