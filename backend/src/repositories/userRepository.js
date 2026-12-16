const bcrypt = require("bcryptjs");
const { getPrisma } = require("../config/database");
const { AppError, withDb } = require("../utils/errors");
const { normalizeMobileNumber } = require("../services/otpService");

const EMAIL_FORMAT_REGEX =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

/**
 * Trims, lowercases, and validates registration email addresses consistently across providers (including Gmail).
 */
function normalizeAndValidateEmail(raw, { required = true } = {}) {
  const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!normalized) {
    if (!required) {
      return { valid: true, normalized: null };
    }
    return {
      valid: false,
      statusCode: 400,
      code: "EMAIL_REQUIRED",
      reason: "Email address is required."
    };
  }

  if (normalized.length > 150 || normalized.includes("..") || !EMAIL_FORMAT_REGEX.test(normalized)) {
    return {
      valid: false,
      statusCode: 400,
      code: "INVALID_EMAIL",
      reason: "Please enter a valid email address (e.g. name@gmail.com)."
    };
  }

  return { valid: true, normalized };
}

function formatUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    mobile: user.mobile,
    role: user.role,
    cityId: user.cityId,
    isVerified: user.isVerified,
    tokenVersion: typeof user.tokenVersion === "number" ? user.tokenVersion : 0,
    privacyPolicyVersion: user.privacyPolicyVersion || null,
    privacyPolicyAcceptedAt: user.privacyPolicyAcceptedAt ? user.privacyPolicyAcceptedAt.toISOString() : null,
    createdAt: user.createdAt ? user.createdAt.toISOString() : null,
    profile: user.profile
      ? {
          fullName: user.profile.fullName,
          dateOfBirth: user.profile.dateOfBirth ? user.profile.dateOfBirth.toISOString().slice(0, 10) : null,
          gender: user.profile.gender,
          address: user.profile.address,
          pinCode: user.profile.pinCode,
          preferredLanguage: user.profile.preferredLanguage,
          appPreferences: user.profile.appPreferences || null
        }
      : null
  };
}

async function findByMobileOrEmail(identifier) {
  return withDb(async () => {
    const prisma = getPrisma();
    const key = String(identifier).trim();
    const norm = normalizeMobileNumber(key);
    const mobileCandidates = norm.valid ? Array.from(new Set([key, ...norm.candidates])) : [key];
    return prisma.user.findFirst({
      where: {
        OR: [
          { mobile: { in: mobileCandidates } },
          { email: { equals: key, mode: "insensitive" } }
        ]
      },
      include: { profile: true }
    });
  });
}

async function findByMobileCandidates(mobile) {
  const norm = normalizeMobileNumber(mobile);
  if (!norm.valid) return null;
  return withDb(async () => {
    const prisma = getPrisma();
    return prisma.user.findFirst({
      where: {
        mobile: { in: norm.candidates }
      },
      include: { profile: true }
    });
  });
}

