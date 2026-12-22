/**
 * Figures computed from a dashboard's own definitions (lib/dashboard-definitions):
 * rows read at campaign / ad group level on each platform, then grouped by a
 * segment and summed into the custom metrics. Pure functions — the readers
 * live in lib/dashboard-widgets.ts.
 */

import {
  BASE_MEASURES, ratioValue, segmentValue, termsFor,
  type DashboardDefinitions, type DefPlatform, type MetricDef, type MetricTerm, type SegmentDef, type TermKind,
} from "@/lib/dashboard-definitions";

/** One Google conversion action on a row: « conversions » and « all conversions » (secondary actions included). */
export interface GoogleAction { id: string; name: string; category: string; conversions: number; value: number; all: number; allValue: number }

export interface CustomRow {
  platform: DefPlatform;
  campaign: string;
  adGroup?: string | null;
  /** The ad's name, when the row was read at ad level (Meta). */
  ad?: string | null;
  cost: number;
  clicks: number;
  impressions: number;
  /** The platform's own conversion count (Google « conversions », Meta's account conversion event). */
  conversions: number;
  /** Event counts and values, keyed by eventKey(kind, key). */
  events: Record<string, number>;
  /** Google only: the row's conversion actions, for the terms that name them or read « all conversions ». */
  googleActions?: GoogleAction[];
  /** The ad account the row was read from (segments may have rules per account). */
  account?: string;
}

/** Adds one GAQL row segmented by conversion action to a list of actions (summed by action id). */
function addGoogleAction(list: GoogleAction[], r: Record<string, unknown>): GoogleAction | null {
  const seg = obj(r.segments);
  const m = obj(r.metrics);
  const id = conversionActionId(pick(seg, "conversionAction", "conversion_action"));
  if (!id) return null;
  let a = list.find((x) => x.id === id);
  if (!a) {
    a = {
      id, name: String(pick(seg, "conversionActionName", "conversion_action_name") ?? ""), category: String(pick(seg, "conversionActionCategory", "conversion_action_category") ?? ""),
      conversions: 0, value: 0, all: 0, allValue: 0,
    };
    list.push(a);
  }
  const conversions = num(m.conversions);
  const value = num(pick(m, "conversionsValue", "conversions_value"));
  a.conversions += conversions;
  a.value += value;
  // A reader that did not ask for « all conversions » gives none: the primary count stands in.
  a.all += pick(m, "allConversions", "all_conversions") === undefined ? conversions : num(pick(m, "allConversions", "all_conversions"));
  a.allValue += pick(m, "allConversionsValue", "all_conversions_value") === undefined ? value : num(pick(m, "allConversionsValue", "all_conversions_value"));
  return a;
}

export const eventKey = (kind: TermKind, key: string): string => `${kind}:${key}`;

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const pick = (o: Record<string, unknown>, ...keys: string[]): unknown => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null);

/** "customers/1/conversionActions/370385645" → "370385645". */
export const conversionActionId = (resource: unknown): string => String(resource ?? "").split("/").pop() ?? "";

/**
 * Google rows from two GAQL answers at the same level: the metrics rows (cost,
 * clicks, impressions, conversions) and the rows segmented by conversion action
 * (a query cannot carry both). Keyed by campaign id + ad group id.
 */
