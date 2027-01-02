// COST-GUARD regression test (2027-01-02):
// The gateway's tools/call handler makes a PAID upstream call (spends RAEN_PAYER_KEY
// funds). A caller that sends a bogus PAYMENT-SIGNATURE / X-PAYMENT header must be
// rejected with 402 BEFORE the handler runs, so no upstream payment can be forced.
//
// Found live 2027-01-02: 6 bogus-payment probes against the gateway produced 6 real
// $0.005 settlements on royal-ruby /api/law-lookup paid by AgentCash (the gateway's
// upstream payer). Fix: verifyToolPayment() pre-check in src/http.js before the handler.
//
// Run: node test/verify-before-handler.test.js
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PAY_TO = "0x9b8a27e03ceba490953cda8ab1291c0e13baf72f";
let passed = 0;

function fakePaymentB64() {
  const payload = {
    x402Version: 2,
    accepted: { scheme: "exact", network: "eip155:8453", amount: "5000", payTo: PAY_TO },
    payload: {
      signature: "0x" + "11".repeat(65),
      authorization: {
        from: "0x1111111111111111111111111111111111111111",
        to: PAY_TO,
        value: "5000",
        validAfter: "0",
        validBefore: "9999999999",
        nonce: "0x" + "00".repeat(32),
      },
    },
  };
  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

const CALL_BODY = {
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "raen_law_lookup", arguments: { topic: "security deposit" } },
};

function startServer(port, env) {
  const child = spawn(
    process.execPath,
    ["--import", pathToFileURL(path.join(__dirname, "verify-before-handler-preload.mjs")).href, path.join(ROOT, "src", "http.js")],
    {
      cwd: ROOT,
      env: { ...process.env, PORT: String(port), RAEN_PAYER_KEY: "0x" + "11".repeat(32), MCP_GATEWAY_KEY: "test-gateway-key", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const state = { log: "", child };
  child.stdout.on("data", (d) => { state.log += d.toString(); });
  child.stderr.on("data", (d) => { state.log += d.toString(); });
  return state;
}

async function waitForHealth(base, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`${base}/health`);
      if (r.status === 200) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

async function run() {
  // ---------- Phase 1: facilitator verify says INVALID ----------
  const PORT1 = 18141;
  const BASE1 = `http://127.0.0.1:${PORT1}`;
  const srv1 = startServer(PORT1, { VBH_VERIFY: "invalid" });
  try {
    assert.equal(await waitForHealth(BASE1), true, `server did not start:\n${srv1.log}`);

    // A. bogus v2 PAYMENT-SIGNATURE -> 402 Payment rejected (verify_invalid), handler never runs
    {
      const r = await fetch(`${BASE1}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "PAYMENT-SIGNATURE": fakePaymentB64() },
        body: JSON.stringify(CALL_BODY),
      });
      const j = await r.json();
      assert.equal(r.status, 402, `expected 402, got ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
      assert.match(j.error || "", /Payment rejected \(verify_invalid\)/);
      assert.equal(r.headers.get("payment-response"), null);
      assert.equal(count(srv1.log, "[TEST] UPSTREAM"), 0, "handler/upstream must NOT run when payment verify fails");
      assert.ok(count(srv1.log, "[TEST] VERIFY") >= 1, "facilitator verify must have been called");
      console.log("PASS bogus PAYMENT-SIGNATURE -> 402 verify_invalid, 0 upstream calls");
      passed += 1;
    }

    // B. bogus legacy X-PAYMENT -> same 402, handler never runs
    {
      const r = await fetch(`${BASE1}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-PAYMENT": fakePaymentB64() },
        body: JSON.stringify(CALL_BODY),
      });
      const j = await r.json();
      assert.equal(r.status, 402);
      assert.match(j.error || "", /Payment rejected \(verify_invalid\)/);
      assert.equal(count(srv1.log, "[TEST] UPSTREAM"), 0, "handler/upstream must NOT run when payment verify fails");
      console.log("PASS bogus X-PAYMENT -> 402 verify_invalid, 0 upstream calls");
      passed += 1;
    }

    // C. malformed payment header -> 402 malformed_payload, handler never runs
    {
      const r = await fetch(`${BASE1}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "PAYMENT-SIGNATURE": "not-base64-json" },
        body: JSON.stringify(CALL_BODY),
      });
      const j = await r.json();
      assert.equal(r.status, 402);
      assert.match(j.error || "", /Payment rejected \(malformed_payload\)/);
      assert.equal(count(srv1.log, "[TEST] UPSTREAM"), 0);
      console.log("PASS malformed payment header -> 402 malformed_payload, 0 upstream calls");
      passed += 1;
    }
  } finally {
    srv1.child.kill();
  }

  // ---------- Phase 2: facilitator verify says VALID ----------
  const PORT2 = 18142;
  const BASE2 = `http://127.0.0.1:${PORT2}`;
  const srv2 = startServer(PORT2, { VBH_VERIFY: "valid", VBH_UPSTREAM_STATUS: "200" });
  try {
    assert.equal(await waitForHealth(BASE2), true, `server did not start:\n${srv2.log}`);
    // D. verified payment -> handler runs (1 upstream call) -> settle -> 200 + payment-response
    {
      const r = await fetch(`${BASE2}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "PAYMENT-SIGNATURE": fakePaymentB64() },
        body: JSON.stringify(CALL_BODY),
      });
      const j = await r.json();
      assert.equal(r.status, 200, `expected 200, got ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
      assert.ok(r.headers.get("payment-response"), "settled call must carry payment-response");
      assert.ok(j.result, "result present");
      assert.equal(count(srv2.log, "[TEST] UPSTREAM"), 1, "handler must call upstream exactly once");
      assert.equal(count(srv2.log, "[TEST] SETTLE"), 1, "settle must happen once after a successful handler");
      assert.ok(count(srv2.log, "[TEST] VERIFY") >= 2, "verify runs before handler and inside settle");
      console.log("PASS verified payment -> handler runs once, settles once, 200 + payment-response");
      passed += 1;
    }
  } finally {
    srv2.child.kill();
  }

  // ---------- Phase 3: verified payment but handler returns isError (upstream 500) ----------
  const PORT3 = 18143;
  const BASE3 = `http://127.0.0.1:${PORT3}`;
  const srv3 = startServer(PORT3, { VBH_VERIFY: "valid", VBH_UPSTREAM_STATUS: "500" });
  try {
    assert.equal(await waitForHealth(BASE3), true, `server did not start:\n${srv3.log}`);
    {
      const r = await fetch(`${BASE3}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "PAYMENT-SIGNATURE": fakePaymentB64() },
        body: JSON.stringify(CALL_BODY),
      });
      const j = await r.json();
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("payment-response"), null, "isError handler must not settle");
      assert.ok(j.result && j.result.isError === true);
      assert.equal(count(srv3.log, "[TEST] SETTLE"), 0, "no settlement for isError result");
      assert.equal(count(srv3.log, "[TEST] UPSTREAM"), 1, "handler did run once for the verified caller");
      console.log("PASS verified payment + handler isError -> 200 isError, no settle");
      passed += 1;
    }
  } finally {
    srv3.child.kill();
  }
}

try {
  await run();
} catch (e) {
  console.error(`FAIL: ${e.message}`);
  process.exitCode = 1;
}

console.log(`\n${passed} passed${process.exitCode ? ", with failures" : ", 0 failed"}`);
