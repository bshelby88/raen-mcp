import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";

const url = process.argv[2];
const body = process.argv[3];
const account = privateKeyToAccount(process.env.RAEN_PAYER_KEY);
const client = new x402Client();
client.register("eip155:8453", new ExactEvmScheme(account));
const fetchWithPay = wrapFetchWithPayment(fetch, client);
const res = await fetchWithPay(url, { method: "POST", headers: { "content-type": "application/json" }, body });
const text = await res.text();
console.log("HTTP", res.status);
console.log(text.slice(0, 1200));