export function googleCustomRows(metricRows: Array<Record<string, unknown>>, actionRows: Array<Record<string, unknown>>): CustomRow[] {
  const byKey = new Map<string, CustomRow>();
  const rowOf = (r: Record<string, unknown>): CustomRow => {
    const campaign = obj(r.campaign);
    const adGroup = obj(pick(r, "adGroup", "ad_group"));
    const key = `${campaign.id ?? campaign.name}|${adGroup.id ?? ""}`;
    let row = byKey.get(key);
    if (!row) {
      row = {
        platform: "google", campaign: String(campaign.name ?? ""), adGroup: typeof adGroup.name === "string" ? adGroup.name : null,
        cost: 0, clicks: 0, impressions: 0, conversions: 0, events: {},
      };
      byKey.set(key, row);
    }
    return row;
  };
  for (const r of metricRows) {
    const m = obj(r.metrics);
    const row = rowOf(r);
    row.cost += num(pick(m, "costMicros", "cost_micros")) / 1_000_000;
    row.clicks += num(m.clicks);
    row.impressions += num(m.impressions);
    row.conversions += num(m.conversions);
  }
  for (const r of actionRows) {
    const m = obj(r.metrics);
    const id = conversionActionId(pick(obj(r.segments), "conversionAction", "conversion_action"));
    if (!id) continue;
    const row = rowOf(r);
    const count = eventKey("google_conversion", id);
    const value = eventKey("google_conversion_value", id);
    row.events[count] = (row.events[count] ?? 0) + num(m.conversions);
    row.events[value] = (row.events[value] ?? 0) + num(pick(m, "conversionsValue", "conversions_value"));
    addGoogleAction((row.googleActions ??= []), r);
  }
  return [...byKey.values()];
}

type MetaAction = { action_type?: string; value?: unknown } & Record<string, unknown>;
export interface MetaCampaignLike {
  campaign_name?: string | null; adset_name?: string | null; ad_name?: string | null;
  spend?: unknown; clicks?: unknown; impressions?: unknown; inline_link_clicks?: unknown;
  actions?: MetaAction[] | null;
  action_values?: MetaAction[] | null;
}

/** One action's count: Meta's own figure, or the sum of the attribution windows asked for. */
const actionAmount = (a: MetaAction, windows?: readonly string[]): number => (windows?.length ? windows.reduce((n, w) => n + num(a[w]), 0) : num(a.value));

function metaEvents(i: MetaCampaignLike, windows?: readonly string[]): Record<string, number> {
  const events: Record<string, number> = {};
  for (const a of i.actions ?? []) if (a.action_type) events[eventKey("meta_action", a.action_type)] = actionAmount(a, windows);
  for (const a of i.action_values ?? []) if (a.action_type) events[eventKey("meta_action_value", a.action_type)] = actionAmount(a, windows);
  return events;
}

/** How a dashboard reads Meta: attribution windows to add up, and whether « clicks » are link clicks only. */
export interface MetaReading { windows?: readonly string[]; linkClicks?: boolean }
const metaClicks = (i: MetaCampaignLike, reading?: MetaReading): number => (reading?.linkClicks ? metaLinkClicks(i) : num(i.clicks));

/** Link clicks only — not every click on the ad (likes, « see more »…). */
function metaLinkClicks(i: MetaCampaignLike): number {
  if (i.inline_link_clicks !== undefined && i.inline_link_clicks !== null) return num(i.inline_link_clicks);
  const link = (i.actions ?? []).find((a) => a.action_type === "link_click");
  return link ? num(link.value) : 0;
}

/** Meta rows from campaign-level insights; `conversionsOf` applies the account's conversion event. */
export function metaCustomRows<T extends MetaCampaignLike>(insights: T[], conversionsOf: (row: T) => number, reading?: MetaReading): CustomRow[] {
  return insights.map((i) => ({
    platform: "meta" as const, campaign: String(i.campaign_name ?? ""), adGroup: i.adset_name ?? null, ad: i.ad_name ?? null,
    cost: num(i.spend), clicks: metaClicks(i, reading), impressions: num(i.impressions), conversions: conversionsOf(i), events: metaEvents(i, reading?.windows),
  }));
}

/** The TikTok figures the app reads, as a row or a day gives them. */
export interface TikTokLike {
  name?: string | null; date?: string | null;
  spend: number; impressions: number; clicks: number; conversions: number;
  purchases: number; purchaseValue: number; videoViews: number; videoViews2s: number; videoP100: number; forms?: number;
}

/**
 * TikTok report fields a metric may name (TikTok's own names, and the ones the
 * agency's reporting hub uses), each read from one of the figures above.
 * A field outside this list is not read yet: the metric counts nothing for it.
 */
