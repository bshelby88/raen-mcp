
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
  const evm = client.evm || {};
  console.log("evm methods:", Object.getOwnPropertyNames(Object.getPrototypeOf(evm)).join(", "));
  const sv = client.serverWallets || client.wallets || {};
  try {
    console.log("client top-level:", Object.getOwnPropertyNames(Object.getPrototypeOf(client)).slice(0,20).join(", "));
  } catch(e) { console.log("introspect err:", e.message.slice(0,80)); }
})();
