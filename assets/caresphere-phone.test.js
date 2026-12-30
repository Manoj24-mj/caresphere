const { test } = require("node:test");
const assert = require("node:assert/strict");

const phone = require("./caresphere-phone.js");

test("accepts valid 10-digit Indian numbers", () => {
  const res = phone.normalizeIndianMobile("9535392188");
  assert.equal(res.valid, true);
  assert.equal(res.canonical, "+919535392188");
  assert.equal(res.tenDigits, "9535392188");
});

test("accepts valid +91-prefixed numbers", () => {
  const res = phone.normalizeIndianMobile("+919535392188");
  assert.equal(res.valid, true);
  assert.equal(res.canonical, "+919535392188");
});

test("accepts valid 91-prefixed numbers without plus", () => {
  const res = phone.normalizeIndianMobile("919535392188");
  assert.equal(res.valid, true);
  assert.equal(res.canonical, "+919535392188");
});

test("rejects 9-digit numbers", () => {
  assert.equal(phone.normalizeIndianMobile("953539218").valid, false);
});

test("rejects 11-digit local numbers", () => {
  assert.equal(phone.normalizeIndianMobile("95353921888").valid, false);
  assert.equal(phone.normalizeIndianMobile("+9195353921888").valid, false);
});

test("rejects invalid country codes", () => {
  assert.equal(phone.normalizeIndianMobile("+447911123456").valid, false);
  assert.equal(phone.normalizeIndianMobile("+14155552671").valid, false);
});

test("rejects numbers beginning with an invalid digit", () => {
  assert.equal(phone.normalizeIndianMobile("5535392188").valid, false);
  assert.equal(phone.normalizeIndianMobile("09535392188").valid, false);
  assert.equal(phone.normalizeIndianMobile("+915535392188").valid, false);
});

test("rejects duplicate country codes", () => {
  assert.equal(phone.normalizeIndianMobile("+91919535392188").valid, false);
  assert.equal(phone.normalizeIndianMobile("91919535392188").valid, false);
});

test("builds mobile candidates for E.164 canonical", () => {
  const candidates = phone.buildMobileCandidates("+919535392188");
  assert.ok(candidates.includes("+919535392188"));
  assert.ok(candidates.includes("9535392188"));
  assert.ok(candidates.includes("+919535392188"));
  assert.equal(new Set(candidates).size, candidates.length);
});
