/**
 * Un dashboard consultant « <Client> – Pilotage » par client suivi dans Funnel : comptes du client,
 * définitions converties de Funnel pour ses comptes et page « Suivi hebdo ».
 *   npx tsx --env-file=.env.local scripts/funnel/build-consultant-dashboards.ts <dir des extractions Funnel>           → à blanc : dit ce qui serait fait et si les comptes se lisent
 *   npx tsx --env-file=.env.local scripts/funnel/build-consultant-dashboards.ts <dir des extractions Funnel> --write   → crée / complète
 *   … --write --refresh-definitions → réécrit aussi les définitions des dashboards déjà créés (retouches manuelles perdues)
 * Rejouable : un dashboard consultant du même nom est complété (définitions s'il n'en a pas, page si elle manque), jamais recréé.
 */
import fs from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { createDashboardForUser, extractRows } from "@/lib/dashboard-widgets";
import { createPageWithWidgets, validatePageWidgets } from "@/lib/dashboard-pages";
import { fromFunnelFields, metaWindowsFromFunnelLabel, parseDefinitions, type DefPlatform, type FunnelField } from "@/lib/dashboard-definitions";
import { mainMetric, pageTemplate } from "@/lib/dashboard-page-templates";
import { getAccountInsightsCachedWithMeta } from "@/lib/insights";
import { getMetaSystemToken } from "@/lib/meta-api";
import { relayDirectTool } from "@/lib/relay-tool";
import { lastFullDays } from "@/lib/date-ranges";

const OWNER = "bot@impulse-analytics.com";
/** Le compte principal de chaque client (Funnel en liste parfois plusieurs : pays, anciens comptes). */
const TARGETS: Array<{ file: string; name: string; meta?: string; google?: string; existing?: string; note?: string; metaActions?: Record<string, [string, string]>; extraMeta?: string[]; extraGoogle?: string[] }> = [
  { file: "B_aba", name: "Béaba", meta: "1427783260871010" },
  { file: "Cotton_Bird", name: "Cotton Bird", meta: "108994799191266", extraMeta: ["1248520098607619", "101529926872905", "1765998080376994"], note: "France + Espagne, Pays-Bas, Allemagne" },
  { file: "France_Montgolfiere", name: "France Montgolfière", meta: "361878548", google: "6123576469", extraGoogle: ["1854416760"], note: "Google France Montgolfières : pas d'accès (normal, Melvin 2026-12-01) ; « Airshow » lu en compte supplémentaire" },
  { file: "Hellin_Taquin", name: "Hellin", meta: "630401743416154", google: "3028549174", extraMeta: ["317336767404283"], note: "Hellin + Taquin" },
  // Le compte Meta d'ICN se lit bien avec le jeton de l'agence (vérifié 2026-12-01) : compte supplémentaire du dashboard existant (Google + TikTok).
  { file: "ICN", name: "ICN", existing: "cmx3evz090024fuat9hgnkrlc", extraMeta: ["618725045351314"] },
  // Fiche HQ projects/joista/client.yaml : l'achat est la conversion personnalisée « Achat » ; Funnel la désigne par un code d'événement pixel que Meta ne rend pas.
  { file: "Joista", name: "Joïsta", meta: "2587283798144117", metaActions: { "offsite_conversion.fb_pixel_custom.f13c4fbf062ec423428436096071c317": ["offsite_conversion.custom.1115123507182550", "Achat (conv. perso)"] } },
  { file: "Kiddom", name: "Kiddom", google: "1389897830" },
  { file: "Leroy_Merlin", name: "Leroy Merlin South Africa", meta: "1229846817158973", google: "1043604752" },
  { file: "LuxTrust", name: "LuxTrust", google: "7663625249" },
  { file: "Majorant", name: "Majorant", meta: "1634049117635357", google: "5228298221" },
  { file: "PGE_PGO", name: "PGE-PGO", meta: "1228057679041753", google: "9012971302" },
  { file: "Terres_Olive", name: "Terres Olive", meta: "1537738093965425" },
  { file: "Vins_de_Provence", name: "Vins de Provence", meta: "836912136394205", google: "4368639392", extraMeta: ["847885395010103"], note: "CIVP + Wines of Provence" },
  { file: "Vorwerk", name: "Vorwerk", meta: "554304992122341", google: "7007144389", extraMeta: ["761130182982479"], extraGoogle: ["6364586756"], note: "Thermomix + Kobold, Google e-commerce + lead" },
  { file: "XPENG", name: "XPENG", meta: "1373044916704261", google: "8213168400", note: "« XPENG 2 » (Meta 1737557790512629) et Google : le client n'a pas ouvert l'accès à l'agence (refus Meta #200 et Google, 2026-12-01)" },
  { file: "Yale_Home", name: "Yale Home", meta: "1940599586882323", google: "1819850645" },
  // Clients de l'espace Funnel partagé « Impulse Analytics » : extraction par scripts/funnel/shared-client.mjs (sources + champs de leur Looker).
  { file: "Collines_de_Provence", name: "Collines de Provence", meta: "329520384970312", google: "1951779329" },
  { file: "Decathlon_Travel", name: "Decathlon Travel", meta: "4405766902815871", google: "2399262480" },
  { file: "Route_des_Langues", name: "La Route des Langues", meta: "10151415273323316", google: "3936517277" },
  { file: "Naturalia_Franchise", name: "Naturalia Franchise", meta: "819125191508104", google: "9489852686" },
  { file: "Haight", name: "Haight", meta: "752633863458773", google: "5414080703" },
  { file: "France_Emploi_Domicile", name: "France Emploi Domicile", meta: "1592319804884033", google: "4619948411" },
];