const TIKTOK_FIELDS: Record<string, keyof TikTokLike> = {
  conversion: "conversions", conversions: "conversions",
  total_purchase: "purchases", complete_payment: "purchases", purchase: "purchases", total_complete_payment: "purchases",
  total_purchase_value: "purchaseValue", complete_payment_value: "purchaseValue", total_complete_payment_value: "purchaseValue", value: "purchaseValue",
  video_play_actions: "videoViews", total_play: "videoViews",
  video_watched_2s: "videoViews2s", play_duration_2s: "videoViews2s",
  video_views_p100: "videoP100", play_over: "videoP100",
  form: "forms",
};
export const tiktokFieldIsRead = (key: string): boolean => key in TIKTOK_FIELDS;

function tiktokEvents(r: TikTokLike): Record<string, number> {
  const events: Record<string, number> = {};
  for (const [field, from] of Object.entries(TIKTOK_FIELDS)) events[eventKey("tiktok_field", field)] = num(r[from]);
  return events;
}

/** TikTok campaign rows (the advertisers already merged). */
export function tiktokCustomRows(rows: TikTokLike[]): CustomRow[] {
  return rows.map((r) => ({
    platform: "tiktok" as const, campaign: String(r.name ?? ""), adGroup: null,
    cost: num(r.spend), clicks: num(r.clicks), impressions: num(r.impressions), conversions: num(r.conversions), events: tiktokEvents(r),
  }));
}

const isValueKind = (t: MetricTerm) => t.kind === "google_conversion_value";
/** Does this Google term designate that conversion action? By id, or by name / category. */
function termMatchesAction(t: MetricTerm, a: GoogleAction): boolean {
  if (!t.by) return t.key === a.id;
  const text = (t.by === "name" ? a.name : a.category).toLowerCase();
  const key = t.key.toLowerCase();
  return t.exact ? text === key : text.includes(key);
}

/**
 * Value of a custom metric on one row: the sum of its terms for that row's
 * platform. A Google action named by several terms of the same kind (« add to
 * cart » and « adds to cart ») counts once, with the first term that names it.
 */
export function metricValue(def: MetricDef, row: CustomRow): number {
  let total = 0;
  const terms = termsFor(def, row.platform);
  const viaActions = (t: MetricTerm) => row.platform === "google" && !!row.googleActions && (!!t.by || !!t.all);
  for (const t of terms) if (!viaActions(t)) total += (row.events[eventKey(t.kind, t.key)] ?? 0) * (t.factor ?? 1);
  for (const valueKind of [false, true]) {
    const named = terms.filter((t) => viaActions(t) && isValueKind(t) === valueKind);
    if (!named.length) continue;
    for (const a of row.googleActions ?? []) {
      const t = named.find((x) => termMatchesAction(x, a));
      if (!t) continue;
      const amount = valueKind ? (t.all ? a.allValue : a.value) : (t.all ? a.all : a.conversions);
      total += amount * (t.factor ?? 1);
    }
  }
  return total;
}

export interface SegmentStats { cost: number; impressions: number; clicks: number; conversions: number }

/**
 * Rows grouped by the value of a segment. `metric` picks what « conversions »
 * counts; without it, the platform's own conversion count.
 */
export function aggregateBySegment(rows: CustomRow[], segment: SegmentDef, metric: MetricDef | null): Map<string, SegmentStats> {
  return aggregateBy(rows, (row) => segmentValue(segment, row.platform, { campaign: row.campaign, adGroup: row.adGroup, ad: row.ad }, row.account), metric);
}

