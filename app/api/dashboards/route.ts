/**
 * GET  /api/dashboards            → staff: all dashboards (?userId= filters); client: owned or member
 *        staff: ?kind=client|consultant keeps one kind
 * POST /api/dashboards            → create a dashboard. kind "client" (default): admin only, people attached by email.
 *        kind "consultant": any staff member, on accounts of their scope, never opened to a client.
 *   Body: { kind?, name?, metaAccountId?, googleCustomerId?, tiktokAdvertiserId?, clients?: string[],
 *           template?: overview|ecommerce|leadgen|creatives|blank, copyFromId?: dashboard whose pages + widgets are copied, clientName? }
 *   At least one account; a TikTok advertiser is checked at TikTok and stored as
 *   a DashboardSource (lib/tiktok-binding), like the sources panel does.
 *   → { dashboard, invites: [{ email, role, created, tempPassword?, error? }] }
 */

import { bindingOutOfScope, dashboardIdInScope, getAccountScope, dashboardWhere } from "@/lib/scope";
import { parseDashboardKind, parseTemplateId } from "@/lib/dashboard-templates";
import { checkTikTokBinding } from "@/lib/tiktok-binding";
import type { TikTokAdvertiser } from "@/lib/tiktok-accounts";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession, requireAdmin, requireStaff } from "@/lib/auth-helpers";
import { isStaff } from "@/lib/dashboard-auth";
import { createDashboardForUser } from "@/lib/dashboard-widgets";
import { addDashboardMember, parseEmails, type MemberRole } from "@/lib/dashboard-members";

export async function GET(req: NextRequest) {
  const guard = await requireSession();
  if ("error" in guard) return guard.error;
  const { session } = guard;

  const userIdParam = req.nextUrl.searchParams.get("userId");
  const kindParam = req.nextUrl.searchParams.get("kind");
  const staff = isStaff(session);
  const scope = staff ? await getAccountScope(session) : null;
  const where = staff && scope
    ? { AND: [dashboardWhere(scope), userIdParam ? { userId: userIdParam } : {}, kindParam === "client" || kindParam === "consultant" ? { kind: kindParam } : {}] }
    : { OR: [{ userId: session.userId }, { members: { some: { userId: session.userId, dashboardHidden: false } } }] };

  const dashboards = await prisma.dashboard.findMany({
    where,
    include: {
      // Who created the dashboard is staff information: a client only needs its content.
      ...(staff ? { user: { select: { id: true, email: true, name: true } } } : {}),
      _count: { select: { widgets: true } },
      ...(staff
        ? { members: { include: { user: { select: { id: true, email: true, name: true } } } } }
        : {}),
    },
    orderBy: { updatedAt: "desc" },
  });
  return NextResponse.json({ dashboards });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const kind = parseDashboardKind(body?.kind);
  // A client dashboard opens a silo and hands out access: admin only. A consultant
  // dashboard is a staff member's own working page on accounts they already read.
  const guard = kind === "consultant" ? await requireStaff() : await requireAdmin();
  if ("error" in guard) return guard.error;
  const scope = await getAccountScope(guard.session);

  const metaAccountId = typeof body?.metaAccountId === "string" && body.metaAccountId.trim() ? body.metaAccountId.trim() : null;
  const googleCustomerId = typeof body?.googleCustomerId === "string" && body.googleCustomerId.trim() ? body.googleCustomerId.trim() : null;
  const tiktokRaw = typeof body?.tiktokAdvertiserId === "string" && body.tiktokAdvertiserId.trim() ? body.tiktokAdvertiserId : null;
  if (!metaAccountId && !googleCustomerId && !tiktokRaw) {
    return NextResponse.json({ error: "Un compte Meta, Google ou TikTok est requis" }, { status: 400 });
  }
  const outside = bindingOutOfScope(scope, { metaAccountId, googleCustomerId });
  if (outside) return NextResponse.json({ error: `Le compte ${outside} ne fait pas partie de vos comptes` }, { status: 403 });
  // Starting point: a template, or the layout of a dashboard the creator can read.
  const copyFromId = typeof body?.copyFromId === "string" && body.copyFromId.trim() ? body.copyFromId.trim() : null;
  if (copyFromId && !(await dashboardIdInScope(scope, copyFromId))) {
    return NextResponse.json({ error: "Dashboard à copier introuvable" }, { status: 404 });
  }
  const tiktok: TikTokAdvertiser[] = [];
  if (tiktokRaw) {
    const checked = await checkTikTokBinding(tiktokRaw, scope);
    if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: checked.status });
    tiktok.push(checked.advertiser);
  }
  // Everybody on the staff sees every dashboard: nobody is attached as a
  // consultant any more. Opening a dashboard to a client is the client side,
  // kept to the real admins (lib/roles.ts).
  const realAdmin = guard.session.baseRole === "admin";
  const consultants: string[] = [];
  const clients = realAdmin && kind === "client" ? parseEmails(body?.clients) : [];
  if (kind === "consultant" && parseEmails(body?.clients).length) {
    return NextResponse.json({ error: "Un dashboard consultant n'est jamais ouvert à un client" }, { status: 400 });
  }
  if (!realAdmin && parseEmails(body?.clients).length) {
    return NextResponse.json({ error: "Seul un admin peut ouvrir un dashboard à un client" }, { status: 403 });
  }
  const both = consultants.find((e) => clients.includes(e));
  if (both) return NextResponse.json({ error: `${both} ne peut pas être à la fois consultant et client` }, { status: 400 });

  let dashboard;
  try {
    // The creating admin owns the dashboard; people get in through membership.
    dashboard = await createDashboardForUser({
      userId: guard.session.userId,
      name: typeof body?.name === "string" ? body.name : undefined,
      metaAccountId,
      googleCustomerId,
      tiktok,
      kind,
      template: parseTemplateId(body?.template),
      copyFromId,
      accountLabel: typeof body?.clientName === "string" ? body.clientName : null,
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "creation failed" }, { status: 400 });
  }

  // One bad email must not lose the others: report per person.
  const invites: Array<{ email: string; role: MemberRole; created: boolean; tempPassword?: string; error?: string }> = [];
  const wanted: Array<[string, MemberRole]> = [
    ...consultants.map((e): [string, MemberRole] => [e, "consultant"]),
    ...clients.map((e): [string, MemberRole] => [e, "client"]),
  ];
  for (const [email, role] of wanted) {
    try {
      const r = await addDashboardMember({ dashboardId: dashboard.id, email, role });
      invites.push({ email, role, created: r.created, ...(r.tempPassword ? { tempPassword: r.tempPassword } : {}) });
    } catch (e) {
      invites.push({ email, role, created: false, error: e instanceof Error ? e.message : "échec" });
    }
  }
  return NextResponse.json({ dashboard, invites });
}
