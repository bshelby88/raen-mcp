// Preload for the ARC-113 local integration test.
// Stubs globalThis.fetch so the gateway's upstream x402 calls (paidPost) hit a
// simulated upstream failure and NEVER touch a live wall or move USDC.
const realFetch = globalThis.fetch;
let calls = 0;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (!u.startsWith("https://")) return realFetch(url, opts);
  calls += 1;
  globalThis.__upstreamFetchCalls = calls;
  return new Response(JSON.stringify({ mock: true, error: "simulated upstream failure" }), {
    status: 500,
    headers: { "content-type": "application/json" },
  });
};
