// RAEN MCP gateway — streamable-HTTP entry point (for remote agents).
// Endpoint: POST /mcp  (MCP Streamable HTTP transport)
// Auth: Authorization: Bearer <MCP_GATEWAY_KEY>  (required when MCP_GATEWAY_KEY is set — it always should be,
//       because every tool call SPENDS the payer wallet's USDC).
import express from "express";
import { createRequire } from "node:module";
import { TOOLS } from "./tools.js";
import { registerKeyRoutes, isValidGatewayKey } from "./keys.js";
import { settleToolPayment, verifyToolPayment } from "./settle.js";
import { maybeRebateFirstCall } from "./rebate.js";
import { validateToolArgs, shouldSettle } from "./paid-call-policy.js";

const require = createRequire(import.meta.url);
// Fleet settlement telemetry (same drop-in middleware the other x402 walls use).
// Before 2026-12-30 the gateway emitted NOTHING to settlement-collector, so paid
// gateway calls were invisible in the sales ledger and /stats.
const settlementTelemetry = require("./settlement-telemetry.cjs");
// TIFF-AGENT-ESCALATE-01 (2026-11-17): machine-readable commercial terms +
// human handoff. Free routes — never gated by the /mcp paywall.
// ESM-safe CJS interop: this file is an ES module (package.json type:module);
// bare `require` throws at import time and crash-loops the machine.
const ESCALATE = require("./escalate-contract.cjs");

const TOOL_NAMES = TOOLS.map((t) => t.name);
const PROTOCOL_VERSION = "2025-03-26";
// Per-tool price in USD (mirrors src/tools.js wrap() prices). 1 USDC = 1e6 units.
const TOOL_PRICES_USD = {
  raen_law_lookup: 0.005,
  raen_ticker_analysis: 0.001,
  raen_dispute_letter: 0.01,
  raen_image_generate: 0.01,
  raen_contract_analysis: 0.005,
  raen_nft_collection_intel: 0.005,
  raen_discovery_audit: 0.01,
  raen_server_card: 0.005,
};

// Buyer-intent tags carried in resource.tags of every 402 challenge (CDP Bazaar
// search weights resource.tags). Each tag is 1-32 printable ASCII; keep <= 5.
const TOOL_TAGS = {
  raen_law_lookup: ["law lookup", "consumer protection law", "fcra", "fdcpa", "x402"],
  raen_ticker_analysis: ["ticker analysis", "stock analysis", "market consensus", "x402"],
  raen_dispute_letter: ["dispute letter", "credit dispute", "fdcpa", "x402"],
  raen_image_generate: ["image generation", "ai image generator", "text to image", "x402"],
  raen_contract_analysis: ["contract analysis", "contract review", "clause risk", "x402"],
  raen_nft_collection_intel: ["nft collection intel", "nft floor price", "nft due diligence", "opensea", "x402"],
  raen_discovery_audit: ["x402 discovery audit", "x402 manifest", "llms.txt", "server card", "x402"],
  raen_server_card: ["mcp server card", "agent card", "a2a agent card", "x402", "server card"],
};
const GENERIC_TAGS = ["x402", "mcp", "agent tools", "base", "usdc"];
function resourceTags(toolName) {
  return TOOL_TAGS[toolName] || GENERIC_TAGS;
}

// F1 fix wave 2026-11-26 (ShipGate402 day-one audit S1:402_BODY_THIN): the 402
// body must carry payment_instructions (snake_case, the fleet checker regex
// /payment_instructions/i) in BOTH the GET wall and every POST 402 — the
// camelCase paymentInstructions alone never matched, so body-parsing agents
// could not read the settle flow.
function withPaymentInstructions(challenge) {
  const a = challenge.accepts[0];
  const usd = (Number(a.amount) / 1e6).toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  const s =
    `1. Sign an x402 v2 exact-scheme payment for ${a.amount} (${usd} USDC) to ${a.payTo} on ${a.network}. ` +
    `2. REPEAT this exact request with the signed payload in the PAYMENT-SIGNATURE header (base64 JSON; legacy X-PAYMENT also accepted). The gateway verifies + settles via https://raen-facilitator.fly.dev/facilitator and returns the tool result with a payment-response header. ` +
    `3. Already settled? Just retry with your payload — settled authorizations are honored (single-use). If a settle landed but the tool result never arrived, claim it at https://settlement-collector.fly.dev/storefront/claims with your tx hash.`;
  challenge.paymentInstructions = s;
  challenge.payment_instructions = s;
  return challenge;
}

