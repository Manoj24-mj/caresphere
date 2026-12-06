const { getPrisma } = require("../config/database");
const { AppError, withDb } = require("../utils/errors");

const BED_CODE_TO_LABEL = {
  GENERAL: "General",
  ICU: "ICU",
  EMERGENCY: "Emergency",
  PEDIATRIC: "Pediatric",
  MATERNITY: "Maternity",
  ISOLATION: "Isolation"
};

const LABEL_TO_BED_CODE = {
  general: "GENERAL",
  icu: "ICU",
  emergency: "EMERGENCY",
  pediatric: "PEDIATRIC",
  maternity: "MATERNITY",
  isolation: "ISOLATION"
};

function formatUpdatedAt(dateValue) {
  if (!dateValue) return "Recently updated";
  return new Date(dateValue).toISOString();
}

function formatBedsMap(bedRows = []) {
  const beds = {};
  for (const row of bedRows) {
    const code = row.category?.code;
    const label = BED_CODE_TO_LABEL[code] || code;
    if (label) {
      beds[label] = [row.availableBeds, row.totalCapacity];
    }
  }
  return beds;
}

function formatHospital(hospital) {
  return {
    id: hospital.id,
    cityId: hospital.cityId,
    name: hospital.name,
    hospitalType: hospital.hospitalType,
    address: hospital.address,
    locationArea: hospital.locationArea,
    phone: hospital.phone,
    emergency24x7: hospital.emergency24x7,
    distanceKm: hospital.distanceKm,
    status: hospital.status,
    facilities: (hospital.facilities || []).map(f => f.name),
    beds: formatBedsMap(hospital.beds || []),
    updated: formatUpdatedAt(hospital.updatedAt)
  };
}

async function listHospitals({ city = "bengaluru", facility, status, query } = {}) {
  return withDb(async () => {
    const prisma = getPrisma();
    const where = {
      cityId: { equals: String(city), mode: "insensitive" }
    };

    if (facility && facility !== "All") {
      where.facilities = {
        some: { name: { contains: String(facility), mode: "insensitive" } }
      };
    }

    if (status && status !== "All") {
      where.status = { equals: String(status), mode: "insensitive" };
    }

    if (query) {
      const q = String(query);
      where.OR = [
        { name: { contains: q, mode: "insensitive" } },
        { address: { contains: q, mode: "insensitive" } },
        { locationArea: { contains: q, mode: "insensitive" } }
      ];
    }

    const hospitals = await prisma.hospital.findMany({
      where,
      orderBy: { distanceKm: "asc" },
      include: {
        facilities: true,
        beds: { include: { category: true } }
      }
    });

    return hospitals.map(formatHospital);
  });
}

async function getHospitalById(id) {
  return withDb(async () => {
    const prisma = getPrisma();
    const hospital = await prisma.hospital.findFirst({
      where: { id: { equals: String(id), mode: "insensitive" } },
      include: {
        facilities: true,
        beds: { include: { category: true } },
        doctors: { include: { specialization: true } }
      }
    });

    if (!hospital) return null;

    return {
      ...formatHospital(hospital),
      doctors: (hospital.doctors || []).map(d => ({
        id: d.id,
        cityId: hospital.cityId,
        hospitalId: d.hospitalId,
        name: d.name,
        specialty: d.specialization?.name || "General Medicine",
        qualification: d.qualification,
        department: d.department,
        workingHours: d.workingHours,
        distanceKm: d.distanceKm,
        status: d.status
      }))
    };
  });
}

