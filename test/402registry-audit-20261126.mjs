// 402REGISTRY AUDITS (2026-11-26, hermes): pay $0.01 x402 per origin for an
// AI-crawler visibility audit; a passing check earns a registry listing + badge.
// royal-ruby + nanobanana were already listed (free lookup) — not re-paid.
// Recipe: proven @x402/fetch + ExactEvmScheme pattern (ax-listing-20261126.mjs).
// Usage: PAYER_KEY_FILE=<path> node test/402registry-audit-20261126.mjs
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";
import { createPublicClient, http } from "viem";
import { base } from "viem/chains";
import { readFileSync, writeFileSync } from "node:fs";

const ORIGINS = JSON.parse(process.env.AUDIT_ORIGINS); // hosts to audit
const EXPECTED = "0xfbc0eb7811d477e55261d956df39f0046e192240"; // AgentCash payer
const pk = readFileSync(process.env.PAYER_KEY_FILE, "utf8").trim();
const acct = privateKeyToAccount(pk);
if (acct.address.toLowerCase() !== EXPECTED) {
  console.log("FAIL: key derives unexpected address (not displayed)");
  process.exit(1);
}
const pub = createPublicClient({ chain: base, transport: http("https://1rpc.io/base") });
const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const balBefore = await pub.readContract({
  address: usdc, abi: [{ name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ name: "", type: "uint256" }] }],
  functionName: "balanceOf", args: [acct.address],
});
console.log("BUYER: AgentCash", acct.address, "| balance before:", Number(balBefore) / 1e6, "USDC");

const client = new x402Client();
const scheme = new ExactEvmScheme(acct);
client.register("eip155:8453", scheme);
try { client.register("base", scheme); } catch (e) { console.log("register(base) note:", e.message); }
const pay = wrapFetchWithPayment(globalThis.fetch.bind(globalThis), client);

const idHeaders = {
  "Content-Type": "application/json",
  "X-Paid-By": "RAEN",
  "X-RAEN-Identity": "RAEN fleet - machine-buyable SKUs, https://bshelby88.github.io/raen-agent-directory/llms.txt",
  "User-Agent": "raen-fleet/1.0 (+https://bshelby88.github.io/raen-agent-directory/llms.txt)",
};

const results = [];
for (const host of ORIGINS) {
  const url = `https://402registry.com/buy/one?site=https://${host}/`;
  console.log(`\n=== AUDIT ${host} ===`);
  // 1) unpaid probe -> expect 402
  const unpaid = await fetch(url, { method: "GET", headers: idHeaders });
  const challenge = await unpaid.json().catch(() => ({}));
  console.log("STEP1 unpaid ->", unpaid.status, "scheme:", challenge.accepts?.[0]?.scheme, "amount:", challenge.accepts?.[0]?.amount);
  if (unpaid.status !== 402) { console.log("FAIL: expected 402"); results.push({ host, error: "no 402 challenge" }); continue; }
  // 2) paid GET via x402
  const res = await pay(url, { method: "GET", headers: idHeaders });
  const payResp = res.headers.get("payment-response") || res.headers.get("x-payment-response");
  let receipt = null;
  if (payResp) {
    receipt = Buffer.from(payResp, "base64").toString("utf8");
    console.log("SETTLEMENT RECEIPT:", receipt.slice(0, 400));
  }
  const text = await res.text();
  console.log("STEP2 paid ->", res.status, "| BODY:", text.slice(0, 500));
  results.push({ host, status: res.status, challenge: challenge.accepts?.[0], receipt, response: text.slice(0, 4000) });
  await new Promise((r) => setTimeout(r, 2000));
}

const balAfter = await pub.readContract({
  address: usdc, abi: [{ name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ name: "", type: "address" }], outputs: [{ name: "", type: "uint256" }] }],
  functionName: "balanceOf", args: [acct.address],
});
console.log("\nBALANCE AFTER:", Number(balAfter) / 1e6, "USDC | spent:", (Number(balBefore) - Number(balAfter)) / 1e6);

writeFileSync("test/402registry-audit-evidence-20261126.json", JSON.stringify({
  ts: new Date().toISOString(), buyer: acct.address, balanceBefore: Number(balBefore) / 1e6,
  balanceAfter: Number(balAfter) / 1e6, results,
}, null, 2));
console.log("evidence -> test/402registry-audit-evidence-20261126.json");
