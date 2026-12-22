/**
 * Dashboard widget system (Lot 3).
 *
 * A dashboard belongs to a client user and is bound to one Meta account and/or
 * one Google Ads customer, plus any TikTok Ads advertisers attached as
 * DashboardSource rows (lib/tiktok-dashboard). Widgets are typed, their config is validated here,
 * and `resolveWidgets` fetches their data server-side with the KPI cache.
 *
 * Security invariant: whatever the widget config says, data is only ever
 * fetched for accounts present in the dashboard owner's ACL (UserAdAccount).
 * This re-check runs at resolve time so nothing — UI, API or AI copilot —
 * can point a widget at someone else's account.
 */

import { prisma } from "@/lib/prisma";
import { cached, cachedWithMeta, ttlForRange } from "@/lib/kpi-cache";
import { ga4Date, getDashboardGa4Property, runGa4Report, type Ga4Property } from "@/lib/ga4";
import { parseDefinitions, segmentFields, type DashboardDefinitions } from "@/lib/dashboard-definitions";
import {
  aggregateBy, aggregateBySegment, groupingOf, segmentColumn, segmentLines, BUILTIN_SEGMENTS, isBuiltinSegment, filterRows, levelNeeded, ownPeriod, weeksOf, weekStart, customSeries, customTotals, customValue, googleCustomDays, googleCustomRows, metaCustomDays, metaCustomRows, metricPlatforms, tiktokCustomDays, tiktokCustomRows, weeksRange,
  type CustomDay, type CustomField, type CustomRow, type CustomUnit, type RowWhere,
} from "@/lib/dashboard-custom";
import { GA4_TABLE_METRICS, ga4Display, type Ga4DimensionId, type Ga4KpiData, type Ga4MetricId, type Ga4TableData, type Ga4TimeseriesData } from "@/lib/ga4-metrics";
import {
  getMetaSystemToken,
  getAdsByIds,
  getAdInsightsPaged,
  getAccountDailyInsightsPaged,
  getCampaignInsightsPaged,
  getAccountBreakdownInsightsPaged,
  computeRevenue,
  computeHoldRate,
  computeHookRate,
  computeVideoDropoff,
  computeThreeSecRate,
  adVideoId,
  adVideoIds,
  computeRoas,
  computeCpa,
  purchasesFor,
  getCustomConversionNames,
  type MetaAccountInsight,
  type MetaAd,
  type HookMode,
  type MetaBreakdownInsight,
} from "@/lib/meta-api";
import { baseFigures, chooseLines, roundFigure, type FigureId, type Figures, type LineChoice } from "@/lib/ad-figures";
import { createHash } from "node:crypto";
import { readHookMode } from "@/lib/hook-mode";
import { fetchLargeThumbnails, fetchVideoFrames, type VideoFrame } from "@/lib/ads-warehouse/meta";
import { fmtMoney } from "@/components/portfolio/format";
import { AB_TESTS_ADS_SHOWN, AB_TESTS_DEFAULT_MATCH, isTestRow, ratioLabel, summarizeTests, type TestAdRow } from "@/lib/ab-tests";
import { getAccountInsightsCachedWithMeta } from "@/lib/insights";
import { getAccountProfileSettings } from "@/lib/account-settings";
import { templateWidgets, type DashboardKind, type DashboardTemplateId } from "@/lib/dashboard-templates";
import { relayDirectTool } from "@/lib/relay-tool";
import { computePacing, findBudgetForMetaAccount, pickBudget } from "@/lib/budgets";
import { lastFullDays, prevRange as prevRangeOf } from "@/lib/date-ranges";
import { getHubspotSource, markSourceSync } from "@/lib/sources";
import { getCrmSnapshotCached, type CrmSnapshot } from "@/lib/hubspot/client";
import { isHubspotApiError } from "@/lib/hubspot/http";
import type { KnownCampaign } from "@/lib/hubspot/types";
import { buildCrmView, type CrmSpendByCampaign, type CrmSpendByPlatform, type CrmView } from "@/lib/crm-view";
import {
  getDashboardTikTokAccounts,
  sameCurrencyAccounts,
  tiktokCampaigns,
  tiktokDaily,
  tiktokMetric,
  tiktokRevenueUnavailable,
  tiktokTotals,
  type TikTokBoundAccount,
} from "@/lib/tiktok-dashboard";
import type { TikTokStats } from "@/lib/tiktok-data";
import type { TikTokAdvertiser } from "@/lib/tiktok-accounts";
import { effectiveRole } from "@/lib/roles";

import { conversionEventLabel, metaActionLabel, needsCustomNames, summarizeMetaActions } from "@/lib/meta-actions";
import {
  WIDGET_TYPES,
  CONVERSION_WIDGET_TYPES,
  META_ACTIONS_MAX,
  widgetIssue as issue,
  type WidgetType,
  type ResolvedWidget,
} from "@/lib/dashboard-types";

// Re-export the client-safe surface so server code can import everything here.
export {
  WIDGET_TYPES, KPI_METRICS, SERIES_METRICS, TABLE_KINDS, WIDGET_WIDTHS,
  DEMOGRAPHICS_METRICS, GEO_DEVICE_DIMENSIONS,
  WIDGET_TYPE_INFO, validateWidgetConfig, validateWidgetWidth,
  CONVERSION_WIDGET_TYPES, META_ACTIONS_MAX,
} from "@/lib/dashboard-types";
export type { WidgetType, ResolvedWidget } from "@/lib/dashboard-types";
import { VIDEO_METRICS, googleQuartileCount, isVideoMetric, metaActionListValue, type VideoMetric } from "@/lib/video-metrics";

// ── ACL binding ──────────────────────────────────────────────────────────────

export interface DashboardBinding {
  metaAccountId: string | null;
  googleCustomerId: string | null;
  /** TikTok advertisers the widgets sum — one currency only (lib/tiktok-dashboard). */
  tiktokAdvertiserIds: string[];
  tiktokCurrency: string | null;
  tiktokTimezone: string | null;
  /** Accounts left out of the sum (other currency), shown on the TikTok widgets. */
  tiktokWarnings: string[];
}

const normMeta = (id: string) => id.replace(/^act_/, "");
const normGoogle = (id: string) => id.replace(/-/g, "").replace(/^0+/, "");

/** Resolves the dashboard's accounts, constrained to the owner's ACL.
 *  An unlinked dashboard (no Meta, Google nor TikTok account) is an error — there is
 *  no more "first ACL account of the owner" fallback, which used to show a
 *  random client's numbers on an unbound dashboard.
 *  TikTok advertisers come from the dashboard's DashboardSource rows (or
 *  `tiktokAccounts` when the caller already loaded them); they are kept when
 *  the owner holds them in their ACL, or works with every account (admin, or
 *  consultant while lib/roles gives them full access: the attach itself was
 *  scope-checked, lib/tiktok-binding). */
export async function resolveBinding(
  ownerId: string,
  dashboard: { id?: string; metaAccountId: string | null; googleCustomerId: string | null; tiktokAccounts?: TikTokBoundAccount[] },
): Promise<DashboardBinding> {
  const tiktok = dashboard.tiktokAccounts ?? (dashboard.id ? await getDashboardTikTokAccounts(dashboard.id) : []);
  if (!dashboard.metaAccountId && !dashboard.googleCustomerId && tiktok.length === 0) {
    throw issue("Ce dashboard n'est lié à aucun compte publicitaire (Meta, Google ou TikTok) — liez un compte dans ses réglages");
  }
  const acl = await prisma.userAdAccount.findMany({ where: { userId: ownerId } });
  const metaIds = acl.filter((a) => a.platform === "meta").map((a) => normMeta(a.accountId));
  const googleIds = acl.filter((a) => a.platform === "google").map((a) => normGoogle(a.accountId));

  const metaAccountId =
    dashboard.metaAccountId && metaIds.includes(normMeta(dashboard.metaAccountId)) ? normMeta(dashboard.metaAccountId) : null;
  const googleCustomerId =
    dashboard.googleCustomerId && googleIds.includes(normGoogle(dashboard.googleCustomerId)) ? normGoogle(dashboard.googleCustomerId) : null;

  let allowed = tiktok;
  if (tiktok.length > 0) {
    const tiktokIds = new Set(acl.filter((a) => a.platform === "tiktok").map((a) => a.accountId.trim()));
    if (!tiktok.every((a) => tiktokIds.has(a.id))) {
      const owner = await prisma.user.findUnique({ where: { id: ownerId }, select: { role: true } });
      if (effectiveRole(owner?.role) !== "admin") allowed = tiktok.filter((a) => tiktokIds.has(a.id));
    }
  }
  const picked = sameCurrencyAccounts(allowed);

  return {
    metaAccountId,
    googleCustomerId,
    tiktokAdvertiserIds: picked.accounts.map((a) => a.id),
    tiktokCurrency: picked.currency,
    tiktokTimezone: picked.accounts.find((a) => a.timezone)?.timezone ?? null,
    tiktokWarnings: picked.warnings,
  };
}

/** Platforms bound to the dashboard, in display order. */
export function boundPlatforms(binding: Pick<DashboardBinding, "metaAccountId" | "googleCustomerId" | "tiktokAdvertiserIds">): Array<"meta" | "google" | "tiktok"> {
  const out: Array<"meta" | "google" | "tiktok"> = [];
  if (binding.metaAccountId) out.push("meta");
  if (binding.googleCustomerId) out.push("google");
  if (binding.tiktokAdvertiserIds.length > 0) out.push("tiktok");
  return out;
}

/** KPI source of a set of platforms: "combined" when several, else the only one. */
export function sourceFor(platforms: string[]): string {
  return platforms.length > 1 ? "combined" : platforms[0] ?? "meta";
}

// ── Google fetch helpers (via relay MCP) ─────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function toNum(v: unknown): number {
  const n = typeof v === "string" ? parseFloat(v) : typeof v === "number" ? v : 0;
  return Number.isFinite(n) ? n : 0;
}

/** Explicit micros → units conversion (Google Ads `cost_micros`). No heuristic. */
export function micros(v: unknown): number {
  return toNum(v) / 1_000_000;
}

/**
 * Cost in account currency from a GAQL metrics object: `cost_micros` /
 * `costMicros` are divided by 1e6; a plain `cost` field is taken as-is.
 */
export function costFrom(m: Record<string, unknown>): number {
  if (m.costMicros !== undefined && m.costMicros !== null) return micros(m.costMicros);
  if (m.cost_micros !== undefined && m.cost_micros !== null) return micros(m.cost_micros);
  return toNum(m.cost);
}

function isRowArray(v: unknown): v is Array<Record<string, unknown>> {
  return Array.isArray(v) && v.every((r) => r !== null && typeof r === "object" && !Array.isArray(r));
}

function relayErrorMessage(obj: Record<string, unknown>): string | null {
  const e = obj.error ?? obj.errors;
  if (typeof e === "string") return e;
  if (e && typeof e === "object") {
    const m = (e as Record<string, unknown>).message;
    return typeof m === "string" ? m : JSON.stringify(e);
  }
  if (obj.isError === true) return typeof obj.message === "string" ? obj.message : "relay error";
  return null;
}

/**
 * Normalises a relay GAQL result into rows. Accepts:
 * - an array of rows
 * - an array of `{ results: [...] }` page chunks (ALL pages are concatenated)
 * - a single `{ results | data | rows: [...] }` object
 * Throws a descriptive Error for error objects / unknown shapes so nothing
 * empty produced by a failure ever reaches the cache.
 */
export function extractRows(raw: unknown): Array<Record<string, unknown>> {
  if (raw === null || raw === undefined) throw new Error("Relay Google Ads: réponse vide (null)");
  if (typeof raw === "string") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`Relay Google Ads: réponse non-JSON: ${raw.slice(0, 120)}`);
    }
    return extractRows(parsed);
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) return [];
    if (!isRowArray(raw)) throw new Error("Relay Google Ads: tableau de forme inattendue");
    // An error object anywhere in the array (a failed page) fails the whole read.
    for (const c of raw) {
      const err = relayErrorMessage(c);
      if (err) throw new Error(`Relay Google Ads: ${err}`);
    }
    const isPaged = raw.some((c) => "results" in c);
    if (isPaged) {
      const out: Array<Record<string, unknown>> = [];
      for (const c of raw) {
        if (!isRowArray(c.results)) throw new Error("Relay Google Ads: page sans tableau `results`");
        out.push(...c.results);
      }
      return out;
    }
    return raw;
  }
  if (typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    const err = relayErrorMessage(r);
    if (err) throw new Error(`Relay Google Ads: ${err}`);
    const arr = r.results ?? r.data ?? r.rows;
    if (isRowArray(arr)) return arr;
    if (Array.isArray(arr)) throw new Error("Relay Google Ads: lignes de forme inattendue");
    throw new Error(`Relay Google Ads: objet sans results/data/rows (clés: ${Object.keys(r).slice(0, 6).join(",")})`);
  }
  throw new Error(`Relay Google Ads: type de réponse inattendu (${typeof raw})`);
}

interface GoogleTotals { spend: number; clicks: number; impressions: number; conversions: number; revenue: number; currency: string | null; video: Record<VideoMetric, number> }

/** GAQL video metrics: TrueView views (`video_trueview_views` in the API version n8n uses —
 *  `video_views` is refused, checked 2026-10-20) and the quartile rates (counts = impressions × rate, per row). */
const GOOGLE_VIDEO_FIELDS = "metrics.video_trueview_views, metrics.video_quartile_p25_rate, metrics.video_quartile_p50_rate, metrics.video_quartile_p75_rate, metrics.video_quartile_p100_rate";

export function googleVideoOf(m: Record<string, unknown>): Record<VideoMetric, number> {
  const impressions = toNum(m.impressions);
  return {
    video_views: toNum(m.videoTrueviewViews ?? m.video_trueview_views ?? m.videoViews ?? m.video_views),
    video_thruplay: 0,
    video_p25: googleQuartileCount(m.videoQuartileP25Rate ?? m.video_quartile_p25_rate, impressions),
    video_p50: googleQuartileCount(m.videoQuartileP50Rate ?? m.video_quartile_p50_rate, impressions),
    video_p75: googleQuartileCount(m.videoQuartileP75Rate ?? m.video_quartile_p75_rate, impressions),
    video_p100: googleQuartileCount(m.videoQuartileP100Rate ?? m.video_quartile_p100_rate, impressions),
  };
}
const emptyVideo = (): Record<VideoMetric, number> => ({ video_views: 0, video_thruplay: 0, video_p25: 0, video_p50: 0, video_p75: 0, video_p100: 0 });

async function fetchGoogleCampaignRows(
  customerId: string,
  since: string,
  until: string,
): Promise<Array<Record<string, unknown>>> {
  // GAQL rather than the Campaign_Performance tool: that n8n workflow ignores
  // its start/end dates (verified: identical totals for any period), which
  // silently broke period selection and previous-period deltas.
  const query = `SELECT campaign.id, campaign.name, customer.currency_code, metrics.cost_micros, metrics.clicks,
      metrics.impressions, metrics.conversions, metrics.conversions_value, ${GOOGLE_VIDEO_FIELDS}
    FROM campaign
    WHERE segments.date BETWEEN '${since}' AND '${until}'
    ORDER BY metrics.cost_micros DESC`;
  return cached(
    `google:campaigns:${customerId}:${since}_${until}`,
    async () => {
      const raw = await relayDirectTool("mcp-google-ads.Custom_GAQL_Query", {
        input: JSON.stringify({ customer_id: customerId, gaql_query: query.replace(/\s+/g, " ") }),
      }, 20000);
      return extractRows(raw);
    },
    { ttlMs: ttlForRange({ since, until }) },
  );
}

/** `customer.currency_code` from the first row that carries it. */
function googleCurrency(rows: Array<Record<string, unknown>>): string | null {
  for (const row of rows) {
    const c = row.customer as Record<string, unknown> | undefined;
    const code = c?.currencyCode ?? c?.currency_code;
    if (typeof code === "string" && code) return code;
  }
  return null;
}

function googleTotals(rows: Array<Record<string, unknown>>): GoogleTotals {
  const t: GoogleTotals = { spend: 0, clicks: 0, impressions: 0, conversions: 0, revenue: 0, currency: googleCurrency(rows), video: emptyVideo() };
  for (const row of rows) {
    const m = (row.metrics as Record<string, unknown>) ?? row;
    t.spend += costFrom(m);
    t.clicks += toNum(m.clicks);
    t.impressions += toNum(m.impressions);
    t.conversions += toNum(m.conversions ?? m.allConversions);
    t.revenue += toNum(m.conversionsValue ?? m.conversions_value ?? m.revenue);
    const v = googleVideoOf(m);
    for (const k of VIDEO_METRICS) t.video[k] += v[k];
  }
  return t;
}