async function readable(t: { meta?: string; google?: string }): Promise<{ meta?: string; google?: string }> {
  const range = lastFullDays(7);
  const out: { meta?: string; google?: string } = {};
  if (t.meta) {
    try { const r = await getAccountInsightsCachedWithMeta(getMetaSystemToken(), t.meta, range); out.meta = `ok, ${Math.round(Number(r.data.spend ?? 0))} ${r.data.currency ?? ""} sur 7 j`; }
    catch (e) { out.meta = `ILLISIBLE (${(e as Error).message.slice(0, 80)})`; }
  }
  if (t.google) {
    try {
      const rows = extractRows(await relayDirectTool("mcp-google-ads.Custom_GAQL_Query", { input: JSON.stringify({ customer_id: t.google, gaql_query: `SELECT customer.descriptive_name, customer.currency_code, metrics.cost_micros FROM customer WHERE segments.date BETWEEN '${range.since}' AND '${range.until}'` }) }, 30000));
      const c = (rows[0]?.customer ?? {}) as Record<string, unknown>;
      const m = (rows[0]?.metrics ?? {}) as Record<string, unknown>;
      out.google = `ok, ${Math.round(Number(m.costMicros ?? m.cost_micros ?? 0) / 1e6)} ${c.currencyCode ?? c.currency_code ?? ""} sur 7 j`;
    } catch (e) { out.google = `ILLISIBLE (${(e as Error).message.slice(0, 80)})`; }
  }
  return out;
}

interface FunnelDump { fields: FunnelField[]; common?: unknown; sources: { source_groups?: Array<{ platform: string; remote_key: string; sources: Array<{ id?: string; name: string; definition_label?: string }> }> } }
const FUNNEL_PLATFORM: Record<string, DefPlatform> = { adwords: "google", facebookads: "meta", tiktok: "tiktok" };

/** Quand un compte Meta a plusieurs sources Funnel : celle sans fenêtre imposée, sinon 7 j clic + 1 j vue, 7 j clic, 1 j clic. */
const metaSourceRank = (label: string): number => (/^Ad \| Actions/.test(label) ? 1 : /7-day click, 1-day view/.test(label) ? 2 : /7-day click/.test(label) ? 3 : /1-day click/.test(label) ? 4 : 9);

