/**
 * Reprend les pages d'un rapport Looker Studio dans un dashboard : même nom de page, mêmes graphiques dans le même ordre.
 *   npx tsx --env-file=.env.local scripts/looker/build-pages.ts <structure.json> <id du dashboard>            → à blanc : ce qui serait créé, ce qui ne peut pas l'être
 *   npx tsx --env-file=.env.local scripts/looker/build-pages.ts <structure.json> <id du dashboard> --write    → crée les pages (remplace celles déjà reprises de ce Looker)
 *   … --write --replace-templates → retire aussi les pages des modèles génériques (Suivi hebdo, Google Ads, Meta, TikTok)
 * structure.json vient de scripts/looker/structure.py (définition du rapport lue dans Looker Studio).
 * Règle : un graphique dont un champ ou un filtre ne se traduit pas n'est PAS créé (un chiffre non filtré serait faux) ; il est listé en tête de page.
 */
import fs from "node:fs";
import { prisma } from "@/lib/prisma";
import { parseDefinitions, type DashboardDefinitions, type DefPlatform, type RatioDef } from "@/lib/dashboard-definitions";
import { createPageWithWidgets, validatePageWidgets, MAX_PAGES, MAX_WIDGETS_PER_PAGE, type PageWidgetSpec } from "@/lib/dashboard-pages";
import { BUILTIN_RATIOS } from "@/lib/dashboard-custom";
import type { WidgetWhere } from "@/lib/dashboard-types";

interface Leaf { include: boolean; field: string | null; formula?: string | null; op: string | null; values: string[] }
type Expr = Leaf | { and: Expr[] } | { or: Expr[] } | null;
interface Concept { field?: string | null; name?: string | null; formula?: string | null }
interface Component {
  type: string; top: number; left: number; width: number; text?: string; title?: string | null;
  dimensions?: Concept[]; metrics?: Concept[]; filters?: Array<{ name: string | null; expr: Expr }>;
  inheritFilters?: boolean; dateDuration?: { startOffsetUnit?: number; startOffset?: number } | null; rows?: number;
}
interface Page { id: string; name: string; hidden: boolean; filters: Array<{ name: string | null; expr: Expr }>; components: Component[] }

const norm = (s: string | null | undefined): string => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "");
const BASE: Record<string, string> = { cost: "cost", clicks: "clicks", impressions: "impressions", impr: "impressions", ctr: "ctr", cpc: "cpc", cpm: "cpm" };
const PLATFORM_WORDS: Array<[RegExp, DefPlatform | "other"]> = [
  [/google|adwords/i, "google"], [/facebook|meta|instagram/i, "meta"], [/tiktok/i, "tiktok"],
  [/linkedin|bing|microsoft|pinterest|snap|twitter|apple|analytics|ga4|hubspot|sheet|matomo|shopify|magento/i, "other"],
];
const platformOf = (v: string): DefPlatform | "other" | null => PLATFORM_WORDS.find(([re]) => re.test(v))?.[1] ?? null;

class Skip extends Error {}

function leaves(e: Expr): Leaf[] {
  if (!e) return [];
  if ("and" in e) return e.and.flatMap(leaves);
  if ("or" in e) throw new Skip("filtre « ou » entre plusieurs conditions");
  return [e];
}

/** The fields the conversion can name: the dashboard's definitions, the base measures and the built-in rates. */
function catalog(defs: DashboardDefinitions) {
  const metric = new Map<string, string>(Object.entries(BASE));
  for (const id of Object.keys(BUILTIN_RATIOS)) metric.set(id, id);
  for (const m of defs.metrics) metric.set(norm(m.name), m.id);
  for (const r of defs.ratios) metric.set(norm(r.name), r.id);
  const segment = new Map<string, string>([["platform", "by_platform"], ["campaign", "by_campaign"], ["campaignname", "by_campaign"]]);
  for (const s of defs.segments) if (!segment.has(norm(s.name))) segment.set(norm(s.name), s.id);
  return { metric, segment };
}

