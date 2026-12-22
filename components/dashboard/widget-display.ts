/**
 * Payload shapes emitted by lib/dashboard-widgets (passed through intact by
 * /api/dashboards/[id]) and the pure decisions the renderers take from them.
 * Every resolver ships `currency` and its unavailability flags: dropping them
 * turns an outage into a zero on the client's screen.
 */

import { FIGURE_INFO, type FigureId, type Figures } from "@/lib/ad-figures";
import { errorKindLabel, fmtMoney, fmtNumber, fmtPct, fmtRoas, PACING_STATUS_LABEL } from "@/components/portfolio/format";

/** Flags any resolver may attach to its payload. */
export interface WidgetFlags {
  /** One source of a multi-source widget failed: the numbers are incomplete. */
  partial?: boolean;
  /** Raw resolver errors, "Meta: …" / "Google: …". */
  errors?: string[];
  currency?: string;
  fetchedAt?: string;
  /** revenue/roas: no tracked value and no AOV configured. */
  unavailable?: boolean;
  truncated?: boolean;
}

export interface KpiData extends WidgetFlags {
  metric: string;
  source: string;
  value: number;
  estimated: boolean;
  previous?: number | null;
  deltaPct?: number | null;
  compareKind?: string | null;
  compareSince?: string | null;
  compareUntil?: string | null;
  /** purchases/cpa/cr on Meta: which conversion action is counted. */
  conversionLabel?: string;
  /** Platforms summed into the value (combined source). */
  platforms?: string[];
}

export interface MetaActionsData extends WidgetFlags {
  rows: Array<{
    actionType: string; label: string; count: number;
    costPer: number | null; value: number | null;
    previous: number | null; deltaPct: number | null;
  }>;
  spend: number;
  compareKind?: string | null;
}

export interface PlatformTableData extends WidgetFlags {
  rows: Array<Record<string, number | string | null>>;
  compareKind?: string | null;
  /** segment_table: the segment's name heads the first column, the custom metric the conversions. */
  firstColumn?: string;
  /** segment_table: second grouping, and the columns chosen (absent = the usual ones). */
  secondColumn?: string;
  columns?: Array<{ key: string; label: string; unit: "number" | "money" | "percent"; goodUp: boolean | null }>;
  hiddenRows?: number;
  conversionLabel?: string | null;
}

export interface TimeseriesData extends WidgetFlags {
  metric: string;
  points: Array<{ date: string; value: number }>;
  estimated: boolean;
}

export interface TableData extends WidgetFlags {
  kind: string;
  /** meta | google | tiktok — the platform of the rows (campaign rows carry their `id` for the Pilotage link). */
  source?: string;
  /** The account the rows come from, as the platform names it. */
  accountId?: string;
  rows: Array<Record<string, unknown>>;
  /** Columns the consultant chose, in order (absent = the usual ones). */
  columns?: FigureId[];
  labels?: Record<string, string>;
  conversionLabel?: string;
}

export interface TopCreativesData extends WidgetFlags {
  creatives: Array<{
    adId: string; name: string; imageUrl: string | null;
    spend: number; ctr: number; hookRate: number; roas: number;
    estimated: boolean; unavailable?: boolean;
    /** The chosen figures (config `metrics`); null = cannot be computed. */
    figures?: Figures;
  }>;
  metrics?: FigureId[];
  labels?: Record<string, string>;
  conversionLabel?: string;
}

/** Header of a chosen figure: the consultant's own label, else the action counted (« Leads », « Coût / Leads »). */
export function figureLabel(id: FigureId, d: { labels?: Record<string, string>; conversionLabel?: string }): string {
  if (d.labels?.[id]) return d.labels[id];
  if (d.conversionLabel && id === "conversions") return d.conversionLabel;
  if (d.conversionLabel && id === "cpa") return `Coût / ${d.conversionLabel.toLowerCase()}`;
  return FIGURE_INFO[id].label;
}

export function fmtFigure(id: FigureId, v: number | null | undefined, currency?: string): string {
  if (v === null || v === undefined) return "—";
  switch (FIGURE_INFO[id].unit) {
    case "money": return fmtMoney(v, currency, { digits: 0 });
    case "cents": return fmtMoney(v, currency, { digits: 2 });
    case "percent": return fmtPct(v, 2);
    case "ratio": return id === "roas" ? fmtRoas(v) : fmtNumber(v, 1);
    default: return fmtNumber(v, Number.isInteger(v) ? 0 : 1);
  }
}

