/**
 * GA4 catalogue of the dashboard widgets (client-safe: no server import).
 * Ids are ours; `api` is the name the GA4 Data API expects.
 */

export type Ga4Unit = "number" | "percent" | "money" | "seconds";

export const GA4_METRIC_INFO = {
  sessions: { api: "sessions", label: "Sessions", unit: "number" },
  users: { api: "totalUsers", label: "Utilisateurs", unit: "number" },
  newUsers: { api: "newUsers", label: "Nouveaux utilisateurs", unit: "number" },
  engagedSessions: { api: "engagedSessions", label: "Sessions engagées", unit: "number" },
  engagementRate: { api: "engagementRate", label: "Taux d'engagement", unit: "percent" },
  avgSessionDuration: { api: "averageSessionDuration", label: "Durée moyenne de session", unit: "seconds" },
  pageViews: { api: "screenPageViews", label: "Pages vues", unit: "number" },
  keyEvents: { api: "keyEvents", label: "Événements clés", unit: "number" },
  keyEventRate: { api: "sessionKeyEventRate", label: "Taux d'événement clé", unit: "percent" },
  transactions: { api: "transactions", label: "Transactions", unit: "number" },
  revenue: { api: "purchaseRevenue", label: "Revenu e-commerce", unit: "money" },
} as const satisfies Record<string, { api: string; label: string; unit: Ga4Unit }>;

export type Ga4MetricId = keyof typeof GA4_METRIC_INFO;
export const GA4_METRICS = Object.keys(GA4_METRIC_INFO) as Ga4MetricId[];

export const GA4_DIMENSION_INFO = {
  channel: { api: "sessionDefaultChannelGroup", label: "Canal" },
  sourceMedium: { api: "sessionSourceMedium", label: "Source / support" },
  campaign: { api: "sessionCampaignName", label: "Campagne" },
  landingPage: { api: "landingPagePlusQueryString", label: "Page de destination" },
  device: { api: "deviceCategory", label: "Appareil" },
  country: { api: "country", label: "Pays" },
} as const satisfies Record<string, { api: string; label: string }>;

export type Ga4DimensionId = keyof typeof GA4_DIMENSION_INFO;
export const GA4_DIMENSIONS = Object.keys(GA4_DIMENSION_INFO) as Ga4DimensionId[];

/** Columns of the GA4 table widget, in display order. */
export const GA4_TABLE_METRICS: readonly Ga4MetricId[] = ["sessions", "users", "engagementRate", "keyEvents", "revenue"];

export const GA4_WIDGET_TYPES = ["ga4_kpi", "ga4_timeseries", "ga4_table"] as const;
export const isGa4WidgetType = (t: string): boolean => (GA4_WIDGET_TYPES as readonly string[]).includes(t);

export const isGa4Metric = (v: unknown): v is Ga4MetricId => typeof v === "string" && v in GA4_METRIC_INFO;
export const isGa4Dimension = (v: unknown): v is Ga4DimensionId => typeof v === "string" && v in GA4_DIMENSION_INFO;

/** GA4 answers rates as a 0–1 fraction; the widgets show percents. */
export function ga4Display(metric: Ga4MetricId, raw: number): number {
  const v = GA4_METRIC_INFO[metric].unit === "percent" ? raw * 100 : raw;
  return Math.round(v * 100) / 100;
}

/** Metrics that cannot be summed over days (rates, averages): never add their daily values. */
export const isGa4Ratio = (metric: Ga4MetricId): boolean => ["percent", "seconds"].includes(GA4_METRIC_INFO[metric].unit);

export interface Ga4KpiData {
  metric: Ga4MetricId; value: number; previous: number | null; deltaPct: number | null;
  compareKind: string | null; compareSince: string | null; compareUntil: string | null;
  currency: string | null; property: string | null; fetchedAt?: string;
}
export interface Ga4TimeseriesData { metric: Ga4MetricId; points: Array<{ date: string; value: number }>; currency: string | null; property: string | null }
export interface Ga4TableData {
  dimension: Ga4DimensionId;
  rows: Array<{ label: string } & Record<Ga4MetricId, number | undefined>>;
  total: number; currency: string | null; property: string | null;
}
