// ARC-113 (2026-12-30): PAID-CALL POLICY for the RAEN MCP gateway.
//
// Two rules, both enforced in src/http.js around the tools/call path:
//
// 1. validateToolArgs(tool.inputSchema, args) — minimal JSON-Schema check
//    (required / type / enum / minLength / pattern, extra properties allowed)
//    run BEFORE the tool handler. The handlers proxy to upstream x402 walls
//    paid with RAEN_PAYER_KEY, so rejecting malformed arguments up front
//    avoids spending the gateway's own USDC on a call that can only 400.
//
// 2. shouldSettle(...) — F1 SETTLE-ORDER DOCTRINE (Franklin ruling afc8fa4b,
//    2026-11-17): the buyer is charged only when the tool handler produced a
//    real deliverable. A handler result with `isError: true` (upstream 4xx/5xx,
//    e.g. a rejected input or an exhausted upstream quota) must NOT settle the
//    buyer's x402 authorization, and must not emit a payment-response header.
//    The signed authorization stays unspent and valid for a clean retry.

const TYPE_CHECKS = {
  string: (v) => typeof v === "string",
  number: (v) => typeof v === "number" && Number.isFinite(v),
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === "boolean",
  array: (v) => Array.isArray(v),
  object: (v) => v !== null && typeof v === "object" && !Array.isArray(v),
};

/**
 * Validate tool-call arguments against the tool's advertised inputSchema.
 * Returns { ok, errors }. Never throws.
 */
export function validateToolArgs(schema, args) {
  const errors = [];
  if (!schema || schema.type !== "object") return { ok: true, errors };
  const value = args === undefined || args === null ? {} : args;
  if (!TYPE_CHECKS.object(value)) return { ok: false, errors: ["arguments must be an object"] };
  for (const req of schema.required || []) {
    if (value[req] === undefined || value[req] === null) errors.push(`missing required argument: ${req}`);
  }
  for (const [key, def] of Object.entries(schema.properties || {})) {
    const v = value[key];
    if (v === undefined) continue;
    if (!def || typeof def !== "object") continue;
    const check = def.type && TYPE_CHECKS[def.type];
    if (check && !check(v)) {
      errors.push(`argument ${key} must be ${def.type}`);
      continue;
    }
    if (typeof v === "string") {
      if (typeof def.minLength === "number" && v.length < def.minLength) {
        errors.push(`argument ${key} must be at least ${def.minLength} characters`);
      }
      if (def.pattern) {
        let re = null;
        try { re = new RegExp(def.pattern); } catch { re = null; }
        if (re && !re.test(v)) errors.push(`argument ${key} does not match pattern ${def.pattern}`);
      }
    }
    if (Array.isArray(def.enum) && !def.enum.includes(v)) {
      errors.push(`argument ${key} must be one of: ${def.enum.join(", ")}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Decide whether the buyer's x402 payment should be settled for this call.
 * Only tools/call by a non-keyed caller with a successful (non-isError) result.
 */
export function shouldSettle({ method, hasValidKey, result }) {
  if (method !== "tools/call") return false;
  if (hasValidKey) return false;
  if (result && result.isError === true) return false;
  return true;
}