// Example tools/call arguments for the CDP Bazaar discovery declaration, keyed by tool name.
// Unknown names (incl. the "unpaid-request" gate sentinel) fall back to raen_law_lookup.
const TOOL_EXAMPLE_ARGS = {
  raen_law_lookup: { topic: "Delaware LLC formation" },
  raen_ticker_analysis: { ticker: "NVDA" },
  raen_dispute_letter: { creditor: "Example Bank", reason: "Debt is not mine / inaccurate reporting" },
  raen_image_generate: { prompt: "Minimalist lighthouse logo, flat vector style" },
  raen_contract_analysis: {
    text: "The Vendor may terminate this Agreement at any time without notice. All work product shall become the exclusive property of the Vendor.",
  },
  raen_nft_collection_intel: { slug: "pudgypenguins" },
  raen_discovery_audit: { url: "https://seller.example" },
  raen_server_card: { url: "https://seller.example", name: "Seller x402" },
};

// Bazaar discovery extension for a POST /mcp JSON-RPC body (body-style).
// The example body names the requested tool so the advertised example matches the SKU.
function bazaarPostExtension(toolName) {
  const exampleTool = TOOL_EXAMPLE_ARGS[toolName] ? toolName : "raen_law_lookup";
  const usd = TOOL_PRICES_USD[toolName] ?? 0.005;
  const price = `$${usd.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")}`;
  return {
    info: {
      input: {
        type: "http",
        method: "POST",
        bodyType: "json",
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: exampleTool, arguments: TOOL_EXAMPLE_ARGS[exampleTool] },
        },
      },
      output: {
        type: "json",
        example: { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: `[${exampleTool} · ${price} x402 paid · live] ...` }] } },
      },
    },
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        input: {
          type: "object",
          properties: {
            type: { type: "string", const: "http" },
            method: { type: "string", enum: ["POST"] },
            bodyType: { type: "string", enum: ["json"] },
            body: { type: "object", description: "MCP JSON-RPC 2.0 tools/call body" },
          },
          required: ["type", "method", "bodyType", "body"],
          additionalProperties: false,
        },
        output: {
          type: "object",
          properties: { type: { type: "string" }, example: { type: "object" } },
          required: ["type"],
        },
      },
      required: ["input"],
    },
  };
}

// Bazaar discovery extension for the GET /mcp discovery wall (query-style, no body).
// A body-style declaration on a GET challenge fails CDP validate with
// `bazaar.info.input.method.matches_request: Endpoint declares method POST but was probed with GET`
// because declareDiscoveryExtension forces info.input.method=POST whenever bodyType is present.
function bazaarGetExtension() {
  return {
    info: {
      input: { type: "http", method: "GET", queryParams: {} },
      output: {
        type: "json",
        example: {
          x402Version: 2,
          error: "Payment required",
          resource: { url: "https://raen-mcp-gateway.fly.dev/mcp", serviceName: "raen-mcp-gateway" },
        },
      },
    },
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        input: {
          type: "object",
          properties: {
            type: { type: "string", const: "http" },
            method: { type: "string", enum: ["GET"] },
            queryParams: { type: "object", properties: {}, additionalProperties: false },
          },
          required: ["type", "method"],
          additionalProperties: false,
        },
        output: {
          type: "object",
          properties: { type: { type: "string" }, example: { type: "object" } },
          required: ["type"],
        },
      },
      required: ["input"],
    },
  };
}

// Canonical x402 v2 challenge (mirrors GET /mcp wall). Amount matches the requested tool.
function x402Challenge(toolName) {
  const usd = TOOL_PRICES_USD[toolName] ?? 0.005;
  return withPaymentInstructions({
    x402Version: 2,
    error: "Payment required",
    resource: {
      url: "https://raen-mcp-gateway.fly.dev/mcp",
      description: `RAEN MCP Gateway tool call (${toolName}) — $${usd.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")} USDC on Base Mainnet. First call free via charge-and-rebate, or use a free dev key from /keys/request.`,
      mimeType: "application/json",
      serviceName: "raen-mcp-gateway",
      tags: resourceTags(toolName),
    },
    accepts: [{
      scheme: "exact",
      network: "eip155:8453",
      amount: String(Math.round(usd * 1e6)),
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      payTo: "0x9b8a27e03CEbA490953cDa8AB1291c0E13bAf72f",
      maxTimeoutSeconds: 300,
      extra: { name: "USD Coin", version: "2" },
    }],
    extensions: {
      bazaar: bazaarPostExtension(toolName),
    },
  });
}

