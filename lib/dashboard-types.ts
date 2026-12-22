import { parseConversionEvent } from "@/lib/meta-actions";
import { VIDEO_METRICS, VIDEO_METRIC_LABELS } from "@/lib/video-metrics";
import { AB_TESTS_DEFAULT_MATCH, AB_TESTS_LEARNINGS_CHARS } from "@/lib/ab-tests";
import { CREATIVE_FIGURE_IDS, FIGURE_IDS, type FigureId } from "@/lib/ad-figures";
import { GA4_DIMENSIONS, GA4_METRICS, isGa4Dimension, isGa4Metric } from "@/lib/ga4-metrics";

/**
 * Client-safe part of the dashboard widget system: types, catalogue and
 * config validation. No server imports — safe to use in "use client" files.
 * Server-side resolution lives in lib/dashboard-widgets.ts.
 */

export const WIDGET_TYPES = ["kpi", "platform_table", "timeseries", "table", "top_creatives", "pacing", "text", "funnel", "demographics", "geo_device", "alerts", "crm_funnel", "crm_attribution", "meta_actions", "ab_tests", "ga4_kpi", "ga4_timeseries", "ga4_table", "segment_table", "custom_kpi", "custom_timeseries"] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];

/** Weekly spans of the custom curve (« last 8 weeks » is the agency's weekly-report habit). */
export const CUSTOM_SERIES_WEEKS = [4, 8, 12, 26] as const;

export const KPI_METRICS = ["spend", "revenue", "roas", "ctr", "cpa", "cpc", "cr", "purchases", "clicks", "impressions", ...VIDEO_METRICS] as const;
export const DEMOGRAPHICS_METRICS = ["spend", "purchases", "clicks"] as const;
export const GEO_DEVICE_DIMENSIONS = ["device", "country"] as const;
export const SERIES_METRICS = ["spend", "revenue", "roas", "clicks", "ctr", "cpc", "cr", "purchases", ...VIDEO_METRICS] as const;

/** Labels of the widget metrics (editor, KPI cards). */
export const METRIC_LABELS: Record<string, string> = {
  spend: "Dépenses", revenue: "Revenu", roas: "ROAS", ctr: "CTR", cpa: "CPA", cpc: "CPC", cr: "Taux de conv.",
  purchases: "Conversions", clicks: "Clics", impressions: "Impressions",
  ...VIDEO_METRIC_LABELS,
};
export const TABLE_KINDS = ["campaigns", "keywords", "search_terms"] as const;
export const WIDGET_WIDTHS = ["third", "half", "full"] as const;
export const META_ACTIONS_MAX = 30;
/** KPI sources; "combined" sums every bound platform. Funnel and breakdowns stay Meta / Google. */
export const KPI_SOURCES: readonly string[] = ["meta", "google", "tiktok", "combined"];

/** Sizes of the visuals of « Top créas », and how many it can show. */
export const CREATIVE_SIZES = ["small", "medium", "large"] as const;
export const CREATIVES_MAX = 24;
/** Built-in columns of a segment table; a custom metric or ratio id is accepted too. */
export const SEGMENT_COLUMNS = ["cost", "impressions", "clicks", "ctr", "cpc", "cpm", "conversions", "cpa", "cr"] as const;

const LINES_DOC = `sort?: un de ces KPI (meilleurs d'abord : coûts du moins cher au plus cher), include?: [textes] (ne garder que les noms qui en contiennent un), exclude?: [textes] (retirer), minSpend?: dépense minimale (0.01 = masquer ce qui est à 0 €), labels?: { "<kpi>": "Nom affiché" } ex. {"conversions":"Leads","cpa":"CPL"}`;
const CUSTOM_DOC = `where?: [{ by: segment | by_campaign | by_ad_group | by_ad | by_platform, op: eq|contains|starts, values: [textes], exclude?: true }] (6 conditions au plus, toutes doivent être vraies), period?: month|d7|d30|d90|d365 (période propre au widget, sinon celle de la page)`;

