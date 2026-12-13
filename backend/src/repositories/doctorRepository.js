const { getPrisma } = require("../config/database");
const { AppError, withDb } = require("../utils/errors");
const { parsePaginationOptions } = require("../utils/pagination");

function formatDoctor(doc) {
  return {
    id: doc.id,
    cityId: doc.hospital?.cityId || "bengaluru",
    hospitalId: doc.hospitalId,
    facility: doc.hospital?.name || "District General Hospital",
    name: doc.name,
    specialty: doc.specialization?.name || "General Medicine",
    qualification: doc.qualification,
    department: doc.department,
    workingHours: doc.workingHours,
    distanceKm: doc.distanceKm,
    status: doc.status
  };
}

async function listDoctors({ city = "bengaluru", specialty = "All", query } = {}) {
  return withDb(async () => {
    const prisma = getPrisma();
    const where = {
      hospital: {
        cityId: { equals: String(city), mode: "insensitive" }
      }
    };

    if (specialty && specialty !== "All") {
      where.specialization = {
        name: { contains: String(specialty), mode: "insensitive" }
      };
    }

    if (query) {
      const q = String(query);
      where.OR = [
        { name: { contains: q, mode: "insensitive" } },
        { department: { contains: q, mode: "insensitive" } },
        { specialization: { name: { contains: q, mode: "insensitive" } } }
      ];
    }

    const doctors = await prisma.doctor.findMany({
      where,
      orderBy: { distanceKm: "asc" },
      include: {
        hospital: true,
        specialization: true
      }
    });

    return doctors.map(formatDoctor);
  });
}

async function getDoctorById(id) {
  return withDb(async () => {
    const prisma = getPrisma();
    const doctor = await prisma.doctor.findFirst({
      where: { id: { equals: String(id), mode: "insensitive" } },
      include: {
        hospital: true,
        specialization: true
      }
    });

    if (!doctor) return null;

    return {
      ...formatDoctor(doctor),
      hospital: doctor.hospital
        ? {
            id: doctor.hospital.id,
            name: doctor.hospital.name,
            address: doctor.hospital.address,
            phone: doctor.hospital.phone
          }
        : null
    };
  });
}

async function createAppointment({ patientId, doctorId, hospitalId, appointmentDate, timeSlot, reason }) {
  return withDb(async () => {
    const prisma = getPrisma();
    if (!patientId) {
      throw new AppError("Authentication required to submit an appointment request.", 401);
    }

    const cleanSlot = String(timeSlot || "").trim();
    if (!cleanSlot) {
      throw new AppError("A non-empty timeSlot is required.", 400);
    }

    const doctor = await prisma.doctor.findFirst({
      where: { id: { equals: String(doctorId), mode: "insensitive" } },
      include: { specialization: true, hospital: true }
    });

    if (!doctor) {
      return null;
    }

    const parsedDate = new Date(appointmentDate);
    if (Number.isNaN(parsedDate.getTime())) {
      throw new AppError("Valid appointmentDate is required.", 400);
    }

    const todayUtc = new Date();
    todayUtc.setUTCHours(0, 0, 0, 0);
    const requestedDayUtc = new Date(Date.UTC(parsedDate.getUTCFullYear(), parsedDate.getUTCMonth(), parsedDate.getUTCDate()));
    if (requestedDayUtc < todayUtc) {
      throw new AppError("appointmentDate cannot be in the past.", 400);
    }

    const resolvedHospitalId = hospitalId ? String(hospitalId).trim() : doctor.hospitalId;
    let resolvedHospitalName = doctor.hospital?.name || null;
    if (resolvedHospitalId && resolvedHospitalId !== doctor.hospitalId) {
      const hospital = await prisma.hospital.findUnique({ where: { id: resolvedHospitalId } });
      if (!hospital) {
        throw new AppError(`Hospital '${resolvedHospitalId}' not found.`, 404);
      }
      resolvedHospitalName = hospital.name;
    }

    const dayEndUtc = new Date(requestedDayUtc.getTime() + 24 * 60 * 60 * 1000);
    const duplicate = await prisma.appointmentRequest.findFirst({
      where: {
        patientId,
        doctorId: doctor.id,
        timeSlot: { equals: cleanSlot, mode: "insensitive" },
        appointmentDate: { gte: requestedDayUtc, lt: dayEndUtc },
        status: { in: ["PENDING", "CONFIRMED"] }
      }
    });
    if (duplicate) {
      throw new AppError("You already have an active appointment request for this doctor and time slot.", 409);
    }

    const created = await prisma.appointmentRequest.create({
      data: {
        patientId,
        doctorId: doctor.id,
        hospitalId: resolvedHospitalId,
        appointmentDate: requestedDayUtc,
        timeSlot: cleanSlot,
        reason: String(reason || "General Consultation").trim() || "General Consultation",
        status: "CONFIRMED"
      }
    });

    return {
      id: created.id,
      patientId: created.patientId,
      doctorId: created.doctorId,
      doctorName: doctor.name,
      specialty: doctor.specialization?.name || "General Medicine",
      hospitalId: created.hospitalId,
      hospitalName: resolvedHospitalName,
      appointmentDate: created.appointmentDate.toISOString(),
      timeSlot: created.timeSlot,
      reason: created.reason,
      status: created.status,
      createdAt: created.createdAt.toISOString()
    };
  });
}

async function listAppointmentsPaginated(patientId, options = {}) {
  return withDb(async () => {
    const { page, limit, skip } = parsePaginationOptions(options);
    const prisma = getPrisma();
    const [rows, total] = await Promise.all([
      prisma.appointmentRequest.findMany({
        where: { patientId },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip,
        take: limit,
        include: {
          doctor: { include: { specialization: true } },
          hospital: true
        }
      }),
      prisma.appointmentRequest.count({ where: { patientId } })
    ]);

    return {
      items: rows.map(row => ({
        id: row.id,
        patientId: row.patientId,
        doctorId: row.doctorId,
        doctorName: row.doctor?.name,
        specialty: row.doctor?.specialization?.name,
        hospitalId: row.hospitalId,
        hospitalName: row.hospital?.name,
        appointmentDate: row.appointmentDate.toISOString(),
        timeSlot: row.timeSlot,
        reason: row.reason,
        status: row.status,
        createdAt: row.createdAt.toISOString()
      })),
      pagination: {
        page,
        limit,
        total,
        returned: rows.length,
        hasMore: skip + rows.length < total
      }
    };
  });
}

async function listAppointmentsByPatient(patientId, options = {}) {
  const { items } = await listAppointmentsPaginated(patientId, options);
  return items;
}

module.exports = {
  listDoctors,
  getDoctorById,
  createAppointment,
  listAppointmentsPaginated,
  listAppointmentsByPatient
};
