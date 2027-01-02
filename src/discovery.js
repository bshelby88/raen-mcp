// Discovery-surface audit + server-card generator (x402-discovery-surface skill).
// Probes a public seller origin for the machine-discovery surfaces agent buyers
// and directory crawlers look for, and returns a graded JSON report with per-surface
// pass/fail, findings and fix hints. Deterministic, never pays, SSRF-guarded.
import { assertPublicUrl } from './discovery-ssrf.js';

const TIMEOUT_MS = 8000;
// 512 KB: a /.well-known/x402.json manifest that carries the bazaar info+schema
// for every paid route can exceed 64 KB (raen-tool-worker's is ~114 KB across 18
// resources). A 64 KB cap truncated the manifest, JSON.parse failed, and the audit
// falsely reported X402_MANIFEST_MISSING (mandatory fail) for a healthy origin.
const MAX_BYTES = 524288;
const UA = 'raen-discovery-audit/1.0 (+https://raen-mcp-gateway.fly.dev/llms.txt)';
const SPEC = 'raen.discovery-audit/v1';

const MANDATORY = [
  { id: 'x402_manifest', label: 'x402 manifest', paths: ['/.well-known/x402.json', '/.well-known/x402'], code: 'X402_MANIFEST_MISSING', fix: 'Serve GET /.well-known/x402.json returning JSON with accepts[] (or resources[]/endpoints[]) naming eip155:8453, canonical USDC asset and payTo.' },
  { id: 'llms_txt', label: 'llms.txt', paths: ['/llms.txt', '/.well-known/llms.txt'], code: 'LLMS_TXT_MISSING', fix: 'Serve GET /llms.txt (text/plain) listing every paid route with its price, the payee, the facilitator and the manifest URL.' },
  { id: 'pricing_md', label: 'pricing.md', paths: ['/pricing.md', '/.well-known/pricing.md'], code: 'PRICING_MD_MISSING', fix: 'Serve GET /pricing.md (text/markdown) rendered from the same price constants your 402 challenge uses, with "live challenge is authoritative".' },
  { id: 'sample', label: 'sample', paths: ['/sample', '/sample.json'], code: 'SAMPLE_MISSING', fix: 'Serve GET /sample (JSON) returning the exact paid-response shape so agents can validate their parser before paying.' },
];

const OPTIONAL = [
  { id: 'openapi', label: 'OpenAPI spec', paths: ['/openapi.json'], code: 'OPENAPI_MISSING', fix: 'Serve GET /openapi.json (OpenAPI 3.x) with per-operation x-payment-info and 402 responses; x402scan requires it.' },
  { id: 'mcp_server_card', label: 'MCP server card', paths: ['/.well-known/mcp/server-card.json'], code: 'MCP_SERVER_CARD_MISSING', fix: 'Serve GET /.well-known/mcp/server-card.json with name, server{name,version,title}, remotes[{type:"streamable-http",url}], capabilities and tools[].' },
  { id: 'agent_card', label: 'A2A agent card', paths: ['/.well-known/agent-card.json', '/.well-known/agent.json'], code: 'AGENT_CARD_MISSING', fix: 'Serve GET /.well-known/agent-card.json with protocolVersion, name, description, url, provider, capabilities and skills[].' },
];

function badInput(code, message) {
  const e = new Error(`${code}: ${message}`);
  e.status = 400;
  e.code = code;
  return e;
}

async function readCapped(res, cap = MAX_BYTES) {
  if (!res.body) return { text: '', truncated: false };
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      chunks.push(buf);
      total += buf.length;
      if (total > cap) {
        truncated = true;
        try { await reader.cancel(); } catch { /* ignore */ }
        break;
      }
    }
  } catch { /* keep what was read */ }
  return { text: Buffer.concat(chunks).subarray(0, cap).toString('utf8'), truncated };
}

