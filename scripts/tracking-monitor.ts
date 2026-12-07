/**
 * Tracking monitor, run on the relay host at night (deploy/impulsemotion-tracking.timer):
 *   node_modules/.bin/tsx --env-file=.env.local scripts/tracking-monitor.ts [--minutes=90]
 *     --dry               read and judge, write nothing, send nothing (prints every finding)
 *     --clients=Hellin,…  only the clients whose name contains one of these (or AlertClient ids)
 *     --no-sites          skip the robot (tools and gaps only)
 *     --refresh-ga4       rebuild the index of GA4 properties now (weekly otherwise)
 *     --site=https://…    open ONE address with the robot and print what fires (nothing else)
 */
import { prisma } from "../lib/prisma";
import { runTracking } from "../lib/tracking/run";
import { createSiteScanner } from "../lib/tracking/site-scan";

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const m = a.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? "1"] : [a, "1"]; }));
const log = (line: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);

/** Mo's piloted browser is a full Chromium: two at once do not fit on this host. */
async function browserBusy(): Promise<boolean> {
  try {
    const res = await fetch("http://localhost:3457/health", { signal: AbortSignal.timeout(4_000) });
    const health = (await res.json()) as { browser?: { open?: boolean } };
    return !!health.browser?.open;
  } catch { return false; }
}

async function main() {
  if (args.site) {
    const scanner = createSiteScanner();
    try { console.log(JSON.stringify(await scanner.scan(String(args.site)), null, 2)); } finally { await scanner.close(); }
    return;
  }
  let clientIds: string[] | undefined;
  if (args.clients) {
    const wanted = String(args.clients).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const all = await prisma.alertClient.findMany({ select: { id: true, name: true } });
    clientIds = all.filter((c) => wanted.some((w) => c.id === w || c.name.toLowerCase().includes(w))).map((c) => c.id);
    if (!clientIds.length) throw new Error(`aucun client ne correspond à « ${args.clients} »`);
  }
  let withSites = args["no-sites"] !== "1";
  if (withSites && (await browserBusy())) { log("navigateur de Mo ouvert : les sites ne sont pas lus cette fois (outils seulement)"); withSites = false; }
  const scanner = withSites ? createSiteScanner() : null;
  try {
    const summary = await runTracking(scanner, {
      clientIds, dry: args.dry === "1", refreshGa4Index: args["refresh-ga4"] === "1",
      deadline: Date.now() + parseFloat(args.minutes ?? "90") * 60_000, log,
    });
    if (args.dry === "1") {
      for (const c of summary.clients) {
        for (const s of c.reading.sites) console.log(`   site ${s.host} → ${s.error ?? s.status}${s.blocked ? " (bloqué)" : ""}, bandeau ${s.cmp ?? "aucun"}${s.consentClicked ? " accepté" : ""}, GTM ${s.after.gtm.join(" ") || "—"}${s.containers.map((k) => ` v${k.version ?? "?"}`).join("")}, GA4 ${s.after.ga4.join(" ") || "—"}, pixel ${s.after.metaPixels.join(" ") || "—"}, Ads ${[...s.after.googleAds, ...s.after.googleAdsHits].join(" ") || "—"} [${c.name}]`);
        if (c.reading.ga4) console.log(`   GA4 « ${c.reading.ga4.propertyName} » (${c.reading.ga4.via}) [${c.name}]`);
        for (const f of c.findings) console.log(`   ${f.severity.toUpperCase().padEnd(8)} [${c.name}] ${f.title}\n            ${f.detail}`);
        for (const e of c.errors) console.log(`   lecture en échec [${c.name}] ${e.source} : ${e.message}`);
      }
    }
    const count = (s: string) => summary.clients.filter((c) => c.status === s).length;
    log(`terminé : ${summary.clients.length} clients suivis${summary.aside ? `, ${summary.aside} à l'écart (accès manquant)` : ""} — ${count("critical")} en rupture, ${count("warning")} à corriger, ${count("ok")} sains, ${count("unknown")} sans lecture${summary.skipped ? `, ${summary.skipped} non contrôlés` : ""}`);
    if (summary.digest) log(`message Slack ${summary.sent ? "envoyé" : "NON envoyé (TRACKING_SLACK ≠ 1, pas de canal, ou essai à blanc)"} :\n${summary.digest}`);
  } finally {
    await scanner?.close();
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
