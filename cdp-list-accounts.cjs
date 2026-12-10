// CDP probe: list server wallets, check canonical + AgentCash presence.
// Auth from env file (values never printed).
const fs = require("fs");
const env = {};
for (const line of fs.readFileSync("C:/Users/jaded/AppData/Local/hermes/cache/scratch/cdp-env.txt", "utf8").split("\n")) {
  const i = line.indexOf("=");
  if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
}
const { CdpClient } = require("@coinbase/cdp-sdk");

(async () => {
  // Try both auth shapes: (id, secret-as-private-key) for v2 API keys
  const client = new CdpClient({
    apiKeyId: env.CDP_API_KEY_ID,
    apiKeySecret: env.CDP_API_KEY_SECRET,
    projectId: env.CDP_PROJECT_ID,
    walletSecret: env.CDP_WALLET_SECRET,
  });
  console.log("client created");
  try {
    const accounts = await client.evm.listAccounts();
    console.log("accounts:", JSON.stringify((accounts.accounts || accounts || []).map(a => ({
      address: (a.address || "").slice(0, 8) + "..." + (a.address || "").slice(-6),
      name: a.name
    }))));
  } catch (e) {
    console.log("listAccounts ERR:", e.message ? e.message.slice(0, 200) : String(e).slice(0, 200));
  }
})().catch(e => console.log("FATAL:", e.message ? e.message.slice(0, 200) : String(e).slice(0, 200)));