async function probe(url, accept = 'application/json, text/plain, */*') {
  const t0 = Date.now();
  try {
    // redirect: 'manual' — a buyer-supplied public origin must never be able to
    // bounce this probe into 127.0.0.1 / 6PN / cloud metadata. assertPublicUrl
    // only vets the origin, so redirects are reported, not followed.
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'user-agent': UA, accept },
    });
    const isRedirect = res.status >= 300 && res.status < 400;
    const read = isRedirect ? { text: '', truncated: false } : await readCapped(res);
    const body = read.text;
    return {
      url,
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      content_type: res.headers.get('content-type') || null,
      bytes: Buffer.byteLength(body),
      truncated: read.truncated,
      latency_ms: Date.now() - t0,
      final_url: res.url || url,
      redirect_not_followed: isRedirect
        ? { status: res.status, location: res.headers.get('location') || null }
        : undefined,
      body,
    };
  } catch (e) {
    return {
      url,
      status: null,
      ok: false,
      content_type: null,
      bytes: 0,
      latency_ms: Date.now() - t0,
      error: e?.name === 'TimeoutError' ? `timeout after ${TIMEOUT_MS}ms` : String(e?.message ?? e).slice(0, 160),
      body: '',
    };
  }
}

export async function normalizeOrigin(raw) {
  const s = String(raw ?? '').trim();
  if (!s) throw badInput('MISSING_URL', 'url is required (e.g. https://seller.example)');
  let u;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    throw badInput('INVALID_URL', `not a parseable URL: ${s.slice(0, 120)}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw badInput('INVALID_URL', 'only http(s) origins are supported');
  const origin = `${u.protocol}//${u.host}`;
  try {
    await assertPublicUrl(origin);
  } catch (e) {
    const code = String(e?.message ?? e);
    throw badInput(code === 'DNS_FAILED' ? 'DNS_FAILED' : code === 'INVALID_URL' ? 'INVALID_URL' : 'PRIVATE_HOST', `target rejected by SSRF guard (${code}); only public http(s) hosts can be probed`);
  }
  return origin;
}

function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, value: null };
  }
}

function validateX402Manifest(j) {
  if (!j || typeof j !== 'object') return 'manifest is not a JSON object';
  const hasEntries = Array.isArray(j.accepts) || Array.isArray(j.resources) || Array.isArray(j.endpoints) || Array.isArray(j.items);
  if (!hasEntries) return 'no accepts[]/resources[]/endpoints[]/items[] found';
  return null;
}

function validateOpenApi(j) {
  if (!j || typeof j !== 'object') return 'not a JSON object';
  if (!j.openapi && !j.swagger) return 'missing openapi/swagger version field';
  if (!j.paths || typeof j.paths !== 'object' || Object.keys(j.paths).length === 0) return 'missing paths{}';
  return null;
}

function validateMcpCard(j) {
  if (!j || typeof j !== 'object') return 'not a JSON object';
  if (!j.name && !j.server) return 'missing name/server';
  if (!Array.isArray(j.remotes) && !j.url && !j.endpoint) return 'missing remotes[]/url';
  return null;
}

function validateAgentCard(j) {
  if (!j || typeof j !== 'object') return 'not a JSON object';
  if (!j.name && !j.title) return 'missing name';
  if (!j.url && !j.endpoint && !j.skills) return 'missing url/skills';
  return null;
}

function validateAiTool(j) {
  if (!j || typeof j !== 'object') return 'not a JSON object';
  if (!j.name && !j.title) return 'missing name';
  return null;
}

