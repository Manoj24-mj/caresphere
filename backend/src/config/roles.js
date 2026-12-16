"use strict";

/**
 * Authoritative CareSphere database roles matching Prisma `enum UserRole`.
 * Unknown or missing roles are never silently downgraded to PATIENT.
 */
const USER_ROLES = Object.freeze([
  "PATIENT",
  "DOCTOR",
  "NURSE",
  "HOSPITAL_STAFF",
  "BLOOD_BANK_STAFF",
  "AMBULANCE_STAFF",
  "SUPPLIER",
  "GOVERNMENT",
  "ADMINISTRATOR"
]);

const VALID_USER_ROLES = new Set(USER_ROLES);

function normalizeValidUserRole(role) {
  if (typeof role !== "string") return null;
  const upper = role.trim().toUpperCase();
  return VALID_USER_ROLES.has(upper) ? upper : null;
}

function isValidUserRole(role) {
  return normalizeValidUserRole(role) !== null;
}

module.exports = {
  USER_ROLES,
  VALID_USER_ROLES,
  normalizeValidUserRole,
  isValidUserRole
};
