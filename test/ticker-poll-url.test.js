// Regression test: raen_ticker_analysis must return an ABSOLUTE poll_url.
// tradingagents-x402 answers 202 {ok, status:"accepted", job_id, poll_url:"/api/jobs/<id>"}
// (relative). Through the gateway a relative poll_url has no host, so a buyer
// cannot poll the job. The gateway rewrites it to https://tradingagents-x402.fly.dev/api/jobs/<id>.
// Run: node --test test/ticker-poll-url.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { absolutizePollUrl, TOOLS } from "../src/tools.js";

const BASE = "https://tradingagents-x402.fly.dev";

test("relative poll_url is rewritten to the upstream absolute URL", () => {
  const r = {
    status: 202,
    json: { ok: true, status: "accepted", job_id: "j1", poll_url: "/api/jobs/j1", retry_after_seconds: 30 },
    text: "{}",
    paymentHeader: null,
  };
  const out = absolutizePollUrl(r, BASE);
  assert.equal(out.json.poll_url, "https://tradingagents-x402.fly.dev/api/jobs/j1");
  assert.equal(out.json.job_id, "j1");
  assert.equal(out.json.status, "accepted");
  assert.equal(out.status, 202);
  assert.equal(r.json.poll_url, "/api/jobs/j1", "input object is not mutated");
});

test("already-absolute poll_url is left untouched", () => {
  const r = { status: 202, json: { poll_url: "https://tradingagents-x402.fly.dev/api/jobs/j2" } };
  const out = absolutizePollUrl(r, BASE);
  assert.equal(out, r);
  assert.equal(out.json.poll_url, "https://tradingagents-x402.fly.dev/api/jobs/j2");
});

test("non-202 / non-JSON responses are passed through unchanged", () => {
  const textOnly = { status: 500, json: null, text: "boom" };
  assert.equal(absolutizePollUrl(textOnly, BASE), textOnly);
  const noPoll = { status: 200, json: { ok: true } };
  assert.equal(absolutizePollUrl(noPoll, BASE), noPoll);
  const nonString = { status: 202, json: { poll_url: 123 } };
  assert.equal(absolutizePollUrl(nonString, BASE), nonString);
});

test("raen_ticker_analysis advertises the async job + absolute poll_url", () => {
  const t = TOOLS.find((x) => x.name === "raen_ticker_analysis");
  assert.ok(t, "raen_ticker_analysis tool exists");
  assert.match(t.description, /poll_url/);
  assert.match(t.description, /202/);
  assert.match(t.description, /\$0\.001 USDC/);
});