function convert(page: Page, defs: DashboardDefinitions, bound: Record<DefPlatform, boolean>, addRatio: (r: RatioDef) => void) {
  const cat = catalog(defs);
  const skipped = new Map<string, number>();
  const skip = (why: string) => skipped.set(why, (skipped.get(why) ?? 0) + 1);
  const widgets: PageWidgetSpec[] = [];
  const names = new Map<string, string>([...defs.metrics, ...defs.ratios].map((x) => [x.id, x.name] as [string, string]));
  const label = (id: string) => names.get(id) ?? BUILTIN_RATIOS[id]?.name ?? ({ cost: "Dépenses", clicks: "Clics", impressions: "Impressions" } as Record<string, string>)[id] ?? id;

  const metricId = (c: Concept): string => {
    if (c.formula) {
      // « SUM(a) / SUM(b) » written in the report itself: the dashboard's ratio with those two sides, created when missing.
      const m = /^\s*SUM\(t0\.(\w+?)\)\s*\/\s*SUM\(t0\.(\w+?)\)\s*$/.exec(c.formula);
      const a = m ? cat.metric.get(norm(m[1])) : undefined;
      const b = m ? cat.metric.get(norm(m[2])) : undefined;
      const sides = new Set([...defs.metrics.map((x) => x.id), "cost", "clicks", "impressions"]);
      if (!m || !a || !b || !sides.has(a) || !sides.has(b)) throw new Skip("formule du rapport non reprise");
      const existing = defs.ratios.find((r) => r.numerator === a && r.denominator === b);
      if (existing) return existing.id;
      const name = (c.name ?? `${label(a)} / ${label(b)}`).slice(0, 60);
      const id = `lk_${a}_par_${b}`.slice(0, 60);
      const unit = a === "cost" ? "money" : b === "clicks" || b === "impressions" ? "percent" : b === "cost" ? "number" : "number";
      addRatio({ id, name, unit, numerator: a, denominator: b });
      names.set(id, name);
      cat.metric.set(norm(name), id);
      return id;
    }
    const id = cat.metric.get(norm(c.field));
    if (!id) throw new Skip(`champ « ${(c.name ?? c.field ?? "?").replace(/^_+|_+$/g, "").replace(/_+/g, " ")} » non repris`);
    return id;
  };

  /** Filters of the page and of the chart → one platform and row conditions. */
  const narrowing = (c: Component): { platform?: DefPlatform; where: WidgetWhere[] } => {
    const out: { platform?: DefPlatform; where: WidgetWhere[] } = { where: [] };
    const all = [...(c.inheritFilters === false ? [] : page.filters), ...(c.filters ?? [])];
    for (const f of all) for (const l of leaves(f.expr)) {
      const field = norm(l.field);
      if (!l.field || l.formula) throw new Skip("filtre sur un champ calculé du rapport");
      if (field === "datasourcename" || field === "datasourcetype" || field === "connector" || field === "platform") {
        if (!l.include) {
          // « Everything but LinkedIn » changes nothing here (it is not read); excluding a platform that IS read cannot be said by one platform filter.
          const hit = l.values.map(platformOf).find((p): p is DefPlatform => p === "google" || p === "meta" || p === "tiktok");
          if (hit && field === "platform") out.where.push({ by: "by_platform", op: "eq", values: [{ google: "Google", meta: "Meta", tiktok: "TikTok" }[hit]], exclude: true });
          continue; // KW / Search Term sources repeat the same spend: nothing to exclude on our side
        }
        if (l.values.some((v) => /\bKW\b|search term|keyword/i.test(v))) throw new Skip("données par mot-clé / terme de recherche");
        const p = l.values.map(platformOf).find(Boolean);
        if (p === "other") throw new Skip("plateforme non reliée (LinkedIn, Bing, Pinterest, GA4…)");
        if (p) { if (out.platform && out.platform !== p) throw new Skip("deux plateformes dans le même filtre"); out.platform = p; }
        continue; // a source named after the client only: nothing to narrow
      }
      const op = l.op === "PT" ? "contains" : l.op === "EQ" || l.op === "IN" ? "eq" : l.op === "BW" ? "starts" : null;
      const by = cat.segment.get(field);
      if (!by || !op || !l.values.length) throw new Skip(`filtre « ${f.name ?? l.field} » non repris`);
      out.where.push({ by, op, values: l.values, ...(l.include ? {} : { exclude: true }) });
    }
    if (out.platform && !bound[out.platform]) throw new Skip(`aucun compte ${out.platform} rattaché`);
    return out;
  };

  const weeksOf = (c: Component): number | "month" | null => {
    const d = c.dateDuration;
    if (!d || d.startOffsetUnit === undefined) return null;
    if (d.startOffsetUnit === 5) return [4, 8, 12, 26].find((n) => n >= (d.startOffset ?? 8)) ?? 26; // weeks
    if (d.startOffsetUnit === 6) return (d.startOffset ?? 0) === 0 ? "month" : 26;                      // months
    return null;
  };
  const width = (c: Component, n = 1): string => (n > 1 || c.width < 700 ? "third" : c.width < 1300 ? "half" : "full");

  for (const c of page.components) {
    if (["simple-description", "simple-text", "simple-daterangepicker", "dimension-filter", "button", "shape"].includes(c.type)) continue;
    try {
      const narrow = narrowing(c);
      const common = { ...(narrow.platform ? { platform: narrow.platform } : {}), ...(narrow.where.length ? { where: narrow.where } : {}) };
      const span = weeksOf(c);
      const dims = (c.dimensions ?? []).filter((d) => d.field);
      const isDate = (d: Concept) => /date|week|month|semaine|mois/.test(norm(d.field));
      if (c.type === "kpi-metric") {
        const id = metricId((c.metrics ?? [])[0] ?? {});
        const month = span === "month";
        widgets.push({ type: "custom_kpi", title: `${(c.metrics?.[0]?.name ?? label(id))}${month ? " — ce mois" : ""}`.slice(0, 120), width: "third", config: { metric: id, ...common, ...(month ? { period: "month" } : {}) } });
      } else if (["simple-linechart", "simple-areachart", "simple-barchart", "simple-combochart"].includes(c.type) && dims.length === 1 && isDate(dims[0])) {
        const ids = (c.metrics ?? []).map(metricId);
        const weeks = typeof span === "number" ? span : narrow.where.length ? 8 : 0;
        if (span === "month") throw new Skip("courbe « ce mois »");
        for (const id of ids) widgets.push({ type: "custom_timeseries", title: `${label(id)}${weeks ? ` — ${weeks} dernières semaines` : ""}`.slice(0, 120), width: ids.length > 1 ? "third" : width(c), config: { metric: id, ...(weeks ? { weeks } : {}), ...common } });
      } else if (["simple-table", "pivot-table", "simple-barchart", "simple-piechart"].includes(c.type) && dims.length >= 1) {
        if (dims.length > 1) throw new Skip("tableau à plusieurs dimensions");
        const by = cat.segment.get(norm(dims[0].field));
        if (!by) throw new Skip(`tableau par « ${(dims[0].name ?? dims[0].field ?? "?").replace(/^_+|_+$/g, "").replace(/_+/g, " ")} »`);
        // The table's own conversions column: its first metric that is one of the dashboard's custom counts.
        const custom = (c.metrics ?? []).map((m) => { try { return metricId(m); } catch { return null; } }).find((id) => !!id && defs.metrics.some((x) => x.id === id && x.unit === "number"));
        const segName = by === "by_campaign" ? "campagne" : by === "by_platform" ? "plateforme" : (defs.segments.find((s) => s.id === by)?.name ?? by).toLowerCase();
        widgets.push({ type: "segment_table", title: (c.title ?? `Par ${segName}`).slice(0, 120), width: "full", config: { segment: by, ...(custom ? { metric: custom } : {}), ...common, ...(span === "month" ? { period: "month" } : {}), ...(by === "by_campaign" ? { limit: Math.min(Math.max(c.rows ?? 25, 5), 50) } : {}) } });
      } else {
        throw new Skip(`graphique « ${c.type} »`);
      }
    } catch (e) {
      if (!(e instanceof Skip)) throw e;
      skip(e.message);
    }
  }
  return { widgets, skipped };
}