/** Groupings every dashboard has without defining them: one line per campaign, one per platform. */
export const BUILTIN_SEGMENTS = {
  by_campaign: { name: "Campagne", keyOf: (row: CustomRow) => row.campaign || "(sans nom)" },
  by_platform: { name: "Plateforme", keyOf: (row: CustomRow) => ({ meta: "Meta", google: "Google", tiktok: "TikTok" })[row.platform] },
  by_ad_group: { name: "Groupe d'annonces", keyOf: (row: CustomRow) => row.adGroup || "(sans groupe d'annonces)" },
  by_ad: { name: "Annonce", keyOf: (row: CustomRow) => row.ad || "(niveau annonce non lu)" },
} as const;
/** The level of detail a grouping or a filter needs from the readers. */
export function levelNeeded(by: string, defs: DashboardDefinitions): { adGroup: boolean; ad: boolean } {
  if (by === "by_ad") return { adGroup: true, ad: true };
  if (by === "by_ad_group") return { adGroup: true, ad: false };
  const segment = defs.segments.find((s) => s.id === by);
  const fields = new Set(segment ? segment.rules.flatMap((r) => r.when.map((c) => c.field)) : []);
  return { adGroup: fields.has("adGroup") || fields.has("ad"), ad: fields.has("ad") };
}
export type BuiltinSegmentId = keyof typeof BUILTIN_SEGMENTS;
export const isBuiltinSegment = (id: unknown): id is BuiltinSegmentId => typeof id === "string" && id in BUILTIN_SEGMENTS;

export interface RowWhere { by: string; op: "eq" | "contains" | "starts"; values: string[]; exclude?: boolean }

/**
 * The rows that pass every condition. A condition names a segment of the
 * dashboard (its value on the row is tested) or by_campaign / by_platform.
 * Throws on an unknown segment — a filter silently ignored would show wrong figures.
 */
export function filterRows(rows: CustomRow[], where: RowWhere[] | undefined, defs: DashboardDefinitions): CustomRow[] {
  if (!where?.length) return rows;
  const tests = where.map((w) => {
    const segment = defs.segments.find((s) => s.id === w.by);
    const builtin = !segment && isBuiltinSegment(w.by) ? BUILTIN_SEGMENTS[w.by] : null;
    if (!segment && !builtin) throw new Error(`Filtre : segment « ${w.by} » introuvable dans les définitions de ce dashboard`);
    const keyOf = (row: CustomRow) => (segment ? segmentValue(segment, row.platform, { campaign: row.campaign, adGroup: row.adGroup, ad: row.ad }, row.account) : builtin!.keyOf(row));
    const wanted = w.values.map((v) => v.toLowerCase());
    return (row: CustomRow): boolean => {
      const value = keyOf(row).toLowerCase();
      const hit = wanted.some((v) => (w.op === "eq" ? value === v : w.op === "starts" ? value.startsWith(v) : value.includes(v)));
      return w.exclude ? !hit : hit;
    };
  });
  return rows.filter((row) => tests.every((t) => t(row)));
}

/** Rows grouped by any key (a segment's value, the campaign's name…). */
export function aggregateBy(rows: CustomRow[], keyOf: (row: CustomRow) => string, metric: MetricDef | null): Map<string, SegmentStats> {
  const out = new Map<string, SegmentStats>();
  for (const row of rows) {
    const value = keyOf(row);
    const s = out.get(value) ?? { cost: 0, impressions: 0, clicks: 0, conversions: 0 };
    s.cost += row.cost;
    s.impressions += row.impressions;
    s.clicks += row.clicks;
    s.conversions += metric ? metricValue(metric, row) : row.conversions;
    out.set(value, s);
  }
  return out;
}

/** Totals over rows: cost, clicks, impressions and every custom metric, by id. */
export function customTotals(rows: CustomRow[], defs: DashboardDefinitions): Record<string, number> {
  const t: Record<string, number> = { cost: 0, clicks: 0, impressions: 0 };
  for (const m of defs.metrics) t[m.id] = 0;
  for (const row of rows) {
    t.cost += row.cost;
    t.clicks += row.clicks;
    t.impressions += row.impressions;
    for (const m of defs.metrics) t[m.id] += metricValue(m, row);
  }
  return t;
}

