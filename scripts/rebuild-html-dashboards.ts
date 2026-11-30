/**
 * Refait les 4 anciens dashboards HTML en dashboards consultant à widgets (comme Decathlon Travel).
 *   npx tsx --env-file=.env.local scripts/rebuild-html-dashboards.ts          → à blanc (n'écrit rien)
 *   npx tsx --env-file=.env.local scripts/rebuild-html-dashboards.ts --write  → crée ce qui manque
 * Rejouable : un dashboard consultant du même nom n'est pas recréé. Ne touche pas aux dashboards HTML.
 * À lancer après le déploiement de la colonne Dashboard.kind.
 */
import { prisma } from "@/lib/prisma";
import { createDashboardForUser } from "@/lib/dashboard-widgets";

const TARGETS = [
  { name: "Cours Legendre – Pilotage", owner: "bot@impulse-analytics.com", meta: "595800441007042", google: "2389119715", tiktokFrom: null },
  { name: "Liferay – Pilotage", owner: "bot@impulse-analytics.com", meta: null, google: "9733166788", tiktokFrom: null },
  { name: "TBS – Dashboard global", owner: "pierre@impulse-analytics.com", meta: "588788201607224", google: "3965892678", tiktokFrom: null },
  // ICN : Google + TikTok (le compte Meta 618725045351314 n'est pas autorisé, il mettait les widgets en erreur).
  { name: "ICN – Pilotage", owner: "jenny@impulse-analytics.com", meta: null, google: "7940826425", tiktokFrom: "cmtbhy16000b46lg0rirqei0t" },
] as const;

async function main() {
  const write = process.argv.includes("--write");
  for (const t of TARGETS) {
    const existing = await prisma.dashboard.findFirst({ where: { kind: "consultant", name: t.name }, select: { id: true } });
    if (existing) { console.log(`= ${t.name} : existe déjà (/d/${existing.id})`); continue; }
    const owner = await prisma.user.findUnique({ where: { email: t.owner }, select: { id: true } });
    if (!owner) { console.log(`! ${t.name} : propriétaire ${t.owner} introuvable`); continue; }
    const tiktok = t.tiktokFrom
      ? (await prisma.dashboardSource.findMany({ where: { dashboardId: t.tiktokFrom, kind: "tiktok", status: "active" } })).map((s) => {
          const c = JSON.parse(s.config || "{}") as { currency?: string; timezone?: string };
          return { id: s.externalId, name: s.label ?? s.externalId, currency: c.currency ?? "EUR", timezone: c.timezone ?? "Europe/Paris" };
        })
      : [];
    console.log(`${write ? "+" : "~"} ${t.name} : Meta ${t.meta ?? "—"}, Google ${t.google ?? "—"}, TikTok ${tiktok.map((x) => x.id).join(",") || "—"}`);
    if (!write) continue;
    const created = await createDashboardForUser({
      userId: owner.id, name: t.name, kind: "consultant", template: "leadgen",
      metaAccountId: t.meta, googleCustomerId: t.google, tiktok: tiktok as never, accountLabel: t.name.split(" – ")[0],
    });
    const id = created.id;
    // Comme sur Decathlon Travel : suivi du budget mensuel et, avec Meta, les meilleures créas.
    const last = await prisma.dashboardWidget.aggregate({ where: { dashboardId: id, pageId: null }, _max: { position: true } });
    let position = (last._max.position ?? 0) + 1;
    const extra = [
      { type: "pacing", title: "Suivi du budget mensuel", width: "full", config: "{}" },
      ...(t.meta ? [{ type: "top_creatives", title: "Top créas Meta", width: "full", config: JSON.stringify({ limit: 6 }) }] : []),
    ];
    for (const w of extra) await prisma.dashboardWidget.create({ data: { dashboardId: id, ...w, position: position++ } });
    console.log(`  → /d/${id}`);
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