async function main() {
  const [file, dashboardId] = process.argv.slice(2);
  const write = process.argv.includes("--write");
  if (!file || !dashboardId) throw new Error("usage : build-pages.ts <structure.json> <id du dashboard> [--write] [--replace-templates]");
  const report = JSON.parse(fs.readFileSync(file, "utf8")) as { name: string; pages: Page[] };
  const d = await prisma.dashboard.findUnique({ where: { id: dashboardId }, select: { id: true, name: true, kind: true, definitions: true, metaAccountId: true, googleCustomerId: true, sources: { where: { kind: "tiktok", status: "active" }, select: { id: true } } } });
  if (!d) throw new Error("dashboard introuvable");
  const defs = parseDefinitions(d.definitions ?? "{}");
  const extra = d.kind === "consultant" ? defs.extraAccounts : undefined;
  const bound = { meta: !!d.metaAccountId || !!extra?.meta?.length, google: !!d.googleCustomerId || !!extra?.google?.length, tiktok: d.sources.length > 0 };
  const newRatios: RatioDef[] = [];
  const working: DashboardDefinitions = { ...defs, ratios: [...defs.ratios] };
  const addRatio = (r: RatioDef) => { if (!working.ratios.some((x) => x.id === r.id)) { working.ratios.push(r); newRatios.push(r); } };

  console.log(`# ${report.name} → ${d.name}`);
  const built: Array<{ page: Page; widgets: PageWidgetSpec[]; note: string }> = [];
  for (const page of report.pages) {
    if (page.hidden) continue;
    const { widgets, skipped } = convert(page, working, bound, addRatio);
    const total = widgets.length + [...skipped.values()].reduce((a, b) => a + b, 0);
    const why = [...skipped.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} × ${k}`);
    console.log(`${widgets.length ? "+" : "-"} ${page.name} : ${widgets.length}/${total} graphiques repris${why.length ? ` | non repris : ${why.join(" ; ")}` : ""}`);
    if (!widgets.length) continue;
    const note = `**Page « ${page.name} » du rapport Looker.**${why.length ? ` Non repris ici : ${why.join(" ; ")}.` : " Tous ses graphiques sont repris."}`;
    built.push({ page, widgets, note });
  }
  if (!write) return;

  if (newRatios.length) await prisma.dashboard.update({ where: { id: d.id }, data: { definitions: JSON.stringify(parseDefinitions(working)) } });
  const generic = process.argv.includes("--replace-templates") ? ["Suivi hebdo", "Google Ads", "Meta", "TikTok"] : [];
  const removed = await prisma.dashboardPage.deleteMany({ where: { dashboardId: d.id, OR: [{ intent: { startsWith: "looker:" } }, ...(generic.length ? [{ name: { in: generic }, intent: null }] : [])] } });
  let created = 0;
  for (const b of built) {
    // A long Looker page becomes several pages of the dashboard (24 widgets each at most).
    const all: PageWidgetSpec[] = [{ type: "text", title: b.page.name, width: "full", config: { markdown: b.note } }, ...b.widgets];
    for (let i = 0, part = 1; i < all.length; i += MAX_WIDGETS_PER_PAGE, part++) {
      if ((await prisma.dashboardPage.count({ where: { dashboardId: d.id } })) >= MAX_PAGES) { console.log(`! ${MAX_PAGES} pages atteintes : « ${b.page.name} »${part > 1 ? ` (suite ${part})` : ""} et les suivantes ne sont pas créées`); return; }
      await createPageWithWidgets(d.id, { name: `${b.page.name}${part > 1 ? ` (${part})` : ""}`.slice(0, 40), intent: `looker:${b.page.id}`, widgets: validatePageWidgets(all.slice(i, i + MAX_WIDGETS_PER_PAGE)) });
      created++;
    }
  }
  console.log(`→ /d/${d.id} : ${removed.count} pages retirées, ${created} créées, ${newRatios.length} ratios ajoutés aux définitions`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