async function findDuplicateUser({ mobile, email }) {
  return withDb(async () => {
    const prisma = getPrisma();
    const norm = normalizeMobileNumber(mobile);
    const mobileCandidates = norm.valid ? norm.candidates : [String(mobile).trim()];
    const orConditions = [{ mobile: { in: mobileCandidates } }];
    if (email) {
      orConditions.push({ email: { equals: String(email).trim(), mode: "insensitive" } });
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

async function createAccountWithRole({
  email,
  mobile,
  passwordHash,
  role = "PATIENT",
  cityId = "bengaluru",
  fullName,
  address,
  pinCode = "560001",
  gender = "Not specified",
  dateOfBirth = null,
  preferredLanguage = "en",
  bloodGroup = "O+",
  allergies = "None reported",
  chronicConditions = "None reported",
  emergencyContactName = "Not assigned",
  emergencyContactPhone = null,
  consentAccepted = false,
  privacyPolicyVersion = "2026-12-05-v1"
}) {
  return withDb(async () => {
    const prisma = getPrisma();
    const storedMobile = String(mobile).trim();
    const parsedDob = dateOfBirth ? new Date(`${String(dateOfBirth).trim()}T00:00:00Z`) : null;
    const safeDob = parsedDob && !Number.isNaN(parsedDob.getTime()) ? parsedDob : null;
    const normalizedEmail = email ? String(email).trim().toLowerCase() : null;

    try {
      return await prisma.$transaction(async tx => {
        let resolvedCityId = null;
        if (cityId) {
          const city = await tx.city.findFirst({
            where: { id: { equals: String(cityId), mode: "insensitive" } }
          });
          resolvedCityId = city ? city.id : null;
        }

        const created = await tx.user.create({
          data: {
            email: normalizedEmail,
            mobile: storedMobile,
            passwordHash,
            role,
            cityId: resolvedCityId,
            isVerified: true,
            ...(consentAccepted === true
              ? {
                  privacyPolicyVersion: String(privacyPolicyVersion || "2026-12-05-v1"),
                  privacyPolicyAcceptedAt: new Date()
                }
              : {}),
            profile: {
              create: {
                fullName: String(fullName).trim(),
                dateOfBirth: safeDob,
                gender: gender || "Not specified",
                address: String(address).trim(),
                pinCode: String(pinCode || "560001").trim(),
                preferredLanguage: ["en", "kn", "hi"].includes(preferredLanguage) ? preferredLanguage : "en"
              }
            },
            ...(role === "PATIENT"
              ? {
                  medicalProfile: {
                    create: {
                      bloodGroup: bloodGroup && bloodGroup !== "Unknown" ? String(bloodGroup) : "O+",
                      allergies: allergies || "None reported",
                      chronicConditions: chronicConditions || "None reported",
                      emergencyContactName: emergencyContactName || "Not assigned",
                      emergencyContactPhone: emergencyContactPhone ? String(emergencyContactPhone).trim() : storedMobile
                    }
                  }
                }
              : {})
          },
          include: { profile: true }
        });

        return formatUser(created);
      });
    } catch (err) {
      if (err && err.code === "P2002") {
        throw new AppError("An account with this mobile number or email already exists.", 409);
      }
      throw err;
    }
  });
}

async function createPatientAccount(params) {
  // Public self-registration strictly fixes role to PATIENT
  return createAccountWithRole({ ...params, role: "PATIENT" });
}

async function updateUserProfile(
  userId,
  { fullName, email, mobile, dateOfBirth, address, pinCode, preferredLanguage, gender, appPreferences }
) {
  return withDb(async () => {
    const prisma = getPrisma();

    return prisma.$transaction(async tx => {
      const user = await tx.user.findUnique({
        where: { id: String(userId) },
        include: { profile: true }
      });
      if (!user) return null;

      const userUpdate = {};
      if (email !== undefined) {
        const normalizedEmail = email === null || String(email).trim() === ""
          ? null
          : String(email).trim().toLowerCase();
        if (normalizedEmail !== null && normalizedEmail !== user.email) {
          const existingEmail = await tx.user.findFirst({
            where: {
              email: { equals: normalizedEmail, mode: "insensitive" },
              NOT: { id: user.id }
            }
          });
          if (existingEmail) {
            throw new AppError("This email address is already linked to another CareSphere account.", 409);
          }
        }
        userUpdate.email = normalizedEmail;
      }

      if (mobile !== undefined) {
        const normalizedMobile = String(mobile).trim();
        if (normalizedMobile && normalizedMobile !== user.mobile) {
          const norm = normalizeMobileNumber(normalizedMobile);
          const mobileCandidates = norm.valid ? norm.candidates : [normalizedMobile];
          const existingMobile = await tx.user.findFirst({
            where: {
              mobile: { in: mobileCandidates },
              NOT: { id: user.id }
            }
          });
          if (existingMobile) {
            throw new AppError("This mobile number is already linked to another CareSphere account.", 409);
          }
          userUpdate.mobile = normalizedMobile;
        }
      }

      if (Object.keys(userUpdate).length > 0) {
        await tx.user.update({
          where: { id: user.id },
          data: userUpdate
        });
      }

      if (!user.profile) {
        if (!fullName || !address) {
          throw new AppError("fullName and address are required to initialize profile.", 400);
        }
        await tx.userProfile.create({
          data: {
            userId: user.id,
            fullName: String(fullName).trim(),
            dateOfBirth: dateOfBirth !== undefined ? dateOfBirth : null,
            address: String(address).trim(),
            pinCode: String(pinCode || "560001").trim(),
            preferredLanguage: preferredLanguage || "en",
            gender: gender || "Not specified",
            ...(appPreferences !== undefined ? { appPreferences } : {})
          }
        });
      } else {
        const profileUpdate = {};
        if (fullName !== undefined) profileUpdate.fullName = String(fullName).trim();
        if (dateOfBirth !== undefined) profileUpdate.dateOfBirth = dateOfBirth;
        if (address !== undefined) profileUpdate.address = String(address).trim();
        if (pinCode !== undefined) profileUpdate.pinCode = String(pinCode).trim();
        if (preferredLanguage !== undefined) profileUpdate.preferredLanguage = String(preferredLanguage).trim();
        if (gender !== undefined) profileUpdate.gender = String(gender).trim() || "Not specified";
        if (appPreferences !== undefined) {
          const existing = user.profile.appPreferences && typeof user.profile.appPreferences === "object"
            ? user.profile.appPreferences
            : null;
          const existingTs = existing && existing.updatedAt ? Number(existing.updatedAt) || Date.parse(existing.updatedAt) || 0 : 0;
          const incomingTs = appPreferences && appPreferences.updatedAt ? Number(appPreferences.updatedAt) || Date.parse(appPreferences.updatedAt) || 0 : Date.now();
          if (!existing || incomingTs >= existingTs) {
            profileUpdate.appPreferences = {
              ...(existing || {}),
              ...appPreferences,
              updatedAt: incomingTs
            };
          }
        }

        if (Object.keys(profileUpdate).length > 0) {
          await tx.userProfile.update({
            where: { userId: user.id },
            data: profileUpdate
          });
        }
      }

      const refreshed = await tx.user.findUnique({
        where: { id: user.id },
        include: { profile: true }
      });
      return formatUser(refreshed);
    });
  });
}

async function changeUserPassword(userId, currentPassword, newPassword) {
  return withDb(async () => {
    const prisma = getPrisma();
    const user = await prisma.user.findUnique({
      where: { id: String(userId) }
    });
    if (!user) return null;

    const currentMatches = await bcrypt.compare(String(currentPassword), user.passwordHash);
    if (!currentMatches) {
      throw new AppError("Current password is incorrect.", 400);
    }

    const reusesCurrent = await bcrypt.compare(String(newPassword), user.passwordHash);
    if (reusesCurrent) {
      throw new AppError("New password must be different from your current password.", 400);
    }

    const passwordHash = await bcrypt.hash(String(newPassword), 10);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        tokenVersion: { increment: 1 }
      }
    });

    return true;
  });
}

async function resetPasswordById(userId, newPassword) {
  return withDb(async () => {
    const prisma = getPrisma();
    const user = await prisma.user.findUnique({
      where: { id: String(userId) }
    });
    if (!user) return null;

    const reusesCurrent = await bcrypt.compare(String(newPassword), user.passwordHash);
    if (reusesCurrent) {
      throw new AppError("New password must be different from your previous password.", 400);
    }

    const passwordHash = await bcrypt.hash(String(newPassword), 10);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        tokenVersion: { increment: 1 }
      }
    });

    return true;
  });
}

