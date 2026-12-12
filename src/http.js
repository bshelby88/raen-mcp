// RAEN MCP gateway — streamable-HTTP entry point (for remote agents).
// Endpoint: POST /mcp  (MCP Streamable HTTP transport)
// Auth: Authorization: Bearer <MCP_GATEWAY_KEY>  (required when MCP_GATEWAY_KEY is set — it always should be,
//       because every tool call SPENDS the payer wallet's USDC).
import express from "express";
import { TOOLS } from "./tools.js";
import { registerKeyRoutes, isValidGatewayKey } from "./keys.js";
import { settleToolPayment } from "./settle.js";
import settlementTelemetry from "./settlement-telemetry.cjs";

const TOOL_NAMES = TOOLS.map((t) => t.name);
const PROTOCOL_VERSION = "2025-03-26";
// Per-tool price in USD (mirrors src/tools.js wrap() prices). 1 USDC = 1e6 units.
// [LADDER] Nov-24 owner-approved: tools/call $0.05 -> $0.005; cheapest tool
// (raen_ticker_analysis — synthetic demo) $0.001; dispute_letter mirrors
// repriced downstream dispute-forge $0.01; image_generate stays $0.01 (real
// per-call Gemini cost).
const TOOL_PRICES_USD = {
  raen_law_lookup: 0.005,
  raen_ticker_analysis: 0.001,
  raen_dispute_letter: 0.01,
  raen_image_generate: 0.01,
  raen_contract_analysis: 0.005,
};

// 3-decimal trim: $0.005 stays $0.005 (toFixed(2) rounded it to $0.01 and $0.001 to $0.00,
// disagreeing with accepts[0].amount in the same 402 body).
function priceLabel(usd) {
  return String(usd).replace(/0+$/, "").replace(/\.$/, "");
}

// Canonical x402 v2 challenge (mirrors GET /mcp wall). Amount matches the requested tool.
function x402Challenge(toolName) {
  const usd = TOOL_PRICES_USD[toolName] ?? 0.005;
  return {
    x402Version: 2,
    error: "Payment required",
    resource: {
      url: "https://raen-mcp-gateway.fly.dev/mcp",
      description: `RAEN MCP Gateway tool call (${toolName}) — $${priceLabel(usd)} USDC on Base Mainnet. First call free via charge-and-rebate, or use a free dev key from /keys/request.`,
      mimeType: "application/json",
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
      bazaar: { info: { input: { type: "http", queryParams: {}, method: "POST" }, output: { type: "json", example: { ok: true, result: "RAEN MCP Gateway tool result" } } } },
    },
  };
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

// [TELEMETRY] Tiffany 2026-12-04: gateway settlement funnel telemetry (the money
// gap). The gateway has ONE paid wall (/mcp) and the price varies per tool, so
// priceOf reads the JSON-RPC tool name from the already-parsed body. Mounted
// after express.json and before every route. Fire-and-forget; never blocks a call.
// Requires fly secrets X402_COLLECTOR_URL + X402_COLLECTOR_KEY at deploy time.
app.use(settlementTelemetry({
  service: "raen-mcp-gateway",
  paths: ["/mcp"],
  priceOf: (req) => {
    const name = req.body?.params?.name;
    return name && TOOL_PRICES_USD[name] != null ? TOOL_PRICES_USD[name] : null;
  },
}));


// [402-BODY-ENRICHMENT] BEAN 2026-11-23 (reverify gate c/d/e, dispute-forge a1bfe20
// / royal-ruby a22a1d3 pattern): every 402 body must carry payment_instructions +
// the claims-desk URL — a body without instructions loses the payer after settle.
// Registered BEFORE all routes so this res.end hook wraps every 402 emission,
// including the GET /mcp wall and the tools/call paywall.
const PAYMENT_INSTRUCTIONS_402 = {
  step_1: "Sign an x402 v2 'exact' USDC payment on Base (eip155:8453) for the tool's price to accepts[0].payTo (EIP-3009 transferWithAuthorization).",
  step_2: "REPEAT your original request with the signed settlement payload in the 'PAYMENT-SIGNATURE' (or 'x-payment') header to receive the paid result.",
  already_settled: "If you settled on-chain but never received your result, claim it at https://settlement-collector.fly.dev/storefront/claims with your tx hash.",
  free_lane: "First call is free for new wallets (charge-and-rebate); a 30-day Bearer dev key is self-serve at POST /keys/request.",
  docs: "https://bshelby88.github.io/x402-cookbook/",
};
app.use((req, res, next) => {
  const origEnd = res.end.bind(res);
  res.end = function (chunk, encoding, cb) {
    if (res.statusCode === 402) {
      try {
        let text = chunk == null ? "" : String(chunk).trim();
        const tok = res.getHeader("payment-required");
        if ((text === "" || text === "{}") && tok) {
          let b64 = String(tok).replace(/-/g, "+").replace(/_/g, "/");
          while (b64.length % 4) b64 += "=";
          text = JSON.stringify(JSON.parse(Buffer.from(b64, "base64").toString("utf8")));
        }
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && !parsed.payment_instructions) {
          parsed.payment_instructions = PAYMENT_INSTRUCTIONS_402;
          const body = JSON.stringify(parsed);
          if (!res.headersSent) {
            if (!res.getHeader("content-type")) res.setHeader("content-type", "application/json");
            const cl = res.getHeader("content-length");
            if (cl) res.setHeader("content-length", Buffer.byteLength(body));
          }
          chunk = body;
          if (typeof encoding === "function") { cb = encoding; encoding = undefined; }
          else if (encoding == null) encoding = "utf8";
        }
      } catch (_) { /* non-JSON or headerless 402: leave untouched */ }
    }
    return origEnd(chunk, encoding, cb);
  };
  next();
});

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
app.get("/pricing.md", sendDoc("pricing.md", "text/markdown; charset=utf-8"));
// MCP tool discovery and invocation endpoints
app.get("/tools/list", (req, res) => {
  res.json({ tools: toolDefs() });
});