// ---------------------------------------------------------------------------
// Day by day: a custom metric over time (by day, or by week over the last N weeks)
// ---------------------------------------------------------------------------

/** One day of one platform at account level, with the same event keys as a CustomRow. */
export interface CustomDay { date: string; platform: DefPlatform; cost: number; clicks: number; impressions: number; events: Record<string, number>; googleActions?: GoogleAction[] }

/**
 * Google days from two GAQL answers `FROM customer` segmented by date: the
 * metrics rows and the rows segmented by conversion action.
 */
export function googleCustomDays(metricRows: Array<Record<string, unknown>>, actionRows: Array<Record<string, unknown>>): CustomDay[] {
  const byDate = new Map<string, CustomDay>();
  const dayOf = (r: Record<string, unknown>): CustomDay | null => {
    const date = String(obj(r.segments).date ?? "");
    if (!date) return null;
    let day = byDate.get(date);
    if (!day) { day = { date, platform: "google", cost: 0, clicks: 0, impressions: 0, events: {} }; byDate.set(date, day); }
    return day;
  };
  for (const r of metricRows) {
    const day = dayOf(r);
    if (!day) continue;
    const m = obj(r.metrics);
    day.cost += num(pick(m, "costMicros", "cost_micros")) / 1_000_000;
    day.clicks += num(m.clicks);
    day.impressions += num(m.impressions);
  }
  for (const r of actionRows) {
    const day = dayOf(r);
    const id = conversionActionId(pick(obj(r.segments), "conversionAction", "conversion_action"));
    if (!day || !id) continue;
    const m = obj(r.metrics);
    const count = eventKey("google_conversion", id);
    const value = eventKey("google_conversion_value", id);
    day.events[count] = (day.events[count] ?? 0) + num(m.conversions);
    day.events[value] = (day.events[value] ?? 0) + num(pick(m, "conversionsValue", "conversions_value"));
    addGoogleAction((day.googleActions ??= []), r);
  }
  return [...byDate.values()];
}

/** Meta days from account-level insights read with one row per day. */
export function metaCustomDays(insights: Array<MetaCampaignLike & { date_start?: string | null }>, reading?: MetaReading): CustomDay[] {
  const out: CustomDay[] = [];
  for (const i of insights) {
    if (!i.date_start) continue;
    out.push({ date: i.date_start, platform: "meta", cost: num(i.spend), clicks: metaClicks(i, reading), impressions: num(i.impressions), events: metaEvents(i, reading?.windows) });
  }
  return out;
}

/** TikTok days (the advertisers already summed). */
export function tiktokCustomDays(rows: TikTokLike[]): CustomDay[] {
  return rows.filter((r) => !!r.date).map((r) => ({
    date: String(r.date), platform: "tiktok" as const, cost: num(r.spend), clicks: num(r.clicks), impressions: num(r.impressions), events: tiktokEvents(r),
  }));
}

const DAY_MS = 86_400_000;
const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const dayMs = (date: string): number => Date.parse(`${date}T00:00:00Z`);

/** Monday of the week of a YYYY-MM-DD date (weeks run Monday → Sunday, as in the weekly reports). */
export function weekStart(date: string): string {
  const ms = dayMs(date);
  return isoDay(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS);
}

/** The calendar month of `until`, from its first day to `until`. */
export function monthRange(until: string): { since: string; until: string } {
  return { since: `${until.slice(0, 7)}-01`, until };
}

/** A widget's own period ("month", "d30"…) ending with `until`; null when it follows the page. */
export function ownPeriod(period: unknown, until: string): { since: string; until: string } | null {
  if (period === "month") return monthRange(until);
  const days = typeof period === "string" ? Number(/^d(\d{1,3})$/.exec(period)?.[1] ?? 0) : 0;
  return days > 0 ? { since: isoDay(dayMs(until) - (days - 1) * DAY_MS), until } : null;
}

