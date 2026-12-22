import Link from "next/link";
import type { Session } from "next-auth";
import { prisma } from "@/lib/prisma";
import { getAccountScope, clientDashboardWhere, dashboardWhere } from "@/lib/scope";
import { groupDashboardsByAccount } from "@/lib/portfolio";
import { TIKTOK_ACCOUNT_SOURCES_SELECT } from "@/lib/tiktok-dashboard";
import { CreateDashboardForm } from "@/components/dashboard/create-form";
import { DashboardMembersManager } from "@/components/dashboard/members-manager";
import { NewConsultantDashboard } from "@/components/dashboard/new-consultant-dashboard";

/**
 * The two lists of dashboards the staff works with (server components), shown
 * as the tabs of « Mes dashboards » (/dashboards) — the client list is also /d.
 *
 * Both kinds are the same object (widgets, pages, copilot, /d/[id]); what
 * differs is who they are for: a CLIENT dashboard is the one the agency opens
 * to the client, a CONSULTANT dashboard is a working page of the team on the
 * same accounts, never opened to a client (Dashboard.kind).
 */

/** Client dashboards of the viewer's scope: one per client, with who it is opened to. */
export async function ClientDashboardsList({ session, embedded = false }: { session: Session; embedded?: boolean }) {
  const scope = await getAccountScope(session);
  const isAdmin = session.role === "admin";
  const rows = await prisma.dashboard.findMany({
    where: clientDashboardWhere(scope),
    include: {
      user: { select: { id: true, email: true, name: true } },
      _count: { select: { widgets: true } },
      members: {
        select: { id: true, userId: true, dashboardHidden: true, creaReview: true, user: { select: { id: true, email: true, name: true, role: true } } },
        orderBy: { createdAt: "asc" },
      },
      bot: { select: { enabled: true, name: true, accesses: { select: { userId: true } } } },
      sources: TIKTOK_ACCOUNT_SOURCES_SELECT,
    },
    orderBy: [{ name: "asc" }, { createdAt: "asc" }],
  });

  // Same grouping as the portfolio and the report picker: dashboards sharing an
  // ad account are ONE client. Listing raw rows showed every duplicate left by
  // the old provisioning race (24 of them on a single staff login).
  const { groups, unlinked } = groupDashboardsByAccount(rows);
  const dashboards = [
    ...groups.map((g) => ({ ...g.primary, duplicates: g.duplicates })),
    ...unlinked.map((d) => ({ ...d, duplicates: 0 })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className={embedded ? "space-y-6" : "max-w-4xl mx-auto px-6 py-8 space-y-8"}>
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          {!embedded && <h1 className="text-2xl font-medium text-ui-fg">Dashboards client</h1>}
          <p className={`text-sm text-ui-muted ${embedded ? "" : "mt-1"}`}>
            Un dashboard par client. Toute l&apos;équipe les voit et peut les modifier (widgets, pages, copilote IA) ; un client ne voit que ceux qu&apos;un admin lui a ouverts.
          </p>
        </div>
        {isAdmin && <CreateDashboardForm />}
      </div>

      <div className="grid gap-3">
        {dashboards.map((d) => (
          <div
            key={d.id}
            className="bg-ui-card border border-ui-line hover:border-ui-accent rounded-xl px-5 py-4 transition-colors"
          >
            <Link href={`/d/${d.id}`} className="flex items-center justify-between">
              <div>
                <div className="text-sm font-medium text-ui-fg">{d.name}</div>
                <div className="text-xs text-ui-muted mt-0.5">
                  Créé par {d.user.name ?? d.user.email} · {d._count.widgets} widgets
                  {d.metaAccountId ? ` · Meta ${d.metaAccountId}` : ""}
                  {d.googleCustomerId ? ` · Google ${d.googleCustomerId}` : ""}
                  {d.sources.length ? ` · TikTok ${d.sources.map((x) => x.label ?? x.externalId).join(", ")}` : ""}
                  {d.duplicates > 0 ? ` · ${d.duplicates} doublon${d.duplicates > 1 ? "s" : ""} masqué${d.duplicates > 1 ? "s" : ""}` : ""}
                </div>
              </div>
              <span className="text-ui-muted text-sm">→</span>
            </Link>
            <DashboardMembersManager
              dashboardId={d.id}
              initialMembers={d.members.map((m) => ({ id: m.id, userId: m.userId, dashboardHidden: m.dashboardHidden, user: m.user }))}
              bot={d.bot ? { enabled: d.bot.enabled, name: d.bot.name, accessUserIds: d.bot.accesses.map((a) => a.userId) } : null}
            />
          </div>
        ))}
        {dashboards.length === 0 && (
          <div className="text-sm text-ui-muted bg-ui-card border border-ui-line rounded-xl px-5 py-6">
            {isAdmin
              ? "Aucun dashboard pour l'instant — créez le premier avec « Nouveau dashboard »."
              : "Aucun dashboard ne vous a été attribué — demandez à un admin de vous y rattacher."}
          </div>
        )}
      </div>
    </div>
  );
}

/** Consultant dashboards: the viewer's own first, then the rest of the team's. */
export async function ConsultantDashboardsList({ session }: { session: Session }) {
  const scope = await getAccountScope(session);
  const rows = await prisma.dashboard.findMany({
    where: { AND: [{ kind: "consultant" }, dashboardWhere(scope)] },
    select: {
      id: true, name: true, userId: true, metaAccountId: true, googleCustomerId: true, updatedAt: true,
      user: { select: { email: true, name: true } },
      _count: { select: { widgets: true, pages: true } },
      sources: TIKTOK_ACCOUNT_SOURCES_SELECT,
    },
    orderBy: { updatedAt: "desc" },
  });
  const mine = rows.filter((d) => d.userId === session.userId);
  const team = rows.filter((d) => d.userId !== session.userId);
  const card = (d: (typeof rows)[number], showOwner: boolean) => (
    <Link key={d.id} href={`/d/${d.id}`} className="block bg-ui-card border border-ui-line hover:border-ui-accent rounded-xl px-5 py-4 transition-colors">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium text-ui-fg truncate">{d.name}</div>
          <div className="text-xs text-ui-muted mt-0.5">
            {showOwner ? `${d.user.name ?? d.user.email} · ` : ""}
            {d._count.widgets} widgets{d._count.pages ? ` · ${d._count.pages + 1} pages` : ""}
            {d.metaAccountId ? " · Meta" : ""}{d.googleCustomerId ? " · Google" : ""}{d.sources.length ? " · TikTok" : ""}
            {` · modifié le ${d.updatedAt.toLocaleDateString("fr-FR", { day: "numeric", month: "short" })}`}
          </div>
        </div>
        <span className="text-ui-muted text-sm" aria-hidden>→</span>
      </div>
    </Link>
  );
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <p className="text-sm text-ui-muted">
          Vos dashboards de travail : mêmes widgets et même copilote IA que les dashboards client, sur les comptes d&apos;un client. Un client ne les voit jamais ; toute l&apos;équipe peut les ouvrir.
        </p>
        <NewConsultantDashboard />
      </div>
      <section className="space-y-3">
        <h2 className="text-xs font-medium uppercase tracking-wide text-ui-muted">Les miens</h2>
        <div className="grid gap-3 md:grid-cols-2">{mine.map((d) => card(d, false))}</div>
        {mine.length === 0 && (
          <div className="text-sm text-ui-muted bg-ui-card border border-ui-line rounded-xl px-5 py-6">
            Vous n&apos;avez pas encore de dashboard consultant. Créez-en un à partir d&apos;un modèle ou en copiant un dashboard existant, puis complétez-le avec le copilote.
          </div>
        )}
      </section>
      {team.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-xs font-medium uppercase tracking-wide text-ui-muted">Ceux de l&apos;équipe</h2>
          <div className="grid gap-3 md:grid-cols-2">{team.map((d) => card(d, true))}</div>
        </section>
      )}
    </div>
  );
}
