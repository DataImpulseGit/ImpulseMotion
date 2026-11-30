/**
 * Templates of a new dashboard (client-safe: no server import).
 *
 * A template is a list of widgets composed for the platforms the dashboard is
 * bound to — a widget is never proposed on a platform that is not there. The
 * template « overview » is the historical default set (defaultWidgets in
 * lib/dashboard-widgets.ts, server side); the others are built here. A new
 * dashboard can also copy the layout of an existing one (pages + widgets):
 * that is how a dashboard rebuilt from Looker Studio becomes a template for
 * the next clients.
 */

import type { WidgetType } from "@/lib/dashboard-types";

export type DashboardKind = "client" | "consultant";
export const DASHBOARD_KINDS: readonly DashboardKind[] = ["client", "consultant"];
export const DASHBOARD_KIND_LABELS: Record<DashboardKind, string> = { client: "Dashboard client", consultant: "Dashboard consultant" };

export function parseDashboardKind(value: unknown): DashboardKind {
  return value === "consultant" ? "consultant" : "client";
}

export const DASHBOARD_TEMPLATES = [
  { id: "overview", label: "Vue d'ensemble", description: "KPI, budget, courbes quotidiennes, créas et campagnes de chaque plateforme. Le modèle des dashboards client." },
  { id: "ecommerce", label: "E-commerce", description: "Revenu, ROAS, coût par achat ; courbes revenu et ROAS, entonnoir, créas, campagnes." },
  { id: "leadgen", label: "Génération de leads", description: "Leads, coût par lead, taux de conversion ; actions Meta, mots-clés et termes de recherche Google." },
  { id: "creatives", label: "Créas & tests", description: "Top créas, tests du labo avec verdicts, vues vidéo, démographie." },
  { id: "blank", label: "Page blanche", description: "Un seul bloc de texte : à composer avec le copilote IA." },
] as const;
export type DashboardTemplateId = (typeof DASHBOARD_TEMPLATES)[number]["id"];

export function parseTemplateId(value: unknown): DashboardTemplateId {
  return DASHBOARD_TEMPLATES.some((t) => t.id === value) ? (value as DashboardTemplateId) : "overview";
}

export interface TemplateWidget { type: WidgetType; title: string; width: "third" | "half" | "full"; config: Record<string, unknown> }
export interface TemplatePlatforms { meta: boolean; google: boolean; tiktok: boolean }

const PLATFORM_LABEL = { meta: "Meta", google: "Google", tiktok: "TikTok" } as const;
type Platform = keyof typeof PLATFORM_LABEL;

/**
 * Widgets of a built template, or null for « overview » (the caller uses
 * defaultWidgets). Rows are always complete: 3 × third, 2 × half or 1 × full.
 */
