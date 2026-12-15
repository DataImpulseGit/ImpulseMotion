/**
 * The one door for pictures the server goes and fetches: which address may be
 * read, checked again at every redirect. Server only.
 *
 * An address can come from a web page, an ad or the model: reading it tells its
 * owner what is in it (data glued to a link) and may reach a machine only the
 * server sees. So, by default, only the CDNs of the ad platforms (and our own
 * media host). `any` is for an address a person gave or our own records hold:
 * any PUBLIC https site, never a private network.
 *
 * Redirects are followed by hand: an allowed host can redirect anywhere
 * (l.facebook.com/l.php?u=…), and the rule has to hold for the host really read.
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const AD_CDN_SUFFIXES = [
  ".fbcdn.net", ".facebook.com", ".fbsbx.com", ".cdninstagram.com",
  ".googleusercontent.com", ".gstatic.com", ".googlesyndication.com", ".googlevideo.com",
  ".tiktokcdn.com", ".tiktokcdn-us.com", ".byteoversea.com",
];
const MAX_REDIRECTS = 5;

const httpsUrl = (raw: string): URL | null => {
  try { const u = new URL(raw); return u.protocol === "https:" && !u.username && !u.password && (!u.port || u.port === "443") ? u : null; } catch { return null; }
};

/** A picture of an ad platform, on its own CDN. */
export function isAdCdnUrl(raw: string): boolean {
  const host = httpsUrl(raw)?.hostname.toLowerCase();
  return !!host && AD_CDN_SUFFIXES.some((s) => host.endsWith(s));
}

/** An address on the open internet: not this machine, not its network, not the cloud's metadata service. IPv6 is refused as a whole. */
export function isPublicIp(ip: string): boolean {
  if (isIP(ip) !== 4) return false;
  const [a, b, c] = ip.split(".").map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19)));
}

type Resolve = (host: string) => Promise<string[]>;
const resolve4: Resolve = async (host) => (await lookup(host, { all: true, family: 4 })).map((r) => r.address);

/** May this address be read? `any` = any public https site; `own` = our media host, let through as well. */
export async function mayFetch(raw: string, opts: { any?: boolean; own?: string | null; resolve?: Resolve } = {}): Promise<boolean> {
  const url = httpsUrl(raw);
  if (!url) return false;
  if (isAdCdnUrl(raw)) return true;
  const host = url.hostname.toLowerCase();
  if (opts.own && httpsUrl(opts.own)?.hostname.toLowerCase() === host) return true;
  if (!opts.any) return false;
  if (isIP(host.replace(/^\[|\]$/g, ""))) return isPublicIp(host);
  if (!host.includes(".") || /\.(internal|local|localhost|lan|home|corp|intranet)$/.test(host)) return false;
  const ips = await (opts.resolve ?? resolve4)(host).catch(() => [] as string[]);
  return ips.length > 0 && ips.every(isPublicIp);
}

/** Reads the address, each hop checked; a 403 that never left when one is refused. */
export async function fetchAllowedImage(url: string, opts: { any?: boolean; own?: string | null; resolve?: Resolve; timeoutMs?: number } = {}): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!(await mayFetch(current, opts))) return new Response(null, { status: 403, statusText: "host not allowed" });
    const res = await fetch(current, { headers: { "User-Agent": "ImpulseAnalytics/1.0" }, signal: AbortSignal.timeout(opts.timeoutMs ?? 8000), redirect: "manual" });
    if (res.status < 300 || res.status >= 400) return res;
    const location = res.headers.get("location");
    if (!location) return res;
    current = new URL(location, current).toString();
  }
  return new Response(null, { status: 508, statusText: "too many redirects" });
}