/** Widgets whose Meta conversions follow `conversionEvent` (override of the account setting). */
export const CONVERSION_WIDGET_TYPES = ["kpi", "timeseries", "table", "top_creatives", "platform_table", "funnel", "demographics", "geo_device", "ab_tests"] as const;

/** Human/AI-facing catalogue — also consumed by the copilot tool definitions. */
export const WIDGET_TYPE_INFO: Record<WidgetType, { label: string; configDoc: string }> = {
  kpi: {
    label: "KPI",
    configDoc: `{ metric: ${KPI_METRICS.join("|")}, source: "meta"|"google"|"tiktok"|"combined" } — combined additionne toutes les plateformes liées (Meta, Google, TikTok) ; inclut automatiquement la comparaison vs période précédente`,
  },
  platform_table: {
    label: "Vue par plateforme",
    configDoc: `{} — une ligne par plateforme liée (Meta, Google, TikTok, Total) avec Cost, Impr., CTR, Clics, CPC, CR%, Conversions, CPA et leur %Δ vs la période de comparaison`,
  },
  timeseries: {
    label: "Courbe temporelle",
    configDoc: `{ metric: ${SERIES_METRICS.join("|")}, source: "meta"|"google"|"tiktok" } (quotidien)`,
  },
  table: {
    label: "Table de performance",
    configDoc: `{ kind: ${TABLE_KINDS.join("|")}, source: "google"|"meta"|"tiktok", limit?: 1-30, columns?: colonnes chiffrées dans l'ordre voulu (campaigns seulement ; sans columns : spend, clicks, conversions, roas) parmi ${FIGURE_IDS.join("|")}, ${LINES_DOC} } — sources meta et tiktok uniquement pour kind=campaigns ; pour des lignes par ensemble de publicités, par annonce, par segment ou avec deux conversions différentes : segment_table`,
  },
  segment_table: {
    label: "Tableau par segment",
    configDoc: `{ segment: id d'un segment du dashboard ou by_campaign | by_ad_group | by_ad | by_platform, metric?: id d'une métrique personnalisée, platform?: meta|google|tiktok, limit?: 1-50, thenBy?: deuxième découpage (mêmes valeurs que segment) affiché en 2e colonne, ex. segment by_campaign + thenBy by_ad_group, columns?: colonnes dans l'ordre voulu parmi ${SEGMENT_COLUMNS.join("|")} ou l'id de N'IMPORTE QUELLE métrique ou ratio des définitions (donc plusieurs conversions côte à côte : leads, CPL, formulaires…), labels?: { "<colonne>": "Nom affiché" }, minSpend?: dépense minimale d'une ligne (0.01 = masquer les lignes à 0 €), ${CUSTOM_DOC} } — une ligne par valeur du segment (zone, marque / hors marque…) avec Cost, Impr., CTR, Clics, CPC, CR%, Conversions, CPA et leur %Δ ; metric choisit ce que comptent les conversions (sinon celles de la plateforme). Les ids sont ceux des définitions du dashboard.`,
  },
  custom_kpi: {
    label: "KPI personnalisé",
    configDoc: `{ metric: id d'une métrique ou d'un ratio des définitions du dashboard, ou cost|clicks|impressions|ctr|cpc|cpm, platform?: meta|google|tiktok, ${CUSTOM_DOC} } — ex. Leads (actions de conversion choisies), CP Lead ; avec comparaison`,
  },
  custom_timeseries: {
    label: "Courbe personnalisée",
    configDoc: `{ metric: id d'une métrique ou d'un ratio des définitions du dashboard, ou cost|clicks|impressions|ctr|cpc|cpm, platform?: meta|google|tiktok (rien = toutes), weeks?: ${CUSTOM_SERIES_WEEKS.join("|")}, where?: (avec weeks seulement, même forme que segment_table) } — sans weeks : une valeur par jour sur la période choisie ; avec weeks : une valeur par semaine (lundi → dimanche) sur les N dernières semaines jusqu'à la fin de la période, ex. « Leads, 8 dernières semaines »`,
  },
  ga4_kpi: {
    label: "GA4 — KPI",
    configDoc: `{ metric: ${GA4_METRICS.join("|")} } — chiffre du site (Google Analytics 4) sur la période, avec comparaison ; nécessite une propriété GA4 rattachée au dashboard`,
  },
  ga4_timeseries: {
    label: "GA4 — Courbe",
    configDoc: `{ metric: ${GA4_METRICS.join("|")} } (quotidien, Google Analytics 4)`,
  },
  ga4_table: {
    label: "GA4 — Tableau",
    configDoc: `{ dimension: ${GA4_DIMENSIONS.join("|")}, limit?: 1-30 } — sessions, utilisateurs, taux d'engagement, événements clés et revenu par canal, source / support, campagne, page de destination, appareil ou pays`,
  },
  top_creatives: {
    label: "Top créas Meta",
    configDoc: `{ limit?: 1-${CREATIVES_MAX}, metrics?: 1 à 8 KPI affichés SOUS chaque visuel, dans l'ordre voulu, parmi ${CREATIVE_FIGURE_IDS.join("|")} (sans metrics : dépense et ROAS seulement, sans libellé — donne donc toujours metrics), size?: ${CREATIVE_SIZES.join("|")} (taille des visuels : small ≈ 7 par ligne en pleine largeur, medium ≈ 5, large ≈ 3), ${LINES_DOC} } — le visuel de chaque publicité avec ses KPI libellés en dessous, à jour sur la période ; include et exclude portent sur le nom de la campagne, de l'ensemble ET de l'annonce`,
  },
  pacing: {
    label: "Pacing budget",
    configDoc: `{} (budget mensuel du client, ou du compte Meta ; la dépense TikTok liée compte contre le budget du client s'il est dans la même devise)`,
  },
  text: {
    label: "Texte libre",
    configDoc: `{ markdown: string (≤ 5000 caractères) }`,
  },
  funnel: {
    label: "Entonnoir de conversion",
    configDoc: `{ source: "meta"|"google"|"combined" (défaut combined) } — étapes Impressions → Clics → Conversions avec taux de passage (CTR, taux de conversion) ; combined additionne Meta et Google (pas TikTok) ; pas de comparaison de période`,
  },
  demographics: {
    label: "Démographie Meta",
    configDoc: `{ metric: ${DEMOGRAPHICS_METRICS.join("|")} (défaut spend) } — répartition Meta par âge et genre, triée par valeur décroissante ; nécessite un compte Meta lié ; pas de comparaison de période`,
  },
  geo_device: {
    label: "Répartition appareil / pays",
    configDoc: `{ source: "meta"|"google" (défaut meta), dimension: ${GEO_DEVICE_DIMENSIONS.join("|")} (défaut device) } — dépense, clics et conversions par appareil ou pays ; la source google ne supporte que dimension=device (la répartition pays n'est pas exposée simplement en GAQL) ; pas de comparaison de période`,
  },
  alerts: {
    label: "Dernières alertes",
    configDoc: `{ limit?: 1-20 (défaut 5) } — dernières alertes déclenchées sur les comptes liés au dashboard, de la plus récente à la plus ancienne ; pas de comparaison de période`,
  },
  crm_funnel: {
    label: "Entonnoir CRM (HubSpot)",
    configDoc: `{} — dépense pub → leads → leads qualifiés → deals → deals gagnés sur la période, avec CPL, CPL qualifié, coût par deal, ROAS réel et taux de gain ; nécessite une source HubSpot connectée au dashboard ; largeur conseillée half ; pas de comparaison de période`,
  },
  meta_actions: {
    label: "Actions Meta",
    configDoc: `{ actions?: string[] (≤ ${META_ACTIONS_MAX} action_type Meta, ex. ["link_click","landing_page_view","omni_add_to_cart","omni_purchase"] ; vide = toutes les actions du compte, doublons retirés), limit?: 1-50 (défaut 15, ignoré si actions est fourni) } — volume, coût par action, valeur trackée et %Δ vs période de comparaison, par type d'action Meta ; nécessite un compte Meta lié`,
  },
  ab_tests: {
    label: "Tests créa (labo) + learnings",
    configDoc: `{ match?: string (défaut "labo" : texte cherché dans le nom de la campagne ou de l'ensemble de publicités de test), limit?: 1-30 (défaut 12), learnings?: string (≤ ${AB_TESTS_LEARNINGS_CHARS} caractères, Markdown : les learnings rédigés pour le client) } — un test = un ensemble de publicités : ses créas avec visuel, dépense, conversions, coût par conversion, ROAS, et un verdict (gagnant / dans la moyenne / perdant / trop tôt) contre le coût par conversion du compte sur la période ; constats chiffrés automatiques ; nécessite un compte Meta lié ; largeur conseillée full`,
  },
  crm_attribution: {
    label: "Attribution CRM (HubSpot)",
    configDoc: `{ limit?: 1-50 (défaut 10) } — contacts / qualifiés / deals gagnés par source d'origine HubSpot (avec dépense et ROAS réel pour Paid Social = Meta et Paid Search = Google) et par campagne UTM rapprochée des campagnes Meta/Google, plus le diagnostic d'attribution (niveau 0/1/2, recommandations) ; nécessite une source HubSpot ; largeur conseillée full`,
  },
};

