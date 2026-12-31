// ARC-114 regression test (2026-12-31): published gateway docs must match the live tool set and pricing,
// and must never cite hosts that no longer serve (Vercel deployments are DEPLOYMENT_DISABLED).
// Run: node test/pub-truth.test.js
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS } from "../src/tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (e) {
    console.error(`FAIL ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

const names = TOOLS.map((t) => t.name).sort();
const llms = read("src/llms.txt");
const reg = JSON.parse(read("src/agent-registration.json"));
const card = JSON.parse(read("src/agent-card.json"));
const openapi = JSON.parse(read("src/openapi.json"));
const server = JSON.parse(read("server.json"));
const http = read("src/http.js");
const readme = read("README.md");
const pricing = read("src/pricing.md");
const eLlms = read("erc8004/llms.txt");
const eReg = JSON.parse(read("erc8004/agent-registration.json"));

// Per-tool prices live in src/http.js TOOL_PRICES_USD (mirrors src/tools.js wrap() prices).
const priceBlock = http.match(/const TOOL_PRICES_USD = \{([\s\S]*?)\};/);
assert.ok(priceBlock, "TOOL_PRICES_USD not found in src/http.js");
const prices = {};
for (const m of priceBlock[1].matchAll(/(raen_[a-z_]+):\s*([0-9.]+)/g)) prices[m[1]] = Number(m[2]);

test("TOOL_PRICES_USD covers exactly the live tools", () => {
  assert.deepEqual(Object.keys(prices).sort(), names);
});

test("llms.txt lists exactly the live tools with their live prices", () => {
  const listed = [...llms.matchAll(/^- (raen_[a-z_]+) .*\(\$([0-9.]+)\)\s*$/gm)].map((m) => [m[1], Number(m[2])]);
  assert.equal(listed.length, names.length, `llms.txt tool lines: ${listed.length}`);
  for (const [n] of listed) assert.ok(names.includes(n), `unknown tool ${n} in src/llms.txt`);
  for (const [n, p] of listed) assert.equal(p, prices[n], `price mismatch for ${n} in src/llms.txt`);
});

test("agent-registration services == live tools", () => {
  assert.deepEqual(reg.services.map((s) => s.name).sort(), names);
});

test("openapi description names every live tool", () => {
  const d = openapi.paths["/mcp"].post.description;
  for (const n of names) assert.ok(d.includes(n), `missing ${n} in openapi /mcp description`);
});

test("openapi x-payment-info amount equals the GET /mcp wall amount", () => {
  const wall = http.match(/amount:\s*"(\d+)"/);
  assert.ok(wall, "GET /mcp wall amount not found in src/http.js");
  const declared = Math.round(Number(openapi.paths["/mcp"].post["x-payment-info"].price.amount) * 1e6);
  assert.equal(String(declared), wall[1]);
});

test("pricing.md mentions every live tool", () => {
  // pricing.md lists per-tool names in the tools/call row
  for (const n of ["law lookup", "contract analysis", "NFT collection intel", "ticker", "dispute letter", "image"]) {
    assert.ok(pricing.toLowerCase().includes(n.toLowerCase()), `pricing.md missing ${n}`);
  }
});

test("no gateway doc cites a dead host (vercel.app, raen.royalruby.io)", () => {
  const docs = {
    "src/llms.txt": llms,
    "src/agent-registration.json": JSON.stringify(reg),
    "src/agent-card.json": JSON.stringify(card),
    "src/openapi.json": JSON.stringify(openapi),
    "server.json": JSON.stringify(server),
    "src/http.js": http,
    "README.md": readme,
    "src/pricing.md": pricing,
    "erc8004/llms.txt": eLlms,
    "erc8004/agent-registration.json": JSON.stringify(eReg),
  };
  for (const [file, s] of Object.entries(docs)) {
    assert.ok(!/vercel\.app/i.test(s), `${file} still cites a *.vercel.app host`);
    assert.ok(!/raen\.royalruby\.io/i.test(s), `${file} still cites raen.royalruby.io`);
  }
});

test("agent-registration is not claiming an on-chain agentId owned by the Tool Worker", () => {
  assert.equal(reg.registrations, undefined, "gateway agent-registration must not claim the Tool Worker agentId");
});

test("erc8004 registration (on-chain tokenURI target) is the Tool Worker and lists only real Tool Worker services", () => {
  assert.equal(eReg.name, "RAEN Tool Worker");
  assert.deepEqual(eReg.registrations.map((r) => r.agentId), [1178050]);
  for (const s of eReg.services) assert.ok(s.description && /x402|Tool/i.test(s.description), `weak description for ${s.name}`);
});

test("icon.svg is shipped in src (Dockerfile copies only src/) and served", () => {
  assert.ok(fs.existsSync(path.join(ROOT, "src/icon.svg")), "src/icon.svg missing");
  assert.ok(http.includes('app.get("/icon.svg"'), "http.js does not serve /icon.svg");
  assert.ok(server.icons[0].src.startsWith("https://raen-mcp-gateway.fly.dev/icon.svg"));
});

test("agent-card provider url is the live host", () => {
  assert.equal(card.provider.url, "https://raen-mcp-gateway.fly.dev");
});

if (!process.exitCode) console.log(`\nALL PASS (${passed} tests)`);
