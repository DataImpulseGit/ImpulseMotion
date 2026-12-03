/**
 * Reprend les pages d'un rapport Looker Studio dans un dashboard : même nom de page, mêmes graphiques dans le même ordre.
 *   npx tsx --env-file=.env.local scripts/looker/build-pages.ts <structure.json> <id du dashboard>            → à blanc : ce qui serait créé, ce qui ne peut pas l'être
 *   npx tsx --env-file=.env.local scripts/looker/build-pages.ts <structure.json> <id du dashboard> --write    → crée les pages (remplace celles déjà reprises de ce Looker)
 *   … --funnel=<extraction Funnel du client> → reconnaît les champs sous leur nom d'origine (« Web_Purchases » = « Purchases »)
 *   … --write --replace-templates → retire aussi les pages des modèles génériques (Suivi hebdo, Google Ads, Meta, TikTok)
 * structure.json vient de scripts/looker/structure.py (définition du rapport lue dans Looker Studio).
 * Règle : un graphique dont un champ ou un filtre ne se traduit pas n'est PAS créé (un chiffre non filtré serait faux) ; il est listé en tête de page.
 */
import fs from "node:fs";
import { prisma } from "@/lib/prisma";
import { parseDefinitions, type DashboardDefinitions, type DefPlatform, type MetricDef, type RatioDef } from "@/lib/dashboard-definitions";
import { listDashboardConversionCatalog } from "@/lib/dashboard-widgets";
import { createPageWithWidgets, validatePageWidgets, MAX_PAGES, MAX_WIDGETS_PER_PAGE, type PageWidgetSpec } from "@/lib/dashboard-pages";
import { BUILTIN_RATIOS } from "@/lib/dashboard-custom";
import type { WidgetWhere } from "@/lib/dashboard-types";
import { segmentTitle } from "@/lib/dashboard-page-templates";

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
/** The values the hub's « Platform » dimension takes. A Looker filter « contains "Bin" » names the ones it is a piece of. */
const PLATFORM_VALUES: Array<[string, DefPlatform | "other"]> = [
  ["Google", "google"], ["Google Ads", "google"], ["Facebook", "meta"], ["Facebook Ads", "meta"], ["Meta", "meta"], ["Instagram", "meta"], ["TikTok", "tiktok"],
  ["Bing", "other"], ["Microsoft Advertising", "other"], ["LinkedIn", "other"], ["Pinterest", "other"], ["Snapchat", "other"], ["Twitter", "other"],
  ["Apple Search Ads", "other"], ["Criteo", "other"], ["Antvoice", "other"], ["Outbrain", "other"], ["Taboola", "other"],
];
/** Platforms a « Platform » filter value designates: null when it designates none we know (never to be read as « no filter »). */
function platformsNamed(value: string, op: string | null): Array<DefPlatform | "other"> | null {
  const v = value.toLowerCase();
  const hit = PLATFORM_VALUES.filter(([name]) => (op === "EQ" || op === "IN" ? name.toLowerCase() === v : op === "BW" ? name.toLowerCase().startsWith(v) : name.toLowerCase().includes(v))).map(([, p]) => p);
  const direct = platformOf(value);
  const all = [...new Set([...hit, ...(direct ? [direct] : [])])];
  return all.length ? all : null;
}

class Skip extends Error {}

function leaves(e: Expr): Leaf[] {
  if (!e) return [];
  if ("and" in e) return e.and.flatMap(leaves);
  if ("or" in e) {
    // « A or B » on the same field, same test: one condition with both values. Anything else cannot be said.
    const parts = e.or.flatMap(leaves);
    const first = parts[0];
    if (first && parts.every((p) => p.field === first.field && p.op === first.op && p.include === first.include && p.include)) return [{ ...first, values: parts.flatMap((p) => p.values) }];
    throw new Skip("filtre « ou » entre plusieurs conditions");
  }
  return [e];
}