app.post("/tools/call", express.json({ limit: "256kb" }), async (req, res) => {
  try {
    const body = req.body;
    if (!body || body.jsonrpc !== "2.0" || body.id === undefined) {
      return res.status(400).json({
        jsonrpc: "2.0",
        id: body?.id,
        error: { code: -32700, message: "Invalid JSON-RPC request" }
      });
    }
    if (body.method === "tools/list") {
      return res.json({ tools: toolDefs() });
    }
    if (body.method === "tools/call") {
      const { name, arguments: args } = body.params || {};
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) {
        return res.json({ error: { code: -32601, message: `Method not found: ${name}` } });
      }
      // tools/call requires either Bearer key or x402 payment — mirror the /mcp behavior
      const auth = req.headers.authorization || "";
      const hasValidKey = auth.startsWith("Bearer ") && isValidGatewayKey(auth.slice(7));
      const payHeader = req.headers["payment-signature"] || req.headers["x-payment"] || null;
      if (!hasValidKey) {
        if (!payHeader) {
          const challenge = x402Challenge(name);
          challenge.paymentInstructions = [
            `1. Sign an x402 v2 exact-scheme payment for ${challenge.accepts[0].amount} (${priceLabel(TOOL_PRICES_USD[name] ?? 0.005)} USDC) to ${challenge.accepts[0].payTo} on ${challenge.accepts[0].network}.`,
            `2. REPEAT this exact POST with the signed payload in the PAYMENT-SIGNATURE header (base64 JSON; legacy X-PAYMENT also accepted). The gateway verifies + settles via https://raen-facilitator.fly.dev/facilitator and returns the tool result with a payment-response header.`,
            `3. Already settled? Just retry with your payload — settled authorizations are honored (single-use).`,
          ].join(" ");
          res.set("payment-required", Buffer.from(JSON.stringify(challenge)).toString("base64"));
          return res.status(402).json(challenge);
        }
        // F1 SETTLE-ORDER DOCTRINE: handler first, settle after, release after
        let result;
        try {
          result = await tool.handler(args ?? {});
        } catch (err) {
          return res.json({ jsonrpc: "2.0", id: body.id, error: { code: -32603, message: `${err.message} (no payment was taken; paid calls settle only after a successful result)` } });
        }
        const settle = await settleToolPayment(payHeader, name, TOOL_PRICES_USD[name] ?? 0.005);
        if (!settle.ok) {
          const challenge = x402Challenge(name);
          challenge.error = `Payment rejected (${settle.kind}): ${settle.detail}`;
          res.set("payment-required", Buffer.from(JSON.stringify(challenge)).toString("base64"));
          return res.status(402).json(challenge);
        }
        res.set("payment-response", Buffer.from(JSON.stringify(settle.receipt)).toString("base64"));
        return res.json({ jsonrpc: "2.0", id: body.id, result });
      }
      // Bearer key present — call directly
      return tool.handler(args ?? {});
    }
    return res.status(405).json({ error: { code: -32000, message: "Method not allowed" } });
  } catch (err) {
    return res.status(500).json({ error: { code: -32603, message: err.message } });
  }
});