async function probeSurface(origin, spec, expect) {
  const attempts = [];
  let found = null;
  let last = null;
  for (const p of spec.paths) {
    const r = await probe(origin + p);
    last = r;
    attempts.push({
      path: p,
      status: r.status,
      error: r.error || (r.redirect_not_followed
        ? `redirect not followed (HTTP ${r.redirect_not_followed.status} -> ${r.redirect_not_followed.location ?? 'no location'})`
        : undefined),
    });
    if (r.ok) { found = { ...r, path: p }; break; }
    // A 401/403/5xx is a real answer; keep probing alternate paths only on 404/405/network errors.
    if (r.status !== 404 && r.status !== 405 && r.status !== null) break;
  }
  const surface = {
    id: spec.id,
    label: spec.label,
    required: spec.required === true,
    path: found?.path ?? null,
    url: found?.url ?? origin + spec.paths[0],
    status: found?.status ?? attempts[attempts.length - 1]?.status ?? null,
    ok: false,
    content_type: found?.content_type ?? null,
    bytes: found?.bytes ?? 0,
    latency_ms: found?.latency_ms ?? null,
    redirect_not_followed: (found ?? last)?.redirect_not_followed ?? null,
    attempts,
  };
  if (!found) {
    surface.error = attempts.map((a) => (a.error ? `${a.path}: ${a.error}` : `${a.path}: ${a.status ?? 'error'}`)).join('; ');
    return { surface, json: null, body: '' };
  }
  let json = null;
  let body = found.body;
  if (expect === 'json') {
    const parsed = parseJson(found.body);
    if (!parsed.ok) {
      surface.error = found.truncated
        ? `HTTP 200 but body exceeds the ${MAX_BYTES}-byte probe limit (truncated, not valid JSON)`
        : 'HTTP 200 but body is not valid JSON';
      return { surface, json: null, body };
    }
    json = parsed.value;
  }
  return { surface, json, body };
}

function aiToolCandidates(origin, slug) {
  const host = new URL(origin).hostname.toLowerCase();
  const base = host.replace(/\.fly\.dev$/, '');
  const out = [];
  const add = (s) => {
    const clean = String(s ?? '').trim().replace(/[^a-z0-9-]/gi, '').slice(0, 64);
    if (clean) for (const p of [`/.well-known/ai-tool/${clean}.json`, `/.well-known/ai-tool/${clean}`]) if (!out.includes(p)) out.push(p);
  };
  if (slug) add(slug);
  add(base);
  add(base.replace(/-x402$/, ''));
  add(base.split('-')[0]);
  return out.slice(0, 8);
}

function findingFor(surface, code, fix, extra) {
  return {
    code,
    severity: surface.required ? 'error' : 'warning',
    surface: surface.id,
    message: `${surface.label} not available at ${surface.url}${surface.status ? ` (HTTP ${surface.status})` : surface.error ? ` (${surface.error})` : ''}${extra ? ` — ${extra}` : ''}`,
    fix,
  };
}

