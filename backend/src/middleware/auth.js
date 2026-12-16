const jwt = require("jsonwebtoken");
const { error } = require("../utils/response");
const { getJwtSecret } = require("../config/jwt");
const { normalizeValidUserRole } = require("../config/roles");
const userRepository = require("../repositories/userRepository");

function isTokenVersionValid(decoded, sessionUser) {
  if (!sessionUser) return false;
  const currentVersion = typeof sessionUser.tokenVersion === "number" ? sessionUser.tokenVersion : 0;
  if (typeof decoded.tv === "number") {
    return decoded.tv === currentVersion;
  }
  return currentVersion === 0;
}

function resolveSessionRoleState(decoded, sessionUser) {
  if (!sessionUser) return { ok: false, status: 401, message: "Authentication session has been revoked or expired. Please sign in again." };
  const dbRole = normalizeValidUserRole(sessionUser.role);
  if (!dbRole) {
    return {
      ok: false,
      status: 403,
      message: "Account role is missing or invalid. Please contact a CareSphere administrator."
    };
  }
  const tokenRole = normalizeValidUserRole(decoded?.role);
  if (!tokenRole || tokenRole !== dbRole) {
    return {
      ok: false,
      status: 401,
      message: "Authentication session role does not match your account. Please sign in again."
    };
  }
  return { ok: true, role: dbRole };
}

/**
 * Authentication Middleware: Validates Bearer JWT Token, server-side tokenVersion revocation, and authoritative DB role parity
 */
async function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return error(res, "Authentication required. Please provide a valid Bearer token.", 401);
  }

  const token = authHeader.split(" ")[1];
  let decoded;
  try {
    decoded = jwt.verify(token, getJwtSecret());
  } catch (err) {
    if (err.name === "TokenExpiredError") {
      return error(res, "Authentication token has expired. Please log in again.", 401);
    }
    return error(res, "Invalid authentication token.", 401);
  }

  try {
    const sessionUser = await userRepository.findAuthSessionById(decoded.id);
    if (!isTokenVersionValid(decoded, sessionUser)) {
      return error(res, "Authentication session has been revoked or expired. Please sign in again.", 401);
    }

    const roleCheck = resolveSessionRoleState(decoded, sessionUser);
    if (!roleCheck.ok) {
      return error(res, roleCheck.message, roleCheck.status);
    }

    req.user = {
      ...decoded,
      id: sessionUser.id,
      role: roleCheck.role,
      tv: sessionUser.tokenVersion
    };
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Optional Authentication: Attaches req.user if valid, non-revoked, role-consistent token is present, continues otherwise
 */
async function optionalAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.split(" ")[1];
    try {
      const decoded = jwt.verify(token, getJwtSecret());
      const sessionUser = await userRepository.findAuthSessionById(decoded.id);
      if (isTokenVersionValid(decoded, sessionUser)) {
        const roleCheck = resolveSessionRoleState(decoded, sessionUser);
        if (roleCheck.ok) {
          req.user = {
            ...decoded,
            id: sessionUser.id,
            role: roleCheck.role,
            tv: sessionUser.tokenVersion
          };
        }
      }
    } catch {
      // Ignore invalid/revoked/role-mismatched token in optional mode
    }
  }
  return next();
}

/**
 * Role-Based Access Control Middleware
 * @param  {...string} allowedRoles Roles permitted to access the route
 */
function authorizeRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return error(res, "Authentication required prior to permission check.", 401);
    }

    const normalizedUserRole = String(req.user.role || "").toUpperCase();
    const normalizedAllowed = allowedRoles.map(r => String(r).toUpperCase());

    if (!normalizedAllowed.includes(normalizedUserRole)) {
      return error(
        res,
        `Access denied. Role '${req.user.role}' is not authorized for this action. Required: [${allowedRoles.join(", ")}]`,
        403
      );
    }

    return next();
  };
}

module.exports = {
  authenticate,
  optionalAuth,
  authorizeRoles
};
