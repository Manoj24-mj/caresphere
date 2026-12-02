const { success, error } = require("../utils/response");
const userRepository = require("../repositories/userRepository");

/**
 * Get Current User Profile
 * GET /api/users/profile
 */
async function getProfile(req, res, next) {
  try {
    const user = await userRepository.findById(req.user.id);
    if (!user) {
      return error(res, "User not found.", 404);
    }

    return success(res, {
      id: user.id,
      email: user.email,
      mobile: user.mobile,
      role: user.role,
      cityId: user.cityId,
      profile: user.profile
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Update Current User Profile
 * PUT /api/users/profile
 */
async function updateProfile(req, res, next) {
  try {
    const { fullName, address, pinCode, preferredLanguage, gender } = req.body || {};

    const updated = await userRepository.updateUserProfile(req.user.id, {
      fullName,
      address,
      pinCode,
      preferredLanguage,
      gender
    });

    if (!updated) {
      return error(res, "User not found.", 404);
    }

    return success(res, {
      id: updated.id,
      email: updated.email,
      mobile: updated.mobile,
      role: updated.role,
      cityId: updated.cityId,
      profile: updated.profile
    }, "Profile updated successfully.");
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getProfile,
  updateProfile
};
