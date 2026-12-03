/**
 * Ready-made pages a consultant adds to a dashboard in one click.
 *   ga4    — the site's traffic (needs a GA4 property bound to the dashboard)
 *   weekly — the agency's weekly-report layout, built from the dashboard's own
 *            definitions: KPIs, « last 8 weeks » curves, one table per segment
 * Client-safe (no Node, no Prisma).
 */

import type { DashboardDefinitions, DefPlatform, MetricDef, RatioDef } from "@/lib/dashboard-definitions";
import type { WidgetType } from "@/lib/dashboard-types";

export const PAGE_TEMPLATES = [
  { id: "ga4", label: "Site (GA4)", description: "Sessions, utilisateurs, événements clés, canaux et pages d'arrivée. Demande une propriété GA4 rattachée (Réglages)." },
  { id: "weekly", label: "Suivi hebdo", description: "KPI, courbes des 8 dernières semaines et tableaux par segment, à partir des définitions du dashboard." },
  { id: "google", label: "Google Ads", description: "La page Google des rapports hebdo : KPI, courbes des 8 dernières semaines, campagnes et segments, Google seul." },
  { id: "meta", label: "Meta", description: "La page Facebook / Instagram des rapports hebdo : KPI, courbes des 8 dernières semaines, campagnes et segments, Meta seul." },
  { id: "tiktok", label: "TikTok", description: "La page TikTok des rapports hebdo : KPI, courbes des 8 dernières semaines et campagnes, TikTok seul." },
] as const;
export type PageTemplateId = (typeof PAGE_TEMPLATES)[number]["id"];
export const isPageTemplateId = (v: unknown): v is PageTemplateId => PAGE_TEMPLATES.some((t) => t.id === v);

export interface PageTemplateWidget { type: WidgetType; title: string; width: "third" | "half" | "full"; config: Record<string, unknown> }
export interface PageTemplate { name: string; widgets: PageTemplateWidget[] }

const GA4_PAGE: PageTemplate = {
  name: "Site (GA4)",
  widgets: [
    { type: "text", title: "Trafic du site", width: "full", config: { markdown: "**Trafic du site (Google Analytics 4).** Sessions, utilisateurs, engagement et événements clés sur la période choisie, comparés à la période précédente." } },
    { type: "ga4_kpi", title: "Sessions", width: "third", config: { metric: "sessions" } },
    { type: "ga4_kpi", title: "Utilisateurs", width: "third", config: { metric: "users" } },
    { type: "ga4_kpi", title: "Événements clés", width: "third", config: { metric: "keyEvents" } },
    { type: "ga4_kpi", title: "Taux d'engagement", width: "third", config: { metric: "engagementRate" } },
    { type: "ga4_kpi", title: "Taux d'événements clés", width: "third", config: { metric: "keyEventRate" } },
    { type: "ga4_kpi", title: "Durée moyenne de session", width: "third", config: { metric: "avgSessionDuration" } },
    { type: "ga4_timeseries", title: "Sessions par jour", width: "half", config: { metric: "sessions" } },
    { type: "ga4_timeseries", title: "Événements clés par jour", width: "half", config: { metric: "keyEvents" } },
    { type: "ga4_table", title: "Par canal", width: "full", config: { dimension: "channel", limit: 10 } },
    { type: "ga4_table", title: "Par source / support", width: "full", config: { dimension: "sourceMedium", limit: 10 } },
    { type: "ga4_table", title: "Pages d'arrivée", width: "full", config: { dimension: "landingPage", limit: 10 } },
  ],
};

/** KPI tiles in rows of three; a last row of two takes half the width each, a lone last tile the full width — never a hole before what follows. */
export function evenRows(tiles: PageTemplateWidget[]): PageTemplateWidget[] {
  const rest = tiles.length % 3;
  if (rest === 0) return tiles;
  const width = rest === 2 ? "half" : "full";
  return tiles.map((t, i) => (i >= tiles.length - rest ? { ...t, width } : t));
}

