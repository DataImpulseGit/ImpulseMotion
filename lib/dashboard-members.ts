/**
 * Dashboard access — the silo.
 *
 * A dashboard is created by an ADMIN, who attaches the people allowed in it by
 * email: consultants (staff working on the client) and clients (read access,
 * and their private bot). Nobody else gets in: there is no automatic
 * provisioning, and a consultant only sees the dashboards they were attached to.
 *
 * Membership is what the admin manages; it materialises the UserAdAccount rows
 * every data route already enforces (lib/acl, lib/scope, resolveBinding), and
 * removes them again when the last membership covering an account goes away.
 */

import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { generateTempPassword } from "@/lib/temp-password";
import { grantDashboardAccess } from "@/lib/dashboard-widgets";
import { normMeta, normGoogle } from "@/lib/portfolio";

export type MemberRole = "consultant" | "client";

export class MemberError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "MemberError";
  }
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ROLE_LABEL: Record<string, string> = { admin: "admin", consultant: "consultant", client: "client" };

export const memberSelect = {
  id: true,
  userId: true,
  dashboardHidden: true,
  creaReview: true,
  user: { select: { id: true, email: true, name: true, role: true } },
} as const;

export type AddedMember = {
  member: { id: string; userId: string; dashboardHidden: boolean; creaReview: boolean; user: { id: string; email: string | null; name: string | null; role: string } };
  /** true when the login did not exist and was created with a temp password. */
  created: boolean;
  /** Shown ONCE to the admin, never stored in clear. */
  tempPassword?: string;
};

/**
 * Attaches a person to a dashboard by email. Unknown email → the login is
 * created with the requested role and a temporary password.
 */
export async function addDashboardMember(input: {
  dashboardId: string;
  email: string;
  role: MemberRole;
  name?: string | null;
  /** Clients only: true = attached for the bot only, the dashboard stays hidden. Undefined keeps the current value (new member: visible). */
  dashboardHidden?: boolean;
}): Promise<AddedMember> {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new MemberError(`email invalide : ${input.email}`, 400);

  const dashboard = await prisma.dashboard.findUnique({
    where: { id: input.dashboardId },
    select: { id: true, name: true, metaAccountId: true, googleCustomerId: true },
  });
  if (!dashboard) throw new MemberError("dashboard introuvable", 404);

  let user = await prisma.user.findUnique({ where: { email }, select: { id: true, role: true } });
  let tempPassword: string | undefined;
  if (user && user.role === "admin") {
    throw new MemberError(`${email} est admin : il voit déjà tous les dashboards`, 409);
  }
  if (user && user.role !== input.role) {
    throw new MemberError(`${email} existe déjà comme ${ROLE_LABEL[user.role] ?? user.role}, pas comme ${input.role}`, 409);
  }
  if (!user) {
    tempPassword = generateTempPassword();
    user = await prisma.user.create({
      data: {
        email,
        name: input.name?.trim().slice(0, 120) || null,
        role: input.role,
        passwordHash: await bcrypt.hash(tempPassword, 12),
      },
      select: { id: true, role: true },
    });
  }

  const hidden = user.role === "client" ? input.dashboardHidden : undefined;
  const member = await prisma.dashboardMember.upsert({
    where: { dashboardId_userId: { dashboardId: dashboard.id, userId: user.id } },
    update: hidden === undefined ? {} : { dashboardHidden: hidden },
    create: { dashboardId: dashboard.id, userId: user.id, dashboardHidden: hidden ?? false },
    select: memberSelect,
  });
  await grantDashboardAccess(user.id, dashboard);
  return { member, created: !!tempPassword, ...(tempPassword ? { tempPassword } : {}) };
}

/** Shows or hides the dashboard to a client attached to it (the bot access and the ACL are untouched). */
export async function setDashboardHidden(dashboardId: string, userId: string, hidden: boolean) {
  const member = await prisma.dashboardMember.findUnique({
    where: { dashboardId_userId: { dashboardId, userId } },
    select: { id: true, user: { select: { role: true } } },
  });
  if (!member) throw new MemberError("cette personne n'est pas rattachée au dashboard", 404);
  if (member.user.role !== "client") throw new MemberError("seul le dashboard d'un client peut être masqué", 400);
  return prisma.dashboardMember.update({ where: { id: member.id }, data: { dashboardHidden: hidden }, select: memberSelect });
}