async function listBedAvailability({ city = "bengaluru", type = "All", availability = "All" } = {}) {
  return withDb(async () => {
    const prisma = getPrisma();
    const where = {
      hospital: {
        cityId: { equals: String(city), mode: "insensitive" }
      }
    };

    if (type && type !== "All") {
      const mappedCode = LABEL_TO_BED_CODE[String(type).toLowerCase()];
      if (!mappedCode) {
        return [];
      }
      where.category = { code: mappedCode };
    }

    const rows = await prisma.bedAvailability.findMany({
      where,
      orderBy: [{ hospital: { distanceKm: "asc" } }, { category: { code: "asc" } }],
      include: {
        hospital: true,
        category: true
      }
    });

    const records = rows.map(row => {
      const total = row.totalCapacity;
      const avail = row.availableBeds;
      const occupancyPercent = total > 0 ? Math.round(((total - avail) / total) * 100) : 100;
      const status = avail === 0 ? "Unavailable" : avail <= 3 ? "Limited" : "Available";

      return {
        hospitalId: row.hospitalId,
        hospitalName: row.hospital.name,
        category: BED_CODE_TO_LABEL[row.category.code] || row.category.code,
        available: avail,
        total,
        occupied: Math.max(0, total - avail),
        occupancyPercent,
        status,
        distanceKm: row.hospital.distanceKm,
        phone: row.hospital.phone,
        lastUpdated: formatUpdatedAt(row.updatedAt)
      };
    });

    if (availability && availability !== "All") {
      return records.filter(r => r.status.toLowerCase() === String(availability).toLowerCase());
    }

    return records;
  });
}

async function updateBedAvailability({ hospitalId, beds, changedByUserId = null }) {
  return withDb(async () => {
    const prisma = getPrisma();

    return prisma.$transaction(async tx => {
      const hospital = await tx.hospital.findFirst({
        where: { id: { equals: String(hospitalId), mode: "insensitive" } }
      });

      if (!hospital) {
        return null;
      }

      const categories = await tx.bedCategory.findMany();
      const catByCode = new Map(categories.map(c => [c.code, c]));

      for (const [catKey, counts] of Object.entries(beds)) {
        if (!Array.isArray(counts) || counts.length < 2) {
          throw new AppError(`Invalid bed counts format for category '${catKey}'.`, 400);
        }

        const code = LABEL_TO_BED_CODE[String(catKey).trim().toLowerCase()];
        const category = code ? catByCode.get(code) : null;
        if (!category) {
          throw new AppError(`Unknown bed category '${catKey}'.`, 400);
        }

        const availableBeds = Number(counts[0]);
        const totalCapacity = Number(counts[1]);
        if (!Number.isInteger(availableBeds) || !Number.isInteger(totalCapacity) || availableBeds < 0 || totalCapacity < 0 || availableBeds > totalCapacity) {
          throw new AppError(`Invalid bed capacity values for '${catKey}'.`, 400);
        }

        const occupiedBeds = totalCapacity - availableBeds;

        await tx.bedAvailability.upsert({
          where: {
            hospitalId_categoryId: {
              hospitalId: hospital.id,
              categoryId: category.id
            }
          },
          update: {
            availableBeds,
            totalCapacity,
            occupiedBeds,
            updatedByUserId: changedByUserId
          },
          create: {
            hospitalId: hospital.id,
            categoryId: category.id,
            availableBeds,
            totalCapacity,
            occupiedBeds,
            updatedByUserId: changedByUserId
          }
        });

        await tx.bedAvailabilityHistory.create({
          data: {
            hospitalId: hospital.id,
            categoryId: category.id,
            availableBeds,
            totalCapacity,
            occupiedBeds,
            changedByUserId
          }
        });
      }

      const updatedHospital = await tx.hospital.update({
        where: { id: hospital.id },
        data: { updatedAt: new Date() },
        include: { beds: { include: { category: true } } }
      });

      return {
        hospitalId: updatedHospital.id,
        name: updatedHospital.name,
        beds: formatBedsMap(updatedHospital.beds),
        updated: formatUpdatedAt(updatedHospital.updatedAt)
      };
    });
  });
}

module.exports = {
  listHospitals,
  getHospitalById,
  listBedAvailability,
  updateBedAvailability
};
