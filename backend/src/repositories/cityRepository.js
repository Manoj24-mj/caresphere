const { getPrisma } = require("../config/database");
const { withDb } = require("../utils/errors");

function formatCity(city) {
  const hospitalCount = (city.hospitals || []).length;
  const bedCount = (city.hospitals || []).reduce(
    (sum, h) => sum + (h.beds || []).reduce((bSum, b) => bSum + (b.availableBeds || 0), 0),
    0
  );
  const doctorCount = (city.hospitals || []).reduce(
    (sum, h) => sum + (h._count?.doctors || 0),
    0
  );
  const ambulanceCount = city._count?.ambulances || 0;

  return {
    id: city.id,
    name: city.name,
    state: city.state,
    district: city.district,
    status: city.status,
    latitude: city.latitude,
    longitude: city.longitude,
    hospitalCount,
    bedCount,
    doctorCount,
    ambulanceCount
  };
}

async function listCities({ status } = {}) {
  return withDb(async () => {
    const prisma = getPrisma();
    const where = status
      ? { status: { equals: String(status), mode: "insensitive" } }
      : undefined;

    const cities = await prisma.city.findMany({
      where,
      orderBy: [{ status: "asc" }, { name: "asc" }],
      include: {
        hospitals: {
          include: {
            beds: true,
            _count: { select: { doctors: true } }
          }
        },
        _count: { select: { ambulances: true } }
      }
    });

    return cities.map(formatCity);
  });
}

async function getCityById(cityId) {
  return withDb(async () => {
    const prisma = getPrisma();
    const city = await prisma.city.findFirst({
      where: { id: { equals: String(cityId), mode: "insensitive" } },
      include: {
        hospitals: {
          include: {
            beds: true,
            _count: { select: { doctors: true } }
          }
        },
        _count: { select: { ambulances: true } }
      }
    });

    if (!city) return null;

    const formatted = formatCity(city);
    return {
      id: formatted.id,
      name: formatted.name,
      state: formatted.state,
      district: formatted.district,
      status: formatted.status,
      latitude: formatted.latitude,
      longitude: formatted.longitude,
      summary: {
        hospitalCount: formatted.hospitalCount,
        doctorCount: formatted.doctorCount,
        ambulanceCount: formatted.ambulanceCount,
        activeNode: formatted.status === "active"
      }
    };
  });
}

module.exports = {
  listCities,
  getCityById
};