function toolDefs() {
  return TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    // MCP tool annotations (ARC-63: mcptry listing score + client spend hints).
    annotations: {
      title: t.title || t.name,
      readOnlyHint: true, // paid API calls produce content; they modify no external system
      destructiveHint: false,
      idempotentHint: false, // each call is a separately settled x402 micropayment
      openWorldHint: true, // calls hit live RAEN x402 fleet endpoints
    },
  }));
}

const app = express();
app.use(express.json({ limit: "2mb" }));
// Settlement telemetry: every challenge / settled / failed / free request on
// /mcp is posted to settlement-collector (X402_COLLECTOR_URL + X402_COLLECTOR_KEY
// are Fly secrets on this app). Mounted after express.json so the price can be
// resolved from the tool name; never blocks or alters a response.
app.use(settlementTelemetry({
  service: "raen-mcp-gateway",
  priceMap: (req) => {
    const name = req.body && req.body.params && req.body.params.name;
    return name ? TOOL_PRICES_USD[name] ?? null : null;
  },
}));

app.get("/health", (_req, res) => res.json({ ok: true, service: "raen-mcp-gateway", tools: TOOL_NAMES }));

registerKeyRoutes(app);

// Discovery surfaces (static, no auth): x402scan reads /openapi.json, agents read /llms.txt,
// ERC-8004 verifiers read /.well-known/agent-registration.json.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const DOCS_DIR = dirname(fileURLToPath(import.meta.url));
const sendDoc = (file, type) => (_req, res) => { try { res.type(type).send(readFileSync(join(DOCS_DIR, file))); } catch { res.status(404).end(); } };
app.get("/llms.txt", sendDoc("llms.txt", "text/plain; charset=utf-8"));
app.get("/openapi.json", sendDoc("openapi.json", "application/json"));
// TIFFANY 2026-11-22: standard x402 manifest path was 404 — crawler-facing
// manifest (resources shape, canonical payTo) + free pricing sheet.
app.get("/.well-known/x402.json", sendDoc("x402.json", "application/json"));
// [TIFFANY 2026-12-12] ERC-8257 / OpenSea Agent Tool Registry manifest path:
// the registry verifier expects https://<origin>/.well-known/ai-tool/<slug>.json
app.get(["/.well-known/ai-tool/raen-mcp-gateway.json", "/.well-known/ai-tool/raen-mcp-gateway"], sendDoc("ai-tool-raen-mcp-gateway.json", "application/json"));
app.get("/pricing.md", sendDoc("pricing.md", "text/markdown; charset=utf-8"));
app.get("/icon.svg", sendDoc("icon.svg", "image/svg+xml"));
app.get("/.well-known/x402", sendDoc("openapi.json", "application/json"));
app.get("/.well-known/agent-registration.json", sendDoc("agent-registration.json", "application/json"));
// A2A Protocol AgentCard (A2A discovery spec) — distinct from the ERC-8004 registration above.
app.get(["/.well-known/agent-card.json", "/.well-known/agent.json"], sendDoc("agent-card.json", "application/json"));
// MCP server card (MCP discovery convention) + sample paid responses (x402-discovery-surface skill).
app.get("/.well-known/mcp/server-card.json", sendDoc("mcp-server-card.json", "application/json"));
app.get(["/sample", "/sample.json"], sendDoc("sample.json", "application/json"));

app.get("/terms.json", (_req, res) => res.json(ESCALATE.terms));
app.get(["/human", "/human.json"], (_req, res) => res.json(ESCALATE.human));