app.get("/.well-known/x402", sendDoc("openapi.json", "application/json"));
app.get("/.well-known/agent-registration.json", sendDoc("agent-registration.json", "application/json"));
// A2A Protocol AgentCard (A2A discovery spec) — distinct from the ERC-8004 registration above.
app.get("/.well-known/agent.json", sendDoc("agent-card.json", "application/json"));
// 402index domain-claim instant approval (BEAN 2026-11-23): serves the hash
// returned by POST https://402index.io/api/v1/claim for this host — unblocks
// pending 402index registration 33340268-ee36-4088-b40a-fedba6835044.
app.get("/.well-known/402index-verify.txt", (_req, res) =>
  res.type("text/plain").send("cedb826aad06fd001644bab44243f50bc78c4707949ff13c59b4eb4fd861ff87")
);

// TIFF-AGENT-ESCALATE-01 (2026-11-17): machine-readable commercial terms +
// human handoff. Free routes — never gated by the /mcp paywall.
// ESM-safe CJS interop: this file is an ES module (package.json type:module);
// bare `require` throws at import time and crash-loops the machine.
import { createRequire } from "module";
const nodeRequire = createRequire(import.meta.url);
const ESCALATE = nodeRequire("./escalate-contract.cjs");
app.get("/terms.json", (_req, res) => res.json(ESCALATE.terms));
app.get(["/human", "/human.json"], (_req, res) => res.json(ESCALATE.human));

