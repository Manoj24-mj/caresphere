"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = process.env.JWT_SECRET || "caresphere-phone-test-secret-32chars-2026";

const { normalizeMobileNumber, createOtpService } = require("../src/services/otpService");
const shared = require("../../assets/caresphere-phone.js");

test("normalizeMobileNumber accepts valid 10-digit Indian numbers", () => {
  const res = normalizeMobileNumber("9535392188");
  assert.equal(res.valid, true);
  assert.equal(res.canonical, "+919535392188");
  assert.equal(res.tenDigits, "9535392188");
});

test("normalizeMobileNumber accepts valid +91-prefixed numbers", () => {
  const res = normalizeMobileNumber("+919535392188");
  assert.equal(res.valid, true);
  assert.equal(res.canonical, "+919535392188");
  assert.equal(res.tenDigits, "9535392188");
});

test("normalizeMobileNumber accepts valid 91-prefixed numbers without plus", () => {
  const res = normalizeMobileNumber("919535392188");
  assert.equal(res.valid, true);
  assert.equal(res.canonical, "+919535392188");
  assert.equal(res.tenDigits, "9535392188");
});

test("normalizeMobileNumber accepts separators and whitespace", () => {
  for (const input of ["+91 95353 92188", "91-95353-92188", "(953) 539-2188"]) {
    const res = normalizeMobileNumber(input);
    assert.equal(res.valid, true, `expected valid: ${input}`);
    assert.equal(res.canonical, "+919535392188");
  }
});

test("normalizeMobileNumber rejects 9-digit numbers", () => {
  const res = normalizeMobileNumber("953539218");
  assert.equal(res.valid, false);
});

test("normalizeMobileNumber rejects 11-digit local numbers", () => {
  assert.equal(normalizeMobileNumber("95353921888").valid, false);
  assert.equal(normalizeMobileNumber("+9195353921888").valid, false);
});

test("normalizeMobileNumber rejects invalid country codes", () => {
  assert.equal(normalizeMobileNumber("+447911123456").valid, false);
  assert.equal(normalizeMobileNumber("+14155552671").valid, false);
  assert.equal(normalizeMobileNumber("447911123456").valid, false);
});

test("normalizeMobileNumber rejects numbers beginning with an invalid digit", () => {
  assert.equal(normalizeMobileNumber("5535392188").valid, false);
  assert.equal(normalizeMobileNumber("09535392188").valid, false);
  assert.equal(normalizeMobileNumber("+915535392188").valid, false);
});

test("normalizeMobileNumber rejects duplicate country codes", () => {
  assert.equal(normalizeMobileNumber("+91919535392188").valid, false);
  assert.equal(normalizeMobileNumber("91919535392188").valid, false);
});

test("normalizeMobileNumber rejects malformed input", () => {
  for (const input of ["", "   ", "abcdefghij", "953539218a", null, undefined, 12345]) {
    assert.equal(normalizeMobileNumber(input).valid, false, `expected invalid: ${String(input)}`);
  }
});

test("shared asset matches backend normalizeMobileNumber", () => {
  const cases = ["9535392188", "+919535392188", "919535392188", "953539218", "95353921888", "+447911123456", "5535392188"];
  for (const input of cases) {
    assert.equal(shared.isValidIndianMobile(input), normalizeMobileNumber(input).valid, input);
    const backend = normalizeMobileNumber(input);
    const front = shared.normalizeIndianMobile(input);
    if (backend.valid) assert.equal(backend.canonical, front.canonical, input);
  }
});

test("OTP challenge and verification use the same normalized number across input formats", async () => {
  const svc = createOtpService({
    config: { configured: false, invalid: false, keyPrefix: "test:" },
    allowMemoryFallback: true
  });
  svc.resetForTest();

  const challenge = await svc.createOtpChallenge({ mobile: "9535392188" });
  assert.equal(challenge.ok, true);
  assert.equal(challenge.canonicalMobile, "+919535392188");

  // Verify using the +91-prefixed form; must resolve to the same canonical number.
  const verified = await svc.verifyOtpChallenge({
    challengeId: challenge.challengeId,
    mobile: "+919535392188",
    otp: challenge.otp
  });
  assert.equal(verified.ok, true);
  assert.equal(verified.canonicalMobile, "+919535392188");

  // OTP is single-use: replay must fail.
  const replay = await svc.verifyOtpChallenge({
    challengeId: challenge.challengeId,
    mobile: "919535392188",
    otp: challenge.otp
  });
  assert.equal(replay.ok, false);

  svc.resetForTest();
});

test("OTP rejects invalid Indian mobile formats at challenge creation", async () => {
  const svc = createOtpService({
    config: { configured: false, invalid: false, keyPrefix: "test:" },
    allowMemoryFallback: true
  });
  svc.resetForTest();

  for (const bad of ["953539218", "95353921888", "+447911123456", "5535392188"]) {
    const res = await svc.createOtpChallenge({ mobile: bad });
    assert.equal(res.ok, false, `expected rejection for ${bad}`);
    assert.equal(res.code, "INVALID_MOBILE");
  }

  svc.resetForTest();
});
