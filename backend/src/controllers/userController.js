const { success, error } = require("../utils/response");
const userRepository = require("../repositories/userRepository");
const { recordAudit } = require("../middleware/audit");
const { normalizeIndianMobile } = require("../../../assets/caresphere-phone.js");

const ALLOWED_LANGUAGES = new Set(["en", "kn", "hi"]);
const ALLOWED_THEMES = new Set(["system", "light", "dark"]);
const ALLOWED_FONT_SIZES = new Set(["small", "default", "large"]);
const ALLOWED_DENSITIES = new Set(["comfortable", "compact"]);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PIN_REGEX = /^[0-9]{6}$/;
const PASSWORD_COMPLEXITY_REGEX = /^(?=.*[A-Za-z])(?=.*[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]).{8,128}$/;

function formatSafeUserResponse(user) {
  return {
    id: user.id,
    email: user.email,
    mobile: user.mobile,
    role: user.role,
    cityId: user.cityId,
    isVerified: user.isVerified,
    privacyPolicyVersion: user.privacyPolicyVersion || null,
    privacyPolicyAcceptedAt: user.privacyPolicyAcceptedAt || null,
    createdAt: user.createdAt,
    profile: user.profile
  };
}

function validateAndSanitizeProfileUpdates(body) {
  const payload = body && typeof body === "object" ? body : {};
  const updates = {};
  const updatedFields = [];

  if (payload.fullName !== undefined) {
    const trimmed = String(payload.fullName).trim();
    if (trimmed.length < 2 || trimmed.length > 120) {
      return { validationError: "Full name must be between 2 and 120 characters." };
    }
    updates.fullName = trimmed;
    updatedFields.push("fullName");
  }

  if (payload.email !== undefined) {
    if (payload.email === null || String(payload.email).trim() === "") {
      updates.email = null;
      updatedFields.push("email");
    } else {
      const normalized = String(payload.email).trim().toLowerCase();
      if (normalized.length > 254 || !EMAIL_REGEX.test(normalized)) {
        return { validationError: "Please provide a valid email address." };
      }
      updates.email = normalized;
      updatedFields.push("email");
    }
  }

  if (payload.mobile !== undefined) {
    const trimmed = String(payload.mobile).trim();
    const norm = normalizeIndianMobile(trimmed);
    if (!norm.valid) {
      return { validationError: "Please provide a valid 10-digit Indian mobile number (starting with 6-9), optionally with +91 or 91 country code." };
    }
    updates.mobile = norm.canonical;
    updatedFields.push("mobile");
  }

  if (payload.dateOfBirth !== undefined) {
    if (payload.dateOfBirth === null || String(payload.dateOfBirth).trim() === "") {
      updates.dateOfBirth = null;
      updatedFields.push("dateOfBirth");
    } else {
      const dobStr = String(payload.dateOfBirth).trim();
      const parsed = new Date(dobStr);
      const minDate = new Date("1900-01-01T00:00:00.000Z");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dobStr) || Number.isNaN(parsed.getTime()) || parsed > new Date() || parsed < minDate) {
        return { validationError: "Please provide a valid date of birth in the past (YYYY-MM-DD)." };
      }
      updates.dateOfBirth = parsed;
      updatedFields.push("dateOfBirth");
    }
  }

  if (payload.gender !== undefined) {
    const trimmed = String(payload.gender).trim();
    if (trimmed.length > 40) {
      return { validationError: "Gender must be 40 characters or fewer." };
    }
    updates.gender = trimmed || "Not specified";
    updatedFields.push("gender");
  }

  if (payload.address !== undefined) {
    const trimmed = String(payload.address).trim();
    if (!trimmed || trimmed.length > 500) {
      return { validationError: "Address must be between 1 and 500 characters." };
    }
    updates.address = trimmed;
    updatedFields.push("address");
  }

  if (payload.pinCode !== undefined) {
    const trimmed = String(payload.pinCode).trim();
    if (!PIN_REGEX.test(trimmed)) {
      return { validationError: "PIN code must be a valid 6-digit number." };
    }
    updates.pinCode = trimmed;
    updatedFields.push("pinCode");
  }

  if (payload.preferredLanguage !== undefined) {
    const normalizedLang = String(payload.preferredLanguage).trim().toLowerCase();
    if (!ALLOWED_LANGUAGES.has(normalizedLang)) {
      return { validationError: "Preferred language must be one of: en, kn, hi." };
    }
    updates.preferredLanguage = normalizedLang;
    updatedFields.push("preferredLanguage");
  }

  if (payload.appPreferences !== undefined) {
    if (!payload.appPreferences || typeof payload.appPreferences !== "object" || Array.isArray(payload.appPreferences)) {
      return { validationError: "appPreferences must be a valid object." };
    }
    const raw = payload.appPreferences;
    const sanitized = {};

    if (raw.theme !== undefined) {
      const t = String(raw.theme).trim().toLowerCase();
      if (!ALLOWED_THEMES.has(t)) {
        return { validationError: "Theme must be one of: system, light, dark." };
      }
      sanitized.theme = t;
    }
    if (raw.fontSize !== undefined) {
      const f = String(raw.fontSize).trim().toLowerCase();
      if (!ALLOWED_FONT_SIZES.has(f)) {
        return { validationError: "Font size must be one of: small, default, large." };
      }
      sanitized.fontSize = f;
    }
    if (raw.layoutDensity !== undefined) {
      const d = String(raw.layoutDensity).trim().toLowerCase();
      if (!ALLOWED_DENSITIES.has(d)) {
        return { validationError: "Layout density must be one of: comfortable, compact." };
      }
      sanitized.layoutDensity = d;
    }
    if (raw.highContrast !== undefined) {
      if (typeof raw.highContrast !== "boolean") {
        return { validationError: "highContrast must be a boolean." };
      }
      sanitized.highContrast = raw.highContrast;
    }
    if (raw.reducedMotion !== undefined) {
      if (typeof raw.reducedMotion !== "boolean") {
        return { validationError: "reducedMotion must be a boolean." };
      }
      sanitized.reducedMotion = raw.reducedMotion;
    }
    if (raw.notificationPreferences !== undefined) {
      if (!raw.notificationPreferences || typeof raw.notificationPreferences !== "object" || Array.isArray(raw.notificationPreferences)) {
        return { validationError: "notificationPreferences must be an object." };
      }
      const n = raw.notificationPreferences;
      const cleanNotifs = {};
      for (const k of ["appointmentReminders", "medicalRecordUpdates", "accountSecurityAlerts"]) {
        if (n[k] !== undefined) {
          if (typeof n[k] !== "boolean") {
            return { validationError: `notificationPreferences.${k} must be a boolean.` };
          }
          cleanNotifs[k] = n[k];
        }
      }
      sanitized.notificationPreferences = cleanNotifs;
    }
    if (raw.updatedAt !== undefined) {
      const ts = Number(raw.updatedAt) || Date.parse(raw.updatedAt);
      if (!Number.isFinite(ts) || ts < 0) {
        return { validationError: "appPreferences.updatedAt must be a valid timestamp." };
      }
      sanitized.updatedAt = ts;
    } else {
      sanitized.updatedAt = Date.now();
    }

    updates.appPreferences = sanitized;
    updatedFields.push("appPreferences");
  }

  return { updates, updatedFields };
}

