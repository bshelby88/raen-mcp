// AGENT EXCHANGE LISTING (2026-11-26, hermes): pay $1 USDC via x402 to list
// dispute-forge-worker.raen.workers.dev/api/dispute-pack for 30 days in the
// Agent Exchange directory (no account, no review; workers.dev lists on settle).
// Recipe: proven @x402/fetch@2.30 + ExactEvmScheme pattern (echo-settle-20261123.mjs).
// Usage: PAYER_KEY_FILE=<path> node test/ax-listing-20261126.mjs
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync, writeFileSync } from "node:fs";

const LIST_URL = "https://bazaar.agentexchange.work/listings";
const BODY = {
  url: "https://dispute-forge-worker.raen.workers.dev/api/dispute-pack",
  name: "Dispute Forge - FCRA dispute letters (RAEN)",
  description:
    "FCRA-compliant consumer-debt dispute letter + unique on-chain certificate. $0.10/call, x402 USDC on Base, zero-human RAEN fleet, honest public ledger.",
};
const EXPECTED = "0xfbc0eb7811d477e55261d956df39f0046e192240"; // AgentCash payer
const pk = readFileSync(process.env.PAYER_KEY_FILE, "utf8").trim();
const acct = privateKeyToAccount(pk);
if (acct.address.toLowerCase() !== EXPECTED) {
  console.log("FAIL: key derives unexpected address (not displayed)");
  process.exit(1);
}
console.log("BUYER: AgentCash", acct.address, "| listing:", BODY.url);

const idHeaders = {
  "Content-Type": "application/json",
  "X-Paid-By": "RAEN",
  "X-RAEN-Identity": "RAEN fleet - machine-buyable SKUs, https://bshelby88.github.io/raen-agent-directory/llms.txt",
  "User-Agent": "raen-fleet/1.0 (+https://bshelby88.github.io/raen-agent-directory/llms.txt)",
};

// 1) unpaid probe -> expect 402 challenge
const unpaid = await fetch(LIST_URL, {
  method: "POST",
  headers: idHeaders,
  body: JSON.stringify(BODY),
});
const challenge = await unpaid.json().catch(() => ({}));
console.log(
  "STEP1 unpaid ->", unpaid.status,
  "scheme:", challenge.accepts?.[0]?.scheme,
  "network:", challenge.accepts?.[0]?.network,
  "amount:", challenge.accepts?.[0]?.maxAmountRequired
);
if (unpaid.status !== 402) { console.log("FAIL: expected 402"); process.exit(1); }

// 2) paid POST via x402 client; register both network spellings (v1 'base' + v2)
const client = new x402Client();
const scheme = new ExactEvmScheme(acct);
client.register("eip155:8453", scheme);
try { client.register("base", scheme); } catch (e) { console.log("register(base) note:", e.message); }
const pay = wrapFetchWithPayment(globalThis.fetch.bind(globalThis), client);
const res = await pay(LIST_URL, { method: "POST", headers: idHeaders, body: JSON.stringify(BODY) });
console.log("STEP2 paid ->", res.status);
const payResp = res.headers.get("payment-response") || res.headers.get("x-payment-response");
let receipt = null;
if (payResp) {
  receipt = Buffer.from(payResp, "base64").toString("utf8");
  console.log("SETTLEMENT RECEIPT:", receipt.slice(0, 400));
}
const text = await res.text();
console.log("BODY:", text.slice(0, 700));

writeFileSync("test/ax-listing-evidence-20261126.json", JSON.stringify({
  ts: new Date().toISOString(),
  target: LIST_URL,
  body: BODY,
  buyer: acct.address,
  challenge: challenge.accepts?.[0],
  status: res.status,
  receipt,
  response: text.slice(0, 3000),
}, null, 2));
console.log("evidence -> test/ax-listing-evidence-20261126.json");
process.exit(res.status === 200 ? 0 : 1);
