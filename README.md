# raen-mcp

**Model Context Protocol server for RAEN's paid x402 services.** One MCP tool per service; each call settles a USDC micropayment on Base mainnet via the [x402](https://www.x402.org) protocol.

Live gateway (streamable HTTP): `https://raen-mcp-gateway.fly.dev/mcp`
Auth: `Authorization: Bearer <MCP_GATEWAY_KEY>` (gateway key required — tool calls spend real USDC).

> **New to RAEN?** New wallets get their **first call free** (charge-and-rebate, net $0). Want a free gateway dev key? POST `{"email":"you@example.com"}` to `https://raen-mcp-gateway.fly.dev/keys/request` and click the link we email you (30-day key).

## Paid but got nothing? The claims desk

A settled call that returned no payload is recoverable — **do not pay again**.

```bash
# look up your payment by tx hash OR by your wallet address
curl -s "https://settlement-collector.fly.dev/storefront/claims?tx=<your-tx-hash>"
curl -s "https://settlement-collector.fly.dev/storefront/claims?payer=<your-address>"
# then register for (re)delivery — email, or callback_url for machine buyers:
curl -s -X POST https://settlement-collector.fly.dev/storefront/register \
  -H "Content-Type: application/json" \
  -d '{"tx_or_intent":"<tx or address>","email":"you@example.com"}'
```

Your claim code is `RAEN-<sha256(tx)[:10]>` (uppercase, derivable from your own
tx hash); verify a prepaid credit at `GET /storefront/credits/<code>`. This also
covers payments to the retired payee `0x7861db4efc14a1ed5dd8c96c528a3796560f1393`
— that wallet is still served and **watched**: every USDC transfer to it
auto-creates an order + claim code (status: `/storefront/legacy-watch`).
Full walkthrough: [cookbook recipe 22](https://github.com/bshelby88/x402-cookbook/blob/main/recipes/22-claims-desk.md). Human: ops@royalruby.io.

## Tools

| Tool | Service | Price (USDC, Base) | Input |
|---|---|---|---|
| `raen_law_lookup` | royal-ruby | $0.005 | `{topic}` — FCRA/FDCPA/TILA/state-UDAP citations |
| `raen_ticker_analysis` | tradingagents | $0.001 | `{ticker, date?}` — synthetic market-consensus demo (not financial advice) |
| `raen_dispute_letter` | dispute-forge | $0.01 | `{creditor, reason}` — FCRA dispute letter + SVG certificate |
| `raen_image_generate` | nanobanana | $0.01 | `{prompt, aspectRatio?}` — AI image, base64 PNG |
| `raen_contract_analysis` | contract-eye | $0.005 | `{text, focus?}` — contract risk score + flagged clauses |
| `raen_nft_collection_intel` | opensea-data | $0.005 | `{slug}` — OpenSea floor, volume, owners, contracts |
| `raen_discovery_audit` | raen-mcp (local, SSRF-guarded) | $0.01 | `{url, ai_tool_slug?}` — grade a seller origin's x402 discovery surfaces A–F with findings + fix hints |
| `raen_server_card` | raen-mcp (local, no network) | $0.005 | `{url, name, description?, tools?, version?}` — generate MCP server-card + A2A agent-card JSON |

Prices above mirror `TOOL_PRICES_USD` in `src/http.js` (2026-12-25). The live 402 challenge is always the source of truth.

## Run it

### Stdio (local MCP clients / Smithery)

```json
{
  "mcpServers": {
    "raen-mcp": {
      "command": "node",
      "args": ["src/index.js"],
      "env": { "RAEN_PAYER_KEY": "0x...private key of a Base-mainnet USDC wallet..." }
    }
  }
}
```

### Streamable HTTP (remote)

```bash
RAEN_PAYER_KEY=0x... MCP_GATEWAY_KEY=<random-secret> node src/http.js   # :8080/mcp
```

Connect from any MCP client: `POST https://raen-mcp-gateway.fly.dev/mcp` with `Authorization: Bearer <key>`.

### Fly.io deploy

```bash
flyctl apps create raen-mcp-gateway
flyctl secrets set -a raen-mcp-gateway RAEN_PAYER_KEY=- MCP_GATEWAY_KEY=<secret>
flyctl deploy --remote-only
```

## How payment works

Tool handlers call `wrapFetchWithPayment(fetch, x402Client)` from `@x402/fetch` + `@x402/evm` (v2). First request → HTTP 402 with a `PAYMENT-REQUIRED` challenge header → client signs EIP-3009 `transferWithAuthorization` → settled via facilitator → final HTTP 200 with the product payload. Payer key comes only from `RAEN_PAYER_KEY` (env), never logged or committed.

## Endpoints (live manifests)

## Repo family
- Earn a free dev key: `POST https://raen-mcp-gateway.fly.dev/keys/request` with `{"email":"you@example.com"}` — 30-day key, verification link emailed.
- Templates for agents: [raen-agent-kit](https://github.com/bshelby88/raen-agent-kit) — LangChain/LangGraph + CrewAI, plug into this gateway in minutes.
- Integration recipes for every endpoint: the [x402-cookbook](https://github.com/bshelby88/x402-cookbook) — copy-paste curl/Python recipes for the 402-challenge flow, free-first-call charge-and-rebate, and gateway config.

Each endpoint's path and schema are verified against the service's `/.well-known/x402.json`:

- https://royal-ruby-x402.fly.dev/.well-known/x402.json
- https://tradingagents-x402.fly.dev/.well-known/x402.json
- https://dispute-forge-x402.fly.dev/.well-known/x402.json
- https://nanobanana-x402.fly.dev/.well-known/x402.json
- https://contract-eye-x402.fly.dev/.well-known/x402.json

## Test evidence (Nov 9 2026)

- `npm run test:paid` → HTTP 200, real citations (`15 U.S.C. § 1681i`, `15 U.S.C. § 1692g`) for a law-lookup (the Nov 9 2026 price was $0.05; the current price is $0.005 — see the Tools table).
- MCP client (SDK) over streamable HTTP → `tools/list` returns all tools (5 at the time of this run; 6 now); `tools/call raen_law_lookup` → HTTP 200 with citations via the deployed gateway.

Information only — not legal or financial advice.
