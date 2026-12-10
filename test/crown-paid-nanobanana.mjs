// CROWN 2026-12-09: funded paid-path reproduction test for DEMAND-500-nanobanana.
// Payer: AgentCash (internal test/payer wallet). Key read from file, never printed.
import { readFileSync } from "node:fs";
import { paidPost, truncate } from "../src/x402-client.js";

process.env.RAEN_PAYER_KEY = readFileSync("C:/Users/jaded/payer-key.txt", "utf8").trim();

const url = "https://nanobanana-x402.fly.dev/api/generate-image";
const body = { prompt: "a single red apple on a plain white table, flat vector illustration", aspectRatio: "1:1" };
const t0 = Date.now();
let r;
try {
  r = await paidPost(url, body);
} catch (e) {
  console.log("ERROR", String(e.message || e).slice(0, 400));
  process.exit(2);
}
const ms = Date.now() - t0;
let ph = null;
if (r.paymentHeader) {
  try {
    const raw = r.paymentHeader.replace(/-/g, "+").replace(/_/g, "/");
    ph = JSON.parse(Buffer.from(raw + "=".repeat((4 - (raw.length % 4)) % 4), "base64").toString("utf8"));
  } catch { ph = { undecodable: true }; }
}
console.log(JSON.stringify({
  status: r.status, ms,
  settlement_header_present: !!r.paymentHeader,
  settlement: ph ? { success: ph.success, transaction: ph.transaction || ph.txHash || null, network: ph.network, errorReason: ph.errorReason } : null,
  body_head: truncate(r.text, 300),
}, null, 2));
