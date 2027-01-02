// MCP tool definitions — one per RAEN x402 paid service.
// Endpoints verified against each service's live /.well-known/x402.json manifest (Nov 9 2026).
import { paidPost, truncate } from "./x402-client.js";
import { collectionIntel } from "./opensea.js";
import { discoveryAudit, generateServerCard } from "./discovery.js";

const BASE = {
  "royal-ruby": "https://royal-ruby-x402.fly.dev",
  "tradingagents": "https://tradingagents-x402.fly.dev",
  "dispute-forge": "https://dispute-forge-x402.fly.dev",
  "nanobanana": "https://nanobanana-x402.fly.dev",
  "contract-eye": "https://contract-eye-x402.fly.dev",
};

function wrap(name, price, result) {
  const body = result.json ? JSON.stringify(result.json) : result.text;
  return {
    content: [
      {
        type: "text",
        text: `[${name} · $${price} x402 paid · HTTP ${result.status}]\n` + truncate(body),
      },
    ],
    isError: result.status >= 400,
  };
}

// Upstream async services (tradingagents-x402) return a RELATIVE poll_url
// ("/api/jobs/<id>"). Through the gateway that URL has no host, so a buyer
// cannot poll it. Rewrite a leading-slash poll_url to the upstream absolute URL.
export function absolutizePollUrl(result, baseUrl) {
  const json = result && result.json;
  if (!json || typeof json !== "object" || typeof json.poll_url !== "string") return result;
  if (!json.poll_url.startsWith("/")) return result;
  return { ...result, json: { ...json, poll_url: `${baseUrl}${json.poll_url}` } };
}