async function fetchGoogleGaqlRows(
  customerId: string,
  kind: "keywords" | "search_terms",
  since: string,
  until: string,
  limit: number,
): Promise<Array<Record<string, unknown>>> {
  const query =
    kind === "keywords"
      ? `SELECT ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, campaign.name,
           metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions,
           metrics.conversions_value, metrics.ctr
         FROM keyword_view
         WHERE segments.date BETWEEN '${since}' AND '${until}' AND metrics.impressions > 0
         ORDER BY metrics.cost_micros DESC LIMIT ${limit}`
      : `SELECT search_term_view.search_term, metrics.impressions, metrics.clicks,
           metrics.cost_micros, metrics.conversions
         FROM search_term_view
         WHERE segments.date BETWEEN '${since}' AND '${until}' AND metrics.impressions > 0
         ORDER BY metrics.cost_micros DESC LIMIT ${limit}`;
  return cached(
    `google:${kind}:${customerId}:${since}_${until}:${limit}`,
    async () => {
      const raw = await relayDirectTool("mcp-google-ads.Custom_GAQL_Query", {
        input: JSON.stringify({ customer_id: customerId, gaql_query: query.replace(/\s+/g, " ") }),
      }, 20000);
      return extractRows(raw);
    },
    { ttlMs: ttlForRange({ since, until }) },
  );
}

// ── Widget resolution ────────────────────────────────────────────────────────

export interface CompareRange {
  since: string;
  until: string;
  /** prev | year | custom — drives the label shown under KPI deltas */
  kind: string;
}

interface ResolveContext {
  /** What « Hook » counts (lib/hook-mode.ts). */
  hookMode: HookMode;
  binding: DashboardBinding;
  ownerId: string;
  /** Dashboard being resolved (cache key + HubSpot source lookup). */
  dashboardId: string;
  /** Dashboards whose HubSpot source may serve this resolve (dashboardId first; a client's duplicates after). */
  sourceDashboardIds: string[];
  since: string;
  until: string;
  token: string;
  /** Account timezone (Meta profile) — day boundaries of the CRM snapshot. */
  timezone: string | null;
  /** Configured AOV or null → revenue "unavailable" when Meta tracks no value. */
  aov: number | null;
  /** Account currency (ISO 4217) from the Meta profile, null when unknown. */
  currency: string | null;
  /** purchase | lead | complete_registration | custom:<action_type> */
  conversionEvent: string;
  /** null = comparison disabled */
  compare: CompareRange | null;
  /** Memoised CRM load — one HubSpot fetch per resolve, shared by both CRM widgets. */
  crm?: Promise<CrmLoaded>;
  /** Custom conversion names of the Meta account, loaded once on demand.
   *  A holder object so per-widget ctx copies share the same load. */
  customNames: { promise?: Promise<Record<string, string>> };
  /** GA4 property of the dashboard, looked up once per resolve (same holder trick). */
  ga4: { promise?: Promise<Ga4Property | null> };
  /** The dashboard's own definitions, read once per resolve. */
  defs: { promise?: Promise<DashboardDefinitions> };
}

/** Shape of a resolved KPI value (also returned by the kpi widget). */
export interface KpiResult {
  value: number;
  estimated: boolean;
  /** true when one platform of a combined source failed — value covers the others only */
  partial?: boolean;
  errors?: string[];
  currency?: string;
  fetchedAt?: string;
  /** revenue/roas only: no tracked value and no AOV configured */
  unavailable?: boolean;
  /** Platforms whose figures make up the value (meta | google | tiktok). */
  platforms?: string[];
}

/** Meta video views: 3-second views are an action type; ThruPlay and the quartiles are their own lists. */
export function metaVideoValue(insight: MetaAccountInsight, metric: string): number {
  switch (metric) {
    case "video_views": return toNum(insight.actions?.find((a) => a.action_type === "video_view")?.value);
    case "video_thruplay": return metaActionListValue(insight.video_thruplay_watched_actions);
    case "video_p25": return metaActionListValue(insight.video_p25_watched_actions);
    case "video_p50": return metaActionListValue(insight.video_p50_watched_actions);
    case "video_p75": return metaActionListValue(insight.video_p75_watched_actions);
    case "video_p100": return metaActionListValue(insight.video_p100_watched_actions);
    default: return 0;
  }
}

function metaMetricValue(
  insight: MetaAccountInsight | null,
  metric: string,
  aov: number | null,
  conversionEvent = "purchase",
): { value: number; estimated: boolean; unavailable?: boolean } {
  if (!insight) return { value: 0, estimated: false };
  if (isVideoMetric(metric)) return { value: metaVideoValue(insight, metric), estimated: false };
  const spend = toNum(insight.spend);
  const rev = computeRevenue(insight, aov, conversionEvent);
  const purchases = purchasesFor(insight, conversionEvent);
  switch (metric) {
    case "spend": return { value: spend, estimated: false };
    case "revenue": return { value: rev.revenue, estimated: rev.estimated, unavailable: rev.unavailable };
    case "roas": return { value: spend > 0 ? rev.revenue / spend : 0, estimated: rev.estimated, unavailable: rev.unavailable };
    case "ctr": return { value: toNum(insight.ctr), estimated: false };
    case "cpa": return { value: purchases > 0 ? spend / purchases : 0, estimated: false };
    case "purchases": return { value: purchases, estimated: false };
    case "clicks": return { value: toNum(insight.clicks), estimated: false };
    case "impressions": return { value: toNum(insight.impressions), estimated: false };
    case "cpc": {
      const clicks = toNum(insight.clicks);
      return { value: clicks > 0 ? spend / clicks : 0, estimated: false };
    }
    case "cr": {
      const clicks = toNum(insight.clicks);
      return { value: clicks > 0 ? (purchases / clicks) * 100 : 0, estimated: false };
    }
    default: return { value: 0, estimated: false };
  }
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** TikTok accounts left out of the sum (other currency), as the partial flags of a TikTok-only widget. */
function tiktokWarnings(ctx: ResolveContext): { partial?: true; errors?: string[] } {
  return ctx.binding.tiktokWarnings.length ? { partial: true, errors: ctx.binding.tiktokWarnings } : {};
}

/**
 * One KPI value over an arbitrary range, for the widget's source.
 * - single source (meta | google | tiktok): any fetch error propagates (the
 *   widget shows the error);
 * - combined: every bound platform is summed; one platform failing yields the
 *   others' value with `partial: true` + `errors` — never a silent 0. All
 *   failing → throws.
 */
async function kpiValue(
  metric: string,
  source: string,
  ctx: ResolveContext,
  since: string,
  until: string,
): Promise<KpiResult> {
  const combined = source === "combined";
  const tiktokIds = ctx.binding.tiktokAdvertiserIds;
  const useMeta = source === "meta" || (combined && !!ctx.binding.metaAccountId);
  const useGoogle = source === "google" || (combined && !!ctx.binding.googleCustomerId);
  const useTikTok = source === "tiktok" || (combined && tiktokIds.length > 0);
  if (useMeta && !ctx.binding.metaAccountId) throw issue("Aucun compte Meta autorisé pour ce dashboard");
  if (useGoogle && !ctx.binding.googleCustomerId) throw issue("Aucun compte Google Ads autorisé pour ce dashboard");
  if (useTikTok && tiktokIds.length === 0) throw issue("Aucun compte TikTok Ads autorisé pour ce dashboard");
  if (!useMeta && !useGoogle && !useTikTok) throw issue("Aucun compte lié à ce dashboard");

  const [metaRes, googleRes, tiktokRes] = await Promise.allSettled([
    useMeta
      ? metaAccountInsight(ctx, ctx.binding.metaAccountId!, { since, until })
      : Promise.resolve(null),
    useGoogle
      ? fetchGoogleCampaignRows(ctx.binding.googleCustomerId!, since, until).then(googleTotals)
      : Promise.resolve(null),
    useTikTok ? tiktokTotals(tiktokIds, since, until) : Promise.resolve(null),
  ]);

  const errors: string[] = [];
  let insight: MetaAccountInsight | null = null;
  let fetchedAt: string | undefined;
  if (metaRes.status === "fulfilled") {
    insight = metaRes.value?.data ?? null;
    fetchedAt = metaRes.value?.fetchedAt;
  } else {
    errors.push(`Meta: ${errMsg(metaRes.reason)}`);
  }
  let google: GoogleTotals | null = null;
  if (googleRes.status === "fulfilled") google = googleRes.value;
  else errors.push(`Google: ${errMsg(googleRes.reason)}`);
  let tiktok: TikTokStats | null = null;
  if (tiktokRes.status === "fulfilled") tiktok = tiktokRes.value;
  else errors.push(`TikTok: ${errMsg(tiktokRes.reason)}`);

  const metaOk = useMeta && !!insight;
  const googleOk = useGoogle && !!google;
  const tiktokOk = useTikTok && !!tiktok;
  if (errors.length > 0 && !metaOk && !googleOk && !tiktokOk) {
    throw new Error(errors.join(" · "));
  }
  if (errors.length > 0 && !combined) {
    throw new Error(errors[0]);
  }

  const metaRev = insight ? computeRevenue(insight, ctx.aov, ctx.conversionEvent) : { revenue: 0, estimated: false, unavailable: false };
  const metaPurchases = insight ? purchasesFor(insight, ctx.conversionEvent) : 0;
  const g = google ?? { spend: 0, clicks: 0, impressions: 0, conversions: 0, revenue: 0, currency: null, video: emptyVideo() };
  const t = tiktokOk ? tiktok! : null;

  const spend = (metaOk ? toNum(insight?.spend) : 0) + (googleOk ? g.spend : 0) + (t?.spend ?? 0);
  const revenue = (metaOk ? metaRev.revenue : 0) + (googleOk ? g.revenue : 0) + (t ? tiktokMetric(t, "revenue") : 0);
  const purchases = (metaOk ? metaPurchases : 0) + (googleOk ? g.conversions : 0) + (t ? tiktokMetric(t, "purchases") : 0);
  const clicks = (metaOk ? toNum(insight?.clicks) : 0) + (googleOk ? g.clicks : 0) + (t?.clicks ?? 0);
  const impressions = (metaOk ? toNum(insight?.impressions) : 0) + (googleOk ? g.impressions : 0) + (t?.impressions ?? 0);

  let value = 0;
  if (isVideoMetric(metric)) {
    // Each platform's own count (3-s / TrueView / 2-s views; quartiles), summed.
    value = (metaOk && insight ? metaVideoValue(insight, metric) : 0) + (googleOk ? g.video[metric] : 0) + (t ? tiktokMetric(t, metric) : 0);
  }
  switch (metric) {
    case "spend": value = spend; break;
    case "revenue": value = revenue; break;
    case "roas": value = spend > 0 ? revenue / spend : 0; break;
    case "purchases": value = purchases; break;
    case "clicks": value = clicks; break;
    case "impressions": value = impressions; break;
    case "cpa": value = purchases > 0 ? spend / purchases : 0; break;
    case "cpc": value = clicks > 0 ? spend / clicks : 0; break;
    case "cr": value = clicks > 0 ? (purchases / clicks) * 100 : 0; break;
    case "ctr":
      // Meta (alone or in a combined total): Meta's own CTR (mixing platforms
      // is meaningless); otherwise clicks / impressions.
      value = metaOk
        ? toNum(insight?.ctr)
        : (impressions > 0 ? (clicks / impressions) * 100 : 0);
      break;
  }
  const isRevenueMetric = metric === "revenue" || metric === "roas";
  const estimated = metaOk && metaRev.estimated && isRevenueMetric;
  // Revenue is unavailable when no contributing platform tracks a value
  // (Meta without value nor AOV, TikTok without any purchase); Google always does.
  const unavailable = isRevenueMetric && (metaOk || !!t) && !googleOk
    && (!metaOk || !!metaRev.unavailable) && (!t || tiktokRevenueUnavailable(t));

  // Currency: Meta's account currency, else Google's, else TikTok's; flagged mismatch when they differ.
  const metaCur = metaOk ? insight?.currency ?? null : null;
  const googleCur = googleOk ? g.currency : null;
  const tiktokCur = t ? ctx.binding.tiktokCurrency : null;
  const currency = metaCur ?? googleCur ?? tiktokCur ?? ctx.currency ?? undefined;
  const labelled = [["Meta", metaCur], ["Google", googleCur], ["TikTok", tiktokCur]].filter((x): x is [string, string] => !!x[1]);
  if (new Set(labelled.map(([, c]) => c)).size > 1) {
    errors.push(`Devises différentes: ${labelled.map(([p, c]) => `${p} ${c}`).join(" / ")} — total non homogène`);
  }
  if (t) errors.push(...ctx.binding.tiktokWarnings);

  const platforms = [metaOk && "meta", googleOk && "google", t && "tiktok"].filter((p): p is string => !!p);
  const out: KpiResult = { value, estimated, platforms };
  if (errors.length > 0) { out.partial = true; out.errors = errors; }
  if (currency) out.currency = currency;
  if (fetchedAt) out.fetchedAt = fetchedAt;
  if (unavailable) out.unavailable = true;
  return out;
}

/** Previous window of the same length, ending the day before `since`. */
export function prevRange(since: string, until: string): { since: string; until: string } {
  return prevRangeOf({ since, until });
}

async function resolveKpi(cfg: Record<string, unknown>, ctx: ResolveContext) {
  const metric = String(cfg.metric);
  const source = String(cfg.source ?? "meta");
  const current = await kpiValue(metric, source, ctx, ctx.since, ctx.until);

  // Comparison window (configurable) — best effort, never fails the widget.
  let previous: number | null = null;
  let deltaPct: number | null = null;
  let compareKind: string | null = null;
  if (ctx.compare) {
    try {
      const prevVal = await kpiValue(metric, source, ctx, ctx.compare.since, ctx.compare.until);
      previous = Math.round(prevVal.value * 100) / 100;
      compareKind = ctx.compare.kind;
      if (prevVal.value > 0) {
        deltaPct = Math.round(((current.value - prevVal.value) / prevVal.value) * 1000) / 10;
      }
    } catch { /* comparison is optional */ }
  }

  const readsMeta = source === "meta" || (source === "combined" && !!ctx.binding.metaAccountId);
  const countsConversions = ["purchases", "cpa", "cr"].includes(metric) && readsMeta;
  return {
    metric,
    source,
    ...(current.platforms ? { platforms: current.platforms } : {}),
    ...(countsConversions ? { conversionLabel: conversionEventLabel(ctx.conversionEvent, await customNamesOf(ctx, [ctx.conversionEvent])) } : {}),
    value: Math.round(current.value * 100) / 100,
    previous,
    deltaPct,
    compareKind,
    compareSince: ctx.compare?.since ?? null,
    compareUntil: ctx.compare?.until ?? null,
    estimated: current.estimated,
    ...(current.partial ? { partial: true, errors: current.errors } : {}),
    ...(current.currency ? { currency: current.currency } : {}),
    ...(current.fetchedAt ? { fetchedAt: current.fetchedAt } : {}),
    ...(current.unavailable ? { unavailable: true } : {}),
  };
}

async function fetchGoogleDailyRows(
  customerId: string,
  since: string,
  until: string,
): Promise<Array<Record<string, unknown>>> {
  // The quartile rates are not selectable at customer level (checked 2026-10-20):
  // only the TrueView views come here; the quartiles' daily series is built
  // from the campaign rows (fetchGoogleDailyVideo).
  const query = `SELECT segments.date, metrics.cost_micros, metrics.clicks, metrics.impressions,
      metrics.conversions, metrics.conversions_value, metrics.video_trueview_views
    FROM customer
    WHERE segments.date BETWEEN '${since}' AND '${until}'
    ORDER BY segments.date`;
  return cached(
    `google:daily:${customerId}:${since}_${until}`,
    async () => {
      const raw = await relayDirectTool("mcp-google-ads.Custom_GAQL_Query", {
        input: JSON.stringify({ customer_id: customerId, gaql_query: query.replace(/\s+/g, " ") }),
      }, 20000);
      return extractRows(raw);
    },
    { ttlMs: ttlForRange({ since, until }) },
  );
}

/** Day-by-day video counts, summed over the campaigns (the quartile rates only exist below customer level). */
async function fetchGoogleDailyVideo(customerId: string, since: string, until: string): Promise<Array<{ date: string; video: Record<VideoMetric, number> }>> {
  const query = `SELECT segments.date, campaign.id, metrics.impressions, ${GOOGLE_VIDEO_FIELDS}
    FROM campaign
    WHERE segments.date BETWEEN '${since}' AND '${until}' AND metrics.impressions > 0
    ORDER BY segments.date`;
  const rows = await cached(
    `google:daily-video:${customerId}:${since}_${until}`,
    async () => {
      const raw = await relayDirectTool("mcp-google-ads.Custom_GAQL_Query", {
        input: JSON.stringify({ customer_id: customerId, gaql_query: query.replace(/\s+/g, " ") }),
      }, 20000);
      return extractRows(raw);
    },
    { ttlMs: ttlForRange({ since, until }) },
  );
  const byDate = new Map<string, Record<VideoMetric, number>>();
  for (const row of rows) {
    const seg = ((row.segments as Record<string, unknown>) ?? row) as Record<string, unknown>;
    const date = String(seg.date ?? "");
    if (!date) continue;
    const acc = byDate.get(date) ?? emptyVideo();
    const v = googleVideoOf((row.metrics as Record<string, unknown>) ?? row);
    for (const k of VIDEO_METRICS) acc[k] += v[k];
    byDate.set(date, acc);
  }
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, video]) => ({ date, video }));
}

