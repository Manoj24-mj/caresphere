/**
 * CareSphere Indian mobile number validator (shared frontend + backend).
 *
 * Indian mobile numbers:
 *   - Exactly 10 digits, first digit 6-9 (after removing any country code).
 *   - Optionally prefixed with country code +91 or 91.
 *   - Normalized to E.164: +91XXXXXXXXXX
 *
 * Accepted inputs:
 *   9535392188      (10 digits)
 *   +919535392188   (+91 country code)
 *   919535392188    (91 country code without plus)
 *
 * Rejected: 9 digits, 11-digit local, other country codes, numbers starting with 0-5,
 * duplicate country codes (+9191...), and malformed input.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.CareSpherePhone = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var TEN_DIGIT_LOCAL = /^[6-9]\d{9}$/;
  var COUNTRY_CODE = "91";

  function normalizeIndianMobile(raw) {
    if (raw === null || raw === undefined || typeof raw !== "string") {
      return { valid: false, reason: "Mobile number is required." };
    }

    var trimmed = raw.trim();
    if (!trimmed) {
      return { valid: false, reason: "Mobile number is required." };
    }

    // Strip spaces, hyphens, parentheses and dots used as visual separators.
    var compact = trimmed.replace(/[\s().-]/g, "");
    if (!compact) {
      return { valid: false, reason: "Please enter a valid Indian mobile number." };
    }

    var withoutPlus = compact.charAt(0) === "+" ? compact.slice(1) : compact;
    var digits = withoutPlus;

    // Country code 91 followed by exactly 10 digits (covers "+91..." and "91..." without plus).
    if (digits.length === 12 && digits.indexOf(COUNTRY_CODE) === 0) {
      var local = digits.slice(2);
      if (!TEN_DIGIT_LOCAL.test(local)) {
        return {
          valid: false,
          reason: "Enter a valid 10-digit Indian mobile number starting with 6, 7, 8 or 9."
        };
      }
      return { valid: true, canonical: "+91" + local, tenDigits: local, digits: digits };
    }

    // Plain 10-digit local number.
    if (digits.length === 10) {
      if (!TEN_DIGIT_LOCAL.test(digits)) {
        return {
          valid: false,
          reason: "Enter a valid 10-digit Indian mobile number starting with 6, 7, 8 or 9."
        };
      }
      return { valid: true, canonical: "+91" + digits, tenDigits: digits, digits: digits };
    }

    // 12 digits not starting with 91, or any other length: duplicate country code,
    // wrong country code, 11-digit local, 9-digit, etc.
    return {
      valid: false,
      reason: "Please enter a valid Indian mobile number: 10 digits starting with 6-9, optionally prefixed with +91 or 91."
    };
  }

  function isValidIndianMobile(raw) {
    return normalizeIndianMobile(raw).valid;
  }

  function maskedIndianMobile(canonical) {
    var digits = String(canonical || "").replace(/\D/g, "");
    if (digits.length < 4) return "****";
    return "*".repeat(Math.max(2, digits.length - 4)) + digits.slice(-4);
  }

  function buildMobileCandidates(canonical) {
    var digits = String(canonical || "").replace(/\D/g, "");
    if (!digits) return [];
    var candidates = [canonical, "+" + digits, digits];
    if (digits.length === 12 && digits.indexOf("91") === 0) {
      var local = digits.slice(2);
      candidates.push(local, "+91 " + local.slice(0, 5) + " " + local.slice(5), "+91-" + local);
    }
    return candidates.filter(function (c, i, arr) { return arr.indexOf(c) === i; });
  }

  return {
    normalizeIndianMobile: normalizeIndianMobile,
    isValidIndianMobile: isValidIndianMobile,
    maskedIndianMobile: maskedIndianMobile,
    buildMobileCandidates: buildMobileCandidates
  };
});
