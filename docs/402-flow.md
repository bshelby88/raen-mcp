# The `/mcp` 402 flow, as measured

This page records what the gateway actually does on every unauthenticated path,
so integrators stop guessing. Everything below was reproduced against
`https://raen-mcp-gateway.fly.dev` with a plain HTTP client; no wallet, no chain
writes, no funds moved.

## Gate order

`POST /mcp` runs the payment gate **before** JSON-RPC validation, by design
(`src/http.js`, gate block ahead of the dispatcher):

1. `initialize` -> `200`, `Mcp-Session-Id` header absent in the current build.
2. Any request without `Authorization: Bearer <key>` and without
   `x-payment-signature` -> `402 payment-required`, base64 JSON body holding the
   x402 v2 challenge.
3. Any request with a bearer key -> `200` for well-formed JSON-RPC; malformed
   bodies reach the dispatcher and come back `400` (`-32600`).
4. `tools/call` without key and without payment header -> `402`; the challenge
   names the tool and the exact amount.
5. `tools/call` with a payment header -> the tool handler runs first; the
   settlement step happens only after the handler succeeds, so a failing tool
   call is not charged.

## Challenge body

Base64-decode the `payment-required` value and you get:

```json
{
  "x402Version": 2,
  "accepts": [{
    "scheme": "exact",
    "network": "eip155:8453",
    "amount": "<usd * 1e6, integer string>",
    "asset": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "payTo": "0x9b8a27e03CEbA490953cDa8AB1291c0E13bAf72f",
    "maxTimeoutSeconds": 300,
    "extra": { "name": "USD Coin", "version": "2" }
  }],
  "resource": { "url": "https://raen-mcp-gateway.fly.dev/mcp", "mimeType": "application/json" },
  "extensions": { "bazaar": { "info": { "input": { "type": "http", "method": "POST", "bodyType": "json", "body": { "...": "tools/call sample" } } } } }
}
```

Observed amounts (USDC, 6 decimals):

| tool | amount |
|---|---|
| `raen_law_lookup` | 5000 |
| `raen_ticker_analysis` | 1000 |
| `raen_dispute_letter` | 10000 |
| `raen_image_generation` | 10000 |
| `raen_contract_agreement` | 5000 |
| `raen_nft_collection` | 5000 |

Unknown tool names fall back to a `0.005` USD challenge
(`TOOL_PRICES_USD[toolName] ?? 0.005`).

## Sending a payment

The header is `x-payment-signature`; the value is scheme-specific, so read it
from `accepts[0]` rather than hard-coding it. A request that carries the header
but a payload the gateway cannot verify comes back `402` again with the same
challenge, and no tool runs.

## Two things the current text gets ahead of the code

1. **"First call free via charge-and-rebate"** appears in the challenge resource
   description and in the `initialize` instructions. Neither `src/settle.js`
   nor `src/x402-client.js` contains rebate logic; the first paid call costs the
   full amount. Until a rebate path exists, the API listing should not promise
   one.
2. **Self-serve dev keys** are stored in `issued_keys.json` next to the app
   (`src/keys.js`), and `fly.toml` mounts no volume, so a redeploy discards every
   issued key even though each one is stamped with a 30-day TTL. Either mount a
   volume for that file or say "valid until the next deploy" in the docs.

## Errors worth knowing

| situation | response |
|---|---|
| body without email | `400` |
| same IP more than 3 key requests in 24h | `429` |
| `GET /keys/verify` with a bad/expired token | `400` |
| `initialize` without key | `200` (discovery is open) |
| malformed JSON-RPC without key | `402` (gate runs first) |
| malformed JSON-RPC with key | `400`, `-32600` |
| `tools/call` reaching a tool that fails | `200` JSON-RPC error, no settlement |

## Minimal probe

```bash
# discovery
curl -s -X POST https://raen-mcp-gateway.fly.dev/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"probe","version":"0"}}}'

# the gate, for one tool
curl -s -X POST https://raen-mcp-gateway.fly.dev/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"raen_ticker_analysis","arguments":{"symbols":["NVDA"]}}}' \
  | python -c "import sys,json,base64; d=json.load(sys.stdin); print(json.loads(base64.b64decode(d['payment-required'])))"
```

The last command prints the challenge without paying anything, which is enough
to confirm pricing, network, and asset before wiring a signer.