function googleDailyMetric(row: Record<string, unknown>, metric: string): number {
  const m = (row.metrics as Record<string, unknown>) ?? row;
  const spend = costFrom(m);
  const revenue = toNum(m.conversionsValue ?? m.conversions_value);
  const clicks = toNum(m.clicks);
  const impressions = toNum(m.impressions);
  if (isVideoMetric(metric)) return googleVideoOf(m)[metric];
  switch (metric) {
    case "spend": return spend;
    case "revenue": return revenue;
    case "roas": return spend > 0 ? revenue / spend : 0;
    case "clicks": return clicks;
    case "purchases": return toNum(m.conversions);
    case "ctr": return impressions > 0 ? (clicks / impressions) * 100 : 0;
    case "cpc": return clicks > 0 ? spend / clicks : 0;
    case "cr": return clicks > 0 ? (toNum(m.conversions) / clicks) * 100 : 0;
    default: return 0;
  }
}

async function resolveTimeseries(cfg: Record<string, unknown>, ctx: ResolveContext) {
  const metric = String(cfg.metric);
  const source = String(cfg.source ?? "meta");

  if (source === "tiktok") {
    const ids = ctx.binding.tiktokAdvertiserIds;
    if (ids.length === 0) throw issue("Aucun compte TikTok Ads autorisé pour ce dashboard");
    const rows = await tiktokDaily(ids, ctx.since, ctx.until);
    const points = rows.map((r) => ({ date: r.date, value: Math.round(tiktokMetric(r, metric) * 100) / 100 }));
    const unavailable = (metric === "revenue" || metric === "roas") && rows.every(tiktokRevenueUnavailable);
    return {
      metric, source, points, estimated: false,
      ...(ctx.binding.tiktokCurrency ? { currency: ctx.binding.tiktokCurrency } : {}),
      ...(unavailable && rows.length > 0 ? { unavailable: true } : {}),
      ...tiktokWarnings(ctx),
    };
  }

  if (source === "google") {
    if (!ctx.binding.googleCustomerId) throw issue("Aucun compte Google Ads autorisé pour ce dashboard");
    if (isVideoMetric(metric)) {
      const days = await fetchGoogleDailyVideo(ctx.binding.googleCustomerId, ctx.since, ctx.until);
      return { metric, source, points: days.map((d) => ({ date: d.date, value: Math.round(d.video[metric]) })), estimated: false };
    }
    const rows = await fetchGoogleDailyRows(ctx.binding.googleCustomerId, ctx.since, ctx.until);
    const points = rows.map((row) => {
      const seg = ((row.segments as Record<string, unknown>) ?? row) as Record<string, unknown>;
      return {
        date: String(seg.date ?? ""),
        value: Math.round(googleDailyMetric(row, metric) * 100) / 100,
      };
    }).filter((p) => p.date);
    return { metric, source, points, estimated: false };
  }

  if (!ctx.binding.metaAccountId) throw issue("Aucun compte Meta autorisé pour ce dashboard");
  const { data: paged, fetchedAt } = await cachedWithMeta(
    `meta:daily:${ctx.binding.metaAccountId}:${ctx.since}_${ctx.until}`,
    () => getAccountDailyInsightsPaged(ctx.token, `act_${ctx.binding.metaAccountId}`, {
      since: ctx.since, until: ctx.until,
    }),
    { ttlMs: ttlForRange({ since: ctx.since, until: ctx.until }) },
  );
  let estimated = false;
  let unavailable = false;
  const link = await readsLinkClicks(ctx);
  const points = paged.data.map((row) => {
    const r = link ? linkClickRow(row) : row;
    const m = metaMetricValue(r, metric, ctx.aov, ctx.conversionEvent);
    if (m.estimated) estimated = true;
    if (m.unavailable) unavailable = true;
    return { date: r.date_start, value: Math.round(m.value * 100) / 100 };
  });
  const currency = paged.data.find((r) => r.currency)?.currency ?? ctx.currency ?? undefined;
  return { metric, source, points, estimated, truncated: paged.truncated, fetchedAt, ...(currency ? { currency } : {}), ...(unavailable ? { unavailable: true } : {}) };
}

// ---------------------------------------------------------------------------
// Meta clicks as the dashboard reads them. A dashboard whose definitions say
// « metaClicks: link » (the weekly reports count link clicks, not every click on
// the ad) gets link clicks everywhere: its standard widgets agree with its
// custom ones. CTR and CPC follow.
// ---------------------------------------------------------------------------

interface MetaClickRow {
  spend?: unknown; impressions?: unknown; clicks?: unknown; ctr?: unknown; cpc?: unknown; inline_link_clicks?: unknown;
  actions?: Array<{ action_type: string; value: string }>;
}

export function linkClickRow<T extends MetaClickRow>(r: T): T {
  const link = r.inline_link_clicks !== undefined && r.inline_link_clicks !== null
    ? toNum(r.inline_link_clicks as string)
    : toNum(r.actions?.find((a) => a.action_type === "link_click")?.value);
  const impressions = toNum(r.impressions as string);
  const spend = toNum(r.spend as string);
  return {
    ...r,
    clicks: String(link),
    ...(r.ctr !== undefined ? { ctr: String(impressions > 0 ? (link / impressions) * 100 : 0) } : {}),
    ...(r.cpc !== undefined ? { cpc: String(link > 0 ? spend / link : 0) } : {}),
  };
}

const readsLinkClicks = async (ctx: ResolveContext): Promise<boolean> => (await definitionsOf(ctx)).metaClicks === "link";

/** Account-level Meta insights of a period, read as the dashboard reads clicks. */
async function metaAccountInsight(ctx: ResolveContext, accountId: string, range: { since: string; until: string }) {
  const [res, link] = await Promise.all([getAccountInsightsCachedWithMeta(ctx.token, accountId, range), readsLinkClicks(ctx)]);
  return link && res.data ? { ...res, data: linkClickRow(res.data) } : res;
}

/** Campaign-level Meta insights for the period (cached, shared by tables and CRM widgets). */
async function fetchMetaCampaignRows(ctx: ResolveContext, accountId: string) {
  const [res, link] = await Promise.all([cachedWithMeta(
    `meta:campaigns:${accountId}:${ctx.since}_${ctx.until}`,
    () => getCampaignInsightsPaged(ctx.token, accountId, { since: ctx.since, until: ctx.until }),
    { ttlMs: ttlForRange({ since: ctx.since, until: ctx.until }) },
  ), readsLinkClicks(ctx)]);
  return link ? { ...res, data: { ...res.data, data: res.data.data.map(linkClickRow) } } : res;
}

/** The lines a table keeps, in its order, with the chosen columns (none chosen = the row as it always was). */
function tableRows(cfg: Record<string, unknown>, limit: number, lines: Array<{ row: Record<string, unknown>; figures: Figures }>): Array<Record<string, unknown>> {
  const columns = Array.isArray(cfg.columns) ? (cfg.columns as FigureId[]) : null;
  return chooseLines(lines.map((l) => ({ ...l, names: [String(l.row.name)] })), cfg as LineChoice)
    .slice(0, limit)
    .map((l) => (columns ? { ...l.row, ...Object.fromEntries(columns.map((c) => [c, roundFigure(l.figures[c])])) } : l.row));
}

/** What the header of a table with chosen columns needs. */
async function columnsHead(cfg: Record<string, unknown>, ctx: ResolveContext, source: string): Promise<Record<string, unknown>> {
  if (!Array.isArray(cfg.columns)) return {};
  return {
    columns: cfg.columns, labels: cfg.labels ?? {},
    ...(source === "meta" ? { conversionLabel: conversionEventLabel(ctx.conversionEvent, await customNamesOf(ctx, [ctx.conversionEvent])) } : {}),
  };
}

async function resolveTable(cfg: Record<string, unknown>, ctx: ResolveContext) {
  const kind = String(cfg.kind);
  const source = String(cfg.source ?? "google");
  const limit = Number(cfg.limit ?? 10);
  const head = await columnsHead(cfg, ctx, source);

  if (source === "tiktok") {
    const ids = ctx.binding.tiktokAdvertiserIds;
    if (ids.length === 0) throw issue("Aucun compte TikTok Ads autorisé pour ce dashboard");
    if (kind !== "campaigns") throw issue("La source tiktok ne supporte que kind=campaigns");
    const rows = await tiktokCampaigns(ids, ctx.since, ctx.until);
    return {
      kind,
      source,
      ...(ctx.binding.tiktokCurrency ? { currency: ctx.binding.tiktokCurrency } : {}),
      ...tiktokWarnings(ctx),
      ...head,
      rows: tableRows(cfg, limit, rows.map((r) => ({
        row: {
          name: r.name,
          spend: Math.round(r.spend),
          clicks: Math.round(r.clicks),
          conversions: Math.round(r.conversions * 10) / 10,
          roas: Math.round(tiktokMetric(r, "roas") * 100) / 100,
        },
        figures: baseFigures({ spend: r.spend, impressions: r.impressions, clicks: r.clicks, conversions: r.conversions, revenue: tiktokRevenueUnavailable(r) ? null : tiktokMetric(r, "revenue") }),
      }))),
    };
  }

  if (source === "meta") {
    if (!ctx.binding.metaAccountId) throw issue("Aucun compte Meta autorisé pour ce dashboard");
    const { data: paged, fetchedAt } = await fetchMetaCampaignRows(ctx, ctx.binding.metaAccountId);
    const currency = paged.data.find((r) => r.currency)?.currency ?? ctx.currency ?? undefined;
    return {
      kind,
      source,
      accountId: ctx.binding.metaAccountId,
      truncated: paged.truncated,
      fetchedAt,
      ...(currency ? { currency } : {}),
      ...head,
      rows: tableRows(cfg, limit, [...paged.data]
        .sort((a, b) => toNum(b.spend) - toNum(a.spend))
        .map((r, i) => {
          const spend = toNum(r.spend);
          const rev = computeRevenue(r, ctx.aov, ctx.conversionEvent);
          const purchases = purchasesFor(r, ctx.conversionEvent);
          return {
            row: {
              id: r.campaign_id ? String(r.campaign_id) : undefined,
              name: String(r.campaign_name ?? `Campagne ${i + 1}`),
              spend: Math.round(spend),
              clicks: Math.round(toNum(r.clicks)),
              conversions: Math.round(purchases * 10) / 10,
              roas: spend > 0 ? Math.round((rev.revenue / spend) * 100) / 100 : 0,
            },
            figures: baseFigures({ spend, impressions: toNum(r.impressions), clicks: toNum(r.clicks), conversions: purchases, revenue: rev.unavailable ? null : rev.revenue }),
          };
        })),
    };
  }

  if (!ctx.binding.googleCustomerId) throw issue("Aucun compte Google Ads autorisé pour ce dashboard");
  if (kind === "campaigns") {
    const rows = await fetchGoogleCampaignRows(ctx.binding.googleCustomerId, ctx.since, ctx.until);
    return {
      kind,
      source,
      accountId: ctx.binding.googleCustomerId,
      ...(ctx.currency ? { currency: ctx.currency } : {}),
      ...head,
      rows: tableRows(cfg, limit, rows.map((row, i) => {
        const c = (row.campaign as Record<string, unknown>) ?? row;
        const m = (row.metrics as Record<string, unknown>) ?? row;
        const spend = costFrom(m);
        const revenue = toNum(m.conversionsValue ?? m.conversions_value ?? m.revenue);
        const conversions = toNum(m.conversions ?? m.allConversions);
        return {
          row: {
            id: c.id !== undefined && c.id !== null ? String(c.id) : undefined,
            name: String(c.name ?? c.campaign_name ?? `Campagne ${i + 1}`),
            spend: Math.round(spend),
            clicks: Math.round(toNum(m.clicks)),
            conversions: Math.round(conversions * 10) / 10,
            roas: spend > 0 ? Math.round((revenue / spend) * 100) / 100 : 0,
          },
          figures: baseFigures({ spend, impressions: toNum(m.impressions), clicks: toNum(m.clicks), conversions, revenue }),
        };
      })),
    };
  }

  const rows = await fetchGoogleGaqlRows(
    ctx.binding.googleCustomerId,
    kind as "keywords" | "search_terms",
    // Filtered or sorted here: read more lines than the table shows.
    ctx.since, ctx.until, cfg.include || cfg.exclude || cfg.minSpend || cfg.sort ? 500 : limit,
  );
  const termFigures = (m: Record<string, unknown>) => baseFigures({ spend: costFrom(m), impressions: toNum(m.impressions), clicks: toNum(m.clicks), conversions: toNum(m.conversions), revenue: null });
  if (kind === "keywords") {
    return {
      kind,
      source,
      ...(ctx.currency ? { currency: ctx.currency } : {}),
      rows: tableRows(cfg, limit, rows.map((row) => {
        const crit = ((row.adGroupCriterion ?? row.ad_group_criterion) as Record<string, unknown>) ?? {};
        const kw = (crit.keyword as Record<string, unknown>) ?? {};
        const m = (row.metrics as Record<string, unknown>) ?? row;
        return {
          row: {
            name: String(kw.text ?? row.keyword ?? "—"),
            matchType: String(kw.matchType ?? kw.match_type ?? ""),
            spend: Math.round(costFrom(m)),
            clicks: Math.round(toNum(m.clicks)),
            conversions: Math.round(toNum(m.conversions) * 10) / 10,
            ctr: Math.round(toNum(m.ctr) * 10000) / 100,
          },
          figures: termFigures(m),
        };
      })),
    };
  }
  return {
    kind,
    source,
    ...(ctx.currency ? { currency: ctx.currency } : {}),
    rows: tableRows(cfg, limit, rows.map((row) => {
      const st = ((row.searchTermView ?? row.search_term_view) as Record<string, unknown>) ?? {};
      const m = (row.metrics as Record<string, unknown>) ?? row;
      return {
        row: {
          name: String(st.searchTerm ?? st.search_term ?? row.search_term ?? "—"),
          spend: Math.round(costFrom(m)),
          clicks: Math.round(toNum(m.clicks)),
          conversions: Math.round(toNum(m.conversions) * 10) / 10,
        },
        figures: termFigures(m),
      };
    })),
  };
}

/** Ad-level insights of the account over the period (shared by the creative widgets, one read per period). */
async function loadAdInsights(ctx: ResolveContext, accountId: string) {
  // Errors propagate, nothing empty is cached.
  return cachedWithMeta(
    `meta:ad-insights2:${accountId}:${ctx.since}_${ctx.until}`,
    async () => {
      const insights = await getAdInsightsPaged(ctx.token, accountId, { since: ctx.since, until: ctx.until }, { max: 5000 });
      return { insights: insights.data, truncated: insights.truncated };
    },
    { ttlMs: ttlForRange({ since: ctx.since, until: ctx.until }) },
  );
}

const AD_DETAILS_TTL_MS = 6 * 3600_000;
const idsKey = (ids: string[]) => createHash("sha1").update(ids.join(",")).digest("hex").slice(0, 20);

/**
 * The creative of the ads a widget shows — only those. (The whole ad list of
 * an account with thousands of ads takes over a minute to read and comes back
 * cut: the dashboard timed out and the visuals of recent ads were missing.)
 */
async function loadAdsFor(token: string, accountId: string, adIds: string[]): Promise<Map<string, MetaAd>> {
  const ids = [...new Set(adIds)].sort();
  if (!ids.length) return new Map();
  const list = await cached(`meta:ads-by-id2:${accountId}:${idsKey(ids)}`, () => getAdsByIds(token, accountId, ids), AD_DETAILS_TTL_MS);
  return new Map(list.map((a) => [a.id, a]));
}

const SHARP_THUMBS_BUDGET_MS = 15_000;

/**
 * A visual sharp enough for a card. `image_url` is the full image of a plain
 * image ad; most ads (videos, catalogue, flexible / Advantage+ creatives) only
 * carry `thumbnail_url`, 64 px wide by default — blurry once enlarged. For
 * those the creative's 1200 px thumbnail is read (kept 6 h; the small one
 * stays as a fallback).
 */
async function sharpAdImages(token: string, ads: Array<MetaAd | undefined>): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const need = new Map<string, string[]>(); // creative id → ad ids
  for (const ad of ads) {
    if (!ad) continue;
    out.set(ad.id, ad.creative?.image_url ?? ad.creative?.thumbnail_url ?? null);
    if (ad.creative?.image_url || !ad.creative?.id) continue;
    need.set(ad.creative.id, [...(need.get(ad.creative.id) ?? []), ad.id]);
  }
  if (!need.size) return out;
  const ids = [...need.keys()].sort();
  const large = await cached(
    `meta:creative-thumbs:${idsKey(ids)}`,
    async () => Object.fromEntries(await fetchLargeThumbnails(token, ids, Date.now() + SHARP_THUMBS_BUDGET_MS)),
    AD_DETAILS_TTL_MS,
  ).catch(() => ({} as Record<string, string>));
  for (const [creativeId, adIds] of need) {
    const url = large[creativeId];
    if (url) for (const adId of adIds) out.set(adId, url);
  }
  return out;
}

