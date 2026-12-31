// SSRF guard shared by gateway tools: public http(s) hosts only.
// Rejects literal private hosts AND hostnames whose DNS resolution returns any
// private/loopback/link-local IP (same policy as raen-tool-worker lib/scan.mjs).
import { lookup as dnsLookup } from "node:dns/promises";

function ipv6Hextets(address) {
  const parts = address.split("::");
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(":") : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  for (const seg of [head, tail]) {
    if (seg.length && seg[seg.length - 1].includes(".")) {
      const v4 = seg[seg.length - 1].split(".").map(Number);
      if (v4.length !== 4 || v4.some((x) => Number.isNaN(x) || x > 255)) return null;
      seg.splice(seg.length - 1, 1, ((v4[0] << 8) | v4[1]).toString(16), ((v4[2] << 8) | v4[3]).toString(16));
    }
  }
  const missing = 8 - head.length - tail.length;
  if (parts.length === 1 ? head.length !== 8 : missing < 0) return null;
  const nums = (parts.length === 2 ? [...head, ...Array(missing).fill("0"), ...tail] : head).map((h) => parseInt(h || "0", 16));
  if (nums.length !== 8 || nums.some(Number.isNaN)) return null;
  return nums;
}

export function isPrivateAddress(address) {
  const a = String(address ?? "").trim().toLowerCase();
  if (!a) return true;
  if (a.includes(":")) {
    const h = ipv6Hextets(a);
    if (!h) return true;
    const [h0, h1, h2, h3, h4, h5, h6, h7] = h;
    if (h.every((x) => x === 0)) return true;
    if (h.slice(0, 6).every((x) => x === 0)) return true;
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
      return isPrivateAddress(`${h6 >> 8}.${h6 & 255}.${h7 >> 8}.${h7 & 255}`);
    }
    if ((h0 & 0xfe00) === 0xfc00) return true;
    if ((h0 & 0xffc0) === 0xfe80) return true;
    if ((h0 & 0xff00) === 0xff00) return true;
    return false;
  }
  const parts = a.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return true;
  const [a1, a2] = parts.map(Number);
  return (
    a1 === 0 || a1 === 10 || a1 === 127 ||
    (a1 === 100 && a2 >= 64 && a2 <= 127) ||
    (a1 === 169 && a2 === 254) ||
    (a1 === 172 && a2 >= 16 && a2 <= 31) ||
    (a1 === 192 && a2 === 168) ||
    a1 >= 224
  );
}

export async function assertPublicUrl(raw, lookup = dnsLookup) {
  let u;
  try { u = new URL(raw); } catch { throw new Error("INVALID_URL"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("INVALID_URL");
  const h = u.hostname.toLowerCase();
  const blocked =
    h === "localhost" || h.endsWith(".localhost") || h.endsWith(".internal") || h.endsWith(".local") ||
    /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h === "0.0.0.0" || h === "[::1]" || h === "::1" || h.startsWith("[");
  if (blocked) throw new Error("PRIVATE_HOST");
  let addrs;
  try {
    addrs = await lookup(h, { all: true, verbatim: true });
  } catch {
    throw new Error("DNS_FAILED");
  }
  if (!Array.isArray(addrs) || addrs.length === 0) throw new Error("DNS_FAILED");
  if (addrs.some((x) => isPrivateAddress(typeof x === "string" ? x : x.address))) throw new Error("PRIVATE_HOST");
  return u;
}