// [ROOT_HTML fix, fix wave 2026-11-26] manifest-lint: the root served HTML to
// Accept: application/json — the front-door handshake failure for agents.
// Machines (and any client not explicitly asking for HTML) get the JSON index
// at /; browsers (Accept: text/html) keep the landing page below.
function rootHandshake() {
  return {
    ok: true,
    service: "raen-mcp-gateway",
    handshake: "root-machine-index",
    description: "Bearer-gated MCP server exposing RAEN's paid x402 services on Base Mainnet (USDC, pay per call). initialize/ping/tools/list are free; tools/call settles per tool via x402.",
    manifest: "/.well-known/x402.json",
    openapi: "/openapi.json",
    llms_txt: "/llms.txt",
    pricing: "/pricing.md",
    sample: "/sample",
    mcp_server_card: "/.well-known/mcp/server-card.json",
    agent_card: "/.well-known/agent-card.json",
    health: "/health",
    endpoints: [
      { path: "/mcp", method: "POST", price: "$0.001–$0.01 USDC per tools/call (law lookup / contract analysis / NFT collection intel / server card $0.005, ticker $0.001, dispute letter / image / discovery audit $0.01)", protocol: "x402 v2 exact, USDC on Base (eip155:8453)", payTo: "0x9b8a27e03CEbA490953cDa8AB1291c0E13bAf72F", free_methods: ["initialize", "ping", "tools/list"] },
      { path: "/mcp", method: "GET", price: "free", description: "Canonical x402 v2 discovery challenge (402)" },
    ],
    payment: { scheme: "exact", network: "eip155:8453", asset: "USDC (Base)", payTo: "0x9b8a27e03CEbA490953cDa8AB1291c0E13bAf72F" },
    recovery: "https://settlement-collector.fly.dev/storefront/claims",
    docs: "https://raen-mcp-gateway.fly.dev/openapi.json",
  };
}
app.use((req, res, next) => {
  if (req.path !== "/" || (req.method !== "GET" && req.method !== "HEAD")) return next();
  const accept = String(req.headers.accept || "");
  if (/text\/html/i.test(accept)) return next();
  res.set("Cache-Control", "public, max-age=60");
  return res.json(rootHandshake());
});

// [POST-ROOT] 2027-01-02 CROWN: agents probe the root with POST too. Any non-GET/HEAD
// root request gets the same machine handshake instead of Express's HTML
// "Cannot POST /" 404 (GET/HEAD keep the JSON index above and the HTML landing page below).
app.all("/", (req, res, next) => {
  if (req.method === "GET" || req.method === "HEAD") return next();
  res.set("Allow", "GET, HEAD, OPTIONS");
  res.json(rootHandshake());
});