/** The implicit first page (widgets with pageId = null). */
export const DEFAULT_PAGE_ID = "__default";
export const DEFAULT_PAGE_NAME = "Général";

export interface DashboardPageInfo {
  id: string;
  name: string;
  position: number;
  intent?: string | null;
}

export interface ResolvedWidget {
  id: string;
  type: string;
  title: string | null;
  width: string;
  position: number;
  /** Page (tab) the widget sits on; null = first page. */
  pageId?: string | null;
  config: Record<string, unknown>;
  data?: unknown;
  error?: string;
  /** Streamed dashboard: the figures of this widget are still being read. */
  pending?: boolean;
}

/** An id of the dashboard's definitions (slug); "" when absent or malformed. */
/** Platforms a custom widget can be narrowed to (« Google only » page of a weekly report). */
export const CUSTOM_PLATFORMS = ["meta", "google", "tiktok"] as const;
export type CustomPlatform = (typeof CUSTOM_PLATFORMS)[number];
/** `{ platform }` when the config names one; "" or nothing = every platform. */
function customPlatform(cfg: Record<string, unknown>): { platform?: CustomPlatform } {
  if (cfg.platform === undefined || cfg.platform === null || cfg.platform === "") return {};
  const p = CUSTOM_PLATFORMS.find((x) => x === cfg.platform);
  if (!p) throw widgetIssue(`platform invalide (${CUSTOM_PLATFORMS.join(", ")}, ou rien pour toutes les plateformes)`);
  return { platform: p };
}

