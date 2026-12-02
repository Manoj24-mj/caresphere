const { getPrisma } = require("../config/database");
const { AppError, withDb } = require("../utils/errors");

function formatUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    mobile: user.mobile,
    role: user.role,
    cityId: user.cityId,
    isVerified: user.isVerified,
    profile: user.profile
      ? {
          fullName: user.profile.fullName,
          dateOfBirth: user.profile.dateOfBirth ? user.profile.dateOfBirth.toISOString().slice(0, 10) : null,
          gender: user.profile.gender,
          address: user.profile.address,
          pinCode: user.profile.pinCode,
          preferredLanguage: user.profile.preferredLanguage
        }
      : null
  };
}

async function findByMobileOrEmail(identifier) {
  return withDb(async () => {
    const prisma = getPrisma();
    const key = String(identifier).trim();
    return prisma.user.findFirst({
      where: {
        OR: [{ mobile: key }, { email: key }]
      },
      include: { profile: true }
    });
  });
}

async function findDuplicateUser({ mobile, email }) {
  return withDb(async () => {
    const prisma = getPrisma();
    const orConditions = [{ mobile: String(mobile).trim() }];
    if (email) {
      orConditions.push({ email: String(email).trim() });
    }
    return prisma.user.findFirst({
      where: { OR: orConditions }
    });
  });
}

async function findById(id) {
  return withDb(async () => {
    const prisma = getPrisma();
    const user = await prisma.user.findUnique({
      where: { id: String(id) },
      include: { profile: true }
    });
    return formatUser(user);
  });
}

async function createPatientAccount({
  email,
  mobile,
  passwordHash,
  cityId = "bengaluru",
  fullName,
  address,
  pinCode = "560001",
  gender = "Not specified"
}) {
  return withDb(async () => {
    const prisma = getPrisma();

    return prisma.$transaction(async tx => {
      let resolvedCityId = null;
      if (cityId) {
        const city = await tx.city.findFirst({
          where: { id: { equals: String(cityId), mode: "insensitive" } }
        });
        resolvedCityId = city ? city.id : null;
      }

      const created = await tx.user.create({
        data: {
          email: email ? String(email).trim() : null,
          mobile: String(mobile).trim(),
          passwordHash,
          role: "PATIENT", // Public registration strictly fixed to PATIENT
          cityId: resolvedCityId,
          isVerified: true,
          profile: {
            create: {
              fullName: String(fullName).trim(),
              gender: gender || "Not specified",
              address: String(address).trim(),
              pinCode: String(pinCode || "560001").trim(),
              preferredLanguage: "en"
            }
          },
          medicalProfile: {
            create: {
              bloodGroup: "O+",
              allergies: "None reported",
              chronicConditions: "None reported",
              emergencyContactName: "Not assigned",
              emergencyContactPhone: String(mobile).trim()
            }
          }
        },
        include: { profile: true }
      });

      return formatUser(created);
    });
  });
}

async function updateUserProfile(userId, { fullName, address, pinCode, preferredLanguage, gender }) {
  return withDb(async () => {
    const prisma = getPrisma();

    const user = await prisma.user.findUnique({
      where: { id: String(userId) },
      include: { profile: true }
    });
    if (!user) return null;

    if (!user.profile) {
      if (!fullName || !address) {
        throw new AppError("fullName and address are required to initialize profile.", 400);
      }
      await prisma.userProfile.create({
        data: {
          userId: user.id,
          fullName: String(fullName),
          address: String(address),
          pinCode: String(pinCode || "560001"),
          preferredLanguage: preferredLanguage || "en",
          gender: gender || "Not specified"
        }
      });
    } else {
      const updateData = {};
      if (fullName) updateData.fullName = String(fullName);
      if (address) updateData.address = String(address);
      if (pinCode) updateData.pinCode = String(pinCode);
      if (preferredLanguage) updateData.preferredLanguage = String(preferredLanguage);
      if (gender) updateData.gender = String(gender);

      if (Object.keys(updateData).length > 0) {
        await prisma.userProfile.update({
          where: { userId: user.id },
          data: updateData
        });
      }
    }

    return findById(user.id);
  });
}

module.exports = {
  formatUser,
  findByMobileOrEmail,
  findDuplicateUser,
  findById,
  createPatientAccount,
  updateUserProfile
};