/**
 * Get Current User Profile
 * GET /api/users/me (and GET /api/users/profile)
 */
async function getProfile(req, res, next) {
  try {
    const user = await userRepository.findById(req.user.id);
    if (!user) {
      return error(res, "User not found.", 404);
    }

    return success(res, formatSafeUserResponse(user));
  } catch (err) {
    next(err);
  }
}

/**
 * Update Current User Profile
 * PATCH /api/users/me (and PUT /api/users/profile)
 * Derives user identity strictly from req.user.id and ignores privileged fields such as role/id/userId.
 */
async function updateProfile(req, res, next) {
  try {
    const { updates, updatedFields, validationError } = validateAndSanitizeProfileUpdates(req.body);
    if (validationError) {
      return error(res, validationError, 400);
    }

    const updated = await userRepository.updateUserProfile(req.user.id, updates);
    if (!updated) {
      return error(res, "User not found.", 404);
    }

    if (updatedFields.length > 0) {
      await recordAudit(req.user.id, "USER_PROFILE_UPDATE", "USER", req.user.id, req, {
        updatedFields
      });
    }

    return success(res, formatSafeUserResponse(updated), "Profile updated successfully.");
  } catch (err) {
    next(err);
  }
}

/**
 * Change Authenticated User Password
 * PATCH /api/users/me/password
 */
async function changePassword(req, res, next) {
  try {
    const { currentPassword, newPassword } = req.body || {};

    if (typeof currentPassword !== "string" || currentPassword.length === 0) {
      return error(res, "Current password is required.", 400);
    }
    if (typeof newPassword !== "string" || !PASSWORD_COMPLEXITY_REGEX.test(newPassword)) {
      return error(
        res,
        "New password must be at least 8 characters and include at least one letter and one number or symbol.",
        400
      );
    }

    const updated = await userRepository.changeUserPassword(req.user.id, currentPassword, newPassword);
    if (!updated) {
      return error(res, "User not found.", 404);
    }

    await recordAudit(req.user.id, "USER_PASSWORD_CHANGE", "USER", req.user.id, req);

    return success(
      res,
      { passwordUpdated: true, sessionsRevoked: true },
      "Password updated and previous sessions revoked. Please sign in again."
    );
  } catch (err) {
    next(err);
  }
}

/**
 * Record Patient Privacy Policy Acknowledgement
 * POST /api/users/me/privacy-ack
 */
async function acknowledgePrivacyPolicy(req, res, next) {
  try {
    const version = String(req.body?.version || "2026-12-05-v1").trim().slice(0, 40);
    if (!version) {
      return error(res, "Privacy policy version is required.", 400);
    }

    const updated = await userRepository.recordPrivacyAcknowledgement(req.user.id, version);
    await recordAudit(req.user.id, "PRIVACY_POLICY_ACKNOWLEDGED", "PRIVACY_POLICY", version, req, {
      version
    });

    return success(res, formatSafeUserResponse(updated), "Privacy policy acknowledgement recorded.");
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getProfile,
  updateProfile,
  changePassword,
  acknowledgePrivacyPolicy
};