export const TOOLS = [
  {
    name: "raen_law_lookup",
    title: "RAEN Law Lookup (FCRA/FDCPA/TILA/UDAP)",
    description:
      "Look up US consumer-protection law citations (FCRA, FDCPA, TILA, state UDAP) on a topic. Returns formal citations, plain-English summaries, reporting timelines, and statutes of limitations. Information only, not legal advice. $0.005 USDC (x402, Base).",
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", description: "Consumer-rights law topic, e.g. 'debt collection calls at work'" },
      },
      required: ["topic"],
    },
    async handler(args) {
      const r = await paidPost(`${BASE["royal-ruby"]}/api/law-lookup`, { topic: args.topic });
      return wrap("royal-ruby law-lookup", "0.005", r);
    },
  },
  {
    name: "raen_ticker_analysis",
    title: "RAEN Ticker Consensus Demo",
    description:
      "Request a synthetic ticker market-consensus demo (TradingAgents payload). No live market data; not financial advice. Paid calls are async: the call returns HTTP 202 with job_id and an absolute poll_url (GET free; report typically ready in 2-6 minutes; jobs kept 2 hours). $0.001 USDC (x402, Base).",
    inputSchema: {
      type: "object",
      properties: {
        ticker: { type: "string", description: "Equity or crypto ticker, e.g. NVDA", pattern: "^[A-Za-z0-9.\\-]+$" },
        date: { type: "string", description: "Optional analysis date (YYYY-MM-DD)" },
      },
      required: ["ticker"],
    },
    async handler(args) {
      const body = { ticker: args.ticker };
      if (args.date) body.date = args.date;
      const r = await paidPost(`${BASE["tradingagents"]}/api/analyze-ticker`, body);
      return wrap("tradingagents analyze-ticker", "0.001", absolutizePollUrl(r, BASE["tradingagents"]));
    },
  },
  {
    name: "raen_dispute_letter",
    title: "RAEN Dispute Letter",
    description:
      "Generate an FCRA-compliant credit dispute letter plus an SVG certificate of dispute (Dispute-Forge). $0.01 USDC (x402, Base).",
    inputSchema: {
      type: "object",
      properties: {
        creditor: { type: "string", description: "Name of the creditor or collection agency" },
        reason: { type: "string", description: "Grounds for the dispute, e.g. 'Debt is not mine / inaccurate reporting'" },
      },
      required: ["creditor", "reason"],
    },
    async handler(args) {
      const r = await paidPost(`${BASE["dispute-forge"]}/api/dispute-pack`, {
        creditor: args.creditor,
        reason: args.reason,
      });
      return wrap("dispute-forge dispute-pack", "0.01", r);
    },
  },
  {
    name: "raen_image_generate",
    title: "RAEN Image Generation",
    description:
      "Generate an AI image from a text prompt (Gemini upstream). Returns base64 PNG metadata/JSON. $0.01 USDC (x402, Base).",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", minLength: 3, description: "Text prompt describing the image" },
        aspectRatio: {
          type: "string",
          enum: ["1:1", "16:9", "9:16", "3:2", "2:3", "4:3", "3:4", "4:5", "5:4", "21:9"],
          description: "Output aspect ratio (default 1:1)",
        },
      },
      required: ["prompt"],
    },
    async handler(args) {
      const body = { prompt: args.prompt };
      if (args.aspectRatio) body.aspectRatio = args.aspectRatio;
      const r = await paidPost(`${BASE["nanobanana"]}/api/generate-image`, body);
      return wrap("nanobanana generate-image", "0.01", r);
    },
  },
  {
    name: "raen_contract_analysis",
    title: "RAEN Contract Analysis",
    description:
      "Analyze contract text for risky, one-sided, or unusual clauses. Returns a risk score, flagged clauses with severity/explanation/suggested edits (Contract-Eye). $0.005 USDC (x402, Base).",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", minLength: 40, description: "Contract text to analyze (up to 50k chars)" },
        focus: { type: "array", items: { type: "string" }, description: "Optional clause categories to focus on" },
      },
      required: ["text"],
    },
    async handler(args) {
      const body = { text: args.text };
      if (args.focus) body.focus = args.focus;
      const r = await paidPost(`${BASE["contract-eye"]}/api/analyze-contract`, body);
      return wrap("contract-eye analyze-contract", "0.005", r);
    },
  },
  {
    name: "raen_nft_collection_intel",
    title: "RAEN NFT Collection Intel (OpenSea)",
    description:
      "Due-diligence snapshot for an NFT collection from OpenSea: floor price, all-time and 1d/7d/30d volume, owners, sales, collection verification status, category and contract addresses. $0.005 USDC (x402, Base).",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "OpenSea collection slug, e.g. 'pudgypenguins'" },
      },
      required: ["slug"],
    },
    async handler(args) {
      const intel = await collectionIntel(String(args.slug ?? ""));
      return {
        content: [{ type: "text", text: "[opensea collection-intel · $0.005 x402 paid · live]\n" + truncate(JSON.stringify(intel, null, 2)) }],
        isError: false,
      };
    },
  },
  {
    name: "raen_discovery_audit",
    title: "RAEN Discovery-Surface Audit",
    description:
      "Audit a public seller origin for x402 machine-discovery surfaces (/.well-known/x402.json, /llms.txt, /pricing.md, /sample, /openapi.json, /.well-known/mcp/server-card.json, /.well-known/agent-card.json, /.well-known/ai-tool/<slug>.json, root JSON handshake). Returns per-surface pass/fail, grade A-F, findings and fix hints. $0.01 USDC (x402, Base).",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", minLength: 8, description: "Public origin of an x402 seller service, e.g. https://seller.example" },
        ai_tool_slug: { type: "string", description: "Optional ERC-8257 ai-tool manifest slug to probe" },
      },
      required: ["url"],
    },
    async handler(args) {
      try {
        const report = await discoveryAudit(args.url, { aiToolSlug: args.ai_tool_slug });
        return wrap("raen discovery-audit", "0.01", { status: 200, json: report });
      } catch (e) {
        return {
          content: [{ type: "text", text: `[raen discovery-audit · $0.01 x402 · error]\n${truncate(String(e?.message ?? e))}` }],
          isError: true,
        };
      }
    },
  },
  {
    name: "raen_server_card",
    title: "RAEN MCP Server Card + A2A Agent Card Generator",
    description:
      "Generate ready-to-serve /.well-known/mcp/server-card.json and /.well-known/agent-card.json JSON documents for an x402 seller origin from url, name and optional tools/description/version. Never fetches or modifies your origin. $0.005 USDC (x402, Base).",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", minLength: 8, description: "Public origin of the service, e.g. https://seller.example" },
        name: { type: "string", minLength: 1, description: "Service name, e.g. Acme x402" },
        description: { type: "string", description: "Optional one-line service description" },
        tools: { description: "Optional tool names or 'name: description' pairs (comma-separated string or array of strings)" },
        version: { type: "string", description: "Optional semver version (default 1.0.0)" },
      },
      required: ["url", "name"],
    },
    async handler(args) {
      try {
        const out = await generateServerCard(args);
        return wrap("raen server-card", "0.005", { status: 200, json: out });
      } catch (e) {
        return {
          content: [{ type: "text", text: `[raen server-card · $0.005 x402 · error]\n${truncate(String(e?.message ?? e))}` }],
          isError: true,
        };
      }
    },
  },
];

export function toolMap() {
  return Object.fromEntries(TOOLS.map((t) => [t.name, t]));
}
