/**
 * GET /api/dashboards/[id]/definitions/catalog — staff only.
 *   → { googleActions, metaActions }: what the definitions editor offers when a
 *     consultant builds a metric (the account's Google conversion actions, the
 *     Meta actions seen over the last 30 days).
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireStaff } from "@/lib/auth-helpers";
import { denyIfDashboardOutOfScope } from "@/lib/dashboard-auth";
import { listDashboardConversionCatalog } from "@/lib/dashboard-widgets";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const { id } = await params;
  const denied = await denyIfDashboardOutOfScope(guard.session, id);
  if (denied) return denied;
  const dashboard = await prisma.dashboard.findUnique({ where: { id }, select: { id: true, userId: true, metaAccountId: true, googleCustomerId: true } });
  if (!dashboard) return NextResponse.json({ error: "not found" }, { status: 404 });
  try {
    return NextResponse.json(await listDashboardConversionCatalog(dashboard), { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ googleActions: [], metaActions: [] }, { headers: { "Cache-Control": "no-store" } });
  }
}
