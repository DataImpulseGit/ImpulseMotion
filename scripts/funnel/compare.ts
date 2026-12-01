/**
 * Recette : chaque dashboard « <Client> – Pilotage » contre Funnel (la source des Looker), plateforme par plateforme.
 *   npx tsx --env-file=.env.local scripts/funnel/compare.ts <dir référence (reference.mjs)> [Fichier,…]
 * Lecture seule. Référence = sources principales de Funnel pour les comptes rattachés au dashboard
 * (les sources mots-clés, termes de recherche, géographie… redisent les mêmes dépenses).
 */
import fs from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { resolveWidgets } from "@/lib/dashboard-widgets";
import { parseDefinitions } from "@/lib/dashboard-definitions";
import { mainMetric } from "@/lib/dashboard-page-templates";

const DASHBOARD: Record<string, string> = {
  B_aba: "Béaba", Cotton_Bird: "Cotton Bird", France_Montgolfiere: "France Montgolfière", Hellin_Taquin: "Hellin", ICN: "ICN", Joista: "Joïsta", Kiddom: "Kiddom",
  Leroy_Merlin: "Leroy Merlin South Africa", Liferay: "Liferay", LuxTrust: "LuxTrust", Majorant: "Majorant", PGE_PGO: "PGE-PGO", Terres_Olive: "Terres Olive",
  Vins_de_Provence: "Vins de Provence", Vorwerk: "Vorwerk", XPENG: "XPENG", Yale_Home: "Yale Home",
};
const OURS: Record<string, string> = { adwords: "google", facebookads: "meta", tiktok: "tiktok" };
interface Source { platform: string; account: string; name: string; label?: string; row: number[] | null }
interface Reference { name: string; since: string; until: string; main: { id: string; name: string } | null; value: { id: string; name: string } | null; sources: Source[] }

/** The sources a Looker sums for one account: the ad-level one (or the nearest), plus Performance Max on Google. */
function primary(sources: Source[]): Source[] {
  const hasPmax = (s: Source): boolean => sources.some((x) => x.platform === "adwords" && x.account === s.account && /PMax Only/.test(x.label ?? ""));
  const rank = (s: Source): number => {
    const l = s.label ?? "";
    // With a Performance Max source beside it, the ad-level source is the rest of the account; without one, only a campaign-level source is complete.
    if (s.platform === "adwords") return /PMax Only/.test(l) ? 0 : /\] Campaign( \||$)/.test(l) ? (hasPmax(s) ? 3 : 1) : /\] Ad \|/.test(l) ? 2 : /\] Ad Group \|/.test(l) ? 2.5 : 99;
    if (s.platform === "facebookads") return /^Ad \| Actions/.test(l) ? 1 : /^Ad \| 7-day click, 1-day view/.test(l) ? 2 : /^Ad \| 7-day click/.test(l) ? 3 : /^Ad \| 1-day click/.test(l) ? 4 : /^Ad \| /.test(l) ? 5 : 99;
    if (s.platform === "tiktok") return l === "Basic Ad" ? 1 : 99;
    return 99;
  };
  const out: Source[] = [];
  const byAccount = new Map<string, Source[]>();
  for (const s of sources) byAccount.set(`${s.platform}:${s.account}`, [...(byAccount.get(`${s.platform}:${s.account}`) ?? []), s]);
  for (const list of byAccount.values()) {
    out.push(...list.filter((s) => rank(s) === 0));
    // An old source kept beside its replacement is empty: the one with figures wins, then the closest to ad level.
    const best = list.filter((s) => rank(s) > 0 && rank(s) < 99).sort((a, b) => Number(!!b.row) - Number(!!a.row) || rank(a) - rank(b))[0];
    if (best) out.push(best);
  }
  return out;
}

const pct = (ours: number, ref: number): string => (ref === 0 ? (ours === 0 ? "=" : "réf. 0") : `${ours >= ref ? "+" : ""}${(((ours - ref) / ref) * 100).toFixed(1)} %`);
const same = (ours: number, ref: number): boolean => Math.abs(ours - ref) <= Math.max(0.5, Math.abs(ref) * 0.005);