/**
 * Narrowing of a custom widget to some lines: « only the campaigns whose name
 * contains Brand », « zone is not Japan ». `by` = a segment of the dashboard,
 * or by_campaign / by_platform. All conditions must hold.
 */
export const WHERE_OPS = ["eq", "contains", "starts"] as const;
export interface WidgetWhere { by: string; op: (typeof WHERE_OPS)[number]; values: string[]; exclude?: boolean }
function customWhere(cfg: Record<string, unknown>): { where?: WidgetWhere[] } {
  if (cfg.where === undefined || cfg.where === null || (Array.isArray(cfg.where) && cfg.where.length === 0)) return {};
  if (!Array.isArray(cfg.where) || cfg.where.length > 6) throw widgetIssue("where : une liste de 6 conditions au plus");
  const where = cfg.where.map((raw, i): WidgetWhere => {
    const w = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const by = typeof w.by === "string" && /^[a-z0-9_]{1,80}$/.test(w.by) ? w.by : "";
    const op = WHERE_OPS.find((o) => o === w.op);
    const values = Array.isArray(w.values) ? w.values.filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= 200).slice(0, 30) : [];
    if (!by || !op || !values.length) throw widgetIssue(`where ${i + 1} : { by: segment | by_campaign | by_platform, op: ${WHERE_OPS.join("|")}, values: [textes], exclude?: true }`);
    return { by, op, values, ...(w.exclude === true ? { exclude: true } : {}) };
  });
  return { where };
}
/**
 * A tile's own period, whatever the page shows — the « this month », « last 30 days » tiles of the weekly reports:
 * "month" = the calendar month of the period's last day, up to that day ; "d7" | "d30" | "d90" | "d365" = that many days ending with it.
 */
