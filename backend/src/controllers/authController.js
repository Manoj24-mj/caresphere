const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { success, error } = require("../utils/response");
const { recordAudit } = require("../middleware/audit");
const { getJwtSecret, getJwtExpiresIn } = require("../config/jwt");
const userRepository = require("../repositories/userRepository");

/**
 * Register User
 * POST /api/auth/register
 * Security: Public registration always assigns PATIENT regardless of client input.
 */
async function register(req, res, next) {
  try {
    const { email, mobile, password, fullName, address, pinCode, cityId = "bengaluru", gender } = req.body || {};

    if (!mobile || !password || !fullName || !address) {
      return error(res, "Missing required fields: mobile, password, fullName, address are required.", 400);
    }

    if (typeof password !== "string" || password.length < 6) {
      return error(res, "Password must be at least 6 characters.", 400);
    }

    const existing = await userRepository.findDuplicateUser({ mobile, email });
    if (existing) {
      return error(res, "A user with this mobile number or email already exists.", 409);
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const newUser = await userRepository.createPatientAccount({
      email,
      mobile,
      passwordHash,
      cityId,
      fullName,
      address,
      pinCode,
      gender
    });

    const token = jwt.sign(
      {
        id: newUser.id,
        role: newUser.role,
        mobile: newUser.mobile,
        cityId: newUser.cityId,
        tv: newUser.tokenVersion ?? 0,
        jti: crypto.randomUUID()
      },
      getJwtSecret(),
      { expiresIn: getJwtExpiresIn() }
    );

    await recordAudit(newUser.id, "USER_REGISTER", "USER", newUser.id, req, { role: newUser.role });

    return success(res, {
      token,
      user: {
        id: newUser.id,
        email: newUser.email,
        mobile: newUser.mobile,
        role: newUser.role,
        cityId: newUser.cityId,
        isVerified: newUser.isVerified,
        privacyPolicyVersion: newUser.privacyPolicyVersion,
        privacyPolicyAcceptedAt: newUser.privacyPolicyAcceptedAt,
        createdAt: newUser.createdAt,
        profile: newUser.profile
      }
    }, "Account successfully created.", 201);
  } catch (err) {
    next(err);
  }
}

/**
 * Login User
 * POST /api/auth/login
 */
async function login(req, res, next) {
  try {
    const { identifier, mobile, email, password } = req.body || {};
    const loginIdentifier = identifier || mobile || email;

    if (!loginIdentifier || !password) {
      return error(res, "Mobile/email identifier and password are required.", 400);
    }

    const userRecord = await userRepository.findByMobileOrEmail(loginIdentifier);
    if (!userRecord) {
      return error(res, "Invalid credentials.", 401);
    }

    const isMatch = await bcrypt.compare(String(password), userRecord.passwordHash);
    if (!isMatch) {
      return error(res, "Invalid credentials.", 401);
    }

    const token = jwt.sign(
      {
        id: userRecord.id,
        role: userRecord.role,
        mobile: userRecord.mobile,
        cityId: userRecord.cityId,
        tv: typeof userRecord.tokenVersion === "number" ? userRecord.tokenVersion : 0,
        jti: crypto.randomUUID()
      },
      getJwtSecret(),
      { expiresIn: getJwtExpiresIn() }
    );

    await recordAudit(userRecord.id, "USER_LOGIN", "USER", userRecord.id, req);

    const user = userRepository.formatUser(userRecord);
    return success(res, {
      token,
      user: {
        id: user.id,
        email: user.email,
        mobile: user.mobile,
        role: user.role,
        cityId: user.cityId,
        isVerified: user.isVerified,
        privacyPolicyVersion: user.privacyPolicyVersion,
        privacyPolicyAcceptedAt: user.privacyPolicyAcceptedAt,
        createdAt: user.createdAt,
        profile: user.profile
      }
    }, "Login successful.");
  } catch (err) {
    next(err);
  }
}

/**
 * Get Authenticated User Profile
 * GET /api/auth/me
 */
async function me(req, res, next) {
  try {
    const user = await userRepository.findById(req.user.id);
    if (!user) {
      return error(res, "User profile not found.", 404);
    }

    return success(res, {
      id: user.id,
      email: user.email,
      mobile: user.mobile,
      role: user.role,
      cityId: user.cityId,
      isVerified: user.isVerified,
      privacyPolicyVersion: user.privacyPolicyVersion,
      privacyPolicyAcceptedAt: user.privacyPolicyAcceptedAt,
      createdAt: user.createdAt,
      profile: user.profile
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Logout — revokes all existing sessions for the user by rotating server-side tokenVersion
 * POST /api/auth/logout
 */
async function logout(req, res, next) {
  try {
    if (req.user?.id) {
      await userRepository.incrementTokenVersion(req.user.id);
      await recordAudit(req.user.id, "USER_LOGOUT", "USER", req.user.id, req);
    }
    return success(res, { sessionRevoked: true }, "Logged out successfully.");
  } catch (err) {
    next(err);
  }
}

module.exports = {
  register,
  login,
  me,
  logout
};
