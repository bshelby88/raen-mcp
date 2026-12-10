// Verify the settle tx on-chain
import { createPublicClient, http } from "viem";
import { base } from "viem/chains";

const TX = "0x03a014da1fe7743809b3e3c6653ea1cebd0030474305bfda1b07508ac7f28cd5";
const pc = createPublicClient({ chain: base, transport: http("https://mainnet.base.org") });
const tx = await pc.getTransaction({ hash: TX });
const rc = await pc.getTransactionReceipt({ hash: TX });
console.log("from:", tx.from);
console.log("to (USDC contract expected):", tx.to);
console.log("blockNumber:", tx.blockNumber, "status:", rc.status, "gasUsed:", rc.gasUsed.toString());
// decode transfer logs
const log = rc.logs[0];
console.log("log0 address:", log.address);
for (const log of rc.logs) {
  const t = log.topics[0].toLowerCase();
  if (t === "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef") {
    console.log("TRANSFER: from=0x" + log.topics[1].slice(26), "to=0x" + log.topics[2].slice(26), "amount=", Number(BigInt(log.data)) / 1e6, "USDC");
  } else if (t === "0x35d6f64603da62925c5a50f9ad46b49679a994687a3a4ad9650b797a2f9b00ea") {
    console.log("AUTHORIZATION_USED: nonce=0x" + log.data.slice(2, 66));
  } else {
    console.log("other log topic0:", t.slice(0, 20), "data:", log.data.slice(0, 20));
  }
}
console.log("current block:", await pc.getBlockNumber());