export const CUSTOM_PERIODS = ["month", "d7", "d30", "d90", "d365"] as const;
export type CustomPeriod = (typeof CUSTOM_PERIODS)[number];
function customPeriod(cfg: Record<string, unknown>): { period?: CustomPeriod } {
  if (cfg.period === undefined || cfg.period === null || cfg.period === "") return {};
  const period = CUSTOM_PERIODS.find((p) => p === cfg.period);
  if (!period) throw widgetIssue(`period invalide (${CUSTOM_PERIODS.join(", ")}, ou rien pour la période choisie)`);
  return { period };
}

const texts = (v: unknown, name: string): string[] => {
  if (v === undefined || v === null || v === "") return [];
  if (!Array.isArray(v) || v.length > 12 || v.some((x) => typeof x !== "string" || x.length > 120)) throw widgetIssue(`${name} : une liste de 12 textes au plus`);
  return v.map((x: string) => x.trim()).filter(Boolean);
};
function minSpendOf(cfg: Record<string, unknown>): { minSpend?: number } {
  if (cfg.minSpend === undefined || cfg.minSpend === null || cfg.minSpend === "") return {};
  const n = Number(cfg.minSpend);
  if (!Number.isFinite(n) || n < 0) throw widgetIssue("minSpend : un montant positif");
  return n > 0 ? { minSpend: n } : {};
}
function labelsOf(cfg: Record<string, unknown>): { labels?: Record<string, string> } {
  if (!cfg.labels || typeof cfg.labels !== "object" || Array.isArray(cfg.labels)) return {};
  const out = Object.fromEntries(Object.entries(cfg.labels).filter((e): e is [string, string] => /^[a-z0-9_]{1,80}$/.test(e[0]) && typeof e[1] === "string" && !!e[1].trim()).slice(0, 20).map(([k, v]) => [k, v.trim().slice(0, 40)]));
  return Object.keys(out).length ? { labels: out } : {};
}
/** A choice of figures (cards or columns): unknown ones are refused, never dropped in silence. */
function figureList(v: unknown, allowed: readonly string[], name: string, max: number): FigureId[] {
  if (v === undefined || v === null || v === "") return [];
  if (!Array.isArray(v)) throw widgetIssue(`${name} : une liste parmi ${allowed.join(", ")}`);
  const bad = v.find((x) => !allowed.includes(String(x)));
  if (bad !== undefined) throw widgetIssue(`${name} : « ${String(bad)} » inconnu. Valides : ${allowed.join(", ")}`);
  const list = [...new Set(v.map(String))] as FigureId[];
  if (list.length > max) throw widgetIssue(`${name} : ${max} au plus`);
  return list;
}
/** The options shared by « Table » and « Top créas »; absent ones stay out of the config. */
function lineOptions(cfg: Record<string, unknown>, allowed: readonly string[]): Record<string, unknown> {
  const include = texts(cfg.include, "include");
  const exclude = texts(cfg.exclude, "exclude");
  const [sort] = cfg.sort ? figureList([cfg.sort], allowed, "sort", 1) : [];
  return { ...(sort ? { sort } : {}), ...(include.length ? { include } : {}), ...(exclude.length ? { exclude } : {}), ...minSpendOf(cfg), ...labelsOf(cfg) };
}