/** The weeks of a range, Monday → Sunday, the first and last cut to the range. */
export function weeksOf(range: { since: string; until: string }): Array<{ since: string; until: string }> {
  const out: Array<{ since: string; until: string }> = [];
  for (let ms = dayMs(weekStart(range.since)); ms <= dayMs(range.until); ms += 7 * DAY_MS) {
    const since = isoDay(Math.max(ms, dayMs(range.since)));
    const until = isoDay(Math.min(ms + 6 * DAY_MS, dayMs(range.until)));
    out.push({ since, until });
  }
  return out;
}

/** The last `weeks` weeks ending with the week of `until` (which may be incomplete). */
export function weeksRange(until: string, weeks: number): { since: string; until: string } {
  return { since: isoDay(dayMs(weekStart(until)) - (weeks - 1) * 7 * DAY_MS), until };
}

export interface SeriesPoint { date: string; value: number }

/**
 * A metric, a ratio or a base measure over time. One point per day, or per
 * week (dated by its Monday) — every bucket of the range is present, at 0
 * when nothing ran. A ratio is computed on each bucket's sums, never averaged.
 * Null when the id is unknown.
 */
export function customSeries(days: CustomDay[], defs: DashboardDefinitions, id: string, range: { since: string; until: string }, by: "day" | "week"): { field: CustomField; points: SeriesPoint[] } | null {
  const bucketOf = (date: string) => (by === "week" ? weekStart(date) : date);
  const zero = (): Record<string, number> => ({ cost: 0, clicks: 0, impressions: 0, ...Object.fromEntries(defs.metrics.map((m) => [m.id, 0])) });
  const buckets = new Map<string, Record<string, number>>();
  const start = dayMs(range.since);
  const end = dayMs(range.until);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  for (let ms = start; ms <= end; ms += DAY_MS) {
    const b = bucketOf(isoDay(ms));
    if (!buckets.has(b)) buckets.set(b, zero());
  }
  for (const d of days) {
    const t = buckets.get(bucketOf(d.date));
    if (!t || d.date < range.since || d.date > range.until) continue;
    t.cost += d.cost;
    t.clicks += d.clicks;
    t.impressions += d.impressions;
    const row: CustomRow = { platform: d.platform, campaign: "", cost: 0, clicks: 0, impressions: 0, conversions: 0, events: d.events, googleActions: d.googleActions };
    for (const m of defs.metrics) t[m.id] += metricValue(m, row);
  }
  let field: CustomField | null = null;
  const points: SeriesPoint[] = [];
  for (const [date, totals] of [...buckets.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const found = customValue(id, defs, totals);
    if (!found) return null;
    field = found.field;
    points.push({ date, value: Math.round(found.value * 100) / 100 });
  }
  return field ? { field, points } : null;
}

export type CustomUnit = "number" | "money" | "percent";
export interface CustomField { id: string; name: string; unit: CustomUnit; kind: "base" | "metric" | "ratio" }

const BASE_INFO: Record<(typeof BASE_MEASURES)[number], { name: string; unit: CustomUnit }> = {
  cost: { name: "Dépenses", unit: "money" }, clicks: { name: "Clics", unit: "number" }, impressions: { name: "Impressions", unit: "number" },
};

/** Everything a custom KPI can show: the custom metrics, then the ratios. */
export function customFields(defs: DashboardDefinitions): CustomField[] {
  return [
    ...defs.metrics.map((m) => ({ id: m.id, name: m.name, unit: m.unit as CustomUnit, kind: "metric" as const })),
    ...defs.ratios.map((r) => ({ id: r.id, name: r.name, unit: r.unit as CustomUnit, kind: "ratio" as const })),
  ];
}

/** Everything a custom curve can show: the custom fields, then the base measures summed over every platform. */
export function seriesFields(defs: DashboardDefinitions): CustomField[] {
  const own = customFields(defs);
  return [
    ...own,
    ...BASE_MEASURES.map((id) => ({ id, ...BASE_INFO[id], kind: "base" as const })),
    ...Object.entries(BUILTIN_RATIOS).filter(([id]) => !own.some((f) => f.id === id)).map(([id, r]) => ({ id, name: r.name, unit: r.unit, kind: "ratio" as const })),
  ];
}

/** Rates every dashboard has without defining them. A dashboard's own ratio of the same id wins. */
export const BUILTIN_RATIOS: Record<string, { name: string; unit: CustomUnit; of: (t: Record<string, number>) => number }> = {
  ctr: { name: "CTR", unit: "percent", of: (t) => (t.impressions ? (t.clicks / t.impressions) * 100 : 0) },
  cpc: { name: "CPC", unit: "money", of: (t) => (t.clicks ? t.cost / t.clicks : 0) },
  cpm: { name: "CPM", unit: "money", of: (t) => (t.impressions ? (t.cost / t.impressions) * 1000 : 0) },
};

/** Value of a metric or a ratio (or a base measure) from totals; null when the id is unknown. */
export function customValue(id: string, defs: DashboardDefinitions, totals: Record<string, number>): { field: CustomField; value: number } | null {
  const builtin = defs.ratios.some((r) => r.id === id) || defs.metrics.some((m) => m.id === id) ? undefined : BUILTIN_RATIOS[id];
  if (builtin) return { field: { id, name: builtin.name, unit: builtin.unit, kind: "ratio" }, value: builtin.of(totals) };
  const ratio = defs.ratios.find((r) => r.id === id);
  if (ratio) return { field: { id, name: ratio.name, unit: ratio.unit, kind: "ratio" }, value: ratioValue(ratio, totals) };
  const metric = defs.metrics.find((m) => m.id === id);
  if (metric) return { field: { id, name: metric.name, unit: metric.unit, kind: "metric" }, value: totals[id] ?? 0 };
  const base = (BASE_MEASURES as readonly string[]).includes(id) ? BASE_INFO[id as (typeof BASE_MEASURES)[number]] : null;
  return base ? { field: { id, ...base, kind: "base" }, value: totals[id] ?? 0 } : null;
}

/** Platforms a metric (or the two sides of a ratio) reads events from — the others contribute nothing. */
export function metricPlatforms(id: string, defs: DashboardDefinitions): DefPlatform[] {
  const ratio = defs.ratios.find((r) => r.id === id);
  const ids = ratio ? [ratio.numerator, ratio.denominator] : [id];
  const out = new Set<DefPlatform>();
  for (const m of defs.metrics) if (ids.includes(m.id)) for (const t of m.terms) out.add(t.platform);
  return [...out];
}

// ---------------------------------------------------------------------------
// Segment table with chosen columns
// ---------------------------------------------------------------------------

/** A grouping by id: a segment of the dashboard, or a built-in one; null when unknown. */
export function groupingOf(id: string, defs: DashboardDefinitions): { name: string; keyOf: (row: CustomRow) => string } | null {
  const segment = defs.segments.find((s) => s.id === id);
  if (segment) return { name: segment.name, keyOf: (row) => segmentValue(segment, row.platform, { campaign: row.campaign, adGroup: row.adGroup, ad: row.ad }, row.account) };
  return isBuiltinSegment(id) ? BUILTIN_SEGMENTS[id] : null;
}

export interface SegmentColumn { key: string; label: string; unit: CustomUnit; goodUp: boolean | null }

const CONVERSION_COLUMNS: Record<string, Omit<SegmentColumn, "key">> = {
  conversions: { label: "Conv.", unit: "number", goodUp: true },
  cpa: { label: "CPA", unit: "money", goodUp: false },
  cr: { label: "Taux de conv.", unit: "percent", goodUp: true },
};

export function segmentColumn(id: string, defs: DashboardDefinitions, metricName: string | null): SegmentColumn | null {
  if (id in CONVERSION_COLUMNS) return { key: id, ...CONVERSION_COLUMNS[id], ...(id === "conversions" && metricName ? { label: metricName } : {}) };
  const f = customValue(id, defs, {})?.field;
  if (!f) return null;
  const costPer = f.kind === "ratio" && (f.unit === "money");
  return { key: id, label: f.name, unit: f.unit, goodUp: id === "cost" ? null : !costPer };
}

/** Lines (one per group, or per pair of groups) and their total; every ratio is computed on sums. */
export function segmentLines(current: CustomRow[], previous: CustomRow[] | null, o: {
  defs: DashboardDefinitions; where?: RowWhere[]; metric: MetricDef | null;
  first: (r: CustomRow) => string; second: ((r: CustomRow) => string) | null;
  columns: string[]; minSpend: number; limit: number;
}): { rows: Array<Record<string, unknown>>; hiddenRows?: number } {
  const keyOf = (r: CustomRow) => JSON.stringify(o.second ? [o.first(r), o.second(r)] : [o.first(r)]);
  const group = (rows: CustomRow[]) => {
    const out = new Map<string, CustomRow[]>();
    for (const r of rows) { const k = keyOf(r); const l = out.get(k); if (l) l.push(r); else out.set(k, [r]); }
    return out;
  };
  const valuesOf = (rows: CustomRow[]): Record<string, number | null> => {
    const t = customTotals(rows, o.defs);
    const conversions = rows.reduce((n, r) => n + (o.metric ? metricValue(o.metric, r) : r.conversions), 0);
    return Object.fromEntries(o.columns.map((id) => {
      if (id === "conversions") return [id, conversions];
      if (id === "cpa") return [id, conversions > 0 ? t.cost / conversions : null];
      if (id === "cr") return [id, t.clicks > 0 ? (conversions / t.clicks) * 100 : null];
      const ratio = o.defs.ratios.find((r) => r.id === id);
      if (ratio && !t[ratio.denominator]) return [id, null];
      return [id, customValue(id, o.defs, t)?.value ?? null];
    }));
  };
  const line = (rows: CustomRow[], before: CustomRow[] | null) => {
    const now = valuesOf(rows);
    const prev = before?.length ? valuesOf(before) : null;
    const out: Record<string, unknown> = {};
    for (const id of o.columns) {
      const v = now[id];
      const p = prev?.[id] ?? null;
      out[id] = v === null ? null : Math.round(v * 100) / 100;
      out[`${id}DeltaPct`] = v !== null && p !== null && p > 0 ? Math.round(((v - p) / p) * 1000) / 10 : null;
    }
    return out;
  };
  const costOf = (rows: CustomRow[]) => rows.reduce((n, r) => n + r.cost, 0);
  const cur = filterRows(current, o.where, o.defs);
  const prevRows = previous ? filterRows(previous, o.where, o.defs) : null;
  const prev = prevRows ? group(prevRows) : null;
  // Two groupings: the lines of a same first value stay together, the most spending first.
  const firstCost = new Map<string, number>();
  for (const r of cur) { const k = o.first(r); firstCost.set(k, (firstCost.get(k) ?? 0) + r.cost); }
  const all = [...group(cur)].map(([key, rows]) => ({ key, names: JSON.parse(key) as string[], rows, cost: costOf(rows) }))
    .filter((l) => l.cost >= o.minSpend)
    .sort((a, b) => (o.second ? (firstCost.get(b.names[0]) ?? 0) - (firstCost.get(a.names[0]) ?? 0) || a.names[0].localeCompare(b.names[0]) : 0) || b.cost - a.cost);
  const shown = o.limit > 0 ? all.slice(0, o.limit) : all;
  const rows = shown.map((l) => ({ platform: l.names[0], ...(o.second ? { second: l.names[1] } : {}), ...line(l.rows, prev?.get(l.key) ?? null) }));
  // The total always counts every line, hidden ones included.
  if (all.length > 1) rows.push({ platform: "Total", ...(o.second ? { second: "" } : {}), ...line(cur, prevRows) });
  return { rows, ...(all.length > shown.length ? { hiddenRows: all.length - shown.length } : {}) };
}