async function findAuthSessionById(id) {
  return withDb(async () => {
    const prisma = getPrisma();
    return prisma.user.findUnique({
      where: { id: String(id) },
      select: {
        id: true,
        role: true,
        isVerified: true,
        tokenVersion: true
      }
    });
  });
}

async function incrementTokenVersion(id) {
  return withDb(async () => {
    const prisma = getPrisma();
    return prisma.user.updateMany({
      where: { id: String(id) },
      data: { tokenVersion: { increment: 1 } }
    });
  });
}

async function recordPrivacyAcknowledgement(userId, version) {
  return withDb(async () => {
    const prisma = getPrisma();
    const updated = await prisma.user.update({
      where: { id: String(userId) },
      data: {
        privacyPolicyVersion: String(version),
        privacyPolicyAcceptedAt: new Date()
      },
      include: { profile: true }
    });
    return formatUser(updated);
  });
}

module.exports = {
  normalizeAndValidateEmail,
  formatUser,
  findByMobileOrEmail,
  findByMobileCandidates,
  findDuplicateUser,
  findById,
  findAuthSessionById,
  incrementTokenVersion,
  recordPrivacyAcknowledgement,
  createPatientAccount,
  createAccountWithRole,
  updateUserProfile,
  changeUserPassword,
  resetPasswordById
};