const defId = (v: unknown): string => (typeof v === "string" && /^[a-z0-9_]{1,80}$/.test(v) ? v : "");

export interface WidgetConfigError extends Error {
  widgetIssue: true;
}

export function widgetIssue(message: string): WidgetConfigError {
  const e = new Error(message) as WidgetConfigError;
  e.widgetIssue = true;
  return e;
}

/** Validates and normalizes a widget config. Throws a WidgetConfigError with a
 *  readable French message on invalid input (surfaced to the UI/copilot). */
export function validateWidgetConfig(type: string, raw: unknown): Record<string, unknown> {
  if (!WIDGET_TYPES.includes(type as WidgetType)) {
    throw widgetIssue(`Type de widget inconnu: ${type}. Types valides: ${WIDGET_TYPES.join(", ")}`);
  }
  const cfg = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out = validateTypedConfig(type as WidgetType, cfg);
  if ((CONVERSION_WIDGET_TYPES as readonly string[]).includes(type)) {
    let conversionEvent: string | null;
    try {
      conversionEvent = parseConversionEvent(cfg.conversionEvent);
    } catch (e) {
      throw widgetIssue((e as Error).message);
    }
    if (conversionEvent) out.conversionEvent = conversionEvent;
  }
  return out;
}

function validateTypedConfig(type: WidgetType, cfg: Record<string, unknown>): Record<string, unknown> {
  switch (type) {
    case "kpi": {
      const metric = String(cfg.metric ?? "spend");
      if (!KPI_METRICS.includes(metric as (typeof KPI_METRICS)[number])) {
        throw widgetIssue(`Métrique KPI invalide: ${metric}. Valides: ${KPI_METRICS.join(", ")}`);
      }
      const source = String(cfg.source ?? "meta");
      if (!KPI_SOURCES.includes(source)) {
        throw widgetIssue(`Source invalide: ${source} (meta, google, tiktok ou combined)`);
      }
      return { metric, source };
    }
    case "timeseries": {
      const metric = String(cfg.metric ?? "spend");
      if (!SERIES_METRICS.includes(metric as (typeof SERIES_METRICS)[number])) {
        throw widgetIssue(`Métrique de courbe invalide: ${metric}. Valides: ${SERIES_METRICS.join(", ")}`);
      }
      const source = String(cfg.source ?? "meta");
      if (!["meta", "google", "tiktok"].includes(source)) {
        throw widgetIssue(`Source de courbe invalide: ${source} (meta, google ou tiktok)`);
      }
      return { metric, source };
    }
    case "table": {
      const kind = String(cfg.kind ?? "campaigns");
      if (!TABLE_KINDS.includes(kind as (typeof TABLE_KINDS)[number])) {
        throw widgetIssue(`Table invalide: ${kind}. Valides: ${TABLE_KINDS.join(", ")}`);
      }
      const source = String(cfg.source ?? "google");
      if (!["google", "meta", "tiktok"].includes(source)) {
        throw widgetIssue(`Source de table invalide: ${source} (google, meta ou tiktok)`);
      }
      if ((source === "meta" || source === "tiktok") && kind !== "campaigns") {
        throw widgetIssue(`La source ${source} ne supporte que kind=campaigns`);
      }
      const limit = Math.min(Math.max(Number(cfg.limit ?? 10) || 10, 1), 30);
      const columns = figureList(cfg.columns, FIGURE_IDS, "columns", FIGURE_IDS.length);
      if (columns.length && kind !== "campaigns") throw widgetIssue("columns : seulement pour kind=campaigns");
      return { kind, source, limit, ...(columns.length ? { columns } : {}), ...lineOptions(cfg, FIGURE_IDS) };
    }
    case "segment_table": {
      const segment = defId(cfg.segment);
      if (!segment) throw widgetIssue("segment requis : l'identifiant d'un segment des définitions du dashboard, ou by_campaign, by_ad_group, by_ad, by_platform");
      const metric = defId(cfg.metric);
      const limit = Number(cfg.limit ?? 0);
      const thenBy = defId(cfg.thenBy);
      if (thenBy && thenBy === segment) throw widgetIssue("thenBy : un découpage différent de segment");
      const columns = Array.isArray(cfg.columns) ? [...new Set(cfg.columns.map((c) => { const id = defId(c); if (!id) throw widgetIssue(`columns : « ${String(c)} » n'est pas un identifiant de colonne`); return id; }))] : [];
      if (columns.length > 14) throw widgetIssue("columns : 14 au plus");
      return { segment, ...(thenBy ? { thenBy } : {}), ...(columns.length ? { columns } : {}), ...minSpendOf(cfg), ...labelsOf(cfg), ...(metric ? { metric } : {}), ...customPlatform(cfg), ...(Number.isInteger(limit) && limit >= 1 && limit <= 50 ? { limit } : {}), ...customWhere(cfg), ...customPeriod(cfg) };
    }
    case "custom_kpi": {
      const metric = defId(cfg.metric);
      if (!metric) throw widgetIssue("metric requis : l'identifiant d'une métrique ou d'un ratio des définitions du dashboard");
      return { metric, ...customPlatform(cfg), ...customWhere(cfg), ...customPeriod(cfg) };
    }
    case "custom_timeseries": {
      const metric = defId(cfg.metric);
      if (!metric) throw widgetIssue("metric requis : l'identifiant d'une métrique ou d'un ratio des définitions du dashboard, ou cost, clicks, impressions");
      const weeks = Number(cfg.weeks ?? 0);
      if (weeks && !(CUSTOM_SERIES_WEEKS as readonly number[]).includes(weeks)) throw widgetIssue(`weeks invalide (${CUSTOM_SERIES_WEEKS.join(", ")}, ou rien pour une courbe par jour)`);
      const where = customWhere(cfg);
      if (where.where && !weeks) throw widgetIssue("une courbe filtrée (where) se trace par semaine : indiquer weeks");
      return { metric, ...(weeks ? { weeks } : {}), ...customPlatform(cfg), ...where };
    }
    case "ga4_kpi":
    case "ga4_timeseries": {
      if (!isGa4Metric(cfg.metric)) throw widgetIssue(`metric GA4 invalide (${GA4_METRICS.join(", ")})`);
      return { metric: cfg.metric };
    }
    case "ga4_table": {
      if (!isGa4Dimension(cfg.dimension)) throw widgetIssue(`dimension GA4 invalide (${GA4_DIMENSIONS.join(", ")})`);
      const limit = Number(cfg.limit ?? 10);
      return { dimension: cfg.dimension, limit: Number.isFinite(limit) ? Math.min(Math.max(Math.round(limit), 1), 30) : 10 };
    }
    case "top_creatives": {
      const limit = Math.min(Math.max(Number(cfg.limit ?? 6) || 6, 1), CREATIVES_MAX);
      const metrics = figureList(cfg.metrics, CREATIVE_FIGURE_IDS, "metrics", 8);
      const size = cfg.size === undefined || cfg.size === null || cfg.size === "" ? null : CREATIVE_SIZES.find((s) => s === cfg.size);
      if (size === undefined) throw widgetIssue(`size invalide (${CREATIVE_SIZES.join(", ")})`);
      return { limit, ...(metrics.length ? { metrics } : {}), ...(size ? { size } : {}), ...lineOptions(cfg, CREATIVE_FIGURE_IDS) };
    }
    case "platform_table":
    case "pacing":
      return {};
    case "text": {
      const markdown = String(cfg.markdown ?? "");
      if (markdown.length > 5000) throw widgetIssue("Texte trop long (5000 caractères max)");
      return { markdown };
    }
    case "funnel": {
      const source = String(cfg.source ?? "combined");
      if (!["meta", "google", "combined"].includes(source)) {
        throw widgetIssue(`Source d'entonnoir invalide: ${source} (meta, google ou combined)`);
      }
      return { source };
    }
    case "demographics": {
      const metric = String(cfg.metric ?? "spend");
      if (!DEMOGRAPHICS_METRICS.includes(metric as (typeof DEMOGRAPHICS_METRICS)[number])) {
        throw widgetIssue(`Métrique démographique invalide: ${metric}. Valides: ${DEMOGRAPHICS_METRICS.join(", ")}`);
      }
      return { metric };
    }
    case "geo_device": {
      const source = String(cfg.source ?? "meta");
      if (!["meta", "google"].includes(source)) {
        throw widgetIssue(`Source de répartition invalide: ${source} (meta ou google)`);
      }
      const dimension = String(cfg.dimension ?? "device");
      if (!GEO_DEVICE_DIMENSIONS.includes(dimension as (typeof GEO_DEVICE_DIMENSIONS)[number])) {
        throw widgetIssue(`Dimension invalide: ${dimension}. Valides: ${GEO_DEVICE_DIMENSIONS.join(", ")}`);
      }
      if (source === "google" && dimension === "country") {
        throw widgetIssue("La source google ne supporte que dimension=device (répartition pays indisponible)");
      }
      return { source, dimension };
    }
    case "alerts": {
      const limit = Math.min(Math.max(Number(cfg.limit ?? 5) || 5, 1), 20);
      return { limit };
    }
    case "crm_funnel":
      return {};
    case "crm_attribution": {
      const limit = Math.min(Math.max(Number(cfg.limit ?? 10) || 10, 1), 50);
      return { limit };
    }
    case "ab_tests": {
      const match = String(cfg.match ?? AB_TESTS_DEFAULT_MATCH).trim().slice(0, 60) || AB_TESTS_DEFAULT_MATCH;
      const limit = Math.min(Math.max(Number(cfg.limit ?? 12) || 12, 1), 30);
      const learnings = String(cfg.learnings ?? "");
      if (learnings.length > AB_TESTS_LEARNINGS_CHARS) throw widgetIssue(`Learnings trop longs (${AB_TESTS_LEARNINGS_CHARS} caractères max)`);
      const learningsAt = typeof cfg.learningsAt === "string" && !Number.isNaN(Date.parse(cfg.learningsAt)) ? cfg.learningsAt : null;
      return { match, limit, learnings, ...(learnings && learningsAt ? { learningsAt } : {}) };
    }
    case "meta_actions": {
      const rawList = Array.isArray(cfg.actions) ? cfg.actions : [];
      const actions = [...new Set(rawList.map((a) => String(a).trim()).filter(Boolean))];
      if (actions.length > META_ACTIONS_MAX) throw widgetIssue(`${META_ACTIONS_MAX} actions max par widget`);
      const bad = actions.find((a) => !/^[A-Za-z0-9_.:-]{1,200}$/.test(a));
      if (bad) throw widgetIssue(`Type d'action Meta invalide: ${bad}`);
      const limit = Math.min(Math.max(Number(cfg.limit ?? 15) || 15, 1), 50);
      return { actions, limit };
    }
  }
}

export function validateWidgetWidth(raw: unknown): string {
  const w = String(raw ?? "half");
  return WIDGET_WIDTHS.includes(w as (typeof WIDGET_WIDTHS)[number]) ? w : "half";
}
