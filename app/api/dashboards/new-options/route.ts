/**
 * GET /api/dashboards/new-options → staff: what the « Nouveau dashboard » form offers.
 *   clients    every client of the viewer's scope with its accounts (a consultant
 *              dashboard can sit on a client that already has its client dashboard)
 *   dashboards the dashboards the viewer can read, to copy the layout of one
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireStaff } from "@/lib/auth-helpers";
import { dashboardWhere, getAccountScope } from "@/lib/scope";
import { listClientRegistry } from "@/lib/clients/registry";

export async function GET() {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const scope = await getAccountScope(guard.session);
  const [registry, dashboards] = await Promise.all([
    listClientRegistry(scope),
    prisma.dashboard.findMany({
      where: dashboardWhere(scope),
      select: { id: true, name: true, kind: true, _count: { select: { widgets: true, pages: true } } },
      orderBy: [{ name: "asc" }, { createdAt: "asc" }],
    }),
  ]);
  return NextResponse.json({
    clients: registry.map((c) => ({
      id: c.id, name: c.name,
      metaAccountId: c.metaAccountId, googleCustomerId: c.googleCustomerId, tiktokAdvertiserId: c.tiktokAdvertiserIds[0] ?? null,
      hasClientDashboard: !!c.dashboardId,
    })),
    dashboards: dashboards.filter((d) => d._count.widgets > 0).map((d) => ({ id: d.id, name: d.name, kind: d.kind, widgets: d._count.widgets, pages: d._count.pages + 1 })),
  }, { headers: { "Cache-Control": "no-store" } });
}
