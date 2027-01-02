// Free-first-call charge-and-rebate for the MCP gateway (ARC-112).
//
// The gateway advertises "first call free via charge-and-rebate" on every discovery
// surface (GET /mcp 402 resource.description, initialize instructions, agent-card,
// llms.txt, openapi.json, x402.json, pricing.md, README). Before this module those
// were strings only: the gateway never called the rebater, so a new wallet's first
// call was simply charged (the gateway had no rows in the settlement ledger).
//
// This module makes the promise real: after a tools/call payment settles, the first
// settled call from a wallet is refunded in full through the royal-ruby-rebater
// service — the same rail royal-ruby-x402 and shipgate402 already use.
//
// Env:
//   REBATER_URL             https://royal-ruby-rebater.fly.dev (required; absent => off)
//   REBATER_SHARED_SECRET  shared secret sent as x-collector-key (fallback X402_COLLECTOR_KEY)
//   REBATES_ENABLED         "false" = instant kill switch
//   FREE_FIRST_CALL         "false" = disable the first-call entitlement
//   REBATE_DAILY_CAP        max rebates per UTC day (default 100)
//   FREE_CALL_COOLDOWN_MS   per-wallet cooldown (default 30 days)
//
// The rebater itself enforces its own daily cap + per-wallet dedupe; the in-memory
// state here is a first line of defence and resets on machine restart (same limitation
// as royal-ruby-x402). A rebate is only requested after the handler succeeded AND the
// payment settled on-chain, so a failed call is never charged and never rebated.

const DEFAULT_COOLDOWN_MS = 30 * 24 * 3600 * 1000;
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

export function rebateConfig() {
  const url = String(process.env.REBATER_URL || "").replace(/\/+$/, "");
  return {
    url,
    secret: process.env.REBATER_SHARED_SECRET || process.env.X402_COLLECTOR_KEY || "",
    enabled: !!url && process.env.REBATES_ENABLED !== "false" && process.env.FREE_FIRST_CALL !== "false",
    dailyCap: Number(process.env.REBATE_DAILY_CAP || 100),
    cooldownMs: Number(process.env.FREE_CALL_COOLDOWN_MS || DEFAULT_COOLDOWN_MS),
  };
}

const rebatedAt = new Map(); // wallet -> ts of last successful rebate request
const inflight = new Set();
const countByDay = new Map();
const utcDay = () => new Date().toISOString().slice(0, 10);

export function __resetRebateState() {
  rebatedAt.clear();
  inflight.clear();
  countByDay.clear();
}

/**
 * Refund a wallet's first settled gateway call via the rebater.
 * Returns a plain object (never throws) so the caller can await or ignore it.
 */
export async function maybeRebateFirstCall({ payer, amountUsd, settleTx, toolName, fetchImpl } = {}) {
  const cfg = rebateConfig();
  if (!cfg.enabled) return { ok: false, skipped: "disabled" };
  if (!ADDR_RE.test(String(payer || ""))) return { ok: false, skipped: "no_payer" };
  const wallet = String(payer).toLowerCase();
  const now = Date.now();
  const last = rebatedAt.get(wallet);
  if (last && now - last < cfg.cooldownMs) return { ok: false, skipped: "cooldown" };
  if (inflight.has(wallet)) return { ok: false, skipped: "inflight" };
  const day = utcDay();
  if ((countByDay.get(day) || 0) >= cfg.dailyCap) return { ok: false, skipped: "daily_cap" };
  const amount = Number(amountUsd);
  if (!(amount > 0) || amount > 0.1) return { ok: false, skipped: "amount_out_of_range" };

  inflight.add(wallet);
  try {
    const doFetch = fetchImpl || globalThis.fetch;
    const r = await doFetch(`${cfg.url}/rebate`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-collector-key": cfg.secret },
      body: JSON.stringify({
        payer: wallet,
        amount_usd: amount,
        service: "raen-mcp-gateway",
        settle_tx: settleTx || null,
      }),
      signal: AbortSignal.timeout(45000),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok) {
      const rebateTx = j.rebate_tx || null;
      rebatedAt.set(wallet, now);
      if (rebateTx) {
        countByDay.set(day, (countByDay.get(day) || 0) + 1);
        console.log(
          `[REBATE] first call refunded ${amount} USDC -> ${wallet} tool=${toolName || "?"} rebate_tx=${rebateTx} (day total ${countByDay.get(day)})`,
        );
      } else {
        // The rebater answered 200 but sent no refund (e.g. its own per-wallet dedupe).
        // Never log this as a refund and never count it against the daily cap.
        console.log(
          `[REBATE] no refund sent for ${wallet} tool=${toolName || "?"} (rebater deduped=${!!j.deduped}, no rebate_tx) (day total ${countByDay.get(day) || 0})`,
        );
      }
      return { ok: true, rebateTx, deduped: !!j.deduped };
    }
    console.error(`[REBATE] rebater rejected ${wallet}: ${r.status} ${j.error || ""}`);
    return { ok: false, status: r.status, error: j.error || "rejected" };
  } catch (e) {
    console.error(`[REBATE] FAILED for ${wallet}:`, String(e && e.message ? e.message : e).slice(0, 200));
    return { ok: false, error: String(e && e.message ? e.message : e) };
  } finally {
    inflight.delete(wallet);
  }
}
