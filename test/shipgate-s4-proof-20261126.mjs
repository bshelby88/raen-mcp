// SHIPGATE402 S4 DELIVERY-PROBE PROOF (2026-11-26): one $0.005 paid ship-check
// of contract-eye with probe:true — the service's S4 stage pays contract-eye
// its advertised price using contract-eye's OWN advertised example input and
// records tx + payload digest. Buyer spend $0.005 + S4 spend $0.005.
// Usage: PAYER_KEY_FILE=<path> node test/shipgate-s4-proof-20261126.mjs
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync, writeFileSync } from "node:fs";

const EXPECTED = "0xfbc0eb7811d477e55261d956df39f0046e192240"; // AgentCash payer
const pk = readFileSync(process.env.PAYER_KEY_FILE, "utf8").trim();
const acct = privateKeyToAccount(pk.startsWith("0x") ? pk : "0x" + pk);
if (acct.address.toLowerCase() !== EXPECTED) { console.log("FAIL: key derives unexpected address"); process.exit(1); }
console.log("BUYER: AgentCash", acct.address);

const headers = {
  "Content-Type": "application/json",
  "X-Paid-By": "RAEN",
  "X-RAEN-Identity": "RAEN fleet - S4 delivery-probe proof (shipgate402 launch)",
  "User-Agent": "raen-fleet/1.0 (+https://bshelby88.github.io/raen-agent-directory/llms.txt)",
};
const client = new x402Client();
const scheme = new ExactEvmScheme(acct);
client.register("eip155:8453", scheme);
try { client.register("base", scheme); } catch {}
const pay = wrapFetchWithPayment(globalThis.fetch.bind(globalThis), client);

const url = "https://shipgate402.fly.dev/v1/ship-check";
const body = { url: "https://contract-eye-x402.fly.dev/api/analyze-contract", probe: true };
const res = await pay(url, { method: "POST", headers, body: JSON.stringify(body) });
const text = await res.text();
const payResp = res.headers.get("payment-response") || res.headers.get("x-payment-response");
const receipt = payResp ? JSON.parse(Buffer.from(payResp, "base64").toString("utf8")) : null;
const j = JSON.parse(text);
console.log("paid check ->", res.status, "| verdict:", j.verdict);
console.log("buyer settle tx:", (receipt && (receipt.successResponse || receipt).txHash || "-"));
const s4 = j.stages && j.stages.s4;
console.log("S4:", JSON.stringify({ status: s4 && s4.status, http: s4 && s4.http, probe_tx: s4 && s4.probe_tx, payload_digest: s4 && (s4.payload_digest || "").slice(0, 23), payload_bytes: s4 && s4.payload_bytes, probe_body_source: s4 && s4.probe_body_source }));
console.log("findings:", (j.findings || []).map(f => f.stage + ":" + f.code + ":" + f.severity).join(" | ") || "none");
console.log("receipt:", j.receipt_url);
writeFileSync("test/shipgate-s4-proof-evidence-20261126.json", JSON.stringify({ ts: new Date().toISOString(), buyer: acct.address, status: res.status, buyer_tx: receipt && (receipt.successResponse || receipt).txHash, response: j }, null, 2));
process.exit(res.status === 200 ? 0 : 1);
