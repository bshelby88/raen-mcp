// Regression test: the 402 Bazaar discovery declaration must match the request
// method (GET vs POST) and name the requested tool in its example body.
// Background: CDP validate rejects a GET probe when the challenge declares a
// body-style (POST) bazaar input:
//   bazaar.info.input.method.matches_request: Endpoint declares method POST but was probed with GET
// Run: node --test test/challenge-bazaar.test.js
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = 18095;
const CANONICAL_PAY_TO = "0x9b8a27e03ceba490953cda8ab1291c0e13baf72f";
let child;

function decodeChallenge(res) {
  const header = res.headers.get("payment-required");
  assert.ok(header, "payment-required header present");
  return JSON.parse(Buffer.from(header, "base64").toString("utf8"));
}

async function waitForHealth() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("gateway did not become healthy");
}

before(async () => {
  child = spawn(process.execPath, ["src/http.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      MCP_GATEWAY_KEY: "test-gateway-key",
      RAEN_PAYER_KEY: "",
      RESEND_API_KEY: "",
      KEYS_SIGNING_SECRET: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  await waitForHealth();
});

after(() => {
  if (child) child.kill();
});

test("GET /mcp 402 declares a query-style GET bazaar input (no bodyType)", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, { method: "GET" });
  assert.equal(res.status, 402);
  const ch = decodeChallenge(res);
  const bazaar = ch.extensions.bazaar;
  assert.equal(bazaar.info.input.type, "http");
  assert.equal(bazaar.info.input.method, "GET");
  assert.equal(bazaar.info.input.bodyType, undefined);
  assert.equal(bazaar.info.input.body, undefined);
  assert.deepEqual(bazaar.info.input.queryParams, {});
  assert.deepEqual(bazaar.schema.properties.input.properties.method.enum, ["GET"]);
  assert.equal(bazaar.schema.properties.input.required.includes("bodyType"), false);
  assert.equal(ch.accepts[0].payTo.toLowerCase(), CANONICAL_PAY_TO);
  assert.equal(ch.accepts[0].scheme, "exact");
  assert.equal(ch.accepts[0].network, "eip155:8453");
});

test("POST /mcp tools/call 402 declares a POST body naming the requested tool", async () => {
  const cases = [
    ["raen_ticker_analysis", { ticker: "NVDA" }],
    ["raen_image_generate", { prompt: "Minimalist lighthouse logo, flat vector style" }],
    ["raen_server_card", { url: "https://seller.example", name: "Seller x402" }],
  ];
  for (const [name, args] of cases) {
    const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    assert.equal(res.status, 402, `${name} unpaid call returns 402`);
    const ch = decodeChallenge(res);
    const bazaar = ch.extensions.bazaar;
    assert.equal(bazaar.info.input.method, "POST");
    assert.equal(bazaar.info.input.bodyType, "json");
    assert.equal(bazaar.info.input.body.params.name, name);
    assert.deepEqual(bazaar.info.input.body.params.arguments, args);
    assert.ok(bazaar.info.output.example.result.content[0].text.startsWith(`[${name} · `));
    assert.equal(ch.accepts[0].payTo.toLowerCase(), CANONICAL_PAY_TO);
  }
});

test("unknown tool shares the canonical example and never leaks the requested name into the example", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "not_a_tool", arguments: {} } }),
  });
  assert.equal(res.status, 402);
  const ch = decodeChallenge(res);
  assert.equal(ch.extensions.bazaar.info.input.body.params.name, "raen_law_lookup");
});

test("malformed POST body gets the 402 gate with a POST bazaar declaration", async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ not: "json-rpc" }),
  });
  assert.equal(res.status, 402);
  const ch = decodeChallenge(res);
  assert.equal(ch.extensions.bazaar.info.input.method, "POST");
  assert.equal(ch.extensions.bazaar.info.input.body.params.name, "raen_law_lookup");
});