/** Opens or closes the « Créas Go / No go » space of the dashboard to a client (lib/gonogo.ts). */
export async function setCreaReview(dashboardId: string, userId: string, creaReview: boolean) {
  const member = await prisma.dashboardMember.findUnique({
    where: { dashboardId_userId: { dashboardId, userId } },
    select: { id: true, user: { select: { role: true } } },
  });
  if (!member) throw new MemberError("cette personne n'est pas rattachée au dashboard", 404);
  if (member.user.role !== "client") throw new MemberError("l'équipe voit déjà les créas Go / No go", 400);
  return prisma.dashboardMember.update({ where: { id: member.id }, data: { creaReview }, select: memberSelect });
}

/**
 * Detaches a person: membership, their access to the dashboard's bot, and the
 * ACL rows no other dashboard of theirs still justifies.
 */
export async function removeDashboardMember(dashboardId: string, userId: string): Promise<void> {
  const dashboard = await prisma.dashboard.findUnique({
    where: { id: dashboardId },
    select: { id: true, metaAccountId: true, googleCustomerId: true, bot: { select: { id: true } }, sources: { where: { kind: "tiktok" }, select: { kind: true, externalId: true } } },
  });
  if (!dashboard) throw new MemberError("dashboard introuvable", 404);

  await prisma.dashboardMember.deleteMany({ where: { dashboardId, userId } });
  if (dashboard.bot) {
    await prisma.clientBotAccess.deleteMany({ where: { botId: dashboard.bot.id, userId } });
  }
  await revokeUncoveredAccess(userId, dashboard);
}

/** Drops the user's ACL rows on the given accounts unless another dashboard
 *  they own or belong to is bound to the same account. TikTok advertisers are
 *  passed as `tiktokAdvertiserIds` or as loaded `sources`. */
export async function revokeUncoveredAccess(
  userId: string,
  accounts: {
    metaAccountId: string | null;
    googleCustomerId: string | null;
    tiktokAdvertiserIds?: string[];
    sources?: Array<{ kind: string; externalId: string }>;
  },
): Promise<void> {
  const remaining = await prisma.dashboard.findMany({
    where: { OR: [{ userId }, { members: { some: { userId } } }] },
    select: { metaAccountId: true, googleCustomerId: true, sources: { where: { kind: "tiktok", status: { not: "disabled" } }, select: { externalId: true } } },
  });
  const stillMeta = new Set(remaining.flatMap((d) => (d.metaAccountId ? [normMeta(d.metaAccountId)] : [])));
  const stillGoogle = new Set(remaining.flatMap((d) => (d.googleCustomerId ? [normGoogle(d.googleCustomerId)] : [])));
  const stillTikTok = new Set(remaining.flatMap((d) => (d.sources ?? []).map((s) => s.externalId)));

  if (accounts.metaAccountId && !stillMeta.has(normMeta(accounts.metaAccountId))) {
    const id = normMeta(accounts.metaAccountId);
    await prisma.userAdAccount.deleteMany({ where: { userId, platform: "meta", accountId: { in: [id, `act_${id}`] } } });
  }
  if (accounts.googleCustomerId && !stillGoogle.has(normGoogle(accounts.googleCustomerId))) {
    const id = normGoogle(accounts.googleCustomerId);
    const rows = await prisma.userAdAccount.findMany({ where: { userId, platform: "google" }, select: { id: true, accountId: true } });
    const ids = rows.filter((r) => normGoogle(r.accountId) === id).map((r) => r.id);
    if (ids.length) await prisma.userAdAccount.deleteMany({ where: { id: { in: ids } } });
  }
  const tiktok = accounts.tiktokAdvertiserIds
    ?? (accounts.sources ?? []).filter((s) => s.kind === "tiktok").map((s) => s.externalId);
  const gone = [...new Set(tiktok)].filter((id) => !stillTikTok.has(id));
  if (gone.length) await prisma.userAdAccount.deleteMany({ where: { userId, platform: "tiktok", accountId: { in: gone } } });
}

/** Splits "a@x.fr, b@y.fr" / arrays into a clean, de-duplicated email list. */
export function parseEmails(input: unknown): string[] {
  const raw = Array.isArray(input) ? input.map(String) : typeof input === "string" ? input.split(/[\s,;]+/) : [];
  return [...new Set(raw.map((e) => e.trim().toLowerCase()).filter(Boolean))];
}