async function resolveTopCreatives(cfg: Record<string, unknown>, ctx: ResolveContext) {
  if (!ctx.binding.metaAccountId) throw issue("Aucun compte Meta autorisé pour ce dashboard");
  const limit = Number(cfg.limit ?? 6);
  const accountId = ctx.binding.metaAccountId;
  const { data: payload, fetchedAt } = await loadAdInsights(ctx, accountId);

  const currency = payload.insights.find((i) => i.account_currency)?.account_currency ?? ctx.currency ?? undefined;
  const metrics = Array.isArray(cfg.metrics) ? (cfg.metrics as FigureId[]) : null;
  const link = await readsLinkClicks(ctx);
  const lines = [...payload.insights].sort((a, b) => toNum(b.spend) - toNum(a.spend)).map((raw) => {
    const insight = link ? linkClickRow(raw) : raw;
    const rev = computeRevenue(insight, ctx.aov, ctx.conversionEvent);
    const video = computeThreeSecRate(insight) > 0;
    return {
      insight,
      names: [insight.campaign_name ?? "", insight.adset_name ?? "", insight.ad_name ?? ""],
      figures: {
        ...baseFigures({ spend: toNum(insight.spend), impressions: toNum(insight.impressions), clicks: toNum(insight.clicks), conversions: purchasesFor(insight, ctx.conversionEvent), revenue: rev.unavailable ? null : rev.revenue }),
        hook: video ? computeHookRate(insight, ctx.hookMode) : null,
        hold: video ? computeHoldRate(insight) : null,
        reach: insight.reach === undefined ? null : toNum(insight.reach),
        frequency: insight.frequency === undefined ? null : toNum(insight.frequency),
      } as Figures,
    };
  });
  const chosen = chooseLines(lines, cfg as LineChoice).slice(0, limit);
  const figuresOf = new Map(chosen.map((l) => [l.insight.ad_id, l.figures]));
  const top = chosen.map((l) => l.insight);
  // A visual that cannot be read never hides the figures.
  const adsById = await loadAdsFor(ctx.token, accountId, top.map((i) => i.ad_id)).catch(() => new Map<string, MetaAd>());
  const images = await sharpAdImages(ctx.token, top.map((i) => adsById.get(i.ad_id)));
  const creatives = top.map((i) => {
    const rev = computeRevenue(i, ctx.aov, ctx.conversionEvent);
    return {
      adId: i.ad_id,
      name: i.ad_name,
      imageUrl: images.get(i.ad_id) ?? null,
      spend: Math.round(toNum(i.spend)),
      ctr: Math.round(toNum(i.ctr) * 100) / 100,
      hookRate: computeHookRate(i, ctx.hookMode),
      roas: computeRoas(i, ctx.aov, ctx.conversionEvent),
      cpa: computeCpa(i, ctx.conversionEvent),
      estimated: rev.estimated,
      ...(rev.unavailable ? { unavailable: true } : {}),
      ...(metrics ? { figures: Object.fromEntries(metrics.map((m) => [m, roundFigure(figuresOf.get(i.ad_id)?.[m])])) } : {}),
    };
  });
  return {
    creatives, truncated: payload.truncated, fetchedAt, ...(currency ? { currency } : {}),
    ...(metrics ? { metrics, labels: cfg.labels ?? {}, conversionLabel: conversionEventLabel(ctx.conversionEvent, await customNamesOf(ctx, [ctx.conversionEvent])) } : {}),
  };
}

/** Test ads whose creative is read (format, visual): beyond, a test keeps its figures without them. */
const AB_TESTS_MAX_ADS = 300;
/** Versions of a video offered in the player. */
const AB_TESTS_VIDEO_FORMATS = 3;

/** Creative tests run as one ad set per test in a test campaign (lib/ab-tests.ts). */
async function resolveAbTests(cfg: Record<string, unknown>, ctx: ResolveContext) {
  if (!ctx.binding.metaAccountId) throw issue("Aucun compte Meta autorisé pour ce dashboard");
  const accountId = ctx.binding.metaAccountId;
  const match = String(cfg.match ?? AB_TESTS_DEFAULT_MATCH);
  const limit = Number(cfg.limit ?? 12);
  const { data: payload, fetchedAt } = await loadAdInsights(ctx, accountId);
  const currency = payload.insights.find((i) => i.account_currency)?.account_currency ?? ctx.currency ?? undefined;
  // Creative of the test ads only (format + visual), the most spending first.
  const testAdIds = payload.insights
    .filter((i) => toNum(i.spend) > 0 && isTestRow({ campaignName: i.campaign_name ?? "", adsetName: i.adset_name ?? "" }, match))
    .sort((a, b) => toNum(b.spend) - toNum(a.spend))
    .slice(0, AB_TESTS_MAX_ADS)
    .map((i) => i.ad_id);
  const adsById = await loadAdsFor(ctx.token, accountId, testAdIds).catch(() => new Map<string, MetaAd>());
  let estimated = false;
  let unavailable = false;
  const rows: TestAdRow[] = payload.insights.map((i) => {
    const rev = computeRevenue(i, ctx.aov, ctx.conversionEvent);
    if (rev.estimated) estimated = true;
    if (rev.unavailable) unavailable = true;
    return {
      adId: i.ad_id, adName: i.ad_name ?? "", adsetId: i.adset_id ?? "", adsetName: i.adset_name ?? "", campaignName: i.campaign_name ?? "",
      spend: toNum(i.spend), conversions: purchasesFor(i, ctx.conversionEvent), revenue: rev.unavailable ? 0 : rev.revenue,
      ctr: toNum(i.ctr), hookRate: computeThreeSecRate(i), video: !!adVideoId(adsById.get(i.ad_id)), imageUrl: null,
      impressions: toNum(i.impressions), retention: computeVideoDropoff(i),
    };
  });
  const summary = summarizeTests(rows, { match, limit, money: (n) => fmtMoney(n, currency) });
  // The creatives that get a picture: those of the cards, and those named in the summary.
  const pictured = [...new Set([...summary.tests.flatMap((t) => t.ads.slice(0, AB_TESTS_ADS_SHOWN)), ...summary.highlights.works.map((h) => h.ad), ...summary.highlights.fails.map((h) => h.ad)])];
  const images = await sharpAdImages(ctx.token, pictured.map((a) => adsById.get(a.adId)));
  // Videos: every version of the film (one per placement), each with a native
  // frame at its own ratio; the tallest comes first and gives the card its picture.
  const pairs = pictured.flatMap((a) =>
    adVideoIds(adsById.get(a.adId)).slice(0, AB_TESTS_VIDEO_FORMATS).map((videoId) => ({ adId: a.adId, videoId })));
  const frames = pairs.length
    ? await cached(`meta:video-frames:${idsKey(pairs.map((v) => `${v.adId}:${v.videoId}`).sort())}`, async () => Object.fromEntries(await fetchVideoFrames(ctx.token, pairs, "inside")), AD_DETAILS_TTL_MS).catch(() => ({} as Record<string, VideoFrame>))
    : {};
  for (const a of pictured) {
    const versions = pairs.filter((v) => v.adId === a.adId).map((v) => ({ id: v.videoId, frame: frames[`${v.adId}:${v.videoId}`] }));
    const tall = (f?: VideoFrame) => (f && f.width > 0 ? f.height / f.width : 0);
    versions.sort((x, y) => tall(y.frame) - tall(x.frame));
    a.formats = versions.map((v) => ({ id: v.id, label: v.frame ? ratioLabel(v.frame.width, v.frame.height) : "Vidéo", poster: v.frame?.uri ?? null }));
    // Two versions at the same ratio (two cuts): numbered, so the buttons differ.
    for (const f of a.formats) {
      const same = a.formats.filter((x) => x.label === f.label);
      if (same.length > 1) same.forEach((x, i) => { x.label = `${x.label} · ${i + 1}`; });
    }
    a.imageUrl = a.formats.find((f) => f.poster)?.poster ?? images.get(a.adId) ?? null;
  }
  return {
    ...summary, match,
    learnings: String(cfg.learnings ?? ""),
    learningsAt: typeof cfg.learningsAt === "string" ? cfg.learningsAt : null,
    conversionEvent: ctx.conversionEvent,
    estimated, ...(unavailable ? { unavailable: true } : {}),
    truncated: payload.truncated, fetchedAt, ...(currency ? { currency } : {}),
  };
}

// ── Platform overview table ──────────────────────────────────────────────────

interface PlatformStats {
  cost: number; impressions: number; ctr: number; clicks: number;
  cpc: number; cr: number; conversions: number; cpa: number;
}

function statsFrom(cost: number, impressions: number, clicks: number, conversions: number): PlatformStats {
  return {
    cost,
    impressions,
    ctr: impressions > 0 ? (clicks / impressions) * 100 : 0,
    clicks,
    cpc: clicks > 0 ? cost / clicks : 0,
    cr: clicks > 0 ? (conversions / clicks) * 100 : 0,
    conversions,
    cpa: conversions > 0 ? cost / conversions : 0,
  };
}

type Platform = "meta" | "google" | "tiktok";
const PLATFORM_LABEL: Record<Platform, string> = { meta: "Meta", google: "Google", tiktok: "TikTok" };

async function platformStats(
  source: Platform,
  ctx: ResolveContext,
  since: string,
  until: string,
): Promise<PlatformStats> {
  if (source === "tiktok") {
    if (ctx.binding.tiktokAdvertiserIds.length === 0) throw issue("Aucun compte TikTok Ads autorisé");
    const t = await tiktokTotals(ctx.binding.tiktokAdvertiserIds, since, until);
    return statsFrom(t.spend, t.impressions, t.clicks, t.conversions);
  }
  if (source === "meta") {
    if (!ctx.binding.metaAccountId) throw issue("Aucun compte Meta autorisé");
    const { data: insight } = await metaAccountInsight(ctx, ctx.binding.metaAccountId, { since, until });
    const purchases = purchasesFor(insight, ctx.conversionEvent);
    return statsFrom(toNum(insight.spend), toNum(insight.impressions), toNum(insight.clicks), purchases);
  }
  if (!ctx.binding.googleCustomerId) throw issue("Aucun compte Google Ads autorisé");
  const g = googleTotals(await fetchGoogleCampaignRows(ctx.binding.googleCustomerId, since, until));
  return statsFrom(g.spend, g.impressions, g.clicks, g.conversions);
}

const PLATFORM_METRIC_KEYS = ["cost", "impressions", "ctr", "clicks", "cpc", "cr", "conversions", "cpa"] as const;

function withDeltas(current: PlatformStats, previous: PlatformStats | null) {
  const row: Record<string, number | null> = {};
  for (const key of PLATFORM_METRIC_KEYS) {
    row[key] = Math.round(current[key] * 100) / 100;
    const prev = previous?.[key] ?? null;
    row[`${key}DeltaPct`] =
      prev !== null && prev > 0 ? Math.round(((current[key] - prev) / prev) * 1000) / 10 : null;
  }
  return row;
}