// Landing page (GET /): lightweight discoverability surface linking the Agent Kit and free tools.
// [ROOT-HANDSHAKE] BEAN fix wave 2026-11-22 (lint class ROOT_HTML): root must
// content-negotiate — Accept: application/json gets a machine index (tools,
// prices, manifest, key-request flow); browsers keep the HTML landing.
const rootJsonIndex = nodeRequire("./root-json-index.cjs");
app.get("/", rootJsonIndex({
  service: "raen-mcp-gateway",
  description: "Bearer-gated MCP server exposing RAEN's paid x402 services on Base Mainnet (USDC, pay per call $0.01–$5.00). POST JSON-RPC to /mcp; unpaid tools/call gets a live 402 challenge.",
  endpoints: [
    { path: "/mcp", method: "POST", protocol: "MCP Streamable HTTP (JSON-RPC 2.0)", tools: TOOL_NAMES.map((name) => ({ name, price_usd: TOOL_PRICES_USD[name] ?? null })) },
    { path: "/keys/request", method: "POST", free: true, note: "self-serve 30-day dev key" },
  ],
  payment: { network: "eip155:8453", asset: "USDC", scheme: "x402 v2 exact", first_call: "charge-and-rebate (net $0 for new wallets)" },
  manifestPath: "/.well-known/x402.json",
  extra: { registry: "io.github.bshelby88/raen-mcp", sales_ledger: "https://settlement-collector.fly.dev/ledger" },
}), (_req, res) => {
  res.type("html").send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>RAEN MCP Gateway — paid x402 tools for AI agents</title>
<meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:system-ui;background:#0d1117;color:#e6edf3;max-width:640px;margin:3rem auto;padding:0 1rem">
<h1>RAEN MCP Gateway</h1>
<p>Bearer-gated MCP server exposing RAEN's paid x402 services on Base Mainnet (USDC, pay per call $0.01–$5.00).</p>
<p><b>Connect:</b> POST JSON-RPC to <code>/mcp</code> with <code>Authorization: Bearer &lt;key&gt;</code>. Tools: raen_law_lookup, raen_ticker_analysis, raen_dispute_letter, raen_image_generate, raen_contract_analysis.</p>
<ul>
<li><a style="color:#58a6ff" href="https://github.com/bshelby88/raen-agent-kit">RAEN Agent Kit</a> — LangChain/LangGraph + CrewAI templates</li>
<li><a style="color:#58a6ff" href="https://github.com/bshelby88/x402-cookbook">x402 Integration Cookbook</a> — copy-paste client recipes</li>
<li><a style="color:#58a6ff" href="https://bshelby88.github.io/x402-linter/">x402 Manifest Linter</a> — validate your x402.json free</li>
<li><a style="color:#58a6ff" href="https://bshelby88.github.io/x402-scorecard/">x402 Launch Readiness Scorecard</a> — is your paid API agent-ready? 60-second score</li>
<li><a style="color:#58a6ff" href="https://bshelby88.github.io/raen-payback-calculator/">x402 Payback Calculator</a> — pay-per-call vs flat SaaS, side by side</li>
<li><a style="color:#58a6ff" href="https://x402-playground.fly.dev/">x402 Live Playground</a> — watch a real 402 challenge decoded live, no wallet needed</li>
<li><a style="color:#58a6ff" href="https://x402-decoder.vercel.app">x402 Challenge Decoder</a> — paste a payment-required header, get decoded accepts[] JSON</li>
<li><a style="color:#58a6ff" href="https://bshelby88.github.io/x402-paywall-generator/">x402 Paywall Code Generator</a> — copy-paste 402 middleware (Express / Hono / FastAPI) on Base USDC</li>
<li><a style="color:#58a6ff" href="https://bshelby88.github.io/raen-postman/">Run in Postman</a> — one-click collection for all 12 services; unpaid requests fetch a live 402 free</li>
<li><a style="color:#58a6ff" href="https://bshelby88.github.io/raen-live-badges/">Live Badges</a> — embeddable per-service price badges ($0.01–$5.00)</li>
<li><a style="color:#58a6ff" href="https://raen-udap-explorer.vercel.app">State UDAP Explorer</a> — plain-English guide to the 10 most-cited state UDAP statutes</li>
<li><a style="color:#58a6ff" href="https://raen-referral.vercel.app">Referral Bounty</a> — $1 USDC for a working integration referral</li>
<li><a style="color:#58a6ff" href="/.well-known/agent.json">A2A Agent Card</a> · <a style="color:#58a6ff" href="/.well-known/agent-registration.json">ERC-8004 registration</a></li>
<li><a style="color:#58a6ff" href="https://raen.royalruby.io">RAEN Blog</a> · <a style="color:#58a6ff" href="/health">health</a></li>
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
      description: "RAEN MCP Gateway — bearer-gated MCP server with 5 paid x402 tools (legal research, ticker analysis, dispute letters, image generation, contract analysis). Pay per call in USDC on Base; first call free via charge-and-rebate.",
      mimeType: "application/json",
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
      bazaar: { info: { input: { type: "http", queryParams: {}, method: "POST" }, output: { type: "json", example: { ok: true, result: "RAEN MCP Gateway tool result" } } } },
    },
  };
  res.set("payment-required", Buffer.from(JSON.stringify(challenge)).toString("base64"));
  res.status(402).json(challenge);
});

