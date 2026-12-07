/**
 * Tracking monitor — reading the requests a page made (pure, no browser here).
 *
 * The robot (lib/tracking/site-scan.ts) records every request URL of a page;
 * this file turns that list into the tags that fired. It also reads the public
 * file of a GTM container (gtm.js) for its published version, so a broken
 * measurement can be tied to « the container was republished that day ».
 */

import { EMPTY_TAGS, type GtmContainer, type TagSet } from "@/lib/tracking/types";

export interface Hit { url: string; body?: string | null }

const uniq = (list: string[]) => Array.from(new Set(list)).sort();
const param = (u: URL, name: string): string | null => { const v = u.searchParams.get(name); return v && v.trim() ? v.trim() : null; };

/** Consent tools, recognised by the host of their script. */
const CMP_HOSTS: Array<[RegExp, string]> = [
  [/axept\.io/i, "Axeptio"], [/didomi/i, "Didomi"], [/onetrust|cookielaw\.org|cookiepro/i, "OneTrust"], [/cookiebot|consent\.cookiebot/i, "Cookiebot"],
  [/tarteaucitron/i, "tarteaucitron"], [/usercentrics/i, "Usercentrics"], [/sirdata|sddan\.com/i, "Sirdata"], [/iubenda/i, "iubenda"],
  [/cookieyes|cookie-law-info/i, "CookieYes"], [/complianz/i, "Complianz"], [/trustcommander|tagcommander|commander1/i, "TrustCommander"],
  [/quantcast|quantserve/i, "Quantcast"], [/cookiefirst/i, "CookieFirst"], [/hs-banner\.com/i, "HubSpot"], [/consentmanager\.net/i, "consentmanager"],
  [/privacy-center|privacy-mgmt/i, "Sourcepoint"], [/termly\.io/i, "Termly"], [/osano/i, "Osano"],
];

/** Requests worth recording: everything else (images of the site, fonts…) is dropped at the source. */
export const TRACKING_URL_RE = /googletagmanager\.com|google-analytics\.com|analytics\.google\.com|\/g\/collect|\/gtm\.js|\/gtag\/js|facebook\.com\/tr|facebook\.net|doubleclick\.net|googleadservices\.com|googlesyndication\.com|google\.[a-z.]+\/(pagead|ccm)\/|tiktok\.com|ads\.linkedin\.com|licdn\.com|bat\.bing\.com|pinterest\.com|pinimg\.com|snapchat\.com|sc-static\.net|axept\.io|didomi|onetrust|cookielaw\.org|cookiepro|cookiebot|tarteaucitron|usercentrics|sirdata|sddan\.com|iubenda|cookieyes|cookie-law-info|complianz|trustcommander|tagcommander|commander1|quantcast|cookiefirst|hs-banner\.com|consentmanager\.net|privacy-mgmt|privacy-center|termly\.io|osano/i;

/** The measurement hits themselves: recorded, then cancelled so the robot never writes into a client's tools. */
export const MEASUREMENT_HIT_RE = /\/g\/collect|google-analytics\.com\/(j\/)?collect|facebook\.com\/tr|\/pagead\/(conversion|viewthroughconversion|1p-user-list|1p-conversion|landing)|\/ccm\/collect|analytics\.tiktok\.com\/api|px\.ads\.linkedin\.com|bat\.bing\.com\/action|ct\.pinterest\.com|tr\.snapchat\.com/i;

export function cmpOf(hits: Hit[]): string | null {
  for (const h of hits) for (const [re, name] of CMP_HOSTS) if (re.test(h.url)) return name;
  return null;
}

