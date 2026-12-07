/**
 * Tracking monitor — what the page shows for a client (built on the server from the last scan).
 * The stored reading carries 28 days of every series; the page gets the verdict
 * per layer, the open findings, what the robot saw and « yesterday vs a normal day ».
 */

import { baseline, valueOn } from "@/lib/tracking/checks";
import { LAYERS, type ClientReading, type DayValue, type Layer, type ScanStatus, type Severity } from "@/lib/tracking/types";

export type LayerState = "critical" | "warning" | "ok" | "none";

export interface FindingView { key: string; kind: string; layer: Layer; severity: Severity; title: string; detail: string; firstSeenAt: string }
export interface SiteView { host: string; url: string; state: "ok" | "down" | "blocked" | "http"; status: number | null; error: string | null; cmp: string | null; consentClicked: boolean; gtm: string[]; ga4: string[]; metaPixels: string[]; googleAds: string[]; other: string[]; beforeConsent: string[] }
export interface FigureView { label: string; yesterday: number; usual: number }

export interface ClientView {
  clientId: string;
  name: string;
  /** « out » = set aside: an access is missing, nothing is judged. */
  status: ScanStatus | "never" | "out";
  /** What is missing to follow this client (label + what to do); empty when followed. */
  missing: Array<{ code: string; label: string; help: string }>;
  /** Day of the last run (yyyy-mm-dd) and the day it judged. */
  runDay: string | null;
  day: string | null;
  layers: Record<Layer, LayerState>;
  findings: FindingView[];
  sites: SiteView[];
  ga4: { propertyId: string; propertyName: string; via: string } | null;
  figures: FigureView[];
  errors: Array<{ source: string; message: string }>;
  target: { siteUrl: string; ga4PropertyId: string; muted: boolean; note: string };
  /** Addresses the robot opens when the staff set none. */
  autoSites: string[];
}

const uniq = (xs: string[]) => Array.from(new Set(xs));

function figure(label: string, series: DayValue[] | undefined, day: string): FigureView | null {
  const usual = baseline(series, day).expected;
  const yesterday = valueOn(series, day);
  return usual > 0 || yesterday > 0 ? { label, yesterday: Math.round(yesterday * 10) / 10, usual: Math.round(usual * 10) / 10 } : null;
}

export function sitesOf(reading: ClientReading): SiteView[] {
  return reading.sites.map((s) => ({
    host: s.host, url: s.url, status: s.status, error: s.error, cmp: s.cmp, consentClicked: s.consentClicked,
    state: s.error ? "down" : s.blocked ? "blocked" : s.status !== null && s.status >= 400 ? "http" : "ok",
    gtm: s.containers.length ? s.containers.map((c) => (c.version ? `${c.id} (v${c.version})` : c.id)) : s.after.gtm,
    ga4: s.after.ga4, metaPixels: s.after.metaPixels, googleAds: uniq([...s.after.googleAds, ...s.after.googleAdsHits]), other: uniq([...s.after.tiktok.map(() => "tiktok"), ...s.after.other]),
    beforeConsent: uniq([...(s.before.metaPixels.length ? ["pixel Meta"] : []), ...(s.before.ga4.length ? ["GA4"] : []), ...(s.before.googleAdsHits.length ? ["Google Ads"] : [])]),
  }));
}

export function figuresOf(reading: ClientReading): FigureView[] {
  const out: Array<FigureView | null> = [];
  const day = reading.day;
  if (reading.ga4) {
    out.push(figure("GA4 · sessions", reading.ga4.sessions, day), figure("GA4 · transactions", reading.ga4.transactions, day));
    for (const [name, s] of Object.entries(reading.ga4.keyEvents).slice(0, 4)) if (name !== "purchase") out.push(figure(`GA4 · ${name}`, s, day));
    out.push(figure("GA4 · sessions Google Ads", reading.ga4.sessionsGoogleAds, day), figure("GA4 · sessions Meta payant", reading.ga4.sessionsMetaPaid, day));
  }
  for (const p of reading.pixels) {
    if (!Object.keys(p.events).length) continue;
    for (const name of ["PageView", "Purchase", "Lead", "CompleteRegistration", "AddToCart", "InitiateCheckout"]) out.push(figure(`Pixel « ${p.name} » · ${name}`, p.events[name], day));
  }
  for (const a of reading.ads) {
    out.push(figure(`${a.platform === "meta" ? "Meta" : "Google Ads"} « ${a.name} » · clics`, a.clicks, day));
    for (const [name, s] of Object.entries(a.actions ?? {}).slice(0, 4)) out.push(figure(`Google Ads · ${name}`, s, day));
  }
  return out.filter((f): f is FigureView => !!f).slice(0, 24);
}

/** Verdict per layer: the worst open finding, else « ok » when the layer was actually read, else nothing to say. */
export function layersOf(reading: ClientReading | null, findings: Array<{ layer: string; severity: string }>): Record<Layer, LayerState> {
  const read: Record<Layer, boolean> = {
    site: !!reading?.sites.some((s) => !s.error && !s.blocked && s.status !== null && s.status < 400),
    gtm: !!reading?.sites.some((s) => s.after.gtm.length > 0),
    ga4: !!reading?.ga4,
    meta: !!reading?.pixels.some((p) => Object.keys(p.events).length > 0),
    google: !!reading?.ads.some((a) => a.platform === "google"),
    ecart: !!reading?.ga4 && ((reading?.pixels.length ?? 0) > 0 || (reading?.ads.length ?? 0) > 0),
  };
  const out = {} as Record<Layer, LayerState>;
  for (const layer of LAYERS) {
    const mine = findings.filter((f) => f.layer === layer);
    out[layer] = mine.some((f) => f.severity === "critical") ? "critical" : mine.some((f) => f.severity === "warning") ? "warning" : read[layer] ? "ok" : "none";
  }
  return out;
}
