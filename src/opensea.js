// OpenSea-backed data for the RAEN MCP gateway (raen_nft_collection_intel).
// The API key is read from env OPENSEA_API_KEY only (Fly secret) — never logged,
// never committed, never echoed into tool output.
const OS_HOST = "https://api.opensea.io";

/** One authenticated GET against the OpenSea REST API. */
export async function openseaGet(pathname) {
  const key = process.env.OPENSEA_API_KEY;
  if (!key) throw new Error("OPENSEA_API_KEY is not configured on this gateway");
  const res = await fetch(`${OS_HOST}${pathname}`, {
    headers: { "X-API-KEY": key, Accept: "application/json" },
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error body */ }
  if (!res.ok) {
    const detail = (json && Array.isArray(json.errors) && json.errors.join("; ")) || text.slice(0, 200);
    throw new Error(`opensea ${res.status} on ${pathname}: ${detail}`);
  }
  return json;
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,99}$/i;

/** Collection due-diligence snapshot: stats + collection record, merged. */
export async function collectionIntel(slug) {
  if (typeof slug !== "string" || !SLUG_RE.test(slug)) {
    throw new Error("invalid collection slug (letters, digits, dash/underscore; e.g. 'pudgypenguins')");
  }
  const enc = encodeURIComponent(slug);
  const [stats, info] = await Promise.all([
    openseaGet(`/api/v2/collections/${enc}/stats`),
    openseaGet(`/api/v2/collections/${enc}`),
  ]);
  const t = (stats && stats.total) || {};
  const contracts = Array.isArray(info && info.contracts) ? info.contracts : [];
  return {
    source: "opensea",
    collection: slug,
    name: (info && info.name) || null,
    category: (info && info.category) || null,
    safelistStatus: (info && info.safelistStatus) || null,
    chain: contracts[0] ? contracts[0].chain : null,
    contracts: contracts.map((c) => ({ chain: c.chain, address: c.address })),
    openseaUrl: `https://opensea.io/collection/${slug}`,
    floor: t.floor_price != null ? `${t.floor_price} ${t.floor_price_symbol}` : null,
    volumeAll: t.volume != null ? `${t.volume} ${t.volume_symbol}` : null,
    salesAll: t.sales ?? null,
    owners: t.num_owners ?? null,
    intervals: (stats && stats.intervals) || [],
    readAt: new Date().toISOString(),
  };
}