/** The metric a weekly report is about: purchases or leads when the dashboard names one, else its first metric. */
export function mainMetric(defs: DashboardDefinitions): MetricDef | null {
  const counts = defs.metrics.filter((m) => m.unit === "number");
  const named = (re: RegExp) => counts.find((m) => re.test(m.name));
  return named(/^(total )?(web )?(purchases?|achats?)$/i) ?? named(/^(total )?leads?$/i) ?? named(/purchase|achat/i) ?? named(/lead/i) ?? counts[0] ?? null;
}

/**
 * Titles in French for names that come in English from the definitions. A segment named after a
 * platform level (« Campaign », « Ad Group », « Platform ») is a grouping of that level, not the
 * level itself (« Par campagne » lists the real campaigns): its title says so.
 */
const FR_SEGMENT: Record<string, string> = {
  campaign: "campagne (regroupée)", "ad group": "groupe d'annonces (regroupé)", platform: "plateforme (regroupée)", creative: "créa",
};
export const segmentTitle = (name: string): string => `Par ${FR_SEGMENT[name.trim().toLowerCase()] ?? name.toLowerCase()}`;
export const metricTitle = (name: string): string => (name.trim().toLowerCase() === "clicks" ? "Clics" : name);

const ratioOf = (defs: DashboardDefinitions, numerator: string, denominator: string): RatioDef | null =>
  defs.ratios.find((r) => r.numerator === numerator && r.denominator === denominator) ?? null;

function weeklyPage(defs: DashboardDefinitions): PageTemplate {
  if (!defs.segments.length && !defs.metrics.length) throw new Error("Ce dashboard n'a pas encore de définitions (bouton « Définitions ») : rien à mettre sur la page");
  const main = mainMetric(defs);
  const cost = main ? ratioOf(defs, "cost", main.id) : null;
  const rate = main ? ratioOf(defs, main.id, "clicks") : null;
  const value = defs.metrics.find((m) => m.unit === "money") ?? null;
  const roas = value ? ratioOf(defs, value.id, "cost") : null;
  const widgets: PageTemplateWidget[] = [{
    type: "text", title: "Suivi hebdo", width: "full",
    config: { markdown: `**Suivi hebdomadaire.** ${main ? `« ${main.name} » et ses ratios viennent des définitions de ce dashboard. ` : ""}Les courbes couvrent les 8 dernières semaines (lundi → dimanche) jusqu'à la fin de la période choisie.` },
  }];
  const kpis = [main, cost, rate, value, roas].filter((x): x is MetricDef | RatioDef => !!x).slice(0, 6);
  for (const k of evenRows(kpis.map((x): PageTemplateWidget => ({ type: "custom_kpi", title: metricTitle(x.name), width: "third", config: { metric: x.id } })))) widgets.push(k);
  const curve = (id: string, name: string): PageTemplateWidget => ({ type: "custom_timeseries", title: `${metricTitle(name)} — 8 dernières semaines`, width: "third", config: { metric: id, weeks: 8 } });
  widgets.push(curve("cost", "Dépenses"));
  if (main) widgets.push(curve(main.id, main.name));
  if (cost) widgets.push(curve(cost.id, cost.name)); else if (roas) widgets.push(curve(roas.id, roas.name)); else widgets.push(curve("clicks", "Clics"));
  // Segments read in ad names need a level the tables do not read yet: campaign and ad group segments only.
  const usable = defs.segments.filter((s) => s.rules.length > 0 && !s.rules.every((r) => r.when.some((c) => c.field === "ad")));
  const first = (re: RegExp) => usable.find((s) => re.test(s.name));
  const ordered = [first(/^platform|plateforme/i), first(/brand|marque/i), ...usable].filter((s, i, a): s is NonNullable<typeof s> => !!s && a.indexOf(s) === i);
  for (const s of ordered.slice(0, 4)) widgets.push({ type: "segment_table", title: segmentTitle(s.name), width: "full", config: { segment: s.id, ...(main ? { metric: main.id } : {}) } });
  return { name: "Suivi hebdo", widgets };
}

