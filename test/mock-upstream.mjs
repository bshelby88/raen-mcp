// Preload for test/rebate-e2e.test.js.
// Starts a mock x402 facilitator and a mock royal-ruby-rebater, and stubs the
// upstream OpenSea calls so the gateway's paid path can be exercised offline.
// Every request is appended to MOCK_LOG_FILE as one JSON line.
import http from "node:http";
import fs from "node:fs";

const FAC_PORT = Number(process.env.MOCK_FACILITATOR_PORT);
const REB_PORT = Number(process.env.MOCK_REBATER_PORT);
const COL_PORT = Number(process.env.MOCK_COLLECTOR_PORT);
const LOG = process.env.MOCK_LOG_FILE;

const log = (obj) => fs.appendFileSync(LOG, JSON.stringify(obj) + "\n");

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => resolve(body));
  });
}

http
  .createServer(async (req, res) => {
    const raw = await readBody(req);
    let parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
    log({ server: "facilitator", path: req.url, body: parsed });
    res.setHeader("content-type", "application/json");
    if (String(req.url).endsWith("/verify")) {
      return res.end(JSON.stringify({ isValid: true, invalidReason: null }));
    }
    if (String(req.url).endsWith("/settle")) {
      const auth = parsed?.paymentPayload?.payload?.authorization || parsed?.paymentPayload?.authorization || {};
      return res.end(JSON.stringify({
        success: true,
        transaction: "0x" + "ab".repeat(32),
        network: "eip155:8453",
        payer: auth.from || null,
      }));
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not found" }));
  })
  .listen(FAC_PORT);

http
  .createServer(async (req, res) => {
    const raw = await readBody(req);
    let parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
    log({ server: "rebater", path: req.url, key: req.headers["x-collector-key"] || null, body: parsed });
    res.setHeader("content-type", "application/json");
    if (req.method === "POST" && req.url === "/rebate") {
      return res.end(JSON.stringify({ ok: true, rebate_tx: "0x" + "cd".repeat(32), treasury: parsed?.payer }));
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not found" }));
  })
  .listen(REB_PORT);

http
  .createServer(async (req, res) => {
    const raw = await readBody(req);
    let parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
    log({ server: "collector", path: req.url, key: req.headers["x-collector-key"] || null, body: parsed });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true }));
  })
  .listen(COL_PORT);

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input?.url || String(input);
  if (url.startsWith("https://api.opensea.io")) {
    log({ server: "opensea", path: url });
    const isStats = url.includes("/stats");
    const body = isStats
      ? { total: { floor_price: 10.5, floor_price_symbol: "ETH", volume: 1000, volume_symbol: "ETH", sales: 5000, num_owners: 4000 } }
      : { name: "Pudgy Penguins", category: "pfps", safelistStatus: "verified", contracts: [{ chain: "ethereum", address: "0xBd3531dA5CF5857e7CfAA92426877b022e612cf8" }] };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }
  return realFetch(input, init);
};
