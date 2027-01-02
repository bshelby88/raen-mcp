// ARC-113 regression test (2026-12-30):
//  - malformed tool arguments are rejected BEFORE the handler / upstream call / settlement
//  - a handler result with isError=true NEVER settles the buyer's payment
// Run: node test/arc113-paid-call-policy.test.js
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { validateToolArgs, shouldSettle } from "../src/paid-call-policy.js";
import { TOOLS } from "../src/tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
let passed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (e) {
    console.error(`FAIL ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

// ---------- validateToolArgs unit tests ----------
const law = TOOLS.find((t) => t.name === "raen_law_lookup");
const img = TOOLS.find((t) => t.name === "raen_image_generate");
const contract = TOOLS.find((t) => t.name === "raen_contract_analysis");

test("valid args pass", () => {
  assert.equal(validateToolArgs(law.inputSchema, { topic: "debt collection" }).ok, true);
});
test("extra properties are allowed", () => {
  assert.equal(validateToolArgs(law.inputSchema, { topic: "x", extra: 1 }).ok, true);
});
test("missing required arg is rejected", () => {
  const r = validateToolArgs(law.inputSchema, {});
  assert.equal(r.ok, false);
  assert.match(r.errors.join("|"), /missing required argument: topic/);
});
test("missing args object is rejected", () => {
  const r = validateToolArgs(law.inputSchema, undefined);
  assert.equal(r.ok, false);
});
test("the old bazaar example {query} is rejected", () => {
  const r = validateToolArgs(law.inputSchema, { query: "Delaware LLC formation" });
  assert.equal(r.ok, false);
  assert.match(r.errors.join("|"), /missing required argument: topic/);
});
test("wrong type is rejected", () => {
  const r = validateToolArgs(law.inputSchema, { topic: 42 });
  assert.equal(r.ok, false);
  assert.match(r.errors.join("|"), /argument topic must be string/);
});
test("minLength is enforced", () => {
  const r = validateToolArgs(contract.inputSchema, { text: "too short" });
  assert.equal(r.ok, false);
  assert.match(r.errors.join("|"), /at least 40 characters/);
});
test("enum is enforced", () => {
  const r = validateToolArgs(img.inputSchema, { prompt: "a red fox", aspectRatio: "7:3" });
  assert.equal(r.ok, false);
  assert.match(r.errors.join("|"), /must be one of/);
});
test("non-object arguments are rejected", () => {
  assert.equal(validateToolArgs(law.inputSchema, "topic").ok, false);
});

// ---------- shouldSettle unit tests ----------
test("paid tools/call with successful result settles", () => {
  assert.equal(shouldSettle({ method: "tools/call", hasValidKey: false, result: { isError: false } }), true);
  assert.equal(shouldSettle({ method: "tools/call", hasValidKey: false, result: { content: [] } }), true);
});
test("paid tools/call with isError=true does NOT settle", () => {
  assert.equal(shouldSettle({ method: "tools/call", hasValidKey: false, result: { isError: true } }), false);
});
test("keyed calls never settle", () => {
  assert.equal(shouldSettle({ method: "tools/call", hasValidKey: true, result: { isError: false } }), false);
});
test("non-payment methods never settle", () => {
  for (const m of ["initialize", "ping", "tools/list"]) {
    assert.equal(shouldSettle({ method: m, hasValidKey: false, result: {} }), false);
  }
});

// ---------- live HTTP integration against a local server (stubbed upstream) ----------
const PORT = 18093;
const BASE = `http://127.0.0.1:${PORT}`;
const FAKE_PAY = Buffer.from(
  JSON.stringify({ x402Version: 2, payload: {}, accepted: { amount: "5000", payTo: "0x9b8a27e03ceba490953cda8ab1291c0e13baf72f" } }),
).toString("base64");

function postMcp(body, headers = {}) {
  return fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function waitForHealth(tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.status === 200) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

const child = spawn(process.execPath, [
  "--import", pathToFileURL(path.join(__dirname, "arc113-preload.mjs")).href,
  path.join(ROOT, "src", "http.js"),
], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), RAEN_PAYER_KEY: "0x" + "11".repeat(32), MCP_GATEWAY_KEY: "test-gateway-key" },
  stdio: ["ignore", "pipe", "pipe"],
});
let childLog = "";
child.stdout.on("data", (d) => { childLog += d.toString(); });
child.stderr.on("data", (d) => { childLog += d.toString(); });

const up = await waitForHealth();

async function integration() {
  assert.equal(up, true, `local gateway did not start. log:\n${childLog}`);

  // 1. unpaid tools/call still gets a canonical 402 challenge
  {
    const r = await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "raen_law_lookup", arguments: { topic: "debt collection" } } });
    assert.equal(r.status, 402);
    assert.ok(r.headers.get("payment-required"), "402 must carry payment-required header");
    console.log("PASS integration: unpaid tools/call -> 402 with payment-required header");
    passed += 1;
  }

  // 2. invalid args (old {query} example) with a payment header -> JSON-RPC -32602, no settlement attempt, no payment-response
  {
    const r = await postMcp(
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "raen_law_lookup", arguments: { query: "Delaware LLC formation" } } },
      { "PAYMENT-SIGNATURE": FAKE_PAY },
    );
    const j = await r.json();
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("payment-response"), null, "must not emit payment-response for rejected args");
    assert.equal(j.error.code, -32602);
    assert.match(j.error.message, /Invalid arguments for raen_law_lookup: missing required argument: topic/);
    assert.match(j.error.message, /no payment was taken/);
    console.log("PASS integration: invalid args with payment header -> -32602, no payment-response, no settlement");
    passed += 1;
  }

  // 3. valid args, upstream fails (stubbed 500 -> isError true) -> result isError true, NO payment-response, no settleToolPayment attempt
  {
    const r = await postMcp(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "raen_law_lookup", arguments: { topic: "debt collection" } } },
      { "PAYMENT-SIGNATURE": FAKE_PAY },
    );
    const j = await r.json();
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("payment-response"), null, "must not emit payment-response when handler returned isError");
    assert.ok(j.result && j.result.isError === true, "handler error must be surfaced as isError result");
    // if the fixed code had tried to settle, the fake payload would produce a 402 + 'Payment rejected' challenge instead of a result
    assert.equal(j.error, undefined);
    assert.match(childLog, /handler returned isError=true; no payment will be settled/);
    console.log("PASS integration: handler isError result -> no payment-response, no settlement");
    passed += 1;
  }

  // 4. tools/list still open and returns 8 tools
  {
    const r = await postMcp({ jsonrpc: "2.0", id: 4, method: "tools/list", params: {} });
    const j = await r.json();
    assert.equal(r.status, 200);
    assert.equal(j.result.tools.length, 8);
    console.log("PASS integration: tools/list -> 200, 8 tools");
    passed += 1;
  }
}

try {
  await integration();
} catch (e) {
  console.error(`FAIL integration: ${e.message}\n--- child log ---\n${childLog}`);
  process.exitCode = 1;
} finally {
  child.kill();
}

console.log(`\n${passed} passed${process.exitCode ? ", with failures" : ", 0 failed"}`);
