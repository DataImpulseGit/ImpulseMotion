/**
 * Read-only: which dashboards do clients open, and how long does each widget take?
 * Usage: npx tsx --env-file=.env.local scripts/dashboard-timing.ts [dashboardId]
 */
import { prisma } from "@/lib/prisma";
import { resolveWidgets } from "@/lib/dashboard-widgets";
import { presetRange, prevRange } from "@/lib/date-ranges";

async function main() {
  const only = process.argv[2];
  const list = await prisma.dashboard.findMany({
    where: only ? { id: only } : { OR: [{ user: { role: "client" } }, { members: { some: { dashboardHidden: false, user: { role: "client" } } } }] },
    include: { widgets: { orderBy: { position: "asc" } }, pages: true },
  });
  console.log(`${list.length} dashboards`);
  for (const d of list) {
    const first = d.widgets.filter((w) => w.pageId === null);
    console.log(`- ${d.id} ${d.name} : ${d.widgets.length} widgets (${first.length} en page 1), ${d.pages.length} pages`);
    if (!only) continue;
    const range = process.argv[3] ? { since: process.argv[3], until: process.argv[4] } : presetRange("last_30", { tz: "Europe/Paris" });
    const compare = { ...prevRange(range), kind: "prev" as const };
    const t0 = Date.now();
    await Promise.all(first.map(async (w) => {
      const t = Date.now();
      const [r] = await resolveWidgets(d, [w], range.since, range.until, compare);
      console.log(`   ${String(Date.now() - t).padStart(6)} ms  ${w.type.padEnd(16)} ${w.title ?? ""} ${r.error ? "ERREUR " + r.error : ""}`);
    }));
    console.log(`   total ${Date.now() - t0} ms`);
  }
}
main().finally(() => prisma.$disconnect());
