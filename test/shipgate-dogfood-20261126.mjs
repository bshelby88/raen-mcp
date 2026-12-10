// SHIPGATE402 DAY-ONE DOGFOOD (2026-11-26, hermes): real paid calls through the
// CDP path with the AgentCash payer (asserted address, key never displayed).
//  A) $0.005 self-check of shipgate402 itself (Bazaar bootstrap on first settle)
//  B) $0.005 check of contract-eye with probe:true (S4 delivery-evidence proof;
//     the service pays contract-eye $0.005 from its own S4 payer)
//  C) $0.002 batch x2 over all six live fleet walls (day-one dogfood, receipts published)
// Usage: PAYER_KEY_FILE=<path> node test/shipgate-dogfood-20261126.mjs
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync, writeFileSync } from "node:fs";

const BASE = "https://shipgate402.fly.dev";
const CANONICAL = "0x9b8a27e03ceba490953cda8ab1291c0e13baf72f";
const EXPECTED = "0xfbc0eb7811d477e55261d956df39f0046e192240"; // AgentCash payer
const FLEET_WALLS = [
  "https://royal-ruby-x402.fly.dev/api/law-lookup",
  "https://contract-eye-x402.fly.dev/api/analyze-contract",
  "https://nanobanana-x402.fly.dev/api/generate-image",
  "https://dispute-forge-x402.fly.dev/api/dispute-pack",
  "https://raen-mcp-gateway.fly.dev/mcp",
  "https://dispute-forge-worker.raen.workers.dev/api/dispute-pack",
];

const pk = readFileSync(process.env.PAYER_KEY_FILE, "utf8").trim();
const acct = privateKeyToAccount(pk.startsWith("0x") ? pk : "0x" + pk);
if (acct.address.toLowerCase() !== EXPECTED) {
  console.log("FAIL: key derives unexpected address (not displayed)");
  process.exit(1);
}
console.log("BUYER: AgentCash", acct.address);

const idHeaders = {
  "Content-Type": "application/json",
  "X-Paid-By": "RAEN",
  "X-RAEN-Identity": "RAEN fleet - internal day-one dogfood (shipgate402 launch)",
  "User-Agent": "raen-fleet/1.0 (+https://bshelby88.github.io/raen-agent-directory/llms.txt)",
};

const client = new x402Client();
const scheme = new ExactEvmScheme(acct);
client.register("eip155:8453", scheme);
try { client.register("base", scheme); } catch (e) { console.log("register(base) note:", e.message); }
const pay = wrapFetchWithPayment(globalThis.fetch.bind(globalThis), client);

async function paidCall(url, body) {
  const unpaid = await fetch(url, { method: "POST", headers: idHeaders, body: JSON.stringify(body) });
  if (unpaid.status !== 402) console.log(`  note: unpaid probe -> ${unpaid.status}`);
  const res = await pay(url, { method: "POST", headers: idHeaders, body: JSON.stringify(body) });
  const payResp = res.headers.get("payment-response") || res.headers.get("x-payment-response");
  let receipt = null;
  if (payResp) receipt = JSON.parse(Buffer.from(payResp, "base64").toString("utf8"));
  const text = await res.text();
  return { status: res.status, receipt, body: text };
}

const evidence = { ts: new Date().toISOString(), buyer: acct.address, steps: [] };

// A) self-check (Bazaar bootstrap: first settled paid call through the CDP path)
const A = await paidCall(`${BASE}/v1/ship-check`, {
  url: `${BASE}/v1/ship-check`,
  expect: { amountAtoms: "5000", payTo: CANONICAL, network: "eip155:8453" },
  probe: false,
});
console.log("A self-check ->", A.status, "| tx:", (A.receipt && (A.receipt.successResponse || A.receipt).txHash || "-").slice(0, 20));
evidence.steps.push({ step: "A_self_check", status: A.status, tx: A.receipt && (A.receipt.successResponse || A.receipt).txHash, response: JSON.parse(A.body) });

// B) contract-eye check with probe:true (S4 delivery-evidence proof)
const B = await paidCall(`${BASE}/v1/ship-check`, {
  url: "https://contract-eye-x402.fly.dev/api/analyze-contract",
  expect: { amountAtoms: "5000", payTo: CANONICAL, network: "eip155:8453" },
  probe: true,
});
const bj = JSON.parse(B.body);
console.log("B contract-eye check ->", B.status, "| verdict:", bj.verdict, "| S4:", bj.stages && bj.stages.s4 && bj.stages.s4.status,
  "| S4 tx:", (bj.stages && bj.stages.s4 && bj.stages.s4.probe_tx || "-").slice(0, 20));
evidence.steps.push({ step: "B_s4_probe_check", status: B.status, tx: B.receipt && (B.receipt.successResponse || B.receipt).txHash, response: bj });

// C) batch x2 over the six live fleet walls (split: S3 RPC pacing makes a
// single 6-URL batch exceed proxy idle timeouts)
const batches = [FLEET_WALLS.slice(0, 3), FLEET_WALLS.slice(3)];
for (let i = 0; i < batches.length; i++) {
  const C = await paidCall(`${BASE}/v1/ship-check/batch`, { urls: batches[i], probe: false });
  const cj = JSON.parse(C.body);
  console.log(`C batch ${i + 1} ->`, C.status, "| verdict:", cj.verdict, "| tx:", (C.receipt && (C.receipt.successResponse || C.receipt).txHash || "-").slice(0, 20));
  for (const c of cj.checks || []) console.log(`   ${c.verdict}  ${c.target}  findings: ${(c.findings || []).map(f => f.stage + ":" + f.code).join(", ") || "none"}`);
  evidence.steps.push({ step: `C_batch_${i + 1}`, status: C.status, tx: C.receipt && (C.receipt.successResponse || C.receipt).txHash, urls: batches[i], response: cj });
}

writeFileSync("test/shipgate-dogfood-evidence-20261126.json", JSON.stringify(evidence, null, 2));
console.log("evidence -> test/shipgate-dogfood-evidence-20261126.json");
