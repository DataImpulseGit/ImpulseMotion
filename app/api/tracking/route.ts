/**
 * Tracking monitor — staff only.
 *
 * GET → { clients, lastRunAt }: every client of the registry in the caller's
 *       scope with the verdict of its last nightly check (lib/tracking), its
 *       open findings, what the robot saw on its site and yesterday's figures.
 *       Nothing is read on the platforms here: the page shows what the night stored.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireStaff } from "@/lib/auth-helpers";
import { clientInScope, parseAlertAccounts } from "@/lib/auto-alerts/clients";
import { getAccountScope } from "@/lib/scope";
import { ACCESS_HELP, ACCESS_LABEL, missingAccess, type AccessGap } from "@/lib/tracking/access";
import { listTrackingClients } from "@/lib/tracking/targets";
import { figuresOf, layersOf, sitesOf, type ClientView } from "@/lib/tracking/view";
import type { ClientReading, Layer, ScanStatus, Severity } from "@/lib/tracking/types";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const scope = await getAccountScope(guard.session);

  const [clients, registry, targets] = await Promise.all([
    listTrackingClients({ includeMuted: true }),
    prisma.alertClient.findMany({ select: { id: true, accountsJson: true } }),
    prisma.trackingTarget.findMany(),
  ]);
  const accountsOf = new Map(registry.map((c) => [c.id, parseAlertAccounts(c.accountsJson)]));
  const visible = clients.filter((c) => clientInScope(scope, accountsOf.get(c.clientId) ?? []));
  const ids = visible.map((c) => c.clientId);

  const [lastDays, findings] = await Promise.all([
    prisma.trackingScan.groupBy({ by: ["clientId"], where: { clientId: { in: ids } }, _max: { day: true } }),
    prisma.trackingFinding.findMany({ where: { clientId: { in: ids }, status: "open" }, orderBy: { firstSeenAt: "asc" } }),
  ]);
  const scans = lastDays.length
    ? await prisma.trackingScan.findMany({ where: { OR: lastDays.filter((d) => d._max.day).map((d) => ({ clientId: d.clientId, day: d._max.day as string })) }, select: { clientId: true, day: true, status: true, dataJson: true, createdAt: true } })
    : [];
  const scanOf = new Map(scans.map((s) => [s.clientId, s]));
  const targetOf = new Map(targets.map((t) => [t.clientId, t]));
  const rank: Record<string, number> = { critical: 0, warning: 1, info: 2 };

  const views: ClientView[] = visible.map((c) => {
    const scan = scanOf.get(c.clientId);
    let reading: ClientReading | null = null;
    try { reading = scan ? (JSON.parse(scan.dataJson) as ClientReading) : null; } catch { reading = null; }
    // Readings stored before the access rule carry no list: it is worked out from what they hold.
    const gaps = (reading ? ((reading.missing as AccessGap[] | undefined) ?? missingAccess(reading, { siteKnown: c.siteUrls.length > 0, ga4Identified: !!c.ga4 })) : []).filter((g) => g in ACCESS_LABEL);
    const mine = (gaps.length ? [] : findings).filter((f) => f.clientId === c.clientId).sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3));
    const target = targetOf.get(c.clientId);
    // The verdict follows the findings still open (a problem stays for two quiet runs), not only the last reading.
    const status: ClientView["status"] = !scan ? "never" : gaps.length ? "out" : mine.some((f) => f.severity === "critical") ? "critical" : mine.some((f) => f.severity === "warning") ? "warning" : (scan.status as ScanStatus) === "unknown" ? "unknown" : "ok";
    return {
      clientId: c.clientId, name: c.name, status,
      missing: gaps.map((g) => ({ code: g, label: ACCESS_LABEL[g], help: ACCESS_HELP[g] })),
      runDay: scan?.day ?? null, day: reading?.day ?? null,
      layers: layersOf(reading, mine),
      findings: mine.map((f) => ({ key: f.key, kind: f.kind, layer: f.layer as Layer, severity: f.severity as Severity, title: f.title, detail: f.detail, firstSeenAt: f.firstSeenAt.toISOString() })),
      sites: reading ? sitesOf(reading) : [],
      ga4: reading?.ga4 ? { propertyId: reading.ga4.propertyId, propertyName: reading.ga4.propertyName, via: reading.ga4.via } : null,
      figures: reading ? figuresOf(reading) : [],
      errors: reading?.errors ?? [],
      target: { siteUrl: target?.siteUrl ?? "", ga4PropertyId: target?.ga4PropertyId ?? "", muted: !!target?.muted, note: target?.note ?? "" },
      autoSites: c.siteSource === "ads" ? c.siteUrls : [],
    };
  });
  const lastRunAt = scans.reduce<Date | null>((m, s) => (!m || s.createdAt > m ? s.createdAt : m), null);
  return NextResponse.json({ clients: views, lastRunAt: lastRunAt?.toISOString() ?? null }, { headers: NO_STORE });
}