async function resolvePlatformTable(_cfg: Record<string, unknown>, ctx: ResolveContext) {
  const sources = boundPlatforms(ctx.binding);
  if (sources.length === 0) throw issue("Aucun compte lié à ce dashboard");

  const rows: Array<Record<string, unknown>> = [];
  const currentTotals: PlatformStats[] = [];
  const previousTotals: PlatformStats[] = [];

  // One platform failing must not blank the whole table: report it as partial,
  // the way resolveKpi does, so the client sees which side is missing instead
  // of a widget-wide error (or worse, a Total silently short of one platform).
  const errors: string[] = [];
  let mixedCurrency: string | null = null;
  for (const source of sources) {
    let current: PlatformStats;
    try {
      current = await platformStats(source, ctx, ctx.since, ctx.until);
    } catch (e) {
      errors.push(`${PLATFORM_LABEL[source]}: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    let previous: PlatformStats | null = null;
    if (ctx.compare) {
      try {
        previous = await platformStats(source, ctx, ctx.compare.since, ctx.compare.until);
      } catch { /* comparison optional */ }
    }
    currentTotals.push(current);
    if (previous) previousTotals.push(previous);
    // A TikTok row in another currency than the dashboard's carries its own.
    const ownCurrency = source === "tiktok" && ctx.binding.tiktokCurrency && ctx.binding.tiktokCurrency !== ctx.currency
      ? ctx.binding.tiktokCurrency : null;
    if (ownCurrency && ctx.currency) mixedCurrency = `Devises différentes: TikTok ${ownCurrency} / ${ctx.currency} — pas de total`;
    if (source === "tiktok") errors.push(...ctx.binding.tiktokWarnings);
    rows.push({ platform: PLATFORM_LABEL[source], ...(ownCurrency ? { currency: ownCurrency } : {}), ...withDeltas(current, previous) });
  }
  if (currentTotals.length === 0) throw issue(errors[0] ?? "Aucune donnée plateforme");
  if (mixedCurrency) errors.push(mixedCurrency);

  // A Total over an incomplete set of platforms would read as a real drop;
  // a Total over two currencies would not be an amount at all.
  if (currentTotals.length > 1 && !mixedCurrency) {
    const sum = (list: PlatformStats[]) =>
      statsFrom(
        list.reduce((s, x) => s + x.cost, 0),
        list.reduce((s, x) => s + x.impressions, 0),
        list.reduce((s, x) => s + x.clicks, 0),
        list.reduce((s, x) => s + x.conversions, 0),
      );
    rows.push({
      platform: "Total",
      ...withDeltas(sum(currentTotals), previousTotals.length === currentTotals.length ? sum(previousTotals) : null),
    });
  }

  return {
    rows,
    compareKind: ctx.compare?.kind ?? null,
    ...(ctx.currency ? { currency: ctx.currency } : {}),
    ...(errors.length ? { partial: true, errors } : {}),
  };
}

/**
 * Google Ads spend counts against the CLIENT's budget (Dashboard.monthlyBudget),
 * like TikTok: an AccountBudget is the budget of one Meta account. Returns the
 * reader computePacing calls with the month's closed days, or undefined.
 */
export function googlePacingSpend(
  googleCustomerId: string | null | undefined,
  budget: { source: "dashboard" | "account_budget" },
): ((range: { since: string; until: string }) => Promise<{ spend: number; currency: string | null }>) | undefined {
  if (!googleCustomerId || budget.source !== "dashboard") return undefined;
  return async (range) => {
    const totals = googleTotals(await fetchGoogleCampaignRows(googleCustomerId, range.since, range.until));
    return { spend: totals.spend, currency: totals.currency };
  };
}

async function resolvePacing(_cfg: Record<string, unknown>, ctx: ResolveContext) {
  const tiktokIds = ctx.binding.tiktokAdvertiserIds;
  const googleId = ctx.binding.googleCustomerId;
  const googleSpend = (budget: { source: "dashboard" | "account_budget" }) => googlePacingSpend(googleId, budget);
  if (ctx.binding.metaAccountId) {
    // Same lookup as the portfolio: Dashboard.monthlyBudget first, then any
    // AccountBudget for the ACCOUNT (not the owner) so /d/[id] and /portfolio agree.
    const budget = await findBudgetForMetaAccount(ctx.binding.metaAccountId, ctx.currency);
    if (!budget) throw issue("Aucun budget mensuel configuré pour ce client (fiche client → Budget mensuel)");
    return computePacing(ctx.binding.metaAccountId, budget.monthlyTarget, budget.currency, {
      source: budget.source,
      tiktokAdvertiserIds: tiktokPacingIds(budget, ctx.binding),
      googleSpend: googleSpend(budget),
    });
  }
  if (tiktokIds.length > 0 || googleId) {
    // No Meta account: the client's budget (Dashboard.monthlyBudget) only —
    // an AccountBudget belongs to a Meta account.
    const dashboard = await prisma.dashboard.findUnique({ where: { id: ctx.dashboardId }, select: { monthlyBudget: true, budgetCurrency: true } });
    const budget = pickBudget(dashboard ? [dashboard] : [], [], ctx.binding.tiktokCurrency);
    if (!budget) throw issue("Aucun budget mensuel configuré pour ce client (fiche client → Budget mensuel)");
    return computePacing(tiktokIds[0] ?? googleId!, budget.monthlyTarget, budget.currency, {
      source: budget.source,
      tz: ctx.binding.tiktokTimezone,
      skipMeta: true,
      tiktokAdvertiserIds: tiktokPacingIds(budget, ctx.binding),
      googleSpend: googleSpend(budget),
      // A Google-only client whose budget has no currency of its own: the budget is in the account's currency.
      adoptGoogleCurrency: tiktokIds.length === 0 && !dashboard?.budgetCurrency,
    });
  }
  throw issue("Aucun compte Meta, Google Ads ou TikTok Ads autorisé pour ce dashboard");
}

/**
 * TikTok spend counts against the CLIENT's budget (Dashboard.monthlyBudget),
 * in its currency; an AccountBudget is the budget of one Meta account.
 */
export function tiktokPacingIds(
  budget: { source: "dashboard" | "account_budget"; currency: string },
  binding: Pick<DashboardBinding, "tiktokAdvertiserIds" | "tiktokCurrency">,
): string[] {
  if (budget.source !== "dashboard" || binding.tiktokAdvertiserIds.length === 0) return [];
  if (binding.tiktokCurrency && binding.tiktokCurrency !== budget.currency) return [];
  return binding.tiktokAdvertiserIds;
}

// ── Funnel ───────────────────────────────────────────────────────────────────

async function resolveFunnel(cfg: Record<string, unknown>, ctx: ResolveContext) {
  const source = String(cfg.source ?? "combined");
  // Same data sources as resolveKpi; "combined" sums whatever platforms are
  // bound (a single-platform dashboard still gets its funnel).
  let insight: MetaAccountInsight | null = null;
  let google: GoogleTotals | null = null;
  const wantMeta = source === "meta" || (source === "combined" && !!ctx.binding.metaAccountId);
  const wantGoogle = source === "google" || (source === "combined" && !!ctx.binding.googleCustomerId);
  if (wantMeta && !ctx.binding.metaAccountId) throw issue("Aucun compte Meta autorisé pour ce dashboard");
  if (wantGoogle && !ctx.binding.googleCustomerId) throw issue("Aucun compte Google Ads autorisé pour ce dashboard");
  if (!wantMeta && !wantGoogle) throw issue("Aucun compte lié à ce dashboard");

  const errors: string[] = [];
  const [metaRes, googleRes] = await Promise.allSettled([
    wantMeta ? metaAccountInsight(ctx, ctx.binding.metaAccountId!, { since: ctx.since, until: ctx.until }) : Promise.resolve(null),
    wantGoogle ? fetchGoogleCampaignRows(ctx.binding.googleCustomerId!, ctx.since, ctx.until).then(googleTotals) : Promise.resolve(null),
  ]);
  if (metaRes.status === "fulfilled") insight = metaRes.value?.data ?? null;
  else errors.push(`Meta: ${errMsg(metaRes.reason)}`);
  if (googleRes.status === "fulfilled") google = googleRes.value;
  else errors.push(`Google: ${errMsg(googleRes.reason)}`);
  // Single source or both platforms down → error; combined with one down → partial.
  if (errors.length > 0 && (source !== "combined" || (!insight && !google))) throw new Error(errors.join(" · "));

  const metaPurchases = insight ? purchasesFor(insight, ctx.conversionEvent) : 0;
  const impressions = toNum(insight?.impressions) + (google?.impressions ?? 0);
  const clicks = toNum(insight?.clicks) + (google?.clicks ?? 0);
  const conversions = metaPurchases + (google?.conversions ?? 0);
  const ctr = impressions > 0 ? (clicks / impressions) * 100 : 0;
  const cr = clicks > 0 ? (conversions / clicks) * 100 : 0;

  return {
    source,
    ...(errors.length > 0 ? { partial: true, errors } : {}),
    steps: [
      { label: "Impressions", value: Math.round(impressions) },
      { label: "Clics", value: Math.round(clicks) },
      { label: "Conversions", value: Math.round(conversions * 10) / 10 },
    ],
    rates: [
      { label: "CTR", pct: Math.round(ctr * 100) / 100 },
      { label: "Taux de conversion", pct: Math.round(cr * 100) / 100 },
    ],
  };
}

// ── Meta breakdowns (demographics / geo_device) ──────────────────────────────

function breakdownPurchases(row: MetaBreakdownInsight, conversionEvent = "purchase"): number {
  return purchasesFor(row, conversionEvent);
}

function breakdownMetricValue(row: MetaBreakdownInsight, metric: string, conversionEvent = "purchase"): number {
  switch (metric) {
    case "clicks": return toNum(row.clicks);
    case "purchases": return breakdownPurchases(row, conversionEvent);
    default: return toNum(row.spend);
  }
}

async function fetchMetaBreakdown(ctx: ResolveContext, accountId: string, breakdowns: string) {
  // The fetched fields (spend,clicks,actions) never depend on the widget's
  // metric, so the cache key doesn't either.
  const [res, link] = await Promise.all([cachedWithMeta(
    `meta:breakdown-${breakdowns.replace(/,/g, "-")}:${accountId}:${ctx.since}_${ctx.until}`,
    () => getAccountBreakdownInsightsPaged(ctx.token, accountId, { since: ctx.since, until: ctx.until }, breakdowns),
    { ttlMs: ttlForRange({ since: ctx.since, until: ctx.until }) },
  ), readsLinkClicks(ctx)]);
  return link ? { ...res, data: { ...res.data, data: res.data.data.map(linkClickRow) } } : res;
}

async function resolveDemographics(cfg: Record<string, unknown>, ctx: ResolveContext) {
  if (!ctx.binding.metaAccountId) throw issue("Compte Meta requis");
  const metric = String(cfg.metric ?? "spend");
  const { data: paged, fetchedAt } = await fetchMetaBreakdown(ctx, ctx.binding.metaAccountId, "age,gender");

  const byKey = new Map<string, { age: string; gender: string; value: number }>();
  for (const r of paged.data) {
    const age = String(r.age ?? "unknown");
    const gender = String(r.gender ?? "unknown");
    const key = `${age}|${gender}`;
    const entry = byKey.get(key) ?? { age, gender, value: 0 };
    entry.value += breakdownMetricValue(r, metric, ctx.conversionEvent);
    byKey.set(key, entry);
  }
  const out = [...byKey.values()]
    .map((e) => ({ ...e, value: Math.round(e.value * 100) / 100 }))
    .sort((a, b) => b.value - a.value);
  return { metric, rows: out, truncated: paged.truncated, fetchedAt, ...(ctx.currency ? { currency: ctx.currency } : {}) };
}

async function fetchGoogleDeviceRows(
  customerId: string,
  since: string,
  until: string,
): Promise<Array<Record<string, unknown>>> {
  const query = `SELECT segments.device, metrics.cost_micros, metrics.clicks, metrics.conversions
    FROM campaign
    WHERE segments.date BETWEEN '${since}' AND '${until}'`;
  return cached(
    `google:device:${customerId}:${since}_${until}`,
    async () => {
      const raw = await relayDirectTool("mcp-google-ads.Custom_GAQL_Query", {
        input: JSON.stringify({ customer_id: customerId, gaql_query: query.replace(/\s+/g, " ") }),
      }, 20000);
      return extractRows(raw);
    },
    { ttlMs: ttlForRange({ since, until }) },
  );
}

interface GeoDeviceRow { key: string; spend: number; clicks: number; conversions: number }

function roundGeoDeviceRows(byKey: Map<string, GeoDeviceRow>): GeoDeviceRow[] {
  return [...byKey.values()]
    .map((e) => ({
      key: e.key,
      spend: Math.round(e.spend * 100) / 100,
      clicks: Math.round(e.clicks),
      conversions: Math.round(e.conversions * 10) / 10,
    }))
    .sort((a, b) => b.spend - a.spend);
}

async function resolveGeoDevice(cfg: Record<string, unknown>, ctx: ResolveContext) {
  const source = String(cfg.source ?? "meta");
  const dimension = String(cfg.dimension ?? "device");

  if (source === "google") {
    if (!ctx.binding.googleCustomerId) throw issue("Aucun compte Google Ads autorisé pour ce dashboard");
    if (dimension !== "device") throw issue("La source google ne supporte que dimension=device (répartition pays indisponible)");
    const rows = await fetchGoogleDeviceRows(ctx.binding.googleCustomerId, ctx.since, ctx.until);
    const byKey = new Map<string, GeoDeviceRow>();
    for (const row of rows) {
      const seg = ((row.segments as Record<string, unknown>) ?? row) as Record<string, unknown>;
      const m = ((row.metrics as Record<string, unknown>) ?? row) as Record<string, unknown>;
      const key = String(seg.device ?? "UNKNOWN").toLowerCase();
      const e = byKey.get(key) ?? { key, spend: 0, clicks: 0, conversions: 0 };
      e.spend += costFrom(m);
      e.clicks += toNum(m.clicks);
      e.conversions += toNum(m.conversions);
      byKey.set(key, e);
    }
    return { dimension, source, rows: roundGeoDeviceRows(byKey) };
  }

  if (!ctx.binding.metaAccountId) throw issue("Aucun compte Meta autorisé pour ce dashboard");
  const breakdown = dimension === "country" ? "country" : "device_platform";
  const { data: paged, fetchedAt } = await fetchMetaBreakdown(ctx, ctx.binding.metaAccountId, breakdown);
  const byKey = new Map<string, GeoDeviceRow>();
  for (const r of paged.data) {
    const key = String((dimension === "country" ? r.country : r.device_platform) ?? "unknown");
    const e = byKey.get(key) ?? { key, spend: 0, clicks: 0, conversions: 0 };
    e.spend += toNum(r.spend);
    e.clicks += toNum(r.clicks);
    e.conversions += breakdownPurchases(r, ctx.conversionEvent);
    byKey.set(key, e);
  }
  return { dimension, source, rows: roundGeoDeviceRows(byKey), truncated: paged.truncated, fetchedAt, ...(ctx.currency ? { currency: ctx.currency } : {}) };
}

// ── Alerts ───────────────────────────────────────────────────────────────────

async function resolveAlerts(cfg: Record<string, unknown>, ctx: ResolveContext) {
  const limit = Math.min(Math.max(Number(cfg.limit ?? 5) || 5, 1), 20);
  // AlertEvent.clientId stores the ad-account id; Meta ids appear with or
  // without the act_ prefix depending on which scan wrote the event.
  const clientIds: string[] = [];
  if (ctx.binding.metaAccountId) {
    clientIds.push(ctx.binding.metaAccountId, `act_${ctx.binding.metaAccountId}`);
  }
  if (ctx.binding.googleCustomerId) clientIds.push(ctx.binding.googleCustomerId);
  clientIds.push(...ctx.binding.tiktokAdvertiserIds);
  if (clientIds.length === 0) throw issue("Aucun compte lié à ce dashboard");

  const events = await prisma.alertEvent.findMany({
    where: { clientId: { in: clientIds } },
    orderBy: { triggeredAt: "desc" },
    take: limit,
  });
  return {
    events: events.map((e) => ({
      id: e.id,
      accountId: e.clientId,
      metric: e.metric,
      value: e.value,
      threshold: e.threshold,
      message: e.message,
      acknowledged: e.acknowledged,
      triggeredAt: e.triggeredAt.toISOString(),
    })),
    // Money metrics (spend / cpa / cpc thresholds) are rendered in this currency.
    ...(ctx.currency ? { currency: ctx.currency } : {}),
  };
}

// ── CRM (HubSpot) ────────────────────────────────────────────────────────────

export interface CrmLoaded {
  snapshot: CrmSnapshot & { cached: boolean };
  spend: CrmSpendByPlatform;
  spendByCampaign: CrmSpendByCampaign[];
  /** Best-effort ad-side problems (spend / campaigns unavailable) — surfaced as warnings. */
  warnings: string[];
  /** Dashboard whose HubSpot source served the snapshot. */
  sourceDashboardId: string;
}

const hubspotErrMsg = (e: unknown) => (isHubspotApiError(e) ? e.userMessage() : errMsg(e));

/** First dashboard (in the given order) that has a HubSpot source with a token, or null. */
export async function findHubspotSourceDashboard(dashboardIds: string[]): Promise<string | null> {
  const ids = [...new Set(dashboardIds.filter(Boolean))];
  if (ids.length === 0) return null;
  const rows = await prisma.dashboardSource.findMany({
    where: { kind: "hubspot", dashboardId: { in: ids }, secretEnc: { not: null } },
    select: { dashboardId: true },
  });
  const has = new Set(rows.map((r) => r.dashboardId));
  return ids.find((id) => has.has(id)) ?? null;
}

/** Ad-side inputs of the CRM view: spend per platform + campaign names/spend (all cached, best effort). */
async function loadAdSideForCrm(ctx: ResolveContext): Promise<{ spend: CrmSpendByPlatform; known: KnownCampaign[]; spendByCampaign: CrmSpendByCampaign[]; warnings: string[] }> {
  const warnings: string[] = [];
  const known: KnownCampaign[] = [];
  const spendByCampaign: CrmSpendByCampaign[] = [];
  const spend: CrmSpendByPlatform = { meta: null, google: null, currency: null };

  const [metaAcc, metaCamp, googleCamp] = await Promise.allSettled([
    ctx.binding.metaAccountId
      ? metaAccountInsight(ctx, ctx.binding.metaAccountId, { since: ctx.since, until: ctx.until })
      : Promise.resolve(null),
    ctx.binding.metaAccountId ? fetchMetaCampaignRows(ctx, ctx.binding.metaAccountId) : Promise.resolve(null),
    ctx.binding.googleCustomerId ? fetchGoogleCampaignRows(ctx.binding.googleCustomerId, ctx.since, ctx.until) : Promise.resolve(null),
  ]);

  if (metaAcc.status === "fulfilled") {
    if (metaAcc.value) {
      spend.meta = toNum(metaAcc.value.data.spend);
      spend.currency = metaAcc.value.data.currency ?? ctx.currency ?? null;
    }
  } else {
    warnings.push(`Dépense Meta indisponible : ${errMsg(metaAcc.reason)}`);
  }
  if (metaCamp.status === "fulfilled") {
    for (const r of metaCamp.value?.data.data ?? []) {
      if (!r.campaign_name) continue;
      known.push({ platform: "meta", id: String(r.campaign_id ?? ""), name: r.campaign_name });
      spendByCampaign.push({ platform: "meta", name: r.campaign_name, spend: toNum(r.spend) });
    }
  } else {
    warnings.push(`Campagnes Meta indisponibles : ${errMsg(metaCamp.reason)}`);
  }
  if (googleCamp.status === "fulfilled") {
    if (googleCamp.value) {
      const totals = googleTotals(googleCamp.value);
      spend.google = totals.spend;
      if (!spend.currency) spend.currency = totals.currency;
      for (const row of googleCamp.value) {
        const c = (row.campaign as Record<string, unknown>) ?? row;
        const m = (row.metrics as Record<string, unknown>) ?? row;
        const name = c.name ?? c.campaign_name;
        if (typeof name !== "string" || !name) continue;
        known.push({ platform: "google", id: String(c.id ?? ""), name });
        spendByCampaign.push({ platform: "google", name, spend: costFrom(m) });
      }
    }
  } else {
    warnings.push(`Dépense Google indisponible : ${errMsg(googleCamp.reason)}`);
  }
  return { spend, known, spendByCampaign, warnings };
}

async function loadCrm(ctx: ResolveContext): Promise<CrmLoaded> {
  // Source: the dashboard itself first, then a duplicate of the same client.
  let source: Awaited<ReturnType<typeof getHubspotSource>> = null;
  let sourceDashboardId = ctx.dashboardId;
  for (const id of [ctx.dashboardId, ...ctx.sourceDashboardIds.filter((x) => x !== ctx.dashboardId)]) {
    source = await getHubspotSource(id);
    if (source) { sourceDashboardId = id; break; }
  }
  if (!source) throw issue("Aucune source HubSpot connectée");
  if (source.ref.status === "disabled") throw issue("Source HubSpot désactivée");

  const ad = await loadAdSideForCrm(ctx);
  let snapshot: CrmSnapshot & { cached: boolean };
  try {
    snapshot = await getCrmSnapshotCached({
      dashboardId: sourceDashboardId,
      token: source.token,
      since: ctx.since,
      until: ctx.until,
      config: source.config,
      knownCampaigns: ad.known,
      tz: ctx.timezone,
    });
  } catch (e) {
    const message = hubspotErrMsg(e);
    if (source.ref.id) await markSourceSync(source.ref.id, { ok: false, error: message });
    throw issue(message);
  }
  if (!snapshot.cached && source.ref.id) await markSourceSync(source.ref.id, { ok: true });
  return { snapshot, spend: ad.spend, spendByCampaign: ad.spendByCampaign, warnings: ad.warnings, sourceDashboardId };
}

/** Memoised per resolve: both CRM widgets (and the report / portfolio) share one load. */
function crmOf(ctx: ResolveContext): Promise<CrmLoaded> {
  if (!ctx.crm) ctx.crm = loadCrm(ctx);
  return ctx.crm;
}

function crmView(loaded: CrmLoaded, limit?: number): CrmView {
  const view = buildCrmView(loaded.snapshot, loaded.spend, loaded.spendByCampaign, { limit });
  if (loaded.warnings.length) {
    view.funnel.warnings.push(...loaded.warnings);
    view.attribution.warnings.push(...loaded.warnings);
  }
  return view;
}

async function resolveCrmFunnel(_cfg: Record<string, unknown>, ctx: ResolveContext) {
  return crmView(await crmOf(ctx)).funnel;
}

async function resolveCrmAttribution(cfg: Record<string, unknown>, ctx: ResolveContext) {
  const limit = Math.min(Math.max(Number(cfg.limit ?? 10) || 10, 1), 50);
  return crmView(await crmOf(ctx), limit).attribution;
}

/**
 * CRM snapshot + ad spend for a dashboard, outside the widget grid (portfolio).
 * Returns null when no dashboard of the list has a HubSpot source; throws a
 * readable error (HubSpot userMessage / widget issue) otherwise.
 */
export async function loadDashboardCrm(
  dashboard: { id: string; userId: string; metaAccountId: string | null; googleCustomerId: string | null; sourceDashboardIds?: string[] },
  since: string,
  until: string,
  opts: { limit?: number } = {},
): Promise<CrmView | null> {
  const ids = [dashboard.id, ...(dashboard.sourceDashboardIds ?? [])];
  const sourceDashboardId = await findHubspotSourceDashboard(ids);
  if (!sourceDashboardId) return null;
  const ctx = await buildResolveContext(dashboard, since, until, null);
  return crmView(await crmOf(ctx), opts.limit);
}

// ── Meta actions ─────────────────────────────────────────────────────────────

/** Names are only fetched when one of `types` is a custom conversion: the call
 *  is best effort, and under Meta rate limiting its retries cost seconds. */
function customNamesOf(ctx: ResolveContext, types: string[]): Promise<Record<string, string>> {
  const accountId = ctx.binding.metaAccountId;
  if (!accountId || !needsCustomNames(types)) return Promise.resolve({});
  if (!ctx.customNames.promise) {
    ctx.customNames.promise = cached(
      `meta:custom-conversions:${accountId}`,
      () => getCustomConversionNames(ctx.token, accountId),
      { ttlMs: 24 * 60 * 60 * 1000 },
    ).catch(() => ({}));
  }
  return ctx.customNames.promise;
}

async function resolveMetaActions(cfg: Record<string, unknown>, ctx: ResolveContext) {
  if (!ctx.binding.metaAccountId) throw issue("Aucun compte Meta autorisé pour ce dashboard");
  const only = Array.isArray(cfg.actions) ? (cfg.actions as unknown[]).map(String).slice(0, META_ACTIONS_MAX) : [];
  const limit = Math.min(Math.max(Number(cfg.limit ?? 15) || 15, 1), 50);
  const accountId = ctx.binding.metaAccountId;

  const { data: insight, fetchedAt } = await metaAccountInsight(ctx, accountId, { since: ctx.since, until: ctx.until });
  let rows = summarizeMetaActions(insight, only);
  if (only.length === 0) rows = rows.slice(0, limit);
  const names = await customNamesOf(ctx, rows.map((r) => r.actionType));

  // Comparison — best effort, like the KPI widget.
  let prevCounts: Map<string, number> | null = null;
  if (ctx.compare) {
    try {
      const { data: prev } = await metaAccountInsight(ctx, accountId, { since: ctx.compare.since, until: ctx.compare.until });
      prevCounts = new Map(summarizeMetaActions(prev, rows.map((r) => r.actionType)).map((r) => [r.actionType, r.count]));
    } catch { /* comparison optional */ }
  }

  const round2 = (v: number) => Math.round(v * 100) / 100;
  return {
    rows: rows.map((r) => {
      const previous = prevCounts?.get(r.actionType) ?? null;
      return {
        actionType: r.actionType,
        label: metaActionLabel(r.actionType, names),
        count: round2(r.count),
        costPer: r.costPer === null ? null : round2(r.costPer),
        value: r.value === null ? null : round2(r.value),
        previous,
        deltaPct: previous !== null && previous > 0 ? Math.round(((r.count - previous) / previous) * 1000) / 10 : null,
      };
    }),
    spend: round2(toNum(insight.spend)),
    compareKind: prevCounts ? ctx.compare?.kind ?? null : null,
    fetchedAt,
    ...((insight.currency ?? ctx.currency) ? { currency: insight.currency ?? ctx.currency } : {}),
  };
}

/**
 * Action types present on the dashboard's Meta account over a window, for the
 * editor's conversion picker. Staff-only callers; ACL enforced by resolveBinding.
 */
export async function listDashboardMetaActions(
  dashboard: ResolvableDashboard,
  since: string,
  until: string,
): Promise<{ accountDefault: string; accountDefaultLabel: string; actions: Array<{ actionType: string; label: string; count: number }> }> {
  const ctx = await buildResolveContext(dashboard, since, until, null);
  if (!ctx.binding.metaAccountId) throw issue("Aucun compte Meta lié à ce dashboard");
  const { data: insight } = await metaAccountInsight(ctx, ctx.binding.metaAccountId, { since, until });
  const rows = summarizeMetaActions(insight);
  const names = await customNamesOf(ctx, [ctx.conversionEvent, ...rows.map((r) => r.actionType)]);
  return {
    accountDefault: ctx.conversionEvent,
    accountDefaultLabel: conversionEventLabel(ctx.conversionEvent, names),
    actions: rows.map((r) => ({
      actionType: r.actionType,
      label: metaActionLabel(r.actionType, names),
      count: Math.round(r.count * 100) / 100,
    })),
  };
}

/**
 * What a consultant can pick when writing the dashboard's metrics: the Google
 * conversion actions of the account and the Meta actions seen over the last
 * 30 days. Best effort — a platform that does not answer gives an empty list.
 */
export async function listDashboardConversionCatalog(dashboard: ResolvableDashboard): Promise<{
  googleActions: Array<{ id: string; name: string; category: string }>;
  metaActions: Array<{ actionType: string; label: string }>;
}> {
  const range = lastFullDays(30);
  const ctx = await buildResolveContext(dashboard, range.since, range.until, null);
  const google = async () => {
    if (!ctx.binding.googleCustomerId) return [];
    const rows = await gaqlRows(ctx.binding.googleCustomerId, "conversion-actions",
      "SELECT conversion_action.id, conversion_action.name, conversion_action.category FROM conversion_action WHERE conversion_action.status = 'ENABLED'", range.until, range.until);
    return rows.map((r) => {
      const a = (r.conversionAction ?? r.conversion_action ?? {}) as Record<string, unknown>;
      return { id: String(a.id ?? ""), name: String(a.name ?? ""), category: String(a.category ?? "") };
    }).filter((a) => a.id && a.name).sort((a, b) => a.name.localeCompare(b.name));
  };
  const meta = async () => {
    if (!ctx.binding.metaAccountId) return [];
    const { data: insight } = await metaAccountInsight(ctx, ctx.binding.metaAccountId, range);
    const rows = summarizeMetaActions(insight);
    const names = await customNamesOf(ctx, rows.map((r) => r.actionType));
    return rows.map((r) => ({ actionType: r.actionType, label: metaActionLabel(r.actionType, names) }));
  };
  const [g, m] = await Promise.allSettled([google(), meta()]);
  return { googleActions: g.status === "fulfilled" ? g.value : [], metaActions: m.status === "fulfilled" ? m.value : [] };
}

async function resolveWidgetData(
  type: string,
  cfg: Record<string, unknown>,
  ctx: ResolveContext,
): Promise<unknown> {
  // Per-widget conversion action overrides the account setting, on a shallow
  // copy of the context (its memo holders stay shared with other widgets).
  if (typeof cfg.conversionEvent === "string" && cfg.conversionEvent && (CONVERSION_WIDGET_TYPES as readonly string[]).includes(type)) {
    ctx = { ...ctx, conversionEvent: cfg.conversionEvent };
  }
  switch (type as WidgetType) {
    case "kpi": return resolveKpi(cfg, ctx);
    case "platform_table": return resolvePlatformTable(cfg, ctx);
    case "timeseries": return resolveTimeseries(cfg, ctx);
    case "table": return resolveTable(cfg, ctx);
    case "top_creatives": return resolveTopCreatives(cfg, ctx);
    case "ab_tests": return resolveAbTests(cfg, ctx);
    case "pacing": return resolvePacing(cfg, ctx);
    case "funnel": return resolveFunnel(cfg, ctx);
    case "demographics": return resolveDemographics(cfg, ctx);
    case "geo_device": return resolveGeoDevice(cfg, ctx);
    case "alerts": return resolveAlerts(cfg, ctx);
    case "crm_funnel": return resolveCrmFunnel(cfg, ctx);
    case "crm_attribution": return resolveCrmAttribution(cfg, ctx);
    case "meta_actions": return resolveMetaActions(cfg, ctx);
    case "segment_table": return resolveSegmentTable(cfg, ctx);
    case "custom_kpi": return resolveCustomKpi(cfg, ctx);
    case "custom_timeseries": return resolveCustomTimeseries(cfg, ctx);
    case "ga4_kpi": return resolveGa4Kpi(cfg, ctx);
    case "ga4_timeseries": return resolveGa4Timeseries(cfg, ctx);
    case "ga4_table": return resolveGa4Table(cfg, ctx);
    case "text": return { markdown: String(cfg.markdown ?? "") };
    default: throw issue(`Type inconnu: ${type}`);
  }
}

// ---------------------------------------------------------------------------
// The dashboard's own definitions: segments and custom metrics
// ---------------------------------------------------------------------------

async function definitionsOf(ctx: ResolveContext): Promise<DashboardDefinitions> {
  if (!ctx.defs.promise) {
    ctx.defs.promise = prisma.dashboard
      .findUnique({ where: { id: ctx.dashboardId }, select: { definitions: true, kind: true } })
      .then((d) => {
        const { extraAccounts, ...defs } = parseDefinitions(d?.definitions ?? "{}");
        // Extra accounts are a consultant's working view: never on a dashboard a client may open.
        return d?.kind === "consultant" && extraAccounts ? { ...defs, extraAccounts } : defs;
      });
  }
  return ctx.defs.promise;
}

async function gaqlRows(customerId: string, key: string, query: string, since: string, until: string): Promise<Array<Record<string, unknown>>> {
  return cached(
    `google:${key}:${customerId}:${since}_${until}`,
    async () => extractRows(await relayDirectTool("mcp-google-ads.Custom_GAQL_Query", {
      input: JSON.stringify({ customer_id: customerId, gaql_query: query.replace(/\s+/g, " ") }),
    }, 30000)),
    { ttlMs: ttlForRange({ since, until }) },
  );
}

/** Each conversion action with its name and category, « conversions » and « all conversions » (secondary actions included). */
const ACTION_FIELDS = "segments.conversion_action, segments.conversion_action_name, segments.conversion_action_category, metrics.conversions, metrics.conversions_value, metrics.all_conversions, metrics.all_conversions_value";

/**
 * Google rows with the conversions of each action. At ad group level when a
 * segment reads ad group names; campaigns without ad groups (Performance Max)
 * are then added from the campaign level so their spend is not lost.
 */
async function googleCustomRowsFor(customerId: string, since: string, until: string, adGroupLevel: boolean): Promise<CustomRow[]> {
  const where = `WHERE segments.date BETWEEN '${since}' AND '${until}'`;
  const read = async (level: "campaign" | "ad_group") => {
    const names = level === "ad_group" ? "campaign.id, campaign.name, ad_group.id, ad_group.name" : "campaign.id, campaign.name";
    const [metrics, actions] = await Promise.all([
      gaqlRows(customerId, `custom:${level}:metrics`, `SELECT ${names}, metrics.cost_micros, metrics.clicks, metrics.impressions, metrics.conversions FROM ${level} ${where} AND metrics.impressions > 0`, since, until),
      gaqlRows(customerId, `custom:${level}:actions2`, `SELECT ${names}, ${ACTION_FIELDS} FROM ${level} ${where} AND metrics.all_conversions > 0`, since, until),
    ]);
    return { metrics, actions };
  };
  const campaigns = await read("campaign");
  if (!adGroupLevel) return googleCustomRows(campaigns.metrics, campaigns.actions);
  const groups = await read("ad_group");
  const idOf = (r: Record<string, unknown>) => String((r.campaign as Record<string, unknown> | undefined)?.id ?? "");
  const covered = new Set(groups.metrics.map(idOf));
  const rest = (rows: Array<Record<string, unknown>>) => rows.filter((r) => !covered.has(idOf(r)));
  return [...googleCustomRows(groups.metrics, groups.actions), ...googleCustomRows(rest(campaigns.metrics), rest(campaigns.actions))];
}

interface CustomLoad { rows: CustomRow[]; errors: string[]; currency: string | null }

/** The widget's `where` conditions (already validated by lib/dashboard-types). */
const whereOf = (cfg: Record<string, unknown>): RowWhere[] | undefined => (Array.isArray(cfg.where) && cfg.where.length ? (cfg.where as RowWhere[]) : undefined);

/** The Meta and Google accounts the custom figures read: the dashboard's own, then the definitions' extra ones (consultant dashboards). */
function customAccounts(ctx: ResolveContext, defs: DashboardDefinitions): { meta: string[]; google: string[] } {
  const list = (own: string | null, extra: string[] | undefined) => [...new Set([...(own ? [own.replace(/^act_/, "")] : []), ...(extra ?? [])])];
  return { meta: list(ctx.binding.metaAccountId, defs.extraAccounts?.meta), google: list(ctx.binding.googleCustomerId, defs.extraAccounts?.google) };
}

/**
 * TikTok advertisers that enter the custom figures: all of them when their
 * currency is the dashboard's (two currencies are never summed), none otherwise — and it is said.
 */
function tiktokForCustom(ctx: ResolveContext): { ids: string[]; skipped: string | null } {
  const ids = ctx.binding.tiktokAdvertiserIds;
  if (!ids.length) return { ids: [], skipped: null };
  const own = ctx.binding.tiktokCurrency;
  if (ctx.currency && own && own !== ctx.currency) return { ids: [], skipped: `TikTok est en ${own}, le dashboard en ${ctx.currency} : ses chiffres ne sont pas comptés ici` };
  return { ids, skipped: null };
}

/** Campaign rows of every bound platform that the definitions can read (Meta, Google). */
async function loadCustomRows(ctx: ResolveContext, since: string, until: string, opts: { googleAdGroups: boolean; platforms?: string[]; metaAds?: boolean }): Promise<CustomLoad> {
  const defs = await definitionsOf(ctx);
  const { metaWindows: windows, metaClicks } = defs;
  const linkClicks = metaClicks === "link";
  const rows: CustomRow[] = [];
  const errors: string[] = [];
  const wants = (p: string) => !opts.platforms || opts.platforms.includes(p);
  const jobs: Array<Promise<void>> = [];
  const accounts = customAccounts(ctx, defs);
  for (const customerId of wants("google") ? accounts.google : []) {
    jobs.push(googleCustomRowsFor(customerId, since, until, opts.googleAdGroups)
      .then((r) => { rows.push(...r.map((row) => ({ ...row, account: customerId }))); })
      .catch((e) => { errors.push(`Google ${accounts.google.length > 1 ? `${customerId} ` : ""}: ${errMsg(e)}`); }));
  }
  for (const accountId of wants("meta") ? accounts.meta : []) {
    // Asked-for attribution windows change what Meta answers: their own cache entry.
    // Ad level (ad set and ad names) only when a grouping or a filter reads them: it is a heavier read.
    jobs.push((opts.metaAds
      ? cachedWithMeta(
        `meta:ads:${accountId}:${since}_${until}${windows ? `:w=${windows.join("+")}` : ""}`,
        () => getAdInsightsPaged(ctx.token, accountId, { since, until }, windows ? { attributionWindows: windows } : {}),
        { ttlMs: ttlForRange({ since, until }) },
      ).then((res) => ({ data: { data: res.data.data as unknown as Awaited<ReturnType<typeof getCampaignInsightsPaged>>["data"] } }))
      : cachedWithMeta(
        `meta:campaigns:${accountId}:${since}_${until}${windows ? `:w=${windows.join("+")}` : ""}`,
        () => getCampaignInsightsPaged(ctx.token, accountId, { since, until }, windows ? { attributionWindows: windows } : {}),
        { ttlMs: ttlForRange({ since, until }) },
      )
    ).then((res) => { rows.push(...metaCustomRows(res.data.data, (i) => purchasesFor(i, ctx.conversionEvent), { windows, linkClicks }).map((row) => ({ ...row, account: accountId }))); })
      .catch((e) => { errors.push(`Meta ${accounts.meta.length > 1 ? `${accountId} ` : ""}: ${errMsg(e)}`); }));
  }
  const tiktok = tiktokForCustom(ctx);
  if (tiktok.ids.length && wants("tiktok")) {
    jobs.push(tiktokCampaigns(tiktok.ids, since, until)
      .then((r) => { rows.push(...tiktokCustomRows(r)); })
      .catch((e) => { errors.push(`TikTok : ${errMsg(e)}`); }));
  }
  await Promise.all(jobs);
  if (tiktok.skipped && wants("tiktok")) errors.push(tiktok.skipped);
  if (rows.length === 0 && errors.length > 0) throw issue(errors.join(" · "));
  return { rows, errors, currency: ctx.currency ?? (tiktok.ids.length ? ctx.binding.tiktokCurrency : null) };
}

async function resolveSegmentTable(cfg: Record<string, unknown>, ctx: ResolveContext) {
  const defs = await definitionsOf(ctx);
  const segment = defs.segments.find((s) => s.id === cfg.segment);
  const builtin = !segment && isBuiltinSegment(cfg.segment) ? BUILTIN_SEGMENTS[cfg.segment] : null;
  if (!segment && !builtin) throw issue(`Segment « ${String(cfg.segment)} » introuvable dans les définitions de ce dashboard`);
  const metric = cfg.metric ? defs.metrics.find((m) => m.id === cfg.metric) ?? null : null;
  if (cfg.metric && !metric) throw issue(`Métrique « ${String(cfg.metric)} » introuvable dans les définitions de ce dashboard`);
  const platforms = typeof cfg.platform === "string" && cfg.platform ? [cfg.platform] : undefined;
  const level = levelNeeded(String(cfg.segment), defs);
  const opts = { googleAdGroups: level.adGroup, metaAds: level.adGroup || level.ad, platforms };
  const where = whereOf(cfg);
  // A filter on ad group or ad names needs that level too.
  for (const w of where ?? []) { const l = levelNeeded(w.by, defs); if (l.adGroup) { opts.googleAdGroups = true; opts.metaAds = true; } }
  if (Array.isArray(cfg.columns) || cfg.thenBy || cfg.minSpend) return resolveChosenColumns(cfg, ctx, defs, { opts, where, metric, platforms });
  const group = (rows: CustomRow[]) => { const kept = filterRows(rows, where, defs); return segment ? aggregateBySegment(kept, segment, metric) : aggregateBy(kept, builtin!.keyOf, metric); };
  const limit = Number(cfg.limit ?? 0);
  const own = ownPeriod(cfg.period, ctx.until);
  const period = own ?? { since: ctx.since, until: ctx.until };
  const current = await loadCustomRows(ctx, period.since, period.until, opts);
  let previous: CustomLoad | null = null;
  // « This month » has no comparison: the previous window of the page is another span.
  if (ctx.compare && !own) {
    try { previous = await loadCustomRows(ctx, ctx.compare.since, ctx.compare.until, opts); } catch { /* comparison is optional */ }
  }
  const cur = group(current.rows);
  const prev = previous ? group(previous.rows) : null;
  const stats = (s: { cost: number; impressions: number; clicks: number; conversions: number }) => statsFrom(s.cost, s.impressions, s.clicks, s.conversions);
  const sumAll = (m: Map<string, { cost: number; impressions: number; clicks: number; conversions: number }>) =>
    [...m.values()].reduce((t, s) => ({ cost: t.cost + s.cost, impressions: t.impressions + s.impressions, clicks: t.clicks + s.clicks, conversions: t.conversions + s.conversions }), { cost: 0, impressions: 0, clicks: 0, conversions: 0 });
  const sorted = [...cur.entries()].sort((a, b) => b[1].cost - a[1].cost);
  // With a limit, the lines beyond it are left out but the total still counts them.
  const rows: Array<Record<string, unknown>> = (limit > 0 ? sorted.slice(0, limit) : sorted)
    .map(([value, s]) => ({ platform: value, ...withDeltas(stats(s), prev?.has(value) ? stats(prev.get(value)!) : null) }));
  if (sorted.length > 1) rows.push({ platform: "Total", ...withDeltas(stats(sumAll(cur)), prev ? stats(sumAll(prev)) : null) });
  return {
    rows,
    ...(limit > 0 && sorted.length > limit ? { hiddenRows: sorted.length - limit } : {}),
    firstColumn: segment?.name ?? builtin!.name,
    conversionLabel: metric?.name ?? null,
    compareKind: ctx.compare?.kind ?? null,
    ...(current.currency ? { currency: current.currency } : {}),
    ...(current.errors.length ? { partial: true, errors: current.errors } : {}),
  };
}

/** A segment table with chosen columns, a second grouping or a minimum spend. */
async function resolveChosenColumns(
  cfg: Record<string, unknown>, ctx: ResolveContext, defs: DashboardDefinitions,
  o: { opts: Parameters<typeof loadCustomRows>[3]; where: RowWhere[] | undefined; metric: DashboardDefinitions["metrics"][number] | null; platforms?: string[] },
) {
  const first = grouping(String(cfg.segment), defs);
  const second = cfg.thenBy ? grouping(String(cfg.thenBy), defs) : null;
  if (cfg.thenBy) { const l = levelNeeded(String(cfg.thenBy), defs); if (l.adGroup || l.ad) { o.opts.googleAdGroups = true; o.opts.metaAds = true; } }
  const ids = Array.isArray(cfg.columns) ? cfg.columns.map(String) : ["cost", "impressions", "ctr", "clicks", "cpc", "cr", "conversions", "cpa"];
  const labels = (cfg.labels ?? {}) as Record<string, string>;
  const columns = ids.map((id) => {
    const c = segmentColumn(id, defs, o.metric?.name ?? null);
    if (!c) throw issue(`Colonne « ${id} » introuvable : ni une mesure, ni une métrique ou un ratio des définitions de ce dashboard`);
    return { ...c, label: labels[id] ?? c.label };
  });
  const own = ownPeriod(cfg.period, ctx.until);
  const period = own ?? { since: ctx.since, until: ctx.until };
  const current = await loadCustomRows(ctx, period.since, period.until, o.opts);
  let previous: CustomLoad | null = null;
  if (ctx.compare && !own) {
    try { previous = await loadCustomRows(ctx, ctx.compare.since, ctx.compare.until, o.opts); } catch { /* comparison is optional */ }
  }
  const table = segmentLines(current.rows, previous?.rows ?? null, {
    defs, where: o.where, metric: o.metric, first: first.keyOf, second: second?.keyOf ?? null, columns: ids,
    minSpend: Number(cfg.minSpend ?? 0), limit: Number(cfg.limit ?? 0),
  });
  return {
    ...table, columns,
    firstColumn: first.name, ...(second ? { secondColumn: second.name } : {}),
    conversionLabel: o.metric?.name ?? null,
    compareKind: ctx.compare?.kind ?? null,
    ...(current.currency ? { currency: current.currency } : {}),
    ...(current.errors.length ? { partial: true, errors: current.errors } : {}),
  };
}

function grouping(id: string, defs: DashboardDefinitions) {
  const g = groupingOf(id, defs);
  if (!g) throw issue(`Segment « ${id} » introuvable dans les définitions de ce dashboard`);
  return g;
}

/** Account-level days of every bound platform the definitions can read, with each day's events. */
async function loadCustomDays(ctx: ResolveContext, since: string, until: string, platforms?: string[]): Promise<{ days: CustomDay[]; errors: string[] }> {
  const wants = (p: string) => !platforms || platforms.includes(p);
  const defs = await definitionsOf(ctx);
  const { metaWindows: windows, metaClicks } = defs;
  const linkClicks = metaClicks === "link";
  const days: CustomDay[] = [];
  const errors: string[] = [];
  const jobs: Array<Promise<void>> = [];
  const accounts = customAccounts(ctx, defs);
  for (const customerId of wants("google") ? accounts.google : []) {
    const where = `WHERE segments.date BETWEEN '${since}' AND '${until}'`;
    jobs.push(Promise.all([
      gaqlRows(customerId, "custom:days:metrics", `SELECT segments.date, metrics.cost_micros, metrics.clicks, metrics.impressions FROM customer ${where}`, since, until),
      gaqlRows(customerId, "custom:days:actions2", `SELECT segments.date, ${ACTION_FIELDS} FROM customer ${where} AND metrics.all_conversions > 0`, since, until),
    ]).then(([metrics, actions]) => { days.push(...googleCustomDays(metrics, actions)); })
      .catch((e) => { errors.push(`Google ${accounts.google.length > 1 ? `${customerId} ` : ""}: ${errMsg(e)}`); }));
  }
  for (const accountId of wants("meta") ? accounts.meta : []) {
    jobs.push(cachedWithMeta(
      `meta:daily:${accountId}:${since}_${until}${windows ? `:w=${windows.join("+")}` : ""}`,
      () => getAccountDailyInsightsPaged(ctx.token, `act_${accountId}`, { since, until }, windows ? { attributionWindows: windows } : {}),
      { ttlMs: ttlForRange({ since, until }) },
    ).then((res) => { days.push(...metaCustomDays(res.data.data, { windows, linkClicks })); })
      .catch((e) => { errors.push(`Meta ${accounts.meta.length > 1 ? `${accountId} ` : ""}: ${errMsg(e)}`); }));
  }
  const tiktok = tiktokForCustom(ctx);
  if (tiktok.ids.length && wants("tiktok")) {
    jobs.push(tiktokDaily(tiktok.ids, since, until)
      .then((r) => { days.push(...tiktokCustomDays(r)); })
      .catch((e) => { errors.push(`TikTok : ${errMsg(e)}`); }));
  }
  await Promise.all(jobs);
  if (tiktok.skipped && wants("tiktok")) errors.push(tiktok.skipped);
  if (days.length === 0 && errors.length > 0) throw issue(errors.join(" · "));
  return { days, errors };
}

/** A custom metric over time: by day over the period, or by week over the last N weeks ending with the period. */
async function resolveCustomTimeseries(cfg: Record<string, unknown>, ctx: ResolveContext) {
  const defs = await definitionsOf(ctx);
  const id = String(cfg.metric);
  const weeks = Number(cfg.weeks ?? 0);
  const range = weeks > 0 ? weeksRange(ctx.until, weeks) : { since: ctx.since, until: ctx.until };
  const platforms = typeof cfg.platform === "string" && cfg.platform ? [cfg.platform] : undefined;
  const where = whereOf(cfg);
  let loaded: { errors: string[] };
  let series: ReturnType<typeof customSeries>;
  if (where && weeks > 0) {
    // Filtered curve: the days are read at account level (no campaign name), so each week is read as campaign rows and filtered.
    const googleAdGroups = where.some((w) => levelNeeded(w.by, defs).adGroup);
    const errors = new Set<string>();
    const points: Array<{ date: string; value: number }> = [];
    let field: CustomField | null = null;
    for (const week of weeksOf(range)) {
      const l = await loadCustomRows(ctx, week.since, week.until, { googleAdGroups, metaAds: googleAdGroups, platforms });
      l.errors.forEach((e) => errors.add(e));
      const found = customValue(id, defs, customTotals(filterRows(l.rows, where, defs), defs));
      if (!found) throw issue(`Métrique « ${id} » introuvable dans les définitions de ce dashboard`);
      field = found.field;
      points.push({ date: weekStart(week.since), value: Math.round(found.value * 100) / 100 });
    }
    loaded = { errors: [...errors] };
    series = field ? { field, points } : null;
  } else {
    const days = await loadCustomDays(ctx, range.since, range.until, platforms);
    loaded = days;
    series = customSeries(days.days, defs, id, range, weeks > 0 ? "week" : "day");
  }
  if (!series) throw issue(`Métrique « ${id} » introuvable dans les définitions de ce dashboard`);
  return {
    metric: id, name: series.field.name, unit: series.field.unit as CustomUnit,
    by: weeks > 0 ? "week" : "day", weeks: weeks > 0 ? weeks : null,
    since: range.since, until: range.until,
    points: series.points,
    platforms: platforms ?? (series.field.kind === "base" ? [] : metricPlatforms(id, defs)),
    ...(ctx.currency ? { currency: ctx.currency } : {}),
    ...(loaded.errors.length ? { partial: true, errors: loaded.errors } : {}),
  };
}

async function resolveCustomKpi(cfg: Record<string, unknown>, ctx: ResolveContext) {
  const defs = await definitionsOf(ctx);
  const id = String(cfg.metric);
  const platforms = typeof cfg.platform === "string" && cfg.platform ? [cfg.platform] : undefined;
  const where = whereOf(cfg);
  const googleAdGroups = !!where?.some((w) => levelNeeded(w.by, defs).adGroup);
  const load = async (since: string, until: string) => {
    const l = await loadCustomRows(ctx, since, until, { googleAdGroups, metaAds: googleAdGroups, platforms });
    return { ...l, found: customValue(id, defs, customTotals(filterRows(l.rows, where, defs), defs)) };
  };
  const own = ownPeriod(cfg.period, ctx.until);
  const period = own ?? { since: ctx.since, until: ctx.until };
  const current = await load(period.since, period.until);
  if (!current.found) throw issue(`Métrique « ${id} » introuvable dans les définitions de ce dashboard`);
  let previous: number | null = null;
  let deltaPct: number | null = null;
  if (ctx.compare && !own) {
    try {
      previous = (await load(ctx.compare.since, ctx.compare.until)).found?.value ?? null;
      if (previous !== null && previous > 0) deltaPct = Math.round(((current.found.value - previous) / previous) * 1000) / 10;
    } catch { /* comparison is optional */ }
  }
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    metric: id, name: current.found.field.name, unit: current.found.field.unit as CustomUnit,
    value: round(current.found.value), previous: previous === null ? null : round(previous), deltaPct,
    compareKind: ctx.compare?.kind ?? null, compareSince: ctx.compare?.since ?? null, compareUntil: ctx.compare?.until ?? null,
    platforms: platforms ?? metricPlatforms(id, defs),
    ...(own ? { period: String(cfg.period), since: period.since, until: period.until } : {}),
    ...(current.currency ? { currency: current.currency } : {}),
    ...(current.errors.length ? { partial: true, errors: current.errors } : {}),
  };
}

// ---------------------------------------------------------------------------
// Google Analytics 4 (site figures, read through lib/ga4.ts)
// ---------------------------------------------------------------------------

async function ga4PropertyOf(ctx: ResolveContext): Promise<Ga4Property> {
  if (!ctx.ga4.promise) {
    ctx.ga4.promise = (async () => {
      for (const id of [ctx.dashboardId, ...ctx.sourceDashboardIds.filter((x) => x !== ctx.dashboardId)]) {
        const property = await getDashboardGa4Property(id);
        if (property) return property;
      }
      return null;
    })();
  }
  const property = await ctx.ga4.promise;
  if (!property) throw issue("Aucune propriété GA4 rattachée à ce dashboard (Réglages du dashboard → Propriété GA4)");
  return property;
}

async function ga4Total(property: Ga4Property, metric: Ga4MetricId, since: string, until: string): Promise<{ value: number; fetchedAt: string }> {
  const report = await runGa4Report({ propertyId: property.id, since, until, metrics: [metric] }, property.timeZone);
  return { value: ga4Display(metric, report.rows[0]?.metrics[0] ?? 0), fetchedAt: report.fetchedAt };
}

async function resolveGa4Kpi(cfg: Record<string, unknown>, ctx: ResolveContext): Promise<Ga4KpiData> {
  const metric = cfg.metric as Ga4MetricId;
  const property = await ga4PropertyOf(ctx);
  const current = await ga4Total(property, metric, ctx.since, ctx.until);
  let previous: number | null = null;
  let deltaPct: number | null = null;
  if (ctx.compare) {
    try {
      previous = (await ga4Total(property, metric, ctx.compare.since, ctx.compare.until)).value;
      if (previous > 0) deltaPct = Math.round(((current.value - previous) / previous) * 1000) / 10;
    } catch { /* comparison is optional */ }
  }
  return {
    metric, value: current.value, previous, deltaPct,
    compareKind: previous === null ? null : ctx.compare?.kind ?? null,
    compareSince: ctx.compare?.since ?? null, compareUntil: ctx.compare?.until ?? null,
    currency: property.currency, property: property.name, fetchedAt: current.fetchedAt,
  };
}

async function resolveGa4Timeseries(cfg: Record<string, unknown>, ctx: ResolveContext): Promise<Ga4TimeseriesData> {
  const metric = cfg.metric as Ga4MetricId;
  const property = await ga4PropertyOf(ctx);
  const report = await runGa4Report({ propertyId: property.id, since: ctx.since, until: ctx.until, metrics: [metric], dimension: "date" }, property.timeZone);
  const points = report.rows
    .map((r) => ({ date: ga4Date(r.dimensions[0] ?? ""), value: ga4Display(metric, r.metrics[0] ?? 0) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return { metric, points, currency: property.currency, property: property.name };
}

async function resolveGa4Table(cfg: Record<string, unknown>, ctx: ResolveContext): Promise<Ga4TableData> {
  const dimension = cfg.dimension as Ga4DimensionId;
  const property = await ga4PropertyOf(ctx);
  const report = await runGa4Report(
    { propertyId: property.id, since: ctx.since, until: ctx.until, metrics: GA4_TABLE_METRICS, dimension, limit: Number(cfg.limit ?? 10) },
    property.timeZone,
  );
  const rows = report.rows.map((r) => {
    const row = { label: r.dimensions[0] || "(non défini)" } as Ga4TableData["rows"][number];
    GA4_TABLE_METRICS.forEach((m, i) => { row[m] = ga4Display(m, r.metrics[i] ?? 0); });
    return row;
  });
  return { dimension, rows, total: report.rowCount, currency: property.currency, property: property.name };
}

export interface ResolvableDashboard {
  id: string;
  userId: string;
  metaAccountId: string | null;
  googleCustomerId: string | null;
  /** Other dashboards of the same client whose HubSpot source may serve the CRM widgets. */
  sourceDashboardIds?: string[];
  /** TikTok advertisers when the caller already loaded them (a client's merged dashboards); else read from the dashboard's sources. */
  tiktokAccounts?: TikTokBoundAccount[];
}

async function buildResolveContext(
  dashboard: ResolvableDashboard,
  since: string,
  until: string,
  compare: CompareRange | null | undefined,
): Promise<ResolveContext> {
  if (!DATE_RE.test(since) || !DATE_RE.test(until)) {
    throw new Error("since/until must be YYYY-MM-DD");
  }
  const binding = await resolveBinding(dashboard.userId, dashboard);
  const token = getMetaSystemToken();
  // Per-account profile: AOV (null = not configured → revenue unavailable),
  // currency/timezone from the Meta profile, conversion event for CPA/CR.
  const profile = binding.metaAccountId
    ? await getAccountProfileSettings("meta", binding.metaAccountId)
    : { aov: null, currency: null, timezone: null, conversionEvent: "purchase" };
  // TikTok alone: its currency and timezone are the dashboard's.
  const tiktokOnly = !binding.metaAccountId && !binding.googleCustomerId;
  // undefined = default (previous window of equal length); null = disabled
  const effectiveCompare: CompareRange | null =
    compare === undefined ? { ...prevRange(since, until), kind: "prev" } : compare;
  return {
    hookMode: await readHookMode(),
    binding, ownerId: dashboard.userId, since, until, token,
    dashboardId: dashboard.id,
    sourceDashboardIds: dashboard.sourceDashboardIds ?? [],
    timezone: profile.timezone ?? (tiktokOnly ? binding.tiktokTimezone : null),
    aov: profile.aov,
    currency: profile.currency ?? (tiktokOnly ? binding.tiktokCurrency : null),
    conversionEvent: profile.conversionEvent,
    compare: effectiveCompare,
    customNames: {},
    ga4: {},
    defs: {},
  };
}

export async function resolveWidgets(
  dashboard: ResolvableDashboard,
  widgets: Array<{ id: string; type: string; title: string | null; width: string; position: number; config: string; pageId?: string | null }>,
  since: string,
  until: string,
  compare?: CompareRange | null,
  /** Called as soon as ONE widget is ready (streamed dashboard: the fast widgets never wait for the slow ones). */
  onResolved?: (widget: ResolvedWidget) => void,
): Promise<ResolvedWidget[]> {
  const ctx = await buildResolveContext(dashboard, since, until, compare);

  return Promise.all(
    widgets.map(async (w): Promise<ResolvedWidget> => {
      const base = widgetShell(w);
      let resolved: ResolvedWidget;
      try {
        const data = await resolveWidgetData(w.type, base.config, ctx);
        resolved = { ...base, data };
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        resolved = { ...base, error: message };
      }
      try { onResolved?.(resolved); } catch { /* a closed stream never fails the resolution */ }
      return resolved;
    }),
  );
}

/** A widget without its data: what the page can draw before the figures arrive. */
export function widgetShell(w: { id: string; type: string; title: string | null; width: string; position: number; config: string; pageId?: string | null }): ResolvedWidget {
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(w.config || "{}");
  } catch { /* keep {} */ }
  return { id: w.id, type: w.type, title: w.title, width: w.width, position: w.position, pageId: w.pageId ?? null, config };
}

// ── Provisioning ─────────────────────────────────────────────────────────────
// A "client" in agency vocabulary is an AD ACCOUNT (Leroy Merlin, …), not a
// login. Provisioning therefore creates ONE dashboard PER ACL ad account,
// named after the account's label — a user with several brands gets several
// dashboards.

/** Rich default widget set — the dashboard should tell the account's story
 *  out of the box: intro, KPI row with previous-period deltas, budget pacing,
 *  daily curves, top creatives and campaign/keyword tables per bound platform.
 *  Grid: "third" = 2/6, "half" = 3/6, "full" = 6/6 — the composition below
 *  always fills complete rows (no holes).
 *  `accountName` (optional) personalises the intro text widget. */
export function defaultWidgets(hasMeta: boolean, hasGoogle: boolean, accountName?: string | null, hasHubspot = false, hasTikTok = false): Array<{
  type: WidgetType; title: string; width: string; position: number; config: Record<string, unknown>;
}> {
  const bound = [hasMeta && "meta", hasGoogle && "google", hasTikTok && "tiktok"].filter((p): p is string => !!p);
  const source = sourceFor(bound);
  const several = bound.length > 1;
  const platforms = bound.length
    ? bound.map((p) => (p === "meta" ? "Meta Ads" : p === "google" ? "Google Ads" : "TikTok Ads")).join(" + ")
    : "Meta Ads";
  // The funnel reads Meta and Google only (no TikTok equivalent).
  const funnelSource = hasMeta && hasGoogle ? "combined" : hasGoogle ? "google" : "meta";
  const hasFunnel = hasMeta || hasGoogle;
  const intro = [
    `**Vue d'ensemble ${platforms}.**`,
    "Les chiffres couvrent la période sélectionnée en haut de page, avec comparaison automatique vs la période précédente.",
    "KPIs clés, suivi du budget, courbes quotidiennes puis détail par campagne : tout se lit de haut en bas.",
  ].join(" ");

  const w: Array<{ type: WidgetType; title: string; width: string; config: Record<string, unknown> }> = [
    // ── Intro (full) ──────────────────────────────────────────────────────
    {
      type: "text",
      title: (accountName ?? "").trim() || "Votre dashboard",
      width: "full",
      config: { markdown: intro },
    },
    // ── KPI row: 6 tiers = 2 rangées complètes ───────────────────────────
    { type: "kpi", title: "Dépenses", width: "third", config: { metric: "spend", source } },
    { type: "kpi", title: "ROAS", width: "third", config: { metric: "roas", source } },
    { type: "kpi", title: "Conversions", width: "third", config: { metric: "purchases", source } },
    { type: "kpi", title: "CPA", width: "third", config: { metric: "cpa", source } },
    { type: "kpi", title: "CPC", width: "third", config: { metric: "cpc", source } },
    { type: "kpi", title: "Taux de conversion", width: "third", config: { metric: "cr", source } },
  ];

  if (hasHubspot) {
    // ── CRM (HubSpot) juste après les KPI : entonnoir CRM à côté de
    //    l'entonnoir pub (half + half), attribution en pleine largeur, puis
    //    les alertes passent en full pour garder des rangées complètes.
    //    Sans Meta ni Google (TikTok seul), pas d'entonnoir pub : CRM en full.
    w.push({ type: "crm_funnel", title: "Entonnoir CRM (HubSpot)", width: hasFunnel ? "half" : "full", config: {} });
    if (hasFunnel) w.push({ type: "funnel", title: "Entonnoir de conversion", width: "half", config: { source: funnelSource } });
    w.push({ type: "crm_attribution", title: "Attribution HubSpot", width: "full", config: { limit: 10 } });
    w.push({ type: "alerts", title: "Dernières alertes", width: "full", config: { limit: 5 } });
  } else if (hasFunnel) {
    // ── Entonnoir + alertes : rangée complète (half + half) ───────────────
    w.push({ type: "funnel", title: "Entonnoir de conversion", width: "half", config: { source: funnelSource } });
    w.push({ type: "alerts", title: "Dernières alertes", width: "half", config: { limit: 5 } });
  } else {
    w.push({ type: "alerts", title: "Dernières alertes", width: "full", config: { limit: 5 } });
  }

  // ── Pacing budget (Meta : budget client ou du compte ; TikTok : budget client)
  if (hasMeta || hasTikTok) {
    w.push({ type: "pacing", title: "Suivi du budget mensuel", width: "full", config: {} });
  }

  // ── Vue par plateforme (full) ───────────────────────────────────────────
  w.push({ type: "platform_table", title: "Vue par plateforme", width: "full", config: {} });

  // ── Courbes quotidiennes : toujours par paires de "half" ───────────────
  if (hasMeta && hasGoogle) {
    w.push({ type: "timeseries", title: "Dépenses quotidiennes — Meta", width: "half", config: { metric: "spend", source: "meta" } });
    w.push({ type: "timeseries", title: "Dépenses quotidiennes — Google", width: "half", config: { metric: "spend", source: "google" } });
    w.push({ type: "timeseries", title: "ROAS quotidien — Meta", width: "half", config: { metric: "roas", source: "meta" } });
    w.push({ type: "timeseries", title: "Conversions quotidiennes — Google", width: "half", config: { metric: "purchases", source: "google" } });
  } else if (hasMeta) {
    const suffix = several ? " — Meta" : "";
    w.push({ type: "timeseries", title: `Dépenses quotidiennes${suffix}`, width: "half", config: { metric: "spend", source: "meta" } });
    w.push({ type: "timeseries", title: `ROAS quotidien${suffix}`, width: "half", config: { metric: "roas", source: "meta" } });
  } else if (hasGoogle) {
    const suffix = several ? " — Google" : "";
    w.push({ type: "timeseries", title: `Dépenses quotidiennes${suffix}`, width: "half", config: { metric: "spend", source: "google" } });
    w.push({ type: "timeseries", title: `Conversions quotidiennes${suffix}`, width: "half", config: { metric: "purchases", source: "google" } });
  }
  if (hasTikTok) {
    const suffix = several ? " — TikTok" : "";
    w.push({ type: "timeseries", title: `Dépenses quotidiennes${suffix}`, width: "half", config: { metric: "spend", source: "tiktok" } });
    w.push({ type: "timeseries", title: `ROAS quotidien${suffix}`, width: "half", config: { metric: "roas", source: "tiktok" } });
  }

  // ── Répartitions d'audience (Meta) : rangée complète après les courbes ─
  if (hasMeta) {
    w.push({ type: "demographics", title: "Démographie Meta", width: "half", config: { metric: "spend" } });
    w.push({ type: "geo_device", title: "Répartition par appareil", width: "half", config: { source: "meta", dimension: "device" } });
  }

  // ── Tops & tables : rangées complètes ──────────────────────────────────
  if (hasMeta) {
    w.push({ type: "top_creatives", title: "Top créas Meta", width: "half", config: { limit: 6 } });
    w.push({ type: "table", title: "Campagnes Meta", width: "half", config: { kind: "campaigns", source: "meta", limit: 10 } });
  }
  if (hasGoogle && hasMeta) {
    w.push({ type: "table", title: "Campagnes Google Ads", width: "full", config: { kind: "campaigns", source: "google", limit: 10 } });
    w.push({ type: "table", title: "Top mots-clés", width: "half", config: { kind: "keywords", source: "google", limit: 10 } });
    w.push({ type: "table", title: "Termes de recherche", width: "half", config: { kind: "search_terms", source: "google", limit: 10 } });
  } else if (hasGoogle) {
    // Google seul : la répartition appareil (half) est complétée par le
    // demi "Top mots-clés" ; "Termes de recherche" passe en full pour
    // garder des rangées complètes (nombre pair de "half").
    w.push({ type: "table", title: "Campagnes Google Ads", width: "full", config: { kind: "campaigns", source: "google", limit: 10 } });
    w.push({ type: "geo_device", title: "Répartition par appareil", width: "half", config: { source: "google", dimension: "device" } });
    w.push({ type: "table", title: "Top mots-clés", width: "half", config: { kind: "keywords", source: "google", limit: 10 } });
    w.push({ type: "table", title: "Termes de recherche", width: "full", config: { kind: "search_terms", source: "google", limit: 10 } });
  }
  if (hasTikTok) {
    w.push({ type: "table", title: "Campagnes TikTok Ads", width: "full", config: { kind: "campaigns", source: "tiktok", limit: 10 } });
  }

  return w.map((widget, position) => ({ ...widget, position }));
}

/** Grants the dashboard owner ACL rows for the dashboard's accounts, so the
 *  resolver's ACL re-check passes. Called when staff link a dashboard to a
 *  client login. TikTok advertisers: `tiktokAdvertiserIds` when given, else
 *  the dashboard's TikTok sources (read by its `id`). */
export async function grantDashboardAccess(
  userId: string,
  dashboard: { id?: string; name: string; metaAccountId: string | null; googleCustomerId: string | null; tiktokAdvertiserIds?: string[] },
): Promise<void> {
  const grants: Array<{ platform: string; accountId: string }> = [];
  if (dashboard.metaAccountId) grants.push({ platform: "meta", accountId: normMeta(dashboard.metaAccountId) });
  if (dashboard.googleCustomerId) grants.push({ platform: "google", accountId: normGoogle(dashboard.googleCustomerId) });
  const tiktokIds = dashboard.tiktokAdvertiserIds
    ?? (dashboard.id ? (await getDashboardTikTokAccounts(dashboard.id)).map((a) => a.id) : []);
  for (const id of tiktokIds) grants.push({ platform: "tiktok", accountId: id });
  for (const g of grants) {
    await prisma.userAdAccount.upsert({
      where: { userId_platform_accountId: { userId, platform: g.platform, accountId: g.accountId } },
      create: { userId, platform: g.platform, accountId: g.accountId, label: dashboard.name },
      update: {},
    });
  }
}

/** Layout of an existing dashboard (pages + widgets), to start a new one from it. */
export async function readDashboardLayout(dashboardId: string): Promise<{
  pages: Array<{ id: string; name: string; position: number; intent: string | null }>;
  widgets: Array<{ pageId: string | null; type: string; title: string | null; width: string; position: number; config: string }>;
  /** The source's own segments and metrics: its widgets refer to them by id. */
  definitions: string;
} | null> {
  const d = await prisma.dashboard.findUnique({
    where: { id: dashboardId },
    select: {
      definitions: true,
      pages: { orderBy: { position: "asc" }, select: { id: true, name: true, position: true, intent: true } },
      widgets: { orderBy: { position: "asc" }, select: { pageId: true, type: true, title: true, width: true, position: true, config: true } },
    },
  });
  return d ? { pages: d.pages, widgets: d.widgets, definitions: d.definitions } : null;
}

/** Staff-created dashboard explicitly bound to a client login + account(s).
 *  Also grants the matching ACL rows so the client can actually see it.
 *  `tiktok`: advertisers already checked (lib/tiktok-binding.checkTikTokBinding),
 *  stored as DashboardSource rows.
 *  `kind`: "consultant" = a staff member's own working dashboard (never opened to a client).
 *  `template` picks the first widgets (lib/dashboard-templates.ts); `copyFromId`
 *  copies the pages and widgets of another dashboard instead (the caller checked
 *  that the creator may read it). */
export async function createDashboardForUser(input: {
  userId: string;
  name?: string;
  metaAccountId?: string | null;
  googleCustomerId?: string | null;
  tiktok?: TikTokAdvertiser[];
  kind?: DashboardKind;
  template?: DashboardTemplateId;
  copyFromId?: string | null;
  /** Label of the ACL rows granted to the owner (the client's name); defaults to the dashboard's name. */
  accountLabel?: string | null;
}) {
  const metaAccountId = input.metaAccountId ? normMeta(String(input.metaAccountId)) : null;
  const googleCustomerId = input.googleCustomerId ? normGoogle(String(input.googleCustomerId)) : null;
  const tiktok = input.tiktok ?? [];
  if (!metaAccountId && !googleCustomerId && tiktok.length === 0) {
    throw new Error("Un compte Meta, Google ou TikTok est requis");
  }
  const name = (input.name ?? "").trim()
    || (!metaAccountId && !googleCustomerId ? tiktok[0].name : dashboardName(null, metaAccountId ?? googleCustomerId ?? ""));

  const copied = input.copyFromId ? await readDashboardLayout(input.copyFromId) : null;
  if (input.copyFromId && !copied) throw new Error("Dashboard à copier introuvable");
  const platforms = { meta: !!metaAccountId, google: !!googleCustomerId, tiktok: tiktok.length > 0 };
  const firstWidgets = copied
    ? copied.widgets.filter((w) => w.pageId === null).map((w) => ({ type: w.type, title: w.title, width: w.width, position: w.position, config: w.config }))
    : (templateWidgets(input.template ?? "overview", platforms, name)?.map((w, position) => ({ ...w, position }))
        ?? defaultWidgets(platforms.meta, platforms.google, name, false, platforms.tiktok))
        .map((w) => ({ type: w.type as string, title: w.title as string | null, width: w.width as string, position: w.position, config: JSON.stringify(w.config) }));

  const dashboard = await prisma.dashboard.create({
    data: {
      userId: input.userId,
      name,
      kind: input.kind ?? "client",
      ...(copied ? { definitions: JSON.stringify(parseDefinitions(copied.definitions)) } : {}),
      metaAccountId,
      googleCustomerId,
      widgets: { create: firstWidgets },
      ...(tiktok.length ? {
        sources: {
          create: tiktok.map((a) => ({
            kind: "tiktok", externalId: a.id, label: a.name, status: "active",
            config: JSON.stringify({ currency: a.currency, timezone: a.timezone }),
          })),
        },
      } : {}),
    },
  });
  // Copied tabs: each page with its widgets (the first page's widgets went in above).
  for (const page of copied?.pages ?? []) {
    await prisma.dashboardPage.create({
      data: {
        dashboardId: dashboard.id, name: page.name, position: page.position, intent: page.intent,
        widgets: {
          create: copied!.widgets.filter((w) => w.pageId === page.id)
            .map((w) => ({ dashboardId: dashboard.id, type: w.type, title: w.title, width: w.width, position: w.position, config: w.config })),
        },
      },
    });
  }
  await grantDashboardAccess(input.userId, { ...dashboard, name: (input.accountLabel ?? "").trim() || dashboard.name, tiktokAdvertiserIds: tiktok.map((a) => a.id) });
  return dashboard;
}

/** Replaces a dashboard's widgets with the current default set (staff action). */
export async function resetDashboardWidgets(dashboardId: string) {
  const dashboard = await prisma.dashboard.findUnique({ where: { id: dashboardId } });
  if (!dashboard) return null;
  const hasHubspot = !!(await findHubspotSourceDashboard([dashboardId]));
  const hasTikTok = (await getDashboardTikTokAccounts(dashboardId)).length > 0;
  const widgets = defaultWidgets(!!dashboard.metaAccountId, !!dashboard.googleCustomerId, dashboard.name, hasHubspot, hasTikTok);
  await prisma.$transaction([
    prisma.dashboardWidget.deleteMany({ where: { dashboardId } }),
    prisma.dashboardWidget.createMany({
      data: widgets.map((w) => ({
        dashboardId,
        type: w.type,
        title: w.title,
        width: w.width,
        position: w.position,
        config: JSON.stringify(w.config),
      })),
    }),
  ]);
  return dashboard;
}

function dashboardName(label: string | null, fallbackId: string): string {
  return (label ?? "").trim() || `Compte ${fallbackId}`;
}