async function main() {
  const dir = process.argv[2];
  const only = process.argv[3]?.split(",");
  if (!dir) throw new Error("usage : compare.ts <dir référence> [Fichier,…]");
  const report: unknown[] = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    const key = file.replace(/\.json$/, "");
    if (!DASHBOARD[key] || (only && !only.includes(key))) continue;
    const ref = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")) as Reference;
    const d = await prisma.dashboard.findFirst({ where: { kind: "consultant", name: `${DASHBOARD[key]} – Pilotage` }, include: { sources: { where: { kind: "tiktok", status: "active" }, select: { externalId: true } } } });
    if (!d) { console.log(`\n## ${DASHBOARD[key]} : pas de dashboard`); continue; }
    const defs = parseDefinitions(d.definitions ?? "{}");
    const main = mainMetric(defs);
    const bound: Record<string, string[]> = {
      google: [...(d.googleCustomerId ? [d.googleCustomerId] : []), ...(defs.extraAccounts?.google ?? [])],
      meta: [...(d.metaAccountId ? [d.metaAccountId.replace(/^act_/, "")] : []), ...(defs.extraAccounts?.meta ?? [])],
      tiktok: d.sources.map((s) => s.externalId),
    };
    const used = primary(ref.sources).filter((s) => OURS[s.platform] && bound[OURS[s.platform]].includes(s.account));
    const elsewhere = primary(ref.sources).filter((s) => !used.includes(s) && s.row && s.row[0] > 0);
    const sum = (i: number) => used.reduce((n, s) => n + (s.row?.[i] ?? 0), 0);
    const mainIndex = ref.main ? 3 : -1;
    const valueIndex = ref.value ? (ref.main ? 4 : 3) : -1;
    const w = (id: string, metric: string) => ({ id, type: "custom_kpi", title: null, width: "third", position: 0, config: JSON.stringify({ metric }) });
    const value = defs.metrics.find((m) => m.unit === "money" && ref.value && m.name === ref.value.name) ?? null;
    const sameMain = !!main && !!ref.main && main.name === ref.main.name;
    const widgets = [w("cost", "cost"), w("clicks", "clicks"), w("impressions", "impressions"), ...(sameMain ? [w("main", main!.id)] : []), ...(value ? [w("value", value.id)] : [])];
    const resolved = await resolveWidgets(d as never, widgets, ref.since, ref.until, null);
    const ours = Object.fromEntries(resolved.map((r) => [r.id, r.error ? NaN : Number((r.data as { value: number }).value)]));
    const errors = resolved.filter((r) => r.error).map((r) => `${r.id}: ${r.error}`);
    const partial = [...new Set(resolved.flatMap((r) => ((r.data as { errors?: string[] } | undefined)?.errors ?? [])))];
    const lines: Array<[string, number, number]> = [["Dépenses", ours.cost, sum(0)], ["Clics", ours.clicks, sum(1)], ["Impressions", ours.impressions, sum(2)]];
    if (sameMain && mainIndex >= 0) lines.push([ref.main!.name, ours.main, sum(mainIndex)]);
    if (value && valueIndex >= 0) lines.push([ref.value!.name, ours.value, sum(valueIndex)]);
    const ok = lines.every(([, a, b]) => same(a, b));
    console.log(`\n## ${DASHBOARD[key]} ${ok ? "— IDENTIQUE" : "— ÉCART"}  (sources : ${used.map((s) => s.name).join(", ") || "aucune"})`);
    for (const [label, a, b] of lines) console.log(`   ${same(a, b) ? "✓" : "✗"} ${label} : nous ${Math.round(a * 100) / 100} | Funnel ${Math.round(b * 100) / 100} | ${pct(a, b)}`);
    if (!sameMain) console.log(`   ? métrique du rapport : nous « ${main?.name ?? "—"} », Funnel « ${ref.main?.name ?? "—"} » (pas comparées)`);
    if (elsewhere.length) console.log(`   hors dashboard (dans le Looker, pas chez nous) : ${elsewhere.map((s) => `${s.platform} ${s.name} ${Math.round(s.row![0])}`).join(" ; ")}`);
    for (const e of [...errors, ...partial]) console.log(`   ! ${e}`);
    report.push({ key, dashboard: d.id, ok, lines, elsewhere: elsewhere.map((s) => ({ platform: s.platform, name: s.name, cost: s.row![0] })) });
  }
  fs.writeFileSync(path.join(dir, "_recette.json"), JSON.stringify(report, null, 1));
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
