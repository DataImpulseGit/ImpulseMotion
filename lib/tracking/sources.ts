/**
 * Tracking monitor — what the tools received, day by day (read only).
 *
 *   Meta pixel  → events received per day, every event (Graph /{pixel}/stats, hourly buckets summed per UTC day)
 *   Meta / Google Ads account → spend and clicks per day (lib/account-days.ts, the account's real totals)
 *   Google Ads  → conversions per action, by CONVERSION date (yesterday is complete, unlike click-date conversions)
 *   GA4         → sessions, page views, transactions, key events, and the sessions it gives to Google Ads and to paid Meta
 *
 * 28 days are read: 7 for the comparison window, 21 before for the baselines.
 */

import { liveAccountDays } from "@/lib/account-days";
import { extractRows } from "@/lib/dashboard-widgets";
import { ga4Tool } from "@/lib/ga4";
import { getMetaSystemToken, metaGraphGet } from "@/lib/meta-api";
import { relayDirectTool } from "@/lib/relay-tool";
import { addDays } from "@/lib/tracking/checks";
import type { AdsSeries, DayValue, Ga4Series, PixelSeries } from "@/lib/tracking/types";

export const HISTORY_DAYS = 28;
const MAX_PIXELS = 4;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const num = (v: unknown): number => { const n = typeof v === "string" ? parseFloat(v) : typeof v === "number" ? v : 0; return Number.isFinite(n) ? n : 0; };
const toSeries = (m: Map<string, number>): DayValue[] => Array.from(m, ([date, value]) => ({ date, value })).sort((a, b) => a.date.localeCompare(b.date));

// ---------------------------------------------------------------- Meta pixels

interface RawPixel { id: string; name?: string; last_fired_time?: string }
interface RawStats { data?: Array<{ start_time?: string; data?: Array<{ value?: string; count?: number }> }> }

/** Hourly buckets → events per UTC day, days after `day` left out (today is not over). */
export function pixelEventsByDay(stats: RawStats, day: string): Record<string, DayValue[]> {
  const byEvent = new Map<string, Map<string, number>>();
  for (const bucket of stats.data ?? []) {
    const date = String(bucket.start_time ?? "").slice(0, 10);
    if (!date || date > day) continue;
    for (const e of bucket.data ?? []) {
      const name = typeof e.value === "string" ? e.value : "";
      if (!name) continue;
      const m = byEvent.get(name) ?? new Map<string, number>();
      m.set(date, (m.get(date) ?? 0) + num(e.count));
      byEvent.set(name, m);
    }
  }
  return Object.fromEntries(Array.from(byEvent, ([name, m]) => [name, toSeries(m)]));
}

/** The pixels of the client's ad accounts; the day series of those that fired lately (four at most, the freshest first). */
export async function readPixels(accounts: Array<{ id: string; name: string }>, day: string): Promise<PixelSeries[]> {
  const token = getMetaSystemToken();
  const found = new Map<string, PixelSeries>();
  for (const a of accounts) {
    const res = await metaGraphGet<{ data?: RawPixel[] }>(`/act_${a.id}/adspixels`, token, { fields: "id,name,last_fired_time", limit: "25" });
    for (const p of res.data ?? []) {
      if (!p.id || found.has(p.id)) continue;
      found.set(p.id, { pixelId: p.id, name: p.name?.trim() || p.id, accountId: a.id, lastFired: p.last_fired_time ?? null, events: {} });
    }
  }
  const recent = Array.from(found.values())
    .filter((p) => p.lastFired && Date.parse(p.lastFired) > Date.now() - 30 * 86400_000)
    .sort((a, b) => Date.parse(b.lastFired ?? "") - Date.parse(a.lastFired ?? ""))
    .slice(0, MAX_PIXELS);
  const start = Math.floor(Date.parse(`${addDays(day, -(HISTORY_DAYS - 1))}T00:00:00Z`) / 1000);
  for (const p of recent) {
    const stats = await metaGraphGet<RawStats>(`/${p.pixelId}/stats`, token, { aggregation: "event", start_time: String(start), limit: "1000" });
    p.events = pixelEventsByDay(stats, day);
  }
  return Array.from(found.values()).slice(0, 12);
}

// ---------------------------------------------------------------- ad accounts

export async function readAdsAccount(platform: "meta" | "google", account: { id: string; name: string }, day: string): Promise<AdsSeries> {
  const since = addDays(day, -(HISTORY_DAYS - 1));
  const days = await liveAccountDays(platform, account.id, { since, until: day }, 40_000);
  const series: AdsSeries = {
    platform, accountId: account.id, name: account.name,
    spend: days.map((d) => ({ date: d.date, value: d.spend })),
    // Meta: clicks on the link (the ones that reach the site). Google: clicks.
    clicks: days.map((d) => ({ date: d.date, value: platform === "meta" ? d.linkClicks : d.clicks })),
  };
  if (platform === "google") series.actions = await googleConversionsByAction(account.id, since, day);
  return series;
}