/** The tags that fired, from the recorded requests. */
export function parseHits(hits: Hit[]): TagSet {
  const t = EMPTY_TAGS();
  for (const h of hits) {
    let u: URL;
    try { u = new URL(h.url); } catch { continue; }
    const host = u.hostname.toLowerCase();
    const path = u.pathname;
    const id = param(u, "id");

    // GTM container — also when served from the client's own domain (server-side GTM).
    if (/\/gtm\.js$/.test(path) && id && /^GTM-[A-Z0-9]+$/i.test(id)) t.gtm.push(id.toUpperCase());
    // Google tag library.
    if (/\/gtag\/js$/.test(path) && id) {
      const up = id.toUpperCase();
      if (/^G-[A-Z0-9]+$/.test(up)) t.ga4Loaded.push(up);
      else if (/^AW-\d+$/.test(up)) t.googleAds.push(up);
    }
    // GA4 hit (any host: a server-side endpoint keeps the /g/collect path).
    if (/\/g\/collect$/.test(path)) {
      const tid = param(u, "tid")?.toUpperCase();
      if (tid && /^G-[A-Z0-9]+$/.test(tid)) t.ga4.push(tid);
      const gcs = param(u, "gcs");
      if (gcs) t.gcs.push(gcs);
    }
    // Meta pixel event.
    if (/(^|\.)facebook\.com$/.test(host) && /^\/tr\/?$/.test(path)) {
      const body = h.body ? new URLSearchParams(h.body) : null;
      const pid = id ?? body?.get("id") ?? null;
      const ev = param(u, "ev") ?? body?.get("ev") ?? null;
      if (pid && /^\d{6,20}$/.test(pid)) t.metaPixels.push(pid);
      if (ev) t.metaEvents.push(ev);
    }
    // Google Ads remarketing / conversion hit: the account id is in the path.
    const ads = path.match(/\/pagead\/(?:conversion|viewthroughconversion|1p-user-list|1p-conversion)\/(\d{6,})/);
    if (ads) t.googleAdsHits.push(`AW-${ads[1]}`);
    // TikTok pixel.
    if (/analytics\.tiktok\.com$/.test(host)) {
      const sdk = param(u, "sdkid");
      t.tiktok.push(sdk ?? "pixel");
    }
    if (/ads\.linkedin\.com$|licdn\.com$/.test(host)) t.other.push("linkedin");
    if (/bat\.bing\.com$/.test(host)) t.other.push("bing");
    if (/ct\.pinterest\.com$/.test(host)) t.other.push("pinterest");
    if (/tr\.snapchat\.com$/.test(host)) t.other.push("snapchat");
  }
  // "pixel" is only a fallback when no sdkid was seen.
  const tiktok = uniq(t.tiktok);
  return {
    gtm: uniq(t.gtm), ga4: uniq(t.ga4), ga4Loaded: uniq(t.ga4Loaded), gcs: uniq(t.gcs), metaPixels: uniq(t.metaPixels), metaEvents: uniq(t.metaEvents),
    googleAds: uniq(t.googleAds), googleAdsHits: uniq(t.googleAdsHits), tiktok: tiktok.length > 1 ? tiktok.filter((x) => x !== "pixel") : tiktok, other: uniq(t.other),
  };
}

/** Union of two tag sets (what fired before consent stays fired after). */
export function mergeTags(a: TagSet, b: TagSet): TagSet {
  const out = EMPTY_TAGS();
  for (const k of Object.keys(out) as Array<keyof TagSet>) out[k] = uniq([...a[k], ...b[k]]);
  return out;
}

/**
 * Published version and referenced ids of a public GTM container file.
 * The file starts with `var data = {"resource": {"version":"41", …`; ids sit in
 * the tag parameters, pixel ids inside the custom HTML of the tags.
 */
export function parseGtmContainer(id: string, js: string): GtmContainer {
  const version = js.match(/"resource"\s*:\s*\{\s*"version"\s*:\s*"([^"]{1,12})"/)?.[1] ?? null;
  const refs = new Set<string>();
  for (const m of js.matchAll(/\b(G-[A-Z0-9]{6,12}|AW-\d{6,12})\b/g)) refs.add(m[1]);
  for (const m of js.matchAll(/fbq\(\s*\\?["']init\\?["']\s*,\s*\\?["'](\d{8,20})/g)) refs.add(`pixel:${m[1]}`);
  return { id, version, refs: Array.from(refs).sort().slice(0, 40) };
}

/** Hosts that are never the client's site: social apps, link shorteners, form and booking tools. */
const NOT_A_SITE_RE = /(^|\.)(fb\.me|fb\.com|facebook\.com|instagram\.com|messenger\.com|wa\.me|whatsapp\.com|google\.com|youtube\.com|youtu\.be|tiktok\.com|linkedin\.com|typeform\.com|hsforms\.com|tally\.so|zeeg\.me|calendly\.com|webinarjam\.com|apple\.com|linktr\.ee|bit\.ly|forms\.gle|studizz\.fr|onelink\.me|app\.link)$/i;

export function isSiteHost(host: string | null | undefined): host is string {
  if (!host) return false;
  const h = host.toLowerCase();
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) && !NOT_A_SITE_RE.test(h);
}

/** "www.hellin.fr" and "hellin.fr" are the same site. */
export const bareHost = (host: string): string => host.toLowerCase().replace(/^www\./, "");

/**
 * The sites to check for a client, from where its ads send people: hosts
 * carrying at least 15 % of the ads, three at most, the busiest first.
 */
export function pickSiteHosts(rows: Array<{ host: string | null; n: number }>, max = 3): string[] {
  const byBare = new Map<string, { host: string; n: number }>();
  for (const r of rows) {
    if (!isSiteHost(r.host)) continue;
    const key = bareHost(r.host);
    const cur = byBare.get(key);
    // Keep the spelling the ads use most (with or without www).
    if (!cur) byBare.set(key, { host: r.host.toLowerCase(), n: r.n });
    else byBare.set(key, { host: r.n > cur.n ? r.host.toLowerCase() : cur.host, n: cur.n + r.n });
  }
  const list = Array.from(byBare.values()).sort((a, b) => b.n - a.n);
  const total = list.reduce((s, r) => s + r.n, 0);
  return list.filter((r, i) => i === 0 || r.n / total >= 0.15).slice(0, max).map((r) => r.host);
}
