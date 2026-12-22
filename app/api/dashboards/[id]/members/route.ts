/**
 * GET    /api/dashboards/[id]/members            → staff: people attached to the dashboard
 * POST   /api/dashboards/[id]/members            → admin: attach someone by email
 *   Body: { email, role: "consultant" | "client", name? }
 *   → { member, created, tempPassword? } (tempPassword shown once for a new login)
 * PATCH  /api/dashboards/[id]/members            → admin: { userId, dashboardHidden } — a client
 *   keeps the bot but no longer sees the dashboard (or sees it again);
 *   { userId, creaReview } — opens / closes the « Créas Go / No go » space to a client
 * DELETE /api/dashboards/[id]/members?userId=…   → admin: detach (revokes bot + ACL too)
 */

import { denyIfDashboardOutOfScope } from "@/lib/dashboard-auth";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireStaff, requireRealAdmin } from "@/lib/auth-helpers";
import { addDashboardMember, removeDashboardMember, setDashboardHidden, setCreaReview, memberSelect, MemberError } from "@/lib/dashboard-members";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const { id } = await params;
  const denied = await denyIfDashboardOutOfScope(guard.session, id);
  if (denied) return denied;

  const dashboard = await prisma.dashboard.findUnique({ where: { id }, select: { id: true } });
  if (!dashboard) return NextResponse.json({ error: "not found" }, { status: 404 });

  const members = await prisma.dashboardMember.findMany({
    where: { dashboardId: id },
    select: memberSelect,
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json({ members });
}

// Who may see a dashboard is the client side: real admins only (lib/roles.ts).
export async function POST(req: NextRequest, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { id } = await params;

  const body = await req.json().catch(() => ({}));
  const role = body?.role === "consultant" || body?.role === "client" ? body.role : null;
  if (!role) return NextResponse.json({ error: "role doit être consultant ou client" }, { status: 400 });
  // A consultant's working dashboard stays inside the agency.
  const target = await prisma.dashboard.findUnique({ where: { id }, select: { kind: true } });
  if (target?.kind === "consultant" && role === "client") {
    return NextResponse.json({ error: "Un dashboard consultant n'est jamais ouvert à un client" }, { status: 400 });
  }

  try {
    const result = await addDashboardMember({
      dashboardId: id,
      email: String(body?.email ?? ""),
      role,
      name: typeof body?.name === "string" ? body.name : null,
      // Attaching someone here means giving them the dashboard: shown again if it was hidden.
      dashboardHidden: false,
    });
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof MemberError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const userId = typeof body?.userId === "string" ? body.userId : "";
  if (!userId || (typeof body?.dashboardHidden !== "boolean" && typeof body?.creaReview !== "boolean")) {
    return NextResponse.json({ error: "userId et dashboardHidden ou creaReview requis" }, { status: 400 });
  }
  try {
    const member = typeof body.creaReview === "boolean"
      ? await setCreaReview(id, userId, body.creaReview)
      : await setDashboardHidden(id, userId, body.dashboardHidden);
    return NextResponse.json({ member });
  } catch (e) {
    if (e instanceof MemberError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { id } = await params;
  const userId = req.nextUrl.searchParams.get("userId");
  if (!userId) return NextResponse.json({ error: "userId requis" }, { status: 400 });

  try {
    await removeDashboardMember(id, userId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof MemberError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}