export async function discoveryAudit(rawUrl, { timeoutMs = TIMEOUT_MS, aiToolSlug } = {}) {
  const origin = await normalizeOrigin(rawUrl);
  const checked_at = new Date().toISOString();
  const findings = [];
  const surfaces = [];
  const evidence = {};

  // Mandatory four surfaces (x402-discovery-surface skill)
  for (const spec of MANDATORY) {
    const expect = spec.id === 'llms_txt' || spec.id === 'pricing_md' ? 'text' : 'json';
    const { surface, json, body } = await probeSurface(origin, { ...spec, required: true }, expect);
    if (surface.status === 200 && expect === 'text' && body.trim().length === 0) {
      surface.error = 'HTTP 200 but empty body';
    } else if (surface.status === 200 && expect === 'json' && json !== null) {
      const problem = spec.id === 'x402_manifest' ? validateX402Manifest(json) : null;
      if (problem) surface.error = problem;
      else surface.ok = true;
    } else if (surface.status === 200 && expect === 'text') {
      surface.ok = true;
    }
    evidence[spec.id] = { status: surface.status, path: surface.path, content_type: surface.content_type, bytes: surface.bytes };
    surfaces.push(surface);
    if (!surface.ok) findings.push(findingFor(surface, spec.code, spec.fix, surface.error));
  }

  // Optional recommended surfaces
  for (const spec of OPTIONAL) {
    const { surface, json } = await probeSurface(origin, { ...spec, required: false }, 'json');
    if (surface.status === 200 && json !== null) {
      const problem = spec.id === 'openapi' ? validateOpenApi(json) : spec.id === 'mcp_server_card' ? validateMcpCard(json) : validateAgentCard(json);
      if (problem) surface.error = problem;
      else surface.ok = true;
    }
    evidence[spec.id] = { status: surface.status, path: surface.path, content_type: surface.content_type, bytes: surface.bytes };
    surfaces.push(surface);
    if (!surface.ok) findings.push(findingFor(surface, spec.code, spec.fix, surface.error));
  }

  // ERC-8257 ai-tool manifest (discovered by conventional slug or supplied ai_tool_slug)
  {
    const paths = aiToolCandidates(origin, aiToolSlug);
    const spec = {
      id: 'ai_tool_manifest',
      label: 'ERC-8257 ai-tool manifest',
      required: false,
      paths,
      code: 'AI_TOOL_MANIFEST_MISSING',
      fix: 'Serve GET /.well-known/ai-tool/<slug>.json (ERC-8257 tool manifest with name, endpoint, inputs/outputs and pricing) and link it from /llms.txt.',
    };
    const { surface, json } = await probeSurface(origin, spec, 'json');
    if (surface.status === 200 && json !== null) {
      const problem = validateAiTool(json);
      if (problem) surface.error = problem;
      else surface.ok = true;
    }
    evidence.ai_tool_manifest = { status: surface.status, path: surface.path, content_type: surface.content_type, bytes: surface.bytes };
    surfaces.push(surface);
    if (!surface.ok) findings.push(findingFor(surface, spec.code, spec.fix, surface.error));
  }

  // Root handshake: agents probe GET / with Accept: application/json (skill: front-door handshake)
  {
    const r = await probe(`${origin}/`, 'application/json');
    const parsed = r.ok ? parseJson(r.body) : { ok: false };
    const surface = {
      id: 'root_handshake',
      label: 'root JSON handshake',
      required: false,
      path: '/',
      url: `${origin}/`,
      status: r.status,
      ok: r.ok && parsed.ok && parsed.value !== null && typeof parsed.value === 'object',
      content_type: r.content_type,
      bytes: r.bytes,
      latency_ms: r.latency_ms,
      attempts: [{ path: '/', status: r.status, error: r.error }],
    };
    if (!surface.ok) {
      surface.error = r.ok ? 'HTTP 200 but root did not return JSON for Accept: application/json' : (r.error || `HTTP ${r.status}`);
      findings.push(findingFor(surface, 'ROOT_NOT_MACHINE_JSON', 'Negotiate on GET /: return a JSON service index when Accept: application/json (keep HTML for Accept: text/html).', surface.error));
    }
    evidence.root_handshake = { status: surface.status, path: '/', content_type: surface.content_type, bytes: surface.bytes };
    surfaces.push(surface);
  }

  const mandatory = surfaces.filter((s) => s.required);
  const mandatoryPass = mandatory.filter((s) => s.ok).length;
  const pass = surfaces.filter((s) => s.ok).length;
  const reachable = surfaces.some((s) => s.status !== null);
  let grade;
  if (!reachable) grade = 'F';
  else if (mandatoryPass === mandatory.length && pass === surfaces.length) grade = 'A';
  else if (mandatoryPass === mandatory.length) grade = 'B';
  else if (mandatoryPass >= 2) grade = 'C';
  else grade = 'F';

  const meanings = {
    A: 'complete: all mandatory and recommended machine-discovery surfaces answer 200 with valid content',
    B: 'usable: all mandatory discovery surfaces present; one or more recommended surfaces missing',
    C: 'incomplete: some mandatory discovery surfaces missing (llms.txt / pricing.md / sample / x402 manifest)',
    F: 'not machine-discoverable: origin unreachable or fewer than 2 mandatory surfaces present',
  };
  const summary = `grade ${grade}: ${pass}/${surfaces.length} surfaces present (${mandatoryPass}/${mandatory.length} mandatory)`;
  const next_step = grade === 'A'
    ? 'All machine-discovery surfaces respond 200. Re-run after each deploy; to grade an x402 paid route use /api/x402-scan ($0.01).'
    : grade === 'B'
      ? `Close the ${findings.length} recommended finding(s); generate missing card files with /api/server-card ($0.005).`
      : `Fix the mandatory findings first (${findings.filter((f) => f.severity === 'error').map((f) => f.code).join(', ') || 'none'}); generate missing card files with /api/server-card ($0.005).`;

  return {
    ok: true,
    spec: SPEC,
    url: String(rawUrl),
    origin,
    checked_at,
    grade,
    pass,
    total: surfaces.length,
    mandatory_pass: mandatoryPass,
    mandatory_total: mandatory.length,
    summary,
    meaning: meanings[grade],
    next_step,
    surfaces,
    findings,
    grading_rubric: {
      A: 'all mandatory + recommended surfaces 200/valid',
      B: 'all 4 mandatory surfaces pass; >=1 recommended missing',
      C: '2-3 mandatory surfaces pass',
      F: 'origin unreachable or <=1 mandatory surface passes',
    },
    spec_note: 'Surfaces per the RAEN x402-discovery-surface skill: mandatory /.well-known/x402.json, /llms.txt, /pricing.md, /sample; recommended /openapi.json, /.well-known/mcp/server-card.json, /.well-known/agent-card.json, /.well-known/ai-tool/<slug>.json, root JSON handshake.',
  };
}

