/**
 * Figures computed from a dashboard's own definitions (lib/dashboard-definitions):
 * rows read at campaign / ad group level on each platform, then grouped by a
 * segment and summed into the custom metrics. Pure functions — the readers
 * live in lib/dashboard-widgets.ts.
 */

import {
  BASE_MEASURES, ratioValue, segmentValue, termsFor,
  type DashboardDefinitions, type DefPlatform, type MetricDef, type SegmentDef, type TermKind,
} from "@/lib/dashboard-definitions";

export interface CustomRow {
  platform: DefPlatform;
  campaign: string;
  adGroup?: string | null;
  cost: number;
  clicks: number;
  impressions: number;
  /** The platform's own conversion count (Google « conversions », Meta's account conversion event). */
  conversions: number;
  /** Event counts and values, keyed by eventKey(kind, key). */
  events: Record<string, number>;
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
  }
  return [...byKey.values()];
}

export interface MetaCampaignLike {
  campaign_name?: string | null;
  spend?: unknown; clicks?: unknown; impressions?: unknown;
  actions?: Array<{ action_type?: string; value?: unknown }> | null;
  action_values?: Array<{ action_type?: string; value?: unknown }> | null;
}

/** Meta rows from campaign-level insights; `conversionsOf` applies the account's conversion event. */
export function metaCustomRows<T extends MetaCampaignLike>(insights: T[], conversionsOf: (row: T) => number): CustomRow[] {
  return insights.map((i) => {
    const events: Record<string, number> = {};
    for (const a of i.actions ?? []) if (a.action_type) events[eventKey("meta_action", a.action_type)] = num(a.value);
    for (const a of i.action_values ?? []) if (a.action_type) events[eventKey("meta_action_value", a.action_type)] = num(a.value);
    return {
      platform: "meta" as const, campaign: String(i.campaign_name ?? ""), adGroup: null,
      cost: num(i.spend), clicks: num(i.clicks), impressions: num(i.impressions), conversions: conversionsOf(i), events,
    };
  });
}

/** Value of a custom metric on one row: the sum of its terms for that row's platform. */
export function metricValue(def: MetricDef, row: CustomRow): number {
  let total = 0;
  for (const t of termsFor(def, row.platform)) total += (row.events[eventKey(t.kind, t.key)] ?? 0) * (t.factor ?? 1);
  return total;
}

export interface SegmentStats { cost: number; impressions: number; clicks: number; conversions: number }

/**
 * Rows grouped by the value of a segment. `metric` picks what « conversions »
 * counts; without it, the platform's own conversion count.
 */
export function aggregateBySegment(rows: CustomRow[], segment: SegmentDef, metric: MetricDef | null): Map<string, SegmentStats> {
  const out = new Map<string, SegmentStats>();
  for (const row of rows) {
    const value = segmentValue(segment, row.platform, { campaign: row.campaign, adGroup: row.adGroup });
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

/** Value of a metric or a ratio (or a base measure) from totals; null when the id is unknown. */
export function customValue(id: string, defs: DashboardDefinitions, totals: Record<string, number>): { field: CustomField; value: number } | null {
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
