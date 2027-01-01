// Unit tests for self-serve dev keys: stateless rak_ keys survive deploys.
// Run: node --test test/keys.test.js
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.KEYS_SIGNING_SECRET = "unit-test-secret";
process.env.MCP_GATEWAY_KEY = "master-gateway-key";
const { issueDevKey, verifyDevKey, isValidGatewayKey } = await import("../src/keys.js");

const DAY = 86400000;

test("issueDevKey returns a rak_ key that verifyDevKey accepts with a 30-day expiry", () => {
  const now = Date.now();
  const key = issueDevKey(now);
  assert.ok(key.startsWith("rak_"));
  assert.equal(key.split(".").length, 2);
  const data = verifyDevKey(key);
  assert.ok(data);
  assert.equal(data.exp - data.iat, 30 * DAY);
});

test("verifyDevKey rejects a tampered payload and a tampered signature", () => {
  const key = issueDevKey();
  const [head, sig] = key.slice(4).split(".");
  const forged = "rak_" + Buffer.from(JSON.stringify({ iat: Date.now(), exp: Date.now() + 99 * DAY })).toString("base64url") + "." + sig;
  assert.equal(verifyDevKey(forged), null);
  assert.equal(verifyDevKey("rak_" + head + "." + sig.slice(0, -2) + "AA"), null);
  assert.equal(verifyDevKey("rak_" + head + "." + sig + "x"), null);
});

test("verifyDevKey rejects an expired key", () => {
  const key = issueDevKey(Date.now() - 31 * DAY);
  assert.equal(verifyDevKey(key), null);
});

test("isValidGatewayKey accepts stateless keys and the master key, rejects garbage", () => {
  const key = issueDevKey();
  assert.equal(isValidGatewayKey(key), true);
  assert.equal(isValidGatewayKey("master-gateway-key"), true);
  assert.equal(isValidGatewayKey(""), false);
  assert.equal(isValidGatewayKey(undefined), false);
  assert.equal(isValidGatewayKey("rak_not-a-real-key"), false);
  // A verification-token shaped HMAC (domain "" instead of "devkey:") is not a key.
  assert.equal(isValidGatewayKey("rak_eyJlIjoidGVzdCJ9." + "A".repeat(43)), false);
});
