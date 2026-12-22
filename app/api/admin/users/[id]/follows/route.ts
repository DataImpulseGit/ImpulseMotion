/**
 * /api/admin/users/[id]/follows — the clients a staff member is put on, to get
 * their private Slack messages. Changes nothing to what the person may see.
 *   GET                                → { clients: [{ ids, name, followed }], slack }
 *   PUT { dashboardIds, follow }       → adds or removes them
 *   POST                               → looks the person up in Slack again
 * A client with several boards on the same account is one line (`ids`).
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRealAdmin } from "@/lib/auth-helpers";
import { SlackDmError, resolveSlackIdentity, slackIdentityOf } from "@/lib/client-alerts/slack-dm";

type Ctx = { params: Promise<{ id: string }> };

async function staff(id: string) {
  const user = await prisma.user.findUnique({ where: { id }, select: { role: true, email: true, slackEmail: true, slackUserId: true, slackCheckedAt: true } });
  return user && (user.role === "admin" || user.role === "consultant") ? user : null;
}
const notStaff = () => NextResponse.json({ error: "réservé aux consultants et aux admins" }, { status: 404 });

async function slackState(id: string, force: boolean) {
  try {
    const s = await resolveSlackIdentity(id, { force });
    return { status: s.status, email: s.email };
  } catch (e) {
    return { status: "error", email: null, error: e instanceof SlackDmError ? e.message : "Slack n'a pas pu être consulté" };
  }
}

export async function GET(_req: Request, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { id } = await params;
  const user = await staff(id);
  if (!user) return notStaff();
  const boards = await prisma.dashboard.findMany({
    where: { kind: { not: "consultant" } },
    select: { id: true, name: true, metaAccountId: true, googleCustomerId: true, followers: { where: { userId: id }, select: { id: true } } },
    orderBy: { name: "asc" },
  });
  const clients = new Map<string, { ids: string[]; name: string; followed: boolean }>();
  for (const b of boards) {
    const key = `${b.name.trim().toLowerCase()}|${b.metaAccountId ?? b.googleCustomerId ?? b.id}`;
    const c = clients.get(key) ?? { ids: [], name: b.name, followed: false };
    c.ids.push(b.id);
    if (b.followers.length) c.followed = true;
    clients.set(key, c);
  }
  const s = slackIdentityOf(user);
  return NextResponse.json({ clients: [...clients.values()], slack: { status: s.status, email: s.email } });
}

export async function PUT(req: Request, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { id } = await params;
  if (!(await staff(id))) return notStaff();
  const b = await req.json().catch(() => ({}));
  const asked: string[] = Array.isArray(b?.dashboardIds) ? b.dashboardIds.filter((x: unknown) => typeof x === "string").slice(0, 50) : [];
  if (!asked.length || typeof b.follow !== "boolean") return NextResponse.json({ error: "dashboardIds et follow requis" }, { status: 400 });
  if (!b.follow) {
    await prisma.clientFollower.deleteMany({ where: { userId: id, dashboardId: { in: asked } } });
    return NextResponse.json({ ok: true });
  }
  const real = await prisma.dashboard.findMany({ where: { id: { in: asked }, kind: { not: "consultant" } }, select: { id: true } });
  await prisma.clientFollower.createMany({ data: real.map((d) => ({ dashboardId: d.id, userId: id })), skipDuplicates: true });
  return NextResponse.json({ ok: true, slack: await slackState(id, false) });
}

export async function POST(_req: Request, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { id } = await params;
  if (!(await staff(id))) return notStaff();
  return NextResponse.json({ slack: await slackState(id, true) });
}
