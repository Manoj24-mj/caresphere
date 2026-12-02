const { getPrisma } = require("../config/database");
const { withDb } = require("../utils/errors");

function mapAmbulanceStatusToApi(dbStatus) {
  if (dbStatus === "AVAILABLE") return "AVAILABLE";
  if (dbStatus === "ON_TRIP" || dbStatus === "MAINTENANCE") return "LIMITED";
  if (dbStatus === "OFFLINE") return "UNAVAILABLE";
  return dbStatus;
}

function mapApiStatusFilterToDb(apiStatus) {
  const upper = String(apiStatus).toUpperCase();
  if (upper === "AVAILABLE") return { equals: "AVAILABLE" };
  if (upper === "LIMITED") return { in: ["ON_TRIP", "MAINTENANCE"] };
  if (upper === "UNAVAILABLE" || upper === "OFFLINE") return { equals: "OFFLINE" };
  if (["ON_TRIP", "MAINTENANCE"].includes(upper)) return { equals: upper };
  return null;
}

function formatAmbulance(row) {
  return {
    id: row.id,
    cityId: row.cityId,
    provider: row.provider?.name || "Emergency Response Network",
    phone: row.provider?.phone || "+91 80 2200 1080",
    type: row.type,
    distanceKm: row.distanceKm,
    etaMinutes: row.etaMinutes,
    status: mapAmbulanceStatusToApi(row.status)
  };
}

function formatDispatchRequest(reqRow) {
  return {
    id: reqRow.id,
    patientId: reqRow.patientId || null,
    patientName: reqRow.patientName || "Emergency Patient",
    pickup: reqRow.pickupAddress,
    emergencyType: reqRow.emergencyType,
    contact: reqRow.contactPhone,
    destination: reqRow.destinationHospital?.name || "District General Hospital",
    notes: reqRow.notes || null,
    ambulance: reqRow.ambulance
      ? {
          id: reqRow.ambulance.id,
          provider: reqRow.ambulance.provider?.name || "Emergency Response Network",
          phone: reqRow.ambulance.provider?.phone || "+91 80 2200 1080",
          type: reqRow.ambulance.type,
          etaMinutes: reqRow.ambulance.etaMinutes
        }
      : null,
    status: reqRow.status,
    requestedAt: reqRow.requestedAt.toISOString()
  };
}

async function listAmbulances({ city = "bengaluru", type = "All", status = "All" } = {}) {
  return withDb(async () => {
    const prisma = getPrisma();
    const where = {
      cityId: { equals: String(city), mode: "insensitive" }
    };

    if (type && type !== "All") {
      where.type = String(type).toUpperCase();
    }

    if (status && status !== "All") {
      const mapped = mapApiStatusFilterToDb(status);
      if (!mapped) return [];
      where.status = mapped;
    }

    const units = await prisma.ambulance.findMany({
      where,
      orderBy: { etaMinutes: "asc" },
      include: { provider: true }
    });

    return units.map(formatAmbulance);
  });
}

async function createDispatchRequest({
  patientId = null,
  pickup,
  emergencyType,
  contact,
  destination,
  patientName,
  notes
}) {
  return withDb(async () => {
    const prisma = getPrisma();

    return prisma.$transaction(async tx => {
      let assignedUnit = await tx.ambulance.findFirst({
        where: { status: "AVAILABLE" },
        orderBy: { etaMinutes: "asc" },
        include: { provider: true }
      });

      if (!assignedUnit) {
        assignedUnit = await tx.ambulance.findFirst({
          orderBy: { etaMinutes: "asc" },
          include: { provider: true }
        });
      }

      let destHospital = null;
      if (destination) {
        destHospital = await tx.hospital.findFirst({
          where: {
            OR: [
              { id: { equals: String(destination), mode: "insensitive" } },
              { name: { contains: String(destination), mode: "insensitive" } }
            ]
          }
        });
      }

      const created = await tx.ambulanceRequest.create({
        data: {
          patientId: patientId || null,
          ambulanceId: assignedUnit?.id || null,
          destinationHospitalId: destHospital?.id || null,
          pickupAddress: String(pickup),
          emergencyType: emergencyType ? String(emergencyType) : "Medical emergency",
          contactPhone: String(contact),
          patientName: patientName ? String(patientName) : "Emergency Patient",
          notes: notes ? String(notes) : null,
          status: "DISPATCHED"
        },
        include: {
          ambulance: { include: { provider: true } },
          destinationHospital: true
        }
      });

      const formatted = formatDispatchRequest(created);
      if (!destHospital && destination) {
        formatted.destination = String(destination);
      }
      return formatted;
    });
  });
}

async function getDispatchTrackingById(id) {
  return withDb(async () => {
    const prisma = getPrisma();
    const row = await prisma.ambulanceRequest.findUnique({
      where: { id: String(id) },
      include: {
        ambulance: { include: { provider: true } },
        destinationHospital: true
      }
    });

    if (!row) return null;
    return formatDispatchRequest(row);
  });
}

module.exports = {
  listAmbulances,
  createDispatchRequest,
  getDispatchTrackingById
};
