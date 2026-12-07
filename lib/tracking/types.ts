/**
 * Tracking monitor — shared types (client-safe: no server import here).
 *
 * Every night the relay host (systemd timer, scripts/tracking-monitor.ts)
 * checks, client by client, that the measurement still holds together:
 *   site   → the page loads, the GTM container, GA4, the Meta pixel and the Google Ads tag fire
 *   tools  → what GA4, the Meta pixel and Google Ads actually received day by day
 *   gaps   → the same quantity counted by two tools (purchases, clicks vs sessions)
 * A finding is a problem followed over time (lib/tracking/store.ts), like the
 * incidents of the automatic alerts.
 */

export type Severity = "critical" | "warning" | "info";
export type Layer = "site" | "gtm" | "ga4" | "meta" | "google" | "ecart";

export const LAYERS: Layer[] = ["site", "gtm", "ga4", "meta", "google", "ecart"];
export const LAYER_LABEL: Record<Layer, string> = { site: "Site", gtm: "GTM", ga4: "GA4", meta: "Meta", google: "Google Ads", ecart: "Écarts" };

export interface Finding {
  /** Stable within a client: "meta:pixel_silent@<pixelId>", "site:gtm_missing@<host>"… */
  key: string;
  kind: string;
  layer: Layer;
  severity: Severity;
  title: string;
  detail: string;
}

/** What fired on a page, read from the requests the browser made. */
export interface TagSet {
  /** GTM containers loaded (GTM-XXXX). */
  gtm: string[];
  /** GA4 measurement ids that SENT a hit (…/g/collect?tid=G-…). */
  ga4: string[];
  /** GA4 / Google tag libraries loaded (gtag/js?id=G-…), whether or not a hit followed. */
  ga4Loaded: string[];
  /** Consent state carried by the GA4 hits (gcs=G100 refused, G111 granted). */
  gcs: string[];
  /** Meta pixel ids that sent an event, and the events seen. */
  metaPixels: string[];
  metaEvents: string[];
  /** Google Ads ids: "AW-123" (library loaded) and the ids that sent a remarketing / conversion hit. */
  googleAds: string[];
  googleAdsHits: string[];
  tiktok: string[];
  /** Other ad pixels seen (linkedin, bing, pinterest, snapchat). */
  other: string[];
}

export const EMPTY_TAGS = (): TagSet => ({ gtm: [], ga4: [], ga4Loaded: [], gcs: [], metaPixels: [], metaEvents: [], googleAds: [], googleAdsHits: [], tiktok: [], other: [] });

export interface GtmContainer {
  id: string;
  /** Published version of the public container, null when it could not be read. */
  version: string | null;
  /** Ids the container refers to (G-…, AW-…, Meta pixel ids). */
  refs: string[];
}

export interface SiteObservation {
  host: string;
  url: string;
  finalUrl: string | null;
  status: number | null;
  /** Navigation failure (DNS, timeout, connection): the page did not load at all. */
  error: string | null;
  /** The site answered with a bot wall (403 / 429 / challenge): nothing can be concluded. */
  blocked: boolean;
  ms: number;
  /** Consent tool recognised, and whether the robot managed to accept. */
  cmp: string | null;
  consentClicked: boolean;
  /** Tags that fired before any consent, then everything seen once consent is given (or the wait is over). */
  before: TagSet;
  after: TagSet;
  containers: GtmContainer[];
}

export interface DayValue { date: string; value: number }

export interface PixelSeries {
  pixelId: string;
  name: string;
  accountId: string;
  lastFired: string | null;
  /** Events received per day (UTC), every event the pixel knows. */
  events: Record<string, DayValue[]>;
}

export interface AdsSeries {
  platform: "meta" | "google";
  accountId: string;
  name: string;
  spend: DayValue[];
  clicks: DayValue[];
  /** Google only: conversions per action, by conversion date. */
  actions?: Record<string, DayValue[]>;
}

export interface Ga4Series {
  propertyId: string;
  propertyName: string;
  /** How the property was found: staff choice, dashboard, tag seen on the site, site address. */
  via: "manual" | "dashboard" | "tag" | "host";
  measurementIds: string[];
  linkedGoogleAds: string[];
  sessions: DayValue[];
  pageViews: DayValue[];
  transactions: DayValue[];
  /** Key events (conversions) per event name. */
  keyEvents: Record<string, DayValue[]>;
  /** Sessions GA4 attributes to Google Ads (google / cpc) and to paid Meta. */
  sessionsGoogleAds: DayValue[];
  sessionsMetaPaid: DayValue[];
}

/** Everything read for one client in one night. */
export interface ClientReading {
  /** Last complete day (yyyy-mm-dd, UTC): the day the ruptures are judged on. */
  day: string;
  sites: SiteObservation[];
  pixels: PixelSeries[];
  ads: AdsSeries[];
  ga4: Ga4Series | null;
  /** Reads that failed (tool, reason): shown as is, never turned into an alert. */
  errors: Array<{ source: string; message: string }>;
  /** Accesses missing to follow this client (lib/tracking/access.ts). Non-empty = set aside, no finding opened. */
  missing?: string[];
}

/** What the robot saw over the last seven nights (union of the tags per site, latest containers), to tell a regression from a state that never existed. */
export interface PreviousState {
  sites: Array<Pick<SiteObservation, "host" | "after" | "containers" | "consentClicked" | "cmp" | "status" | "blocked" | "error">>;
}

export type ScanStatus = "ok" | "warning" | "critical" | "unknown";

export function statusOf(findings: Finding[], reading: Pick<ClientReading, "sites" | "pixels" | "ads" | "ga4">): ScanStatus {
  if (findings.some((f) => f.severity === "critical")) return "critical";
  if (findings.some((f) => f.severity === "warning")) return "warning";
  const sawSomething = reading.sites.some((s) => s.status !== null && !s.blocked) || reading.pixels.length > 0 || reading.ads.length > 0 || !!reading.ga4;
  return sawSomething ? "ok" : "unknown";
}