function cleanName(raw) {
  const s = String(raw ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!s) throw badInput('MISSING_NAME', 'name is required (e.g. "Acme x402")');
  return s;
}

function parseTools(raw) {
  const items = Array.isArray(raw) ? raw : String(raw ?? '').split(/[\n,;]+/);
  const out = [];
  for (const item of items) {
    const s = String(item ?? '').trim();
    if (!s) continue;
    const [namePart, ...descParts] = s.split(/[:|]/);
    const name = namePart.trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48);
    if (!name) continue;
    const description = descParts.join(':').trim().slice(0, 160) || `Call the ${name} tool.`;
    out.push({ name, description });
    if (out.length >= 50) break;
  }
  return out;
}

export async function generateServerCard(input = {}) {
  const origin = await normalizeOrigin(input.url);
  const name = cleanName(input.name);
  const version = String(input.version ?? '1.0.0').trim().slice(0, 24) || '1.0.0';
  const description = String(input.description ?? '').trim().slice(0, 400) || `${name} — paid tools served over x402 on Base (eip155:8453).`;
  const tools = parseTools(input.tools);
  const generated_at = new Date().toISOString();

  const mcp_server_card = {
    name,
    version,
    description,
    websiteUrl: origin,
    server: { name, version, title: name },
    remotes: [{ type: 'streamable-http', url: `${origin}/mcp` }],
    capabilities: { tools: {} },
    tools: tools.length ? tools : [{ name: 'list_tools', description: 'Placeholder — replace with your real tools.' }],
    resources: [`${origin}/openapi.json`, `${origin}/llms.txt`],
    generated_by: 'https://raen-tool-worker.fly.dev/api/server-card',
    generated_at,
  };

  const agent_card = {
    protocolVersion: '0.3.0',
    name,
    description,
    url: `${origin}/mcp`,
    version,
    provider: { organization: name, url: origin },
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ['application/json'],
    defaultOutputModes: ['application/json', 'text/plain'],
    skills: (tools.length ? tools : [{ name: 'list_tools', description: 'Replace with your real skills.' }]).map((t) => ({
      id: t.name,
      name: t.name,
      description: t.description,
      tags: ['x402'],
    })),
    generated_by: 'https://raen-tool-worker.fly.dev/api/server-card',
    generated_at,
  };

  return {
    ok: true,
    spec: 'raen.server-card/v1',
    generated_at,
    name,
    origin,
    mcp_server_card,
    agent_card,
    serve_at: {
      mcp_server_card: `GET ${origin}/.well-known/mcp/server-card.json`,
      agent_card: `GET ${origin}/.well-known/agent-card.json`,
    },
    verify_with: `GET https://raen-tool-worker.fly.dev/api/discovery-audit?url=${encodeURIComponent(origin)} ($0.01, x402) grades all discovery surfaces of this origin.`,
    notes: [
      'These are ready-to-serve JSON documents: write each object to the path under serve_at and return content-type application/json.',
      'Edit the placeholder tools before publishing; the generator never fetches or modifies your origin.',
      'Live 402 challenges remain the source of truth for prices.',
    ],
  };
}