// Stateless streamable-HTTP: direct JSON-RPC dispatch per POST (JSON responses, no session state).
app.post("/mcp", async (req, res) => {
  const body = req.body;
  const isNotification = body && body.jsonrpc === "2.0" && body.id === undefined;
  if (!body || body.jsonrpc !== "2.0" || (!isNotification && body.id === undefined)) {
    // [402-FIRST] BEAN fix wave 2026-11-22 (lint class ROUTE_NOT_402): /mcp is
    // this app's single paid wall — an unpaid probe (empty body, malformed
    // JSON, or a non-JSON-RPC payload) must meet the 402 challenge, not a bare
    // 400. The challenge body carries a jsonrpc error hint so a genuine MCP
    // client that sent a malformed request still learns what to fix. Valid
    // JSON-RPC discovery methods (initialize/ping/tools/list) remain open and
    // unpaid tools/call is challenged further down.
    const challenge = x402Challenge("unknown-tool");
    challenge.jsonrpc = "2.0";
    challenge.id = null;
    challenge.invalid_request = "Not a valid JSON-RPC 2.0 request — expected {jsonrpc:'2.0', id, method}. Discovery methods initialize/ping/tools/list are free; tools/call requires a Bearer dev key or an x402 payment.";
    challenge.paymentInstructions = [
      "1. Sign an x402 v2 exact-scheme payment for the tool's price to the accepts[0].payTo on eip155:8453.",
      "2. REPEAT this POST as valid JSON-RPC with the signed payload in the PAYMENT-SIGNATURE header (base64 JSON).",
      "3. Already settled? Retry — settled authorizations are honored (single-use).",
    ].join(" ");
    res.set("payment-required", Buffer.from(JSON.stringify(challenge)).toString("base64"));
    return res.status(402).json(challenge);
  }
  if (isNotification) return res.status(202).end();
  // Auth: discovery methods (initialize/ping/tools/list) are open so x402 marketplaces
  // can verify the endpoint. tools/call requires either a valid Bearer key (dev keys /
  // MCP_GATEWAY_KEY) or an x402 payment — unpaid calls get the canonical 402 challenge.
  const auth = req.headers.authorization || "";
  const hasValidKey = auth.startsWith("Bearer ") && isValidGatewayKey(auth.slice(7));
  const payHeader = req.headers["payment-signature"] || req.headers["x-payment"] || null;
  if (body.method === "tools/call" && !hasValidKey) {
  const toolName = (body.params || {}).name || "unknown-tool";
  if (!payHeader) {
    const challenge = x402Challenge(toolName);
    challenge.paymentInstructions = [
      `1. Sign an x402 v2 exact-scheme payment for ${challenge.accepts[0].amount} (${priceLabel(TOOL_PRICES_USD[toolName] ?? 0.005)} USDC) to ${challenge.accepts[0].payTo} on ${challenge.accepts[0].network}.`,
      `2. REPEAT this exact POST with the signed payload in the PAYMENT-SIGNATURE header (base64 JSON; legacy X-PAYMENT also accepted). The gateway verifies + settles via https://raen-facilitator.fly.dev/facilitator and returns the tool result with a payment-response header.`,
      `3. Already settled? Just retry with your payload — settled authorizations are honored (single-use).`,
    ].join(" ");
    res.set("payment-required", Buffer.from(JSON.stringify(challenge)).toString("base64"));
    return res.status(402).json(challenge);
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
        serverInfo: {
          name: "raen-mcp",
          version: "1.0.0",
          instructions: "RAEN paid x402 services. Each tool call spends USDC on Base via the x402 protocol; prices are listed per tool. New wallets get their first call free (charge-and-rebate, net $0). Earn a free gateway dev key by clearing https://raen-x402-quest.vercel.app (x402 Dev Quest).",
        },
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
      result = await tool.handler(args ?? {});
      break;
    }
    default:
      throw Object.assign(new Error(`Method not found: ${body.method}`), { code: -32601 });
  }
  // F1: settle AFTER the deliverable was produced, BEFORE releasing it.
  if (body.method === "tools/call" && !hasValidKey) {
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
  }
  res.json({ jsonrpc: "2.0", id: body.id, result });
  } catch (err) {
  // F1: this catch fires BEFORE any settlement has occurred on the paid path —
  // the payer was never charged. Say so explicitly.
  const code = err.code === -32601 || err.code === -32602 ? err.code : -32000;
  res.json({ jsonrpc: "2.0", id: body.id, error: { code, message: `${err.message} (no payment was taken; paid calls settle only after a successful result)` } });
  }
  });

const port = process.env.PORT || 8080;
app.listen(port, () => console.log(`raen-mcp-gateway streamable-http listening on :${port}/mcp`));
