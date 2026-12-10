// ERICA outside-buyer journey: pay $0.001 for royal-ruby /api/ping
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";
import { createPublicClient, http } from "viem";
import { base } from "viem/chains";
import { readFileSync } from "node:fs";

const key = readFileSync("C:/Users/jaded/RAEN/ops/wallet-recovery/f-vault-encrypted/decrypted/payer-key.txt", "utf8").trim();
const account = privateKeyToAccount(key.startsWith("0x") ? key : "0x" + key);
if (account.address.toLowerCase() !== "0xfbc0eb7811d477e55261d956df39f0046e192240") {
  throw new Error("DERIVED ADDRESS MISMATCH — aborting, key not AgentCash");
}

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const publicClient = createPublicClient({ chain: base, transport: http("https://mainnet.base.org") });

const erc20ABI = [
  { name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
];
const balBefore = await publicClient.readContract({ address: USDC, abi: erc20ABI, functionName: "balanceOf", args: [account.address] });
console.log("AgentCash USDC before:", (Number(balBefore) / 1e6).toFixed(6));

const client = new x402Client();
client.register("eip155:8453", new ExactEvmScheme(account));
const fetchWithPayment = wrapFetchWithPayment(fetch, client);

const t0 = Date.now();
let res = await fetchWithPayment("https://royal-ruby-x402.fly.dev/api/ping");
const elapsed = Date.now() - t0;
const payRespHeader = res.headers.get("payment-response") || res.headers.get("x-payment-response");
const body = await res.text();
console.log("HTTP status:", res.status);
console.log("payment-response header:", payRespHeader);
if (payRespHeader) {
  const b64 = payRespHeader + "=".repeat((-payRespHeader.length) % 4);
  try {
    console.log("payment-response decoded:", JSON.stringify(JSON.parse(atob(b64))));
  } catch {
    console.log("payment-response raw(b64, first 200):", Buffer.from(payRespHeader, "base64").toString("utf8").slice(0, 200));
  }
}
console.log("wall-clock ms (fetch+settle+retry):", elapsed);
console.log("BODY:", body.slice(0, 1000));

const balAfter = await publicClient.readContract({ address: USDC, abi: erc20ABI, functionName: "balanceOf", args: [account.address] });
console.log("AgentCash USDC after:", (Number(balAfter) / 1e6).toFixed(6));
console.log("delta USDC:", (Number(balBefore - balAfter) / 1e6).toFixed(6));