/** The fields the conversion can name: the dashboard's definitions, the base measures and the built-in rates. */
function catalog(defs: DashboardDefinitions, aliases: Map<string, string>) {
  const metric = new Map<string, string>(Object.entries(BASE));
  for (const id of Object.keys(BUILTIN_RATIOS)) metric.set(id, id);
  for (const m of defs.metrics) metric.set(norm(m.name), m.id);
  for (const r of defs.ratios) metric.set(norm(r.name), r.id);
  const segment = new Map<string, string>([
    ["platform", "by_platform"], ["campaign", "by_campaign"], ["campaignname", "by_campaign"],
    ["adgroup", "by_ad_group"], ["adgroupname", "by_ad_group"], ["adset", "by_ad_group"], ["adsetname", "by_ad_group"], ["ad", "by_ad"], ["adname", "by_ad"],
  ]);
  for (const s of defs.segments) if (!segment.has(norm(s.name))) segment.set(norm(s.name), s.id);
  // Looker names a hub field by the name it was CREATED with (« Web_Purchases »), the dashboard by its current one (« Purchases »).
  for (const [alias, current] of aliases) {
    const m = metric.get(current);
    if (m && !metric.has(alias)) metric.set(alias, m);
    const sg = segment.get(current);
    if (sg && !segment.has(alias)) segment.set(alias, sg);
  }
  return { metric, segment };
}

/** norm(name at creation, read in the field's id) → norm(current name), from the client's Funnel extraction. */
function funnelAliases(file: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!file) return out;
  const dump = JSON.parse(fs.readFileSync(file, "utf8")) as { fields: Array<{ field_id?: string; field_name?: string }> };
  for (const f of dump.fields) {
    const created = /^(?:cf[0-9a-z]+|dim-[0-9a-z]+|[a-z]+-[0-9a-z]+)_(.+)$/.exec(f.field_id ?? "")?.[1];
    if (created && f.field_name) out.set(norm(created), norm(f.field_name));
  }
  return out;
}

/** Meta's own fields as the reporting hub names them → Meta action types. */
const META_NATIVE: Record<string, string> = {
  websitepurchases: "offsite_conversion.fb_pixel_purchase", purchases: "purchase", websiteleads: "offsite_conversion.fb_pixel_lead", leads: "lead",
  onfacebookleads: "onsite_conversion.lead_grouped", websiteaddstocart: "offsite_conversion.fb_pixel_add_to_cart", addstocart: "add_to_cart",
  websitecheckoutsinitiated: "offsite_conversion.fb_pixel_initiate_checkout", landingpageviews: "landing_page_view", linkclicks: "link_click",
  postengagement: "post_engagement", postengagements: "post_engagement", websiteregistrationscompleted: "offsite_conversion.fb_pixel_complete_registration",
  websitecontentviews: "offsite_conversion.fb_pixel_view_content", "3secondvideoviews": "video_view", videoviews: "video_view",
};
interface Native { googleActions: Array<{ id: string; name: string }> }