export function templateWidgets(id: DashboardTemplateId, p: TemplatePlatforms, name?: string | null): TemplateWidget[] | null {
  if (id === "overview") return null;
  const bound = (["meta", "google", "tiktok"] as Platform[]).filter((x) => p[x]);
  const source = bound.length > 1 ? "combined" : bound[0] ?? "meta";
  const several = bound.length > 1;
  const title = (name ?? "").trim() || "Dashboard";
  const text = (markdown: string): TemplateWidget => ({ type: "text", title, width: "full", config: { markdown } });
  const kpi = (label: string, metric: string): TemplateWidget => ({ type: "kpi", title: label, width: "third", config: { metric, source } });
  const funnelSource = p.meta && p.google ? "combined" : p.google ? "google" : "meta";
  // One curve per bound platform; a lone curve takes the full row, an odd last one too.
  const curves = (label: string, metric: string): TemplateWidget[] =>
    bound.map((x, i) => ({
      type: "timeseries" as const,
      title: several ? `${label} — ${PLATFORM_LABEL[x]}` : label,
      width: bound.length % 2 === 1 && i === bound.length - 1 ? "full" as const : "half" as const,
      config: { metric, source: x },
    }));
  const campaigns = (): TemplateWidget[] =>
    bound.map((x) => ({ type: "table" as const, title: `Campagnes ${PLATFORM_LABEL[x]}`, width: "full" as const, config: { kind: "campaigns", source: x, limit: 10 } }));

  if (id === "blank") {
    return [text("Décrivez au **copilote IA** (bouton Copilote) ce que ce dashboard doit montrer : il ajoute les widgets pour vous. Vous pouvez aussi les ajouter à la main avec **Modifier**.")];
  }

  if (id === "ecommerce") {
    const w: TemplateWidget[] = [
      text("**Performance e-commerce.** Revenu, ROAS et coût par achat sur la période choisie en haut de page, comparés à la période précédente."),
      kpi("Dépenses", "spend"), kpi("Revenu", "revenue"), kpi("ROAS", "roas"),
      kpi("Achats", "purchases"), kpi("Coût par achat", "cpa"), kpi("Taux de conversion", "cr"),
      { type: "platform_table", title: "Vue par plateforme", width: "full", config: {} },
      ...curves("Revenu quotidien", "revenue"),
      ...curves("ROAS quotidien", "roas"),
    ];
    if (p.meta || p.google) w.push({ type: "funnel", title: "Entonnoir de conversion", width: p.meta ? "half" : "full", config: { source: funnelSource } });
    if (p.meta) w.push({ type: "top_creatives", title: "Top créas Meta", width: "half", config: { limit: 6 } });
    w.push(...campaigns());
    if (p.meta || p.tiktok) w.push({ type: "pacing", title: "Suivi du budget mensuel", width: "full", config: {} });
    return w;
  }

  if (id === "leadgen") {
    const w: TemplateWidget[] = [
      text("**Génération de leads.** Volume de leads, coût par lead et taux de conversion sur la période choisie, comparés à la période précédente. Vérifiez l'action de conversion du compte (réglages du dashboard) : elle doit être le lead."),
      kpi("Dépenses", "spend"), kpi("Leads", "purchases"), kpi("Coût par lead", "cpa"),
      kpi("Clics", "clicks"), kpi("CPC", "cpc"), kpi("Taux de conversion", "cr"),
      { type: "platform_table", title: "Vue par plateforme", width: "full", config: {} },
      ...curves("Leads quotidiens", "purchases"),
      ...curves("Dépenses quotidiennes", "spend"),
    ];
    if (p.meta) {
      w.push({ type: "meta_actions", title: "Actions Meta", width: "half", config: { limit: 10 } });
      w.push({ type: "demographics", title: "Démographie Meta", width: "half", config: { metric: "purchases" } });
    }
    w.push(...campaigns());
    if (p.google) {
      w.push({ type: "table", title: "Top mots-clés", width: "half", config: { kind: "keywords", source: "google", limit: 10 } });
      w.push({ type: "table", title: "Termes de recherche", width: "half", config: { kind: "search_terms", source: "google", limit: 10 } });
    }
    return w;
  }

  // creatives
  const w: TemplateWidget[] = [
    text("**Créas & tests.** Les créas qui portent la performance, les tests du labo et leurs learnings, les vues vidéo."),
    kpi("Dépenses", "spend"), kpi("CTR", "ctr"), kpi("CPA", "cpa"),
  ];
  if (p.meta) {
    w.push({ type: "top_creatives", title: "Top créas Meta", width: "full", config: { limit: 10 } });
    w.push({ type: "ab_tests", title: "Tests créa (labo) + learnings", width: "full", config: {} });
    w.push({ type: "demographics", title: "Démographie Meta", width: "half", config: { metric: "spend" } });
    w.push({ type: "geo_device", title: "Répartition par appareil", width: "half", config: { source: "meta", dimension: "device" } });
  }
  w.push(...curves("CTR quotidien", "ctr"));
  w.push(...campaigns());
  return w;
}
