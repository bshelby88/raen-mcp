// Discovery-surface tools on the RAEN MCP gateway (cycle 023-F).
// Run: node --test test/discovery.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { TOOLS, toolMap } from "../src/tools.js";
import { discoveryAudit, generateServerCard } from "../src/discovery.js";
import { validateToolArgs } from "../src/paid-call-policy.js";

test("gateway exposes raen_discovery_audit and raen_server_card", () => {
  const map = toolMap();
  for (const name of ["raen_discovery_audit", "raen_server_card"]) {
    assert.ok(map[name], `${name} missing from TOOLS`);
    assert.equal(map[name].inputSchema.type, "object");
    assert.ok(map[name].description.includes("$0."), `${name} description must state a price`);
  }
  assert.ok(TOOLS.length >= 8);
});

test("gateway validates required args before spending", () => {
  const map = toolMap();
  const a = validateToolArgs(map.raen_discovery_audit.inputSchema, {});
  assert.equal(a.ok, false);
  assert.match(a.errors.join(" "), /url/);
  const b = validateToolArgs(map.raen_server_card.inputSchema, { url: "https://example.com" });
  assert.equal(b.ok, false);
  assert.match(b.errors.join(" "), /name/);
  const c = validateToolArgs(map.raen_discovery_audit.inputSchema, { url: "https://example.com" });
  assert.equal(c.ok, true);
});

test("discovery audit grades mocked surfaces (mandatory four + recommended)", async () => {
  const realFetch = globalThis.fetch;
  const routes = {
    "/.well-known/x402.json": [200, { accepts: [{ scheme: "exact", network: "eip155:8453" }] }],
    "/llms.txt": [200, "paid tools"],
    "/pricing.md": [200, "# Pricing"],
    "/sample": [200, { ok: true }],
    "/openapi.json": [200, { openapi: "3.1.0", paths: { "/x": {} } }],
    "/": [200, { service: "Demo" }],
  };
  globalThis.fetch = async (url) => {
    const p = new URL(String(url)).pathname;
    const hit = routes[p];
    if (!hit) return new Response(JSON.stringify({ error: "nf" }), { status: 404, headers: { "content-type": "application/json" } });
    const [status, payload] = hit;
    const body = typeof payload === "string" ? payload : JSON.stringify(payload);
    return new Response(body, { status, headers: { "content-type": typeof payload === "string" ? "text/plain" : "application/json" } });
  };
  try {
    const r = await discoveryAudit("https://example.com");
    assert.equal(r.mandatory_pass, 4);
    assert.equal(r.mandatory_total, 4);
    assert.equal(r.grade, "B");
    assert.equal(r.total, 9);
    assert.ok(r.findings.some((f) => f.code === "MCP_SERVER_CARD_MISSING"));
    assert.ok(r.findings.some((f) => f.code === "AGENT_CARD_MISSING"));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("discovery audit rejects private hosts", async () => {
  for (const bad of ["http://127.0.0.1", "http://localhost:3000", "http://10.0.0.1", ""]) {
    await assert.rejects(() => discoveryAudit(bad), /MISSING_URL|INVALID_URL|PRIVATE_HOST/, bad);
  }
});

test("discovery audit never follows redirects (SSRF guard)", async () => {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, opts) => {
    const u = new URL(String(url));
    seen.push({ url: u.toString(), redirect: opts && opts.redirect });
    if (u.pathname === "/.well-known/x402.json") {
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1:3000/secret" } });
    }
    return new Response("{error:\"nf\"}", { status: 404, headers: { "content-type": "application/json" } });
  };
  try {
    const r = await discoveryAudit("https://example.com");
    assert.ok(seen.length > 0);
    assert.ok(seen.every((s) => s.redirect === "manual"), "every probe must use redirect: manual");
    assert.ok(!seen.some((s) => s.url.includes("127.0.0.1")), "must never fetch the redirect target");
    const x402 = r.surfaces.find((s) => s.id === "x402_manifest");
    assert.equal(x402.status, 302);
    assert.equal(x402.ok, false);
    assert.deepEqual(x402.redirect_not_followed, { status: 302, location: "http://127.0.0.1:3000/secret" });
    assert.ok(r.findings.some((f) => f.code === "X402_MANIFEST_MISSING" && /redirect not followed/.test(f.message)));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("server-card generator emits MCP + A2A cards without network", async () => {
  const out = await generateServerCard({ url: "https://example.com", name: "Acme x402", tools: ["ping: Liveness probe", "quote: Price lock"] });
  assert.equal(out.ok, true);
  assert.equal(out.mcp_server_card.name, "Acme x402");
  assert.equal(out.mcp_server_card.remotes[0].url, "https://example.com/mcp");
  assert.equal(out.mcp_server_card.tools.length, 2);
  assert.equal(out.agent_card.protocolVersion, "0.3.0");
  assert.equal(out.agent_card.skills[1].name, "quote");
  assert.equal(out.serve_at.agent_card, "GET https://example.com/.well-known/agent-card.json");
});

test("gateway tool handler returns wrapped paid output", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const p = new URL(String(url)).pathname;
    if (p === "/") return new Response(JSON.stringify({ service: "Demo" }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
  };
  try {
    const map = toolMap();
    const res = await map.raen_discovery_audit.handler({ url: "https://example.com" });
    assert.equal(res.isError, false);
    assert.match(res.content[0].text, /raen discovery-audit · \$0\.01 x402 paid · HTTP 200/);
    assert.match(res.content[0].text, /"spec":"raen\.discovery-audit\/v1"/);
    const bad = await map.raen_discovery_audit.handler({ url: "http://127.0.0.1" });
    assert.equal(bad.isError, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});