function convert(page: Page, defs: DashboardDefinitions, bound: Record<DefPlatform, boolean>, addRatio: (r: RatioDef) => void, native: Native, addMetric: (m: MetricDef) => void, aliases: Map<string, string>) {
  const cat = catalog(defs, aliases);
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
    const known = cat.metric.get(norm(c.field));
    const id = known ?? nativeMetric(c);
    if (!id) throw new Skip(`champ « ${(c.name ?? c.field ?? "?").replace(/^_+|_+$/g, "").replace(/_+/g, " ")} » non repris`);
    return id;
  };

  /**
   * A platform's own field (« Contact Sales (Liferay - Standard) » of Google Ads, « Website Purchases » of Facebook Ads),
   * or its « Cost per … »: a metric of one event, created in the dashboard's definitions when missing.
   */
  const nativeMetric = (c: Concept): string | null => {
    const m = /^(.*?)__(Google_Ads|Facebook_Ads)(_\d+)?_?$/.exec(c.field ?? "");
    if (!m) return null;
    let key = norm(m[1]);
    const costPer = key.startsWith("costper");
    if (costPer) key = key.slice(7);
    let metric: MetricDef | null = null;
    if (m[2] === "Google_Ads") {
      // The field is « <action> <account> »: the account's action whose name starts it (the longest one).
      const action = native.googleActions.filter((a) => norm(a.name) && key.startsWith(norm(a.name))).sort((a, b) => norm(b.name).length - norm(a.name).length)[0];
      if (action) metric = { id: `lk_g_${action.id}`, name: action.name.slice(0, 60), unit: "number", terms: [{ platform: "google", kind: "google_conversion", key: action.id, label: action.name, all: true }] };
    } else {
      const type = META_NATIVE[key] ?? META_NATIVE[key.replace(/s$/, "")];
      if (type) metric = { id: `lk_m_${type.replace(/[^a-z0-9]+/g, "_")}`.slice(0, 60), name: (c.name && !costPer ? c.name : m[1].replace(/^Cost_per_/, "").replace(/_+/g, " ")).slice(0, 60), unit: "number", terms: [{ platform: "meta", kind: "meta_action", key: type }] };
    }
    if (!metric) return null;
    addMetric(metric);
    names.set(metric.id, metric.name);
    if (!costPer) return metric.id;
    const ratio: RatioDef = { id: `lk_cost_par_${metric.id}`.slice(0, 60), name: `Coût par ${metric.name}`.slice(0, 60), unit: "money", numerator: "cost", denominator: metric.id };
    addRatio(ratio);
    names.set(ratio.id, ratio.name);
    return ratio.id;
  };

  /** Filters of the page and of the chart → one platform and row conditions. */
  const narrowing = (c: Component): { platform?: DefPlatform; where: WidgetWhere[] } => {
    const out: { platform?: DefPlatform; where: WidgetWhere[] } = { where: [] };
    const all = [...(c.inheritFilters === false ? [] : page.filters), ...(c.filters ?? [])];
    for (const f of all) for (const l of leaves(f.expr)) {
      const field = norm(l.field);
      if (!l.field || l.formula) throw new Skip("filtre sur un champ calculé du rapport");
      // The agency's shared budget sheet and its « which client » column: the dashboard is already one client's.
      if (/googlesheets|clientbudget|budgetdynamique/.test(field)) continue;
      // « Spend is not zero »: lines without spend add nothing to a sum.
      if ((field === "cost" || field === "impressions") && (l.op === "NU" || l.op === "LT") && !l.include) continue;
      if (field === "platform" && l.include) {
        // One platform of ours, and nothing else: anything wider, narrower or unknown cannot be shown.
        const named = l.values.map((v) => platformsNamed(v, l.op));
        if (named.some((n) => n === null)) throw new Skip(`plateforme « ${l.values.join(", ")} » inconnue`);
        const set = [...new Set(named.flatMap((n) => n ?? []))];
        if (set.includes("other")) throw new Skip("plateforme non reliée (LinkedIn, Bing, Pinterest, GA4…)");
        if (set.length !== 1) throw new Skip("plusieurs plateformes dans le même filtre");
        const p = set[0] as DefPlatform;
        if (out.platform && out.platform !== p) throw new Skip("deux plateformes dans le même filtre");
        out.platform = p;
        continue;
      }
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

  /** A tile's own period in days (« last 30 days ») → the widget's period, when it is one the dashboard knows. */
  const daysOf = (c: Component): string | null => {
    const d = c.dateDuration;
    if (!d || d.startOffsetUnit !== 3) return null;
    return [7, 30, 90, 365].includes(d.startOffset ?? 0) ? `d${d.startOffset}` : null;
  };
  const weeksOf = (c: Component): number | "month" | null => {
    const d = c.dateDuration;
    if (!d || d.startOffsetUnit === undefined) {
      // A fixed range (« January 2024 ») is a picture of the past the dashboard cannot pin.
      if (d && Object.keys(d).length) throw new Skip("période figée du graphique");
      return null;
    }
    if (d.startOffsetUnit === 3 && !daysOf(c)) throw new Skip("période propre au graphique");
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
      // The chart's own filters name what it shows (« Brand », « Non Brand ») — two charts of the same metric must not look alike.
      const tag = (c.filters ?? []).map((f) => f.name).filter((n): n is string => !!n && !/^(funnel|ex )/i.test(n)).join(", ");
      const titled = (t: string) => (tag ? `${t} · ${tag}` : t).slice(0, 120);
      const dims = (c.dimensions ?? []).filter((d) => d.field);
      const isDate = (d: Concept) => /date|week|month|semaine|mois/.test(norm(d.field));
      if (c.type === "kpi-metric") {
        const id = metricId((c.metrics ?? [])[0] ?? {});
        const period = span === "month" ? "month" : daysOf(c);
        const suffix = period === "month" ? " — ce mois" : period ? ` — ${period.slice(1)} derniers jours` : "";
        widgets.push({ type: "custom_kpi", title: titled(`${(c.metrics?.[0]?.name ?? label(id))}${suffix}`), width: "third", config: { metric: id, ...common, ...(period ? { period } : {}) } });
      } else if (["simple-linechart", "simple-areachart", "simple-barchart", "simple-combochart"].includes(c.type) && dims.length === 1 && isDate(dims[0])) {
        const ids = (c.metrics ?? []).map(metricId);
        const weeks = typeof span === "number" ? span : narrow.where.length ? 8 : 0;
        if (span === "month") throw new Skip("courbe « ce mois »");
        for (const id of ids) widgets.push({ type: "custom_timeseries", title: titled(`${label(id)}${weeks ? ` — ${weeks} dernières semaines` : ""}`), width: ids.length > 1 ? "third" : width(c), config: { metric: id, ...(weeks ? { weeks } : {}), ...common } });
      } else if (["simple-table", "pivot-table", "simple-barchart", "simple-piechart"].includes(c.type) && dims.length >= 1) {
        if (dims.length > 1) throw new Skip("tableau à plusieurs dimensions");
        const by = cat.segment.get(norm(dims[0].field));
        if (!by) throw new Skip(`tableau par « ${(dims[0].name ?? dims[0].field ?? "?").replace(/^_+|_+$/g, "").replace(/_+/g, " ")} »`);
        // The table's own conversions column: its first metric that is one of the dashboard's custom counts.
        const custom = (c.metrics ?? []).map((m) => { try { return metricId(m); } catch { return null; } }).find((id) => !!id && defs.metrics.some((x) => x.id === id && x.unit === "number"));
        // Ad names exist on Meta only (Google rows stop at the ad group).
        if (by === "by_ad" && narrow.platform !== "meta") throw new Skip("tableau par annonce hors Meta");
        const segName = by === "by_campaign" ? "campagne" : by === "by_platform" ? "plateforme" : by === "by_ad_group" ? "groupe d'annonces" : by === "by_ad" ? "annonce" : null;
        const segTitle = segName ? `Par ${segName}` : segmentTitle(defs.segments.find((s) => s.id === by)?.name ?? by);
        widgets.push({ type: "segment_table", title: titled(c.title ?? segTitle), width: "full", config: { segment: by, ...(custom ? { metric: custom } : {}), ...common, ...(span === "month" ? { period: "month" } : daysOf(c) ? { period: daysOf(c) } : {}), ...(by === "by_campaign" || by === "by_ad_group" || by === "by_ad" ? { limit: Math.min(Math.max(c.rows ?? 25, 5), 50) } : {}) } });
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
  const d = await prisma.dashboard.findUnique({ where: { id: dashboardId }, select: { id: true, userId: true, name: true, kind: true, definitions: true, metaAccountId: true, googleCustomerId: true, sources: { where: { kind: "tiktok", status: "active" }, select: { id: true } } } });
  if (!d) throw new Error("dashboard introuvable");
  const defs = parseDefinitions(d.definitions ?? "{}");
  const extra = d.kind === "consultant" ? defs.extraAccounts : undefined;
  const bound = { meta: !!d.metaAccountId || !!extra?.meta?.length, google: !!d.googleCustomerId || !!extra?.google?.length, tiktok: d.sources.length > 0 };
  const newRatios: RatioDef[] = [];
  const working: DashboardDefinitions = { ...defs, ratios: [...defs.ratios], metrics: [...defs.metrics] };
  const addMetric = (m: MetricDef) => { if (!working.metrics.some((x) => x.id === m.id)) { working.metrics.push(m); newRatios.push({ id: m.id, name: m.name, unit: "number", numerator: "", denominator: "" }); } };
  const aliases = funnelAliases(process.argv.find((a) => a.startsWith("--funnel="))?.slice(9));
  const skipPages = (process.argv.find((a) => a.startsWith("--skip-pages="))?.slice(13) ?? "").split("|").filter(Boolean);
  let native: Native = { googleActions: [] };
  try { native = { googleActions: (await listDashboardConversionCatalog(d)).googleActions }; } catch { /* without the catalog, native Google fields stay untranslated */ }
  const addRatio = (r: RatioDef) => { if (!working.ratios.some((x) => x.id === r.id)) { working.ratios.push(r); newRatios.push(r); } };

  console.log(`# ${report.name} → ${d.name}`);
  const built: Array<{ page: Page; widgets: PageWidgetSpec[]; note: string }> = [];
  for (const page of report.pages) {
    if (page.hidden || skipPages.some((p) => page.name.startsWith(p))) continue;
    const { widgets, skipped } = convert(page, working, bound, addRatio, native, addMetric, aliases);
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
  console.log(`→ /d/${d.id} : ${removed.count} pages retirées, ${created} créées, ${newRatios.length} métriques / ratios ajoutés aux définitions`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