const PLATFORM_PAGE: Record<DefPlatform, { name: string; label: string }> = {
  google: { name: "Google Ads", label: "Google Ads" }, meta: { name: "Meta", label: "Meta (Facebook et Instagram)" }, tiktok: { name: "TikTok", label: "TikTok" },
};

/** One platform alone, laid out as the « Google Overview » / « Facebook Overview » pages of the weekly reports. */
function platformPage(platform: DefPlatform, defs: DashboardDefinitions): PageTemplate {
  const info = PLATFORM_PAGE[platform];
  // The report's metric only when it counts something on this platform.
  const counted = (m: MetricDef | null) => (m && m.terms.some((t) => t.platform === platform) ? m : null);
  const main = counted(mainMetric(defs)) ?? defs.metrics.find((m) => m.unit === "number" && counted(m)) ?? null;
  const cost = main ? ratioOf(defs, "cost", main.id) : null;
  const rate = main ? ratioOf(defs, main.id, "clicks") : null;
  const value = defs.metrics.find((m) => m.unit === "money" && counted(m)) ?? null;
  const roas = value ? ratioOf(defs, value.id, "cost") : null;
  const kpi = (id: string, title: string): PageTemplateWidget => ({ type: "custom_kpi", title: metricTitle(title), width: "third", config: { metric: id, platform } });
  const curve = (id: string, title: string): PageTemplateWidget => ({ type: "custom_timeseries", title: `${metricTitle(title)} — 8 dernières semaines`, width: "third", config: { metric: id, weeks: 8, platform } });
  const widgets: PageTemplateWidget[] = [
    { type: "text", title: info.name, width: "full", config: { markdown: `**${info.label} seul.** Les chiffres de cette page ne comptent que cette plateforme ; les courbes couvrent les 8 dernières semaines jusqu'à la fin de la période choisie.` } },
    kpi("cost", "Dépenses"), kpi("impressions", "Impressions"), kpi("clicks", "Clics"),
    kpi("ctr", "CTR"), kpi("cpc", "CPC"), kpi("cpm", "CPM"),
  ];
  for (const k of evenRows([main, cost, rate, value, roas].filter((x): x is MetricDef | RatioDef => !!x).map((k) => kpi(k.id, k.name)))) widgets.push(k);
  widgets.push(curve("cost", "Dépenses"));
  widgets.push(main ? curve(main.id, main.name) : curve("clicks", "Clics"));
  widgets.push(cost ? curve(cost.id, cost.name) : roas ? curve(roas.id, roas.name) : curve("cpc", "CPC"));
  widgets.push({ type: "segment_table", title: "Par campagne", width: "full", config: { segment: "by_campaign", platform, limit: 25, ...(main ? { metric: main.id } : {}) } });
  // Segments that say something on this platform: a rule for it (or for every platform) reading campaign or ad group names.
  const speaks = defs.segments.filter((s) => !/^platform|plateforme/i.test(s.name) && s.rules.some((r) => (!r.platform || r.platform === platform) && r.when.length > 0 && !r.when.some((c) => c.field === "ad")));
  for (const s of speaks.slice(0, 3)) widgets.push({ type: "segment_table", title: segmentTitle(s.name), width: "full", config: { segment: s.id, platform, ...(main ? { metric: main.id } : {}) } });
  return { name: info.name, widgets };
}

/** The page a template gives for this dashboard. Throws (in French) when the dashboard cannot carry it. */
export function pageTemplate(id: PageTemplateId, ctx: { definitions: DashboardDefinitions; hasGa4: boolean; platforms?: Partial<Record<DefPlatform, boolean>> }): PageTemplate {
  if (id === "ga4") {
    if (!ctx.hasGa4) throw new Error("Aucune propriété GA4 n'est rattachée à ce dashboard (Réglages → Propriété GA4)");
    return GA4_PAGE;
  }
  if (id === "weekly") return weeklyPage(ctx.definitions);
  if (!ctx.platforms?.[id]) throw new Error(`Aucun compte ${PLATFORM_PAGE[id].name} n'est rattaché à ce dashboard`);
  return platformPage(id, ctx.definitions);
}
