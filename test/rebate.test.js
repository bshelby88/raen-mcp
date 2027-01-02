// Unit tests for the gateway's free-first-call charge-and-rebate (ARC-112).
// Run: node --test test/rebate.test.js
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { maybeRebateFirstCall, rebateConfig, __resetRebateState } from "../src/rebate.js";

const ENV_KEYS = ["REBATER_URL", "REBATER_SHARED_SECRET", "X402_COLLECTOR_KEY", "REBATES_ENABLED", "FREE_FIRST_CALL", "REBATE_DAILY_CAP", "FREE_CALL_COOLDOWN_MS"];
const saved = {};
for (const k of ENV_KEYS) saved[k] = process.env[k];

const PAYER = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";

function mockFetch(handler) {
  const calls = [];
  const fn = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url, opts, body });
    return handler(url, opts, body, calls.length);
  };
  return { fn, calls };
}

beforeEach(() => {
  __resetRebateState();
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.REBATER_URL = "https://rebater.test";
  process.env.REBATER_SHARED_SECRET = "test-secret";
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function jsonResponse(status, obj) {
  return { ok: status >= 200 && status < 300, status, json: async () => obj };
}

test("disabled when REBATER_URL is absent (no fetch, no side effect)", async () => {
  delete process.env.REBATER_URL;
  const { fn, calls } = mockFetch(() => jsonResponse(200, { ok: true }));
  const r = await maybeRebateFirstCall({ payer: PAYER, amountUsd: 0.005, toolName: "raen_law_lookup", fetchImpl: fn });
  assert.equal(r.ok, false);
  assert.equal(r.skipped, "disabled");
  assert.equal(calls.length, 0);
});

test("first settled call -> POST /rebate with payer, amount, service and settle tx", async () => {
  const { fn, calls } = mockFetch(() => jsonResponse(200, { ok: true, rebate_tx: "0xtx1" }));
  const r = await maybeRebateFirstCall({ payer: PAYER, amountUsd: 0.005, settleTx: "0xsettle1", toolName: "raen_law_lookup", fetchImpl: fn });
  assert.equal(r.ok, true);
  assert.equal(r.rebateTx, "0xtx1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://rebater.test/rebate");
  assert.equal(calls[0].opts.method, "POST");
  assert.equal(calls[0].opts.headers["x-collector-key"], "test-secret");
  assert.deepEqual(calls[0].body, { payer: PAYER.toLowerCase(), amount_usd: 0.005, service: "raen-mcp-gateway", settle_tx: "0xsettle1" });
});

test("same wallet is not rebated twice inside the cooldown", async () => {
  const { fn, calls } = mockFetch(() => jsonResponse(200, { ok: true, rebate_tx: "0xtx1" }));
  const a = await maybeRebateFirstCall({ payer: PAYER, amountUsd: 0.005, toolName: "t", fetchImpl: fn });
  const b = await maybeRebateFirstCall({ payer: PAYER.toLowerCase(), amountUsd: 0.005, toolName: "t", fetchImpl: fn });
  assert.equal(a.ok, true);
  assert.equal(b.ok, false);
  assert.equal(b.skipped, "cooldown");
  assert.equal(calls.length, 1);
});

test("a different wallet still gets its own first-call rebate", async () => {
  const { fn, calls } = mockFetch(() => jsonResponse(200, { ok: true, rebate_tx: "0xtx" }));
  await maybeRebateFirstCall({ payer: PAYER, amountUsd: 0.005, toolName: "t", fetchImpl: fn });
  const b = await maybeRebateFirstCall({ payer: "0x1111111111111111111111111111111111111111", amountUsd: 0.01, toolName: "t", fetchImpl: fn });
  assert.equal(b.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.amount_usd, 0.01);
});

test("rebater error -> not marked rebated, a later call retries", async () => {
  let n = 0;
  const { fn, calls } = mockFetch(() => {
    n += 1;
    return n === 1 ? jsonResponse(502, { ok: false, error: "rpc down" }) : jsonResponse(200, { ok: true, rebate_tx: "0xtx2" });
  });
  const a = await maybeRebateFirstCall({ payer: PAYER, amountUsd: 0.005, toolName: "t", fetchImpl: fn });
  assert.equal(a.ok, false);
  assert.equal(a.status, 502);
  const b = await maybeRebateFirstCall({ payer: PAYER, amountUsd: 0.005, toolName: "t", fetchImpl: fn });
  assert.equal(b.ok, true);
  assert.equal(calls.length, 2);
});

test("network throw is swallowed and reported as a failed result", async () => {
  const { fn } = mockFetch(() => { throw new Error("ECONNREFUSED"); });
  const r = await maybeRebateFirstCall({ payer: PAYER, amountUsd: 0.005, toolName: "t", fetchImpl: fn });
  assert.equal(r.ok, false);
  assert.match(r.error, /ECONNREFUSED/);
});

test("REBATES_ENABLED=false is a kill switch", async () => {
  process.env.REBATES_ENABLED = "false";
  const { fn, calls } = mockFetch(() => jsonResponse(200, { ok: true }));
  const r = await maybeRebateFirstCall({ payer: PAYER, amountUsd: 0.005, toolName: "t", fetchImpl: fn });
  assert.equal(r.skipped, "disabled");
  assert.equal(calls.length, 0);
});

test("FREE_FIRST_CALL=false disables the entitlement", async () => {
  process.env.FREE_FIRST_CALL = "false";
  const { fn, calls } = mockFetch(() => jsonResponse(200, { ok: true }));
  const r = await maybeRebateFirstCall({ payer: PAYER, amountUsd: 0.005, toolName: "t", fetchImpl: fn });
  assert.equal(r.skipped, "disabled");
  assert.equal(calls.length, 0);
});

test("daily cap stops further rebates", async () => {
  process.env.REBATE_DAILY_CAP = "2";
  const { fn, calls } = mockFetch(() => jsonResponse(200, { ok: true, rebate_tx: "0xtx" }));
  const w = (i) => "0x" + String(i).padStart(40, "a");
  const r1 = await maybeRebateFirstCall({ payer: w(1), amountUsd: 0.005, toolName: "t", fetchImpl: fn });
  const r2 = await maybeRebateFirstCall({ payer: w(2), amountUsd: 0.005, toolName: "t", fetchImpl: fn });
  const r3 = await maybeRebateFirstCall({ payer: w(3), amountUsd: 0.005, toolName: "t", fetchImpl: fn });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r3.ok, false);
  assert.equal(r3.skipped, "daily_cap");
  assert.equal(calls.length, 2);
});

test("invalid payer address and out-of-range amount are skipped without fetch", async () => {
  const { fn, calls } = mockFetch(() => jsonResponse(200, { ok: true }));
  const bad = await maybeRebateFirstCall({ payer: "not-an-address", amountUsd: 0.005, toolName: "t", fetchImpl: fn });
  assert.equal(bad.skipped, "no_payer");
  const big = await maybeRebateFirstCall({ payer: PAYER, amountUsd: 5, toolName: "t", fetchImpl: fn });
  assert.equal(big.skipped, "amount_out_of_range");
  assert.equal(calls.length, 0);
});

test("rebateConfig reads the env and defaults to 100/day, 30-day cooldown", () => {
  const cfg = rebateConfig();
  assert.equal(cfg.url, "https://rebater.test");
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.dailyCap, 100);
  assert.equal(cfg.cooldownMs, 30 * 24 * 3600 * 1000);
});

test("rebater 200 without rebate_tx (deduped) is not logged or counted as a refund", async () => {
  process.env.REBATE_DAILY_CAP = "1";
  const logs = [];
  const orig = console.log;
  console.log = (...a) => logs.push(a.join(" "));
  try {
    const { fn, calls } = mockFetch(() => jsonResponse(200, { ok: true, deduped: true }));
    const a = await maybeRebateFirstCall({ payer: PAYER, amountUsd: 0.005, toolName: "t", fetchImpl: fn });
    assert.equal(a.ok, true);
    assert.equal(a.rebateTx, null);
    assert.equal(a.deduped, true);
    // the deduped answer must not consume the daily cap
    const b = await maybeRebateFirstCall({ payer: "0x1111111111111111111111111111111111111111", amountUsd: 0.005, toolName: "t", fetchImpl: fn });
    assert.equal(b.ok, true);
    assert.equal(calls.length, 2);
  } finally {
    console.log = orig;
  }
  assert.equal(logs.filter((l) => l.includes("first call refunded")).length, 0);
  assert.equal(logs.filter((l) => l.includes("no refund sent")).length, 2);
});