/** Les définitions du client, les règles écrites par compte tranchées pour les comptes du dashboard. */
function convert(dir: string, t: (typeof TARGETS)[number], bound?: { meta?: string | null; google?: string | null }) {
  const dump = JSON.parse(fs.readFileSync(path.join(dir, `${t.file}.json`), "utf8")) as FunnelDump;
  const ids: Partial<Record<DefPlatform, string | null | undefined>> = bound ? { meta: bound.meta, google: bound.google } : { meta: t.meta, google: t.google };
  const extra: Partial<Record<DefPlatform, string[]>> = { meta: t.extraMeta ?? [], google: t.extraGoogle ?? [] };
  const sourceNames: Partial<Record<DefPlatform, string[]>> = {};
  const accounts: Partial<Record<DefPlatform, Array<{ id: string; names: string[]; sourceKeys: string[] }>>> = {};
  for (const g of dump.sources.source_groups ?? []) {
    const p = FUNNEL_PLATFORM[g.platform];
    if (!p) continue;
    // TikTok : tous les comptes du client ; Meta et Google : le compte du dashboard.
    const account = g.remote_key.split(":").pop() ?? "";
    if (p !== "tiktok" && account !== ids[p] && !extra[p]?.includes(account)) continue;
    sourceNames[p] = [...(sourceNames[p] ?? []), ...g.sources.map((x) => x.name)];
    if (p !== "tiktok") {
      const list = (accounts[p] ??= []);
      const known = list.find((a) => a.id === account);
      // Les clés de source servent aux règles de l'espace Funnel partagé (« cette source-là, c'est tel client »).
      const keys = g.sources.map((x) => `${g.platform}:${x.id ?? ""}`);
      if (known) { known.names.push(...g.sources.map((x) => x.name)); known.sourceKeys.push(...keys); } else list.push({ id: account, names: g.sources.map((x) => x.name), sourceKeys: keys });
    }
  }
  const definitions = fromFunnelFields(dump.fields.filter((f) => f.field_id), { sourceNames, accounts }).definitions;
  // L'attribution Meta du rapport = celle de la source Funnel du compte (« Ad | 7-day click, 1-day view | … »).
  const metaSource = (dump.sources.source_groups ?? []).find((g) => g.platform === "facebookads" && g.remote_key.split(":").pop() === ids.meta)?.sources.filter((x) => /^Ad \| /.test(x.definition_label ?? "")).sort((a, b) => metaSourceRank(a.definition_label ?? "") - metaSourceRank(b.definition_label ?? ""))[0];
  const metaWindows = metaSource ? metaWindowsFromFunnelLabel(metaSource.definition_label ?? "") : null;
  // Actions Meta que Funnel nomme autrement que Meta : la correspondance connue du client.
  for (const m of definitions.metrics) for (const term of m.terms) {
    const known = term.platform === "meta" ? t.metaActions?.[term.key] : undefined;
    if (known) { term.key = known[0]; term.label = known[1]; }
  }
  // « Clicks » de l'espace Funnel : s'il lit facebookads-actions.link_click, le dashboard compte les clics sur le lien.
  const linkClicks = JSON.stringify(dump.common ?? []).includes("facebookads-actions.link_click");
  const extraAccounts = t.extraMeta?.length || t.extraGoogle?.length ? { extraAccounts: { ...(t.extraMeta?.length ? { meta: t.extraMeta } : {}), ...(t.extraGoogle?.length ? { google: t.extraGoogle } : {}) } } : {};
  return { ...definitions, ...(metaWindows ? { metaWindows } : {}), ...(linkClicks ? { metaClicks: "link" as const } : {}), ...extraAccounts };
}

