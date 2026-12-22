/**
 * « Accès client » (/portfolio/[id]/acces) — one place for everything about who
 * gets into a client's space:
 *   - the client's people, and what each one sees: dashboard, Go / No go, private assistant;
 *   - the consultants in charge (ClientFollower): they approve the creatives and get the Slack messages.
 *
 * Any staff member opens and closes the dashboard and the Go / No go of a
 * client, and creates the client's login on the way: only ever a login of role
 * « client ». Two things stay with the real admins: the private assistant (it
 * is billed) and who is in charge (otherwise anybody could approve their own creatives).
 */

import { prisma } from "@/lib/prisma";
import { addDashboardMember, removeDashboardMember, setCreaReview, setDashboardHidden, MemberError } from "@/lib/dashboard-members";

export type Access = { dashboard: boolean; gonogo: boolean; bot: boolean };
export type AccessKey = keyof Access;
export type ClientPerson = Access & { userId: string; name: string | null; email: string | null };
export type ClientAccess = {
  client: { id: string; name: string };
  people: ClientPerson[];
  /** null = the client has no private assistant yet. */
  bot: { name: string; enabled: boolean } | null;
  staff: Array<{ userId: string; name: string; inCharge: boolean }>;
  /** Real admin: assistant and consultants in charge. */
  isAdmin: boolean;
};

const STAFF = ["admin", "consultant"];

async function clientBoard(id: string) {
  const d = await prisma.dashboard.findUnique({
    where: { id },
    select: { id: true, name: true, kind: true, metaAccountId: true, googleCustomerId: true, bot: { select: { id: true, name: true, enabled: true } } },
  });
  if (!d || d.kind === "consultant") throw new MemberError("client introuvable", 404);
  return d;
}

export async function loadClientAccess(id: string, isAdmin: boolean): Promise<ClientAccess> {
  const d = await clientBoard(id);
  const [members, accesses, staff, followers] = await Promise.all([
    prisma.dashboardMember.findMany({
      where: { dashboardId: id, user: { role: "client" } },
      select: { userId: true, dashboardHidden: true, creaReview: true, user: { select: { name: true, email: true } } },
      orderBy: { createdAt: "asc" },
    }),
    d.bot ? prisma.clientBotAccess.findMany({ where: { botId: d.bot.id }, select: { userId: true } }) : [],
    prisma.user.findMany({ where: { role: { in: STAFF } }, select: { id: true, name: true, email: true }, orderBy: { name: "asc" } }),
    prisma.clientFollower.findMany({ where: { dashboardId: id }, select: { userId: true } }),
  ]);
  const bot = new Set(accesses.map((a) => a.userId));
  const charge = new Set(followers.map((f) => f.userId));
  return {
    client: { id: d.id, name: d.name },
    people: members.map((m) => ({ userId: m.userId, name: m.user.name, email: m.user.email, dashboard: !m.dashboardHidden, gonogo: m.creaReview, bot: bot.has(m.userId) })),
    bot: d.bot ? { name: d.bot.name, enabled: d.bot.enabled } : null,
    staff: staff.map((s) => ({ userId: s.id, name: s.name || s.email || "—", inCharge: charge.has(s.id) })),
    isAdmin,
  };
}

async function setBot(botId: string | undefined, userId: string, on: boolean, grantedById: string) {
  if (!on) {
    if (botId) await prisma.clientBotAccess.deleteMany({ where: { botId, userId } });
    return;
  }
  if (!botId) throw new MemberError("ce client n'a pas encore d'assistant IA", 400);
  await prisma.clientBotAccess.upsert({ where: { botId_userId: { botId, userId } }, update: {}, create: { botId, userId, grantedById } });
}

const botIsAdminOnly = () => new MemberError("l'assistant IA d'un client est ouvert par un admin", 403);

/** Gives a person of the client what is asked. Unknown e-mail: a client login is created, its password returned once. */
export async function addClientPerson(id: string, input: { email: string; name?: string | null; access: Access }, by: { userId: string; isAdmin: boolean }) {
  const d = await clientBoard(id);
  const { access } = input;
  if (!access.dashboard && !access.gonogo && !access.bot) throw new MemberError("choisissez au moins un accès", 400);
  if (access.bot && !by.isAdmin) throw botIsAdminOnly();
  if (access.bot && !d.bot) throw new MemberError("ce client n'a pas encore d'assistant IA", 400);
  const added = await addDashboardMember({ dashboardId: id, email: input.email, name: input.name, role: "client", dashboardHidden: !access.dashboard });
  await setCreaReview(id, added.member.userId, access.gonogo);
  // A consultant adding someone again never takes away what an admin opened.
  if (access.bot) await setBot(d.bot?.id, added.member.userId, true, by.userId);
  return { userId: added.member.userId, email: added.member.user.email, created: added.created, tempPassword: added.tempPassword };
}

export async function setClientAccess(id: string, userId: string, key: AccessKey, on: boolean, by: { userId: string; isAdmin: boolean }) {
  const d = await clientBoard(id);
  if (key === "dashboard") await setDashboardHidden(id, userId, !on);
  else if (key === "gonogo") await setCreaReview(id, userId, on);
  else {
    if (!by.isAdmin) throw botIsAdminOnly();
    await requireClientMember(id, userId);
    await setBot(d.bot?.id, userId, on, by.userId);
  }
}

async function requireClientMember(id: string, userId: string) {
  const m = await prisma.dashboardMember.findUnique({ where: { dashboardId_userId: { dashboardId: id, userId } }, select: { user: { select: { role: true } } } });
  if (m?.user.role !== "client") throw new MemberError("cette personne n'est pas un accès de ce client", 404);
}

/** Takes away everything this person had on this client. Their login stays. */
export async function removeClientPerson(id: string, userId: string) {
  await clientBoard(id);
  await requireClientMember(id, userId);
  await removeDashboardMember(id, userId);
}

/** Real admins. The other boards of the same client (duplicates on the same account) follow. */
export async function setInCharge(id: string, userId: string, on: boolean) {
  const d = await clientBoard(id);
  const same = await prisma.dashboard.findMany({
    where: { kind: { not: "consultant" }, name: d.name, metaAccountId: d.metaAccountId, googleCustomerId: d.googleCustomerId },
    select: { id: true },
  });
  const ids = d.metaAccountId || d.googleCustomerId ? same.map((s) => s.id) : [id];
  if (!on) {
    await prisma.clientFollower.deleteMany({ where: { userId, dashboardId: { in: ids } } });
    return;
  }
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!u || !STAFF.includes(u.role)) throw new MemberError("réservé à l'équipe", 400);
  await prisma.clientFollower.createMany({ data: ids.map((dashboardId) => ({ dashboardId, userId })), skipDuplicates: true });
}