/** Conversions per action and per day, by conversion date, every action (primary or not): what the tags actually send. */
async function googleConversionsByAction(customerId: string, since: string, until: string): Promise<Record<string, DayValue[]>> {
  const query = `SELECT segments.date, segments.conversion_action_name, metrics.all_conversions_by_conversion_date FROM customer WHERE segments.date BETWEEN '${since}' AND '${until}'`;
  const raw = await relayDirectTool("mcp-google-ads.Custom_GAQL_Query", { input: JSON.stringify({ customer_id: customerId, gaql_query: query }) }, 40_000);
  const byAction = new Map<string, Map<string, number>>();
  for (const r of extractRows(raw)) {
    const seg = obj(r.segments);
    const date = typeof seg.date === "string" ? seg.date : "";
    const action = typeof seg.conversionActionName === "string" ? seg.conversionActionName : "";
    if (!date || !action) continue;
    const m = byAction.get(action) ?? new Map<string, number>();
    m.set(date, (m.get(date) ?? 0) + num(obj(r.metrics).allConversionsByConversionDate));
    byAction.set(action, m);
  }
  return Object.fromEntries(Array.from(byAction, ([name, m]) => [name, toSeries(m)]));
}

// ---------------------------------------------------------------- GA4

const ga4Date = (v: string): string => (/^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : v);

interface Ga4Raw { rows?: Array<{ dimensionValues?: Array<{ value?: string }>; metricValues?: Array<{ value?: string }> }> }

async function ga4Report(propertyId: string, since: string, until: string, dimensions: string[], metrics: string[], extra: Record<string, unknown> = {}): Promise<Array<{ dims: string[]; vals: number[] }>> {
  const body = { dateRanges: [{ startDate: since, endDate: until }], dimensions: dimensions.map((name) => ({ name })), metrics: metrics.map((name) => ({ name })), limit: 20000, ...extra };
  const res = (await ga4Tool("run_report", { property_id: propertyId, report_request: body })) as Ga4Raw;
  return (res.rows ?? []).map((r) => ({ dims: (r.dimensionValues ?? []).map((d) => String(d.value ?? "")), vals: (r.metricValues ?? []).map((m) => num(m.value)) }));
}

/** "google / cpc" → Google Ads. */
export const isGoogleAdsSource = (sourceMedium: string): boolean => /^google\s*\/\s*(cpc|ppc|paid[a-z_ -]*)$/i.test(sourceMedium.trim());

/** Paid Meta the way UTMs are usually written: a Meta source and a paid medium. */
export function isMetaPaidSource(sourceMedium: string): boolean {
  const [source = "", medium = ""] = sourceMedium.toLowerCase().split("/").map((s) => s.trim());
  if (!/(facebook|^fb$|^fb[-_ ]|instagram|^ig$|^ig[-_ ]|meta|audience[-_ ]?network|^an$|messenger)/.test(source)) return false;
  return /(cpc|cpm|ppc|paid|^ads?$|[-_ ]ads?$|sponsor|social[-_ ]?ads?)/.test(medium) || /paid|ads?$/.test(source);
}

export async function readGa4(property: { id: string; name: string; via: Ga4Series["via"] }, day: string): Promise<Ga4Series> {
  const since = addDays(day, -(HISTORY_DAYS - 1));
  const sessions = new Map<string, number>(), pageViews = new Map<string, number>(), transactions = new Map<string, number>();
  for (const r of await ga4Report(property.id, since, day, ["date"], ["sessions", "screenPageViews", "transactions"])) {
    const date = ga4Date(r.dims[0]);
    sessions.set(date, r.vals[0]); pageViews.set(date, r.vals[1]); transactions.set(date, r.vals[2]);
  }
  const googleAds = new Map<string, number>(), metaPaid = new Map<string, number>();
  for (const r of await ga4Report(property.id, since, day, ["date", "sessionSourceMedium"], ["sessions"])) {
    const date = ga4Date(r.dims[0]);
    if (isGoogleAdsSource(r.dims[1])) googleAds.set(date, (googleAds.get(date) ?? 0) + r.vals[0]);
    else if (isMetaPaidSource(r.dims[1])) metaPaid.set(date, (metaPaid.get(date) ?? 0) + r.vals[0]);
  }
  const keyEvents = new Map<string, Map<string, number>>();
  const keyRows = await ga4Report(property.id, since, day, ["date", "eventName"], ["keyEvents"], { metricFilter: { filter: { fieldName: "keyEvents", numericFilter: { operation: "GREATER_THAN", value: { doubleValue: 0 } } } } });
  for (const r of keyRows) {
    const m = keyEvents.get(r.dims[1]) ?? new Map<string, number>();
    m.set(ga4Date(r.dims[0]), r.vals[0]);
    keyEvents.set(r.dims[1], m);
  }
  // Streams and Google Ads links: context for the checks; the series stand without them.
  let measurementIds: string[] = [], linkedGoogleAds: string[] = [];
  try {
    const streams = obj(await ga4Tool("list_data_streams", { property_id: property.id })).dataStreams;
    measurementIds = (Array.isArray(streams) ? streams : []).map((s) => String(obj(obj(s).webStreamData).measurementId ?? "")).filter(Boolean);
  } catch { /* kept empty */ }
  try {
    const links = obj(await ga4Tool("list_google_ads_links", { property_id: property.id })).googleAdsLinks;
    linkedGoogleAds = (Array.isArray(links) ? links : []).map((l) => String(obj(l).customerId ?? "")).filter(Boolean);
  } catch { /* kept empty */ }
  return {
    propertyId: property.id, propertyName: property.name, via: property.via, measurementIds, linkedGoogleAds,
    sessions: toSeries(sessions), pageViews: toSeries(pageViews), transactions: toSeries(transactions),
    keyEvents: Object.fromEntries(Array.from(keyEvents, ([name, m]) => [name, toSeries(m)])),
    sessionsGoogleAds: toSeries(googleAds), sessionsMetaPaid: toSeries(metaPaid),
  };
}
