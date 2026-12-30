// End-to-end test of the gateway's free-first-call charge-and-rebate wiring (ARC-112).
// Runs the REAL src/http.js with a mock x402 facilitator, a mock royal-ruby-rebater
// and a stubbed upstream OpenSea API (test/mock-upstream.mjs). Proves:
//   1. a settled tools/call triggers POST /rebate (payer, amount, service, settle_tx)
//   2. the same wallet is not rebated twice (cooldown)
//   3. a second wallet gets its own rebate
//   4. an unpaid call (402) never triggers a rebate
// Run: node --test test/rebate-e2e.test.js
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = 18099;
const FAC_PORT = 18097;
const REB_PORT = 18098;
const COL_PORT = 18096;
const LOG_FILE = path.join(os.tmpdir(), `raen-rebate-e2e-${process.pid}.jsonl`);
const PAY_TO = "0x9b8a27e03CEbA490953cDa8AB1291c0E13bAf72f";
const WALLET_A = "0x1111111111111111111111111111111111111111";
const WALLET_B = "0x2222222222222222222222222222222222222222";

let child;

function logLines() {
  if (!fs.existsSync(LOG_FILE)) return [];
  return fs
    .readFileSync(LOG_FILE, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

function paymentHeader(from, value = "5000") {
  const payload = {
    x402Version: 2,
    payload: {
      signature: "0x" + "22".repeat(65),
      authorization: { from, to: PAY_TO, value, validAfter: "0", validBefore: "9999999999", nonce: "0x" + "11".repeat(32) },
    },
  };
  return Buffer.from(JSON.stringify(payload)).toString("base64");
}

async function callGateway(headers) {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "raen_nft_collection_intel", arguments: { slug: "pudgypenguins" } },
    }),
  });
  const text = await res.text();
  return { status: res.status, header: res.headers.get("payment-response"), text };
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
  fs.writeFileSync(LOG_FILE, "");
  child = spawn(process.execPath, ["--import", pathToFileURL(path.join(__dirname, "mock-upstream.mjs")).href, "src/http.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      MCP_GATEWAY_KEY: "test-gateway-key",
      X402_FACILITATOR_URL: `http://127.0.0.1:${FAC_PORT}`,
      REBATER_URL: `http://127.0.0.1:${REB_PORT}`,
      REBATER_SHARED_SECRET: "test-rebater-secret",
      MOCK_FACILITATOR_PORT: String(FAC_PORT),
      MOCK_REBATER_PORT: String(REB_PORT),
      MOCK_COLLECTOR_PORT: String(COL_PORT),
      X402_COLLECTOR_URL: `http://127.0.0.1:${COL_PORT}/events`,
      X402_COLLECTOR_KEY: "test-collector-key",
      MOCK_LOG_FILE: LOG_FILE,
      OPENSEA_API_KEY: "test-opensea-key",
      RAEN_PAYER_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  await waitForHealth();
});

after(() => {
  if (child) child.kill();
  try { fs.unlinkSync(LOG_FILE); } catch { /* ignore */ }
});

test("unpaid tools/call gets a 402 and never calls the rebater", async () => {
  const r = await callGateway({});
  assert.equal(r.status, 402);
  assert.equal(logLines().filter((l) => l.server === "rebater").length, 0);
});

test("paid tools/call settles and rebates the first call for the payer", async () => {
  const r = await callGateway({ "payment-signature": paymentHeader(WALLET_A) });
  assert.equal(r.status, 200);
  assert.ok(r.header, "payment-response header present");
  const body = JSON.parse(r.text);
  assert.ok(body.result.content[0].text.includes("opensea collection-intel"));

  const fac = logLines().filter((l) => l.server === "facilitator").map((l) => l.path);
  assert.ok(fac.includes("/facilitator/verify"));
  assert.ok(fac.includes("/facilitator/settle"));

  const rebates = logLines().filter((l) => l.server === "rebater");
  assert.equal(rebates.length, 1);
  assert.equal(rebates[0].path, "/rebate");
  assert.equal(rebates[0].key, "test-rebater-secret");
  assert.deepEqual(rebates[0].body, {
    payer: WALLET_A,
    amount_usd: 0.005,
    service: "raen-mcp-gateway",
    settle_tx: "0x" + "ab".repeat(32),
  });
});

test("the same wallet is not rebated a second time (per-wallet cooldown)", async () => {
  const r = await callGateway({ "payment-signature": paymentHeader(WALLET_A) });
  assert.equal(r.status, 200);
  const rebates = logLines().filter((l) => l.server === "rebater");
  assert.equal(rebates.length, 1);
});

test("a different wallet gets its own first-call rebate", async () => {
  const r = await callGateway({ "payment-signature": paymentHeader(WALLET_A.replace(/1/g, "2")) });
  assert.equal(r.status, 200);
  const rebates = logLines().filter((l) => l.server === "rebater");
  assert.equal(rebates.length, 2);
  assert.equal(rebates[1].body.payer, WALLET_B);
  assert.equal(rebates[1].body.amount_usd, 0.005);
});

test("a rejected payment never calls the rebater", async () => {
  const before = logLines().filter((l) => l.server === "rebater").length;
  const r = await callGateway({ "payment-signature": paymentHeader(WALLET_B, "999999") });
  assert.equal(r.status, 402);
  assert.equal(logLines().filter((l) => l.server === "rebater").length, before);
});

test("a settled paid call emits settled + delivery telemetry to the collector with the tool price", async () => {
  const collectorLines = () => logLines().filter((l) => l.server === "collector");
  let found = null;
  for (let i = 0; i < 60 && !found; i++) {
    const evs = collectorLines().map((l) => l.body);
    const settled = evs.find((e) => e && e.event === "settled" && e.tx === "0x" + "ab".repeat(32));
    const delivery = evs.find((e) => e && e.event === "delivery" && e.tx === "0x" + "ab".repeat(32));
    if (settled && delivery) found = { settled, delivery };
    else await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(found, "collector received settled + delivery events");
  assert.equal(found.settled.service, "raen-mcp-gateway");
  assert.equal(found.settled.payer, WALLET_A);
  assert.equal(found.settled.price_usd, 0.005);
  assert.equal(found.settled.status, 200);
  assert.ok(found.delivery.product_digest.startsWith("sha256:"));
  assert.equal(collectorLines()[0].key, "test-collector-key");
});