export interface PacingData extends WidgetFlags {
  monthlyTarget: number;
  mtdSpend: number;
  projectedSpend: number;
  pacingPct: number;
  status: string;
  currency: string;
  daysRemaining?: number;
  /** Set when status is "unknown" (Meta error, no closed day yet). */
  reason?: string;
  /** Platforms whose spend makes up mtdSpend (absent = Meta only). */
  platforms?: string[];
  /** A bound platform left out (its currency is not the budget's). */
  excluded?: string;
}

/** « Meta + Google Ads » — what the month's spend adds up; null when it is Meta alone (nothing to say). */
export function pacingPlatformsLabel(d: Pick<PacingData, "platforms">): string | null {
  const names: Record<string, string> = { meta: "Meta", google: "Google Ads", tiktok: "TikTok" };
  if (!d.platforms?.length) return null;
  return d.platforms.map((p) => names[p] ?? p).join(" + ");
}

export interface FunnelData extends WidgetFlags {
  source: string;
  steps: Array<{ label: string; value: number }>;
  rates: Array<{ label: string; pct: number }>;
}

export interface DemographicsData extends WidgetFlags {
  metric: string;
  rows: Array<{ age: string; gender: string; value: number }>;
}

export interface GeoDeviceData extends WidgetFlags {
  dimension: string;
  source: string;
  rows: Array<{ key: string; spend: number; clicks: number; conversions: number }>;
}

export interface AlertsData extends WidgetFlags {
  events: Array<{
    id: string; metric: string; value: number; threshold: number;
    message: string; acknowledged: boolean; triggeredAt: string;
    /** The account the alert fired on (act_… Meta, customer id Google, advertiser id TikTok). */
    accountId?: string;
  }>;
}

const PLATFORM_PREFIX: Record<string, string> = { meta: "Meta", google: "Google", tiktok: "TikTok" };

const SOURCE_LABEL: Record<string, string> = { meta: "Meta", google: "Google", tiktok: "TikTok", combined: "Meta + Google" };

/** Label of a widget source; a combined KPI names the platforms it really summed. */
export function sourceLabel(source: string, platforms?: string[]): string {
  if (source === "combined" && platforms?.length) return platforms.map((p) => SOURCE_LABEL[p] ?? p).join(" + ");
  return SOURCE_LABEL[source] ?? source;
}

/** Platforms named in a resolver's `errors`, in the client's vocabulary. */
export function failedPlatforms(errors?: string[]): string[] {
  const out: string[] = [];
  for (const e of errors ?? []) {
    const label = PLATFORM_PREFIX[String(e).split(":")[0].trim().toLowerCase()];
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}

/** Text for an empty widget: an outage must not read like an absence of traffic. */
export function emptyMessage(flags: WidgetFlags, fallback = "Pas de données sur la période"): string {
  const failed = failedPlatforms(flags.errors);
  if (!flags.partial && failed.length === 0) return fallback;
  const who = failed.length > 0 ? failed.join(" et ") : "Source publicitaire";
  return `${who} : ${errorKindLabel("widget")}`;
}

/** Warning under a partial widget — what the numbers shown do NOT cover. */
export function partialNote(flags: WidgetFlags): string | null {
  const failed = failedPlatforms(flags.errors);
  if (!flags.partial && failed.length === 0) return null;
  const who = failed.length > 0 ? failed.join(" et ") : "Une source";
  return `${who} : ${errorKindLabel("widget")} — les totaux et les taux ci-dessous n'en tiennent pas compte.`;
}

/**
 * Semantic color for a KPI value: only ROAS carries an absolute judgement
 * (≥2 healthy, <1 losing money). An unavailable metric stays grey — a missing
 * number must never be read as a counter-performance.
 */
export function kpiValueClass(metric: string, value: number, flags: WidgetFlags = {}): string {
  if (flags.unavailable) return "text-ui-muted";
  if (metric === "roas" && value > 0) {
    if (value >= 2) return "text-ui-pos";
    if (value < 1) return "text-ui-neg";
  }
  return "text-ui-fg";
}

export type PacingTone = "default" | "amber" | "red" | "emerald";

/** Badge and wording for a pacing payload; "unknown" is an outage, not a stopped campaign. */
export function pacingView(d: Pick<PacingData, "status" | "reason">): {
  unknown: boolean;
  label: string;
  tone: PacingTone;
  reason: string | null;
} {
  const unknown = d.status === "unknown";
  const tone: PacingTone =
    unknown ? "default"
    : d.status.startsWith("critical") ? "red"
    : d.status === "on_track" ? "emerald"
    : "amber";
  return {
    unknown,
    label: PACING_STATUS_LABEL[d.status] ?? d.status,
    tone,
    reason: unknown ? d.reason ?? errorKindLabel("widget") : null,
  };
}
