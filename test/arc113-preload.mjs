// Preload for the ARC-113 local integration test.
// Stubs globalThis.fetch so the gateway's upstream x402 calls (paidPost) hit a
// simulated upstream failure and NEVER touch a live wall or move USDC.
const realFetch = globalThis.fetch;
let calls = 0;
globalThis.fetch = async (url, opts) => {
  // @x402/fetch passes a Request object — read its URL.
  const u = url && typeof url === "object" && url.url ? url.url : String(url);
  if (!u.startsWith("https://")) return realFetch(url, opts);
  // COST-GUARD (2027-01-02): the gateway now verifies the caller's payment BEFORE the
  // handler runs. Stub a valid verify so this test can still exercise the handler
  // isError -> no-settlement path. (A real bogus payment is rejected by
  // test/verify-before-handler.test.js.)
  if (u.includes("/facilitator/verify")) {
    return new Response(JSON.stringify({ isValid: true, payer: "0x1111111111111111111111111111111111111111" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  if (u.includes("settlement-collector.fly.dev")) {
    return new Response(JSON.stringify({ ok: true, mock: true }), { status: 200, headers: { "content-type": "application/json" } });
  }
  calls += 1;
  globalThis.__upstreamFetchCalls = calls;
  return new Response(JSON.stringify({ mock: true, error: "simulated upstream failure" }), {
    status: 500,
    headers: { "content-type": "application/json" },
  });
};
