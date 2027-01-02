// Preload for the COST-GUARD (verify-before-handler) test.
// Stubs globalThis.fetch:
//   - /facilitator/verify -> VBH_VERIFY=valid ? {isValid:true} : {isValid:false, ...}
//   - /facilitator/settle -> {success:true, transaction:0xabab...}
//   - any other https URL (the paid upstream wall) -> counted, 500 (never a real wall)
const realFetch = globalThis.fetch;
globalThis.__upstreamFetchCalls = 0;
globalThis.__verifyCalls = 0;
globalThis.__settleCalls = 0;
globalThis.fetch = async (url, opts) => {
  // @x402/fetch calls fetch(new Request(input, init)) — the first arg can be a Request object.
  const u = url && typeof url === "object" && url.url ? url.url : String(url);
  if (process.env.VBH_DEBUG) console.log(`[TEST] FETCH ${u}`);
  if (!u.startsWith("https://")) return realFetch(url, opts);
  if (u.includes("/facilitator/verify")) {
    globalThis.__verifyCalls += 1;
    console.log(`[TEST] VERIFY ${u}`);
    const valid = process.env.VBH_VERIFY === "valid";
    const body = valid
      ? { isValid: true, payer: "0x1111111111111111111111111111111111111111" }
      : { isValid: false, invalidReason: "invalid_exact_evm_payload_signature", invalidMessage: "invalid signature" };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (u.includes("/facilitator/settle")) {
    globalThis.__settleCalls += 1;
    console.log(`[TEST] SETTLE ${u}`);
    return new Response(
      JSON.stringify({ success: true, transaction: "0x" + "ab".repeat(32), network: "eip155:8453", payer: "0x1111111111111111111111111111111111111111" }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  if (u.includes("settlement-collector.fly.dev")) {
    return new Response(JSON.stringify({ ok: true, mock: true }), { status: 200, headers: { "content-type": "application/json" } });
  }
  globalThis.__upstreamFetchCalls += 1;
  console.log(`[TEST] UPSTREAM ${u}`);
  if (process.env.VBH_UPSTREAM_STATUS === "200") {
    return new Response(JSON.stringify({ ok: true, mock: true, citations: [] }), {
      status: 200,
      headers: { "content-type": "application/json", "payment-response": "e30=" },
    });
  }
  return new Response(JSON.stringify({ mock: true, error: "simulated upstream failure" }), {
    status: 500,
    headers: { "content-type": "application/json" },
  });
};
