
const fs = require("fs");
const env = {};
for (const line of fs.readFileSync("C:/Users/jaded/AppData/Local/hermes/cache/scratch/cdp-env.txt", "utf8").split("\n")) {
  const i = line.indexOf("="); if (i > 0) env[line.slice(0,i).trim()] = line.slice(i+1).trim();
}
const { CdpClient } = require("@coinbase/cdp-sdk");
(async () => {
  const client = new CdpClient({
    apiKeyId: env.CDP_API_KEY_ID, apiKeySecret: env.CDP_API_KEY_SECRET,
    projectId: env.CDP_PROJECT_ID, walletSecret: env.CDP_WALLET_SECRET,
  });
  const names = ["default", "canonical", "treasury", "raen-treasury", "royal-ruby", "merchant", "main", "payto", "x402", "agentcash", "rebater", "payer"];
  for (const n of names) {
    try {
      const a = await client.evm.getAccount({ name: n });
      const addr = a.address || "";
      console.log(`FOUND name=${n} addr=${addr.slice(0,8)}...${addr.slice(-6)}`);
    } catch (e) {
      const msg = (e.message || "").slice(0, 60);
      if (!/not found|404/i.test(msg)) console.log(`name=${n} ERR: ${msg}`);
    }
  }
  console.log("done");
})();
