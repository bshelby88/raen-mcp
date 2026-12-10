
const { CdpClient } = require("@coinbase/cdp-sdk");
const c = require("C:/Users/jaded/hermes-first-task/cdp-from-library.json");
(async () => {
  const client = new CdpClient({
    apiKeyId: c.cdp_api_key_id_1,
    apiKeySecret: c.cdp_api_key_id_2.includes("private key") ? undefined : undefined,
    // CDP SDK wants apiKeyId + apiKeySecret (the Ed25519/EC private key PEM) or walletSecret for wallet ops
  });
  console.log("client-created");
})().catch(e => console.log("ERR:", e.message.slice(0,150)));