// Landing page (GET /): lightweight discoverability surface linking the Agent Kit and free tools.
app.get("/", (_req, res) => {
  res.type("html").send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>RAEN MCP Gateway — paid x402 tools for AI agents</title>
<meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:system-ui;background:#0d1117;color:#e6edf3;max-width:640px;margin:3rem auto;padding:0 1rem">
<h1>RAEN MCP Gateway</h1>
<p>Bearer-gated MCP server exposing RAEN's paid x402 services on Base Mainnet (USDC, pay per call $0.001–$0.01).</p>
<p><b>Connect:</b> POST JSON-RPC to <code>/mcp</code> with <code>Authorization: Bearer &lt;key&gt;</code>. Tools: raen_law_lookup, raen_ticker_analysis, raen_dispute_letter, raen_image_generate, raen_contract_analysis, raen_nft_collection_intel, raen_discovery_audit, raen_server_card.</p>
<ul>
<li><a style="color:#58a6ff" href="https://github.com/bshelby88/raen-agent-kit">RAEN Agent Kit</a> — LangChain/LangGraph + CrewAI templates</li>
<li><a style="color:#58a6ff" href="https://github.com/bshelby88/x402-cookbook">x402 Integration Cookbook</a> — copy-paste client recipes</li>
<li><a style="color:#58a6ff" href="https://bshelby88.github.io/x402-linter/">x402 Manifest Linter</a> — validate your x402.json free</li>
<li><a style="color:#58a6ff" href="https://bshelby88.github.io/x402-scorecard/">x402 Launch Readiness Scorecard</a> — is your paid API agent-ready? 60-second score</li>
<li><a style="color:#58a6ff" href="https://bshelby88.github.io/raen-payback-calculator/">x402 Payback Calculator</a> — pay-per-call vs flat SaaS, side by side</li>
<li><a style="color:#58a6ff" href="https://x402-playground.fly.dev/">x402 Live Playground</a> — watch a real 402 challenge decoded live, no wallet needed</li>
<li><a style="color:#58a6ff" href="https://bshelby88.github.io/x402-paywall-generator/">x402 Paywall Code Generator</a> — copy-paste 402 middleware (Express / Hono / FastAPI) on Base USDC</li>
<li><a style="color:#58a6ff" href="https://bshelby88.github.io/raen-postman/">Run in Postman</a> — one-click collection for all 6 tools; unpaid requests fetch a live 402 free</li>
<li><a style="color:#58a6ff" href="https://bshelby88.github.io/raen-live-badges/">Live Badges</a> — embeddable per-service price badges ($0.001–$5.00)</li>
<li><a style="color:#58a6ff" href="/.well-known/agent-card.json">A2A Agent Card</a> · <a style="color:#58a6ff" href="/.well-known/mcp/server-card.json">MCP Server Card</a> · <a style="color:#58a6ff" href="/.well-known/agent-registration.json">ERC-8004 registration</a></li>
<li><a style="color:#58a6ff" href="https://raen-blog-x402.fly.dev/">RAEN Blog</a> · <a style="color:#58a6ff" href="/health">health</a></li>
</ul>
<p>Free 30-day dev key, self-serve: POST <code>/keys/request</code> with <code>{"email":"you@example.com"}</code> and click the link we email you. Registry: io.github.bshelby88/raen-mcp. Sales ledger: <a style="color:#58a6ff" href="https://settlement-collector.fly.dev/ledger">settlement-collector.fly.dev/ledger</a>.</p>
</body></html>`);
});


// OpenAPI discovery document (GET /openapi.json) — required for x402scan SIWX registration.
app.get("/openapi.json", (_req, res) => {
  const HOST = "https://raen-mcp-gateway.fly.dev";
  res.json({
    openapi: "3.0.3",
    info: { title: "RAEN MCP Gateway", version: "1.0.0", description: "Bearer-gated MCP server exposing RAEN's paid x402 services on Base Mainnet (USDC, pay per call)." },
    servers: [{ url: HOST }],
    paths: {
      "/mcp": {
        post: {
          summary: "MCP JSON-RPC endpoint (Streamable HTTP)",
          description: "Send JSON-RPC 2.0 requests: initialize, tools/list, tools/call. Authorization: Bearer required. x402 payment per tool call via Base Mainnet USDC.",
          security: [{ bearerAuth: [] }],
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { jsonrpc: { type: "string", example: "2.0" }, id: { type: "integer" }, method: { type: "string", enum: ["initialize", "ping", "tools/list", "tools/call"] }, params: { type: "object" } }, required: ["jsonrpc", "id", "method"] } } } },
          responses: { "200": { description: "JSON-RPC response", content: { "application/json": { schema: { type: "object" } } } } }
        }
      },
      "/health": { get: { summary: "Health check", responses: { "200": { description: "OK" } } } }
    },
    "x-mcp-tools": TOOL_NAMES.map((name) => ({ name })),
    components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } } }
  });
});

// x402 wall on GET /mcp — serves the canonical x402 v2 402 challenge for discovery/registration.
app.get("/mcp", (req, res) => {
  const challenge = {
    x402Version: 2,
    error: "Payment required",
    resource: {
      url: "https://raen-mcp-gateway.fly.dev/mcp",
      description: "RAEN MCP Gateway — bearer-gated MCP server with 8 paid x402 tools (legal research, ticker analysis, dispute letters, image generation, contract analysis, NFT collection intel, discovery-surface audit, MCP/A2A server-card generation). Pay per call in USDC on Base; first call free via charge-and-rebate.",
      mimeType: "application/json",
      serviceName: "raen-mcp-gateway",
      tags: GENERIC_TAGS,
    },
    accepts: [{
      scheme: "exact",
      network: "eip155:8453",
      amount: "5000",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      payTo: "0x9b8a27e03CEbA490953cDa8AB1291c0E13bAf72f",
      maxTimeoutSeconds: 300,
      extra: { name: "USD Coin", version: "2" },
    }],
    extensions: {
      bazaar: bazaarGetExtension(),
    },
  };
  withPaymentInstructions(challenge);
  res.set("payment-required", Buffer.from(JSON.stringify(challenge)).toString("base64"));
  res.status(402).json(challenge);
});

// Stateless streamable-HTTP: direct JSON-RPC dispatch per POST (JSON responses, no session state).
app.post("/mcp", async (req, res) => {
  const body = req.body;
  // Auth state computed FIRST so the payment gate can answer BEFORE JSON-RPC
  // schema validation (HIVE402 listing fix, 2026-11-26: the MCP validator
  // graded the wall from an invalid POST and read "Expected 402, got 400").
  // Unauthenticated invalid POSTs hit the 402 challenge; keyed clients keep
  // strict MCP 400 semantics. Valid requests never enter this branch, so no
  // real MCP client path changes.
  const auth = req.headers.authorization || "";
  const hasValidKey = auth.startsWith("Bearer ") && isValidGatewayKey(auth.slice(7));
  const payHeader = req.headers["payment-signature"] || req.headers["x-payment"] || null;
  const isNotification = body && body.jsonrpc === "2.0" && body.id === undefined;
  if (!body || body.jsonrpc !== "2.0" || (!isNotification && body.id === undefined)) {
    if (!hasValidKey) {
      const challenge = x402Challenge("unpaid-request");
      challenge.resource = {
        url: "https://raen-mcp-gateway.fly.dev/mcp",
        description: "RAEN MCP Gateway — this unauthenticated POST was answered by the payment gate before JSON-RPC validation. Valid requests: initialize, ping, tools/list (free), tools/call ($0.001–$0.01 USDC on Base per tool, first call free via charge-and-rebate).",
        mimeType: "application/json",
        serviceName: "raen-mcp-gateway",
        tags: GENERIC_TAGS,
      };
      res.set("payment-required", Buffer.from(JSON.stringify(challenge)).toString("base64"));
      return res.status(402).json(challenge);
    }
    return res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" } });
  }
  if (isNotification) return res.status(202).end();
  // Auth: discovery methods (initialize/ping/tools/list) are open so x402 marketplaces
  // can verify the endpoint. tools/call requires either a valid Bearer key (dev keys /
  // MCP_GATEWAY_KEY) or an x402 payment — unpaid calls get the canonical 402 challenge.
  if (body.method === "tools/call" && !hasValidKey) {
  const toolName = (body.params || {}).name || "unknown-tool";
  if (!payHeader) {
    // x402Challenge() already carries paymentInstructions + payment_instructions
    // (F1 fix wave 2026-11-26).
    const challenge = x402Challenge(toolName);
    res.set("payment-required", Buffer.from(JSON.stringify(challenge)).toString("base64"));
    return res.status(402).json(challenge);
  }
  // COST-GUARD (2027-01-02): verify the caller's payment BEFORE the handler runs.
  // The handler makes a paid upstream call with the gateway's own payer wallet
  // (RAEN_PAYER_KEY), so with the old order any caller sending a bogus
  // PAYMENT-SIGNATURE / x-payment header forced real upstream payments (observed
  // 2027-01-02: 6 bogus probes -> 6 x $0.005 settlements from AgentCash). This is
  // verify-only; settlement still happens AFTER a successful handler result (F1).
  {
    const usd = TOOL_PRICES_USD[toolName] ?? 0.005;
    const pre = await verifyToolPayment(payHeader, toolName, usd);
    if (!pre.ok) {
      const challenge = x402Challenge(toolName);
      challenge.error = `Payment rejected (${pre.kind}): ${pre.detail}`;
      res.set("payment-required", Buffer.from(JSON.stringify(challenge)).toString("base64"));
      return res.status(402).json(challenge);
    }
  }
  // F1 SETTLE-ORDER DOCTRINE (Franklin ruling afc8fa4b, 2026-11-17): the tool
  // handler runs FIRST (deliverable is produced), settlement happens only on a
  // successful result, and the result is released only after settlement. The old
  // order (settle -> handler) charged payers for handler failures — the
  // VALIDATION_ONLY incident shape. With the new order a handler failure never
  // charges anyone, and the buyer's signed authorization was never settled, so it
  // remains valid for a clean retry.
  }
  try {
  let result;
  switch (body.method) {
    case "initialize":
      result = {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "raen-mcp", version: "1.0.0" },
        // MCP spec: `instructions` is a top-level InitializeResult field (it was
        // nested inside serverInfo, where standard clients ignore it).
        // TRUTH: the x402 Dev Quest URL is DEPLOYMENT_DISABLED on Vercel (402) —
        // point at the working self-serve dev-key endpoint instead.
        instructions:
          'RAEN paid x402 services. Each tool call spends USDC on Base via the x402 protocol; prices are listed per tool. New wallets get their first call free (charge-and-rebate, net $0). Free 30-day dev key: POST /keys/request with {"email":"you@example.com"}.',
      };
      break;
    case "ping":
      result = {};
      break;
    case "tools/list":
      result = { tools: toolDefs() };
      break;
    case "tools/call": {
      const { name, arguments: args } = body.params || {};
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
      // ARC-113 (2026-12-30): validate against the advertised inputSchema BEFORE
      // the handler runs, so malformed arguments never spend the gateway's own
      // upstream payment and never reach settlement.
      const check = validateToolArgs(tool.inputSchema, args);
      if (!check.ok) {
        throw Object.assign(new Error(`Invalid arguments for ${name}: ${check.errors.join("; ")}`), { code: -32602 });
      }
      result = await tool.handler(args ?? {});
      if (result && result.isError === true) {
        console.warn(`[mcp] ${name} handler returned isError=true; no payment will be settled`);
      }
      break;
    }
    default:
      throw Object.assign(new Error(`Method not found: ${body.method}`), { code: -32601 });
  }
  // F1: settle AFTER the deliverable was produced, BEFORE releasing it.
  // ARC-113: a handler result with isError=true is NOT a deliverable — the buyer
  // is never charged for it (no settlement, no payment-response header).
  if (shouldSettle({ method: body.method, hasValidKey, result })) {
    const toolName = (body.params || {}).name || "unknown-tool";
    const usd = TOOL_PRICES_USD[toolName] ?? 0.005;
    const settle = await settleToolPayment(payHeader, toolName, usd);
    if (!settle.ok) {
      const challenge = x402Challenge(toolName);
      challenge.error = `Payment rejected (${settle.kind}): ${settle.detail}`;
      res.set("payment-required", Buffer.from(JSON.stringify(challenge)).toString("base64"));
      return res.status(402).json(challenge);
    }
    res.set("payment-response", Buffer.from(JSON.stringify(settle.receipt)).toString("base64"));
    if (settle.tx) console.log(`[mcp] ${toolName} unlocked by settlement tx=${settle.tx}`);
    // ARC-112 free-first-call: refund the first settled call from a wallet. Bounded
    // wait (8s) so the rebate request is actually sent before the response returns and
    // the machine can suspend; a failure never blocks or fails the buyer's call.
    const payer = settle.payer || (settle.receipt && settle.receipt.payer) || null;
    if (payer) {
      const rebate = await Promise.race([
        maybeRebateFirstCall({ payer, amountUsd: usd, settleTx: settle.tx || null, toolName }),
        new Promise((r) => setTimeout(() => r({ ok: false, skipped: "timeout" }), 8000)),
      ]);
      if (!rebate.ok && rebate.skipped && rebate.skipped !== "disabled") {
        console.log(`[REBATE] skipped for ${payer}: ${rebate.skipped}`);
      }
    }
  }
  res.json({ jsonrpc: "2.0", id: body.id, result });
  } catch (err) {
  // F1: this catch fires BEFORE any settlement has occurred on the paid path —
  // the payer was never charged. Say so explicitly.
  const code = err.code === -32601 || err.code === -32602 ? err.code : -32000;
  res.json({ jsonrpc: "2.0", id: body.id, error: { code, message: `${err.message} (no payment was taken; paid calls settle only after a successful result)` } });
  }
  });

// === A2A/MCP Catalog Discovery Routes (RAEN-2026-11-26) ===
// x402scan SIWX registration requires a valid x-payment-info schema.
// These routes expose the MCP catalog in a machine-readable form for external discovery.
app.get("/tools/list", (_req, res) => {
  res.json({ tools: toolDefs(), total_tools: toolDefs().length });
});
// SECURITY 2026-11-26: unauthenticated POST /tools/call removed (ran paid tool handlers with no payment/key check).
// Tool calls go through POST /mcp (x402 / Bearer gated) only.
// === End catalog routes ===

// HIVE402 companion: a body that fails JSON parsing never reaches the handler —
// express's default 400 fires before the payment gate. Unauthenticated parse
// failures on /mcp get the canonical 402 challenge instead; keyed clients and
// any other error fall through to the default handler.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && err.type === "entity.parse.failed") {
    const auth = req.headers.authorization || "";
    const keyed = auth.startsWith("Bearer ") && isValidGatewayKey(auth.slice(7));
    if (!keyed) {
      const challenge = x402Challenge("unpaid-request");
      res.set("payment-required", Buffer.from(JSON.stringify(challenge)).toString("base64"));
      return res.status(402).json(challenge);
    }
  }
  next(err);
});

const port = process.env.PORT || 8080;
app.listen(port, () => console.log(`raen-mcp-gateway streamable-http listening on :${port}/mcp`));
