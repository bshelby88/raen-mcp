
import { CdpClient } from "@coinbase/cdp-sdk";
import { readFileSync } from "fs";
const c = JSON.parse(readFileSync("C:/Users/jaded/hermes-first-task/cdp-from-library.json", "utf8"));
const wrap = (body, hdr) => `-----BEGIN ${hdr}-----\n${body}\n-----END ${hdr}-----\n`;
const b64ok = s => /^[A-Za-z0-9+/=\r\n]+$/.test(s);
const combos = [
  ["pkcs8 secret2", c.cdp_api_key_id_1, wrap(c.cdp_wallet_secret_2, "PRIVATE KEY")],
  ["ecpkcs8 secret2", c.cdp_api_key_id_1, wrap(c.cdp_wallet_secret_2, "EC PRIVATE KEY")],
  ["old secret3", c.cdp_api_key_id_1, wrap(c.cdp_wallet_secret_old, "PRIVATE KEY")],
  ["old as ed25519", c.cdp_api_key_id_1, c.cdp_wallet_secret_old],
];
for (const [label, id, sec] of combos) {
  try {
    const client = new CdpClient({ apiKeyId: id, apiKeySecret: sec });
    const accounts = await client.evm.listAccounts();
    const arr = accounts.accounts ?? accounts;
    console.log(label, "-> OK, accounts:", Array.isArray(arr) ? arr.length : "?");
    for (const a of (arr ?? []).slice(0, 15)) {
      const addr = (a.address ?? "").toLowerCase();
      console.log("   ", a.name ?? a.id ?? "?", addr.slice(0,10) + "..." + addr.slice(-6));
    }
    break;
  } catch (e) {
    console.log(label, "->", String(e.message).slice(0, 110));
  }
}