async function main() {
  const dir = process.argv[2];
  const write = process.argv.includes("--write");
  /** Réécrit les définitions d'un dashboard existant (perd les retouches faites à la main dans l'éditeur). */
  const refresh = process.argv.includes("--refresh-definitions");
  const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");
  if (!dir) throw new Error("usage : build-consultant-dashboards.ts <dir des extractions Funnel> [--write] [--only=Fichier,…]");
  const owner = await prisma.user.findUnique({ where: { email: OWNER }, select: { id: true } });
  if (!owner) throw new Error(`propriétaire ${OWNER} introuvable`);
  for (const t of TARGETS) {
    if (only && !only.includes(t.file)) continue;
    const peek = t.existing ? await prisma.dashboard.findUnique({ where: { id: t.existing }, select: { metaAccountId: true, googleCustomerId: true } }) : await prisma.dashboard.findFirst({ where: { kind: "consultant", name: `${t.name} – Pilotage` }, select: { metaAccountId: true, googleCustomerId: true } });
    // Un dashboard existant est converti pour SES comptes (ils peuvent différer de la cible : compte illisible à la création).
    const definitions = convert(dir, t, peek ? { meta: peek.metaAccountId, google: peek.googleCustomerId } : undefined);
    const title = `${t.name} – Pilotage`;
    const existing = t.existing
      ? await prisma.dashboard.findUnique({ where: { id: t.existing }, select: { id: true, definitions: true, metaAccountId: true, googleCustomerId: true } })
      : await prisma.dashboard.findFirst({ where: { kind: "consultant", name: title }, select: { id: true, definitions: true, metaAccountId: true, googleCustomerId: true } });
    const access = existing ? {} : await readable(t);
    const blocked = !existing && [access.meta, access.google].filter(Boolean).every((s) => s!.startsWith("ILLISIBLE"));
    const main = mainMetric(definitions);
    console.log(`${existing ? "=" : blocked ? "!" : write ? "+" : "~"} ${title} : ${definitions.segments.length} segments, ${definitions.metrics.length} métriques, ${definitions.ratios.length} ratios, métrique du rapport « ${main?.name ?? "—"} »`
      + (existing ? ` (existe : /d/${existing.id})` : ` | Meta ${access.meta ?? "—"} | Google ${access.google ?? "—"}`) + (t.note ? ` | ${t.note}` : ""));
    if (!write || blocked) continue;
    let id = existing?.id;
    if (!id) {
      const usable = { meta: access.meta?.startsWith("ok") ? t.meta : undefined, google: access.google?.startsWith("ok") ? t.google : undefined };
      const purchases = !!main && /purchase|achat/i.test(main.name);
      const created = await createDashboardForUser({ userId: owner.id, name: title, kind: "consultant", template: purchases ? "ecommerce" : "leadgen", metaAccountId: usable.meta ?? null, googleCustomerId: usable.google ?? null, accountLabel: t.name });
      id = created.id;
    }
    const empty = !existing || parseDefinitions(existing.definitions ?? "{}").segments.length + parseDefinitions(existing.definitions ?? "{}").metrics.length === 0;
    if (empty || refresh) await prisma.dashboard.update({ where: { id }, data: { definitions: JSON.stringify(definitions) } });
    const hasPage = await prisma.dashboardPage.findFirst({ where: { dashboardId: id, name: "Suivi hebdo" }, select: { id: true } });
    if (!hasPage) {
      const page = pageTemplate("weekly", { definitions, hasGa4: false });
      await createPageWithWidgets(id, { name: page.name, intent: null, widgets: validatePageWidgets(page.widgets) });
    }
    // Une page par plateforme lue par le dashboard, comme les pages « Google Overview » / « Facebook Overview » des Looker.
    const now = await prisma.dashboard.findUnique({ where: { id }, select: { metaAccountId: true, googleCustomerId: true, sources: { where: { kind: "tiktok", status: "active" }, select: { id: true } } } });
    const platforms = { google: !!now?.googleCustomerId || !!definitions.extraAccounts?.google?.length, meta: !!now?.metaAccountId || !!definitions.extraAccounts?.meta?.length, tiktok: !!now?.sources.length };
    for (const p of ["google", "meta", "tiktok"] as const) {
      if (!platforms[p]) continue;
      const page = pageTemplate(p, { definitions, hasGa4: false, platforms });
      if (await prisma.dashboardPage.findFirst({ where: { dashboardId: id, name: page.name }, select: { id: true } })) continue;
      await createPageWithWidgets(id, { name: page.name, intent: null, widgets: validatePageWidgets(page.widgets) });
    }
    console.log(`  → /d/${id}`);
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
