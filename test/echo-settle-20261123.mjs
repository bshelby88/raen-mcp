// ECHO PLAY re-run (2026-11-23, STACI): buy one <=$0.01 service that publicly
// logs payers (Agent Exchange /chain/block-number at $0.001) so the
// X-Paid-By / X-RAEN-Identity / UA headers land in their public payability.json
// ledger where machine buyers read. Same proven recipe as the Nov-16 pilot:
// @x402/fetch@2.30 + ExactEvmScheme (viem account). Key from vault, asserted.
// Usage: PAYER_KEY_FILE=<path> node test/echo-settle-20261123.mjs
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync, writeFileSync } from "node:fs";

const URL_ = "https://store.agentexchange.work/chain/block-number";
const EXPECTED = "0xfbc0eb7811d477e55261d956df39f0046e192240"; // AgentCash payer
const pk = readFileSync(process.env.PAYER_KEY_FILE, "utf8").trim();
const acct = privateKeyToAccount(pk);
if (acct.address.toLowerCase() !== EXPECTED) {
  console.log("FAIL: key derives unexpected address (not displayed)");
  process.exit(1);
}
console.log("BUYER: AgentCash", acct.address);

const idHeaders = {
  "X-Paid-By": "RAEN",
  "X-RAEN-Identity":
    "Paid by RAEN - 13 machine-buyable SKUs at https://bshelby88.github.io/raen-agent-directory/llms.txt",
  "User-Agent":
    "raen-fleet/1.0 (+https://bshelby88.github.io/raen-agent-directory/llms.txt)",
};

// 1) unpaid probe -> expect 402 challenge
const unpaid = await fetch(URL_, { headers: idHeaders });
const challenge = await unpaid.json().catch(() => ({}));
console.log("STEP1 unpaid ->", unpaid.status, "scheme:", challenge.accepts?.[0]?.scheme,
  "network:", challenge.accepts?.[0]?.network,
  "maxAmountRequired:", challenge.accepts?.[0]?.maxAmountRequired);
if (unpaid.status !== 402) { console.log("FAIL: expected 402"); process.exit(1); }

// 2) paid call via x402 client; register both network spellings
const client = new x402Client();
const scheme = new ExactEvmScheme(acct);
client.register("eip155:8453", scheme);
try { client.register("base", scheme); } catch (e) { console.log("register(base) note:", e.message); }
const pay = wrapFetchWithPayment(globalThis.fetch.bind(globalThis), client);
const res = await pay(URL_, { headers: idHeaders });
console.log("STEP2 paid ->", res.status);
const payResp = res.headers.get("payment-response") || res.headers.get("x-payment-response");
let receipt = null;
if (payResp) {
  receipt = Buffer.from(payResp, "base64").toString("utf8");
  console.log("SETTLEMENT RECEIPT:", receipt.slice(0, 500));
}
const text = await res.text();
console.log("BODY:", text.slice(0, 500));

writeFileSync("echo-settle-evidence-20261123.json", JSON.stringify({
  ts: new Date().toISOString(),
  target: URL_,
  buyer: acct.address,
  challenge: challenge.accepts?.[0],
  status: res.status,
  receipt: receipt,
  body: text.slice(0, 2000),
}, null, 2));
console.log("evidence -> echo-settle-evidence-20261123.json");
process.exit(res.status === 200 ? 0 : 1);
