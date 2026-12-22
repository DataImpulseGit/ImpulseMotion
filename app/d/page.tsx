import { redirect } from "next/navigation";
import Link from "next/link";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { countEnabledBotAccess } from "@/lib/bot-access";
import { countClientGonogo } from "@/lib/gonogo";
import { ClientDashboardsList } from "@/components/dashboard/staff-lists";

/**
 * /d — dashboard entry point.
 *
 * A dashboard is a silo: an admin creates it on an ad account (brand) and
 * attaches the consultants and clients allowed in it, by email. Nothing is
 * provisioned automatically. A client sees only the dashboards they were
 * attached to (one → straight to it); a consultant only theirs; admins all.
 */
export default async function DashboardsIndex() {
  const session = await auth();
  if (!session?.userId) redirect("/login?callbackUrl=/d");

  if (session.role === "client") {
    const dashboards = await prisma.dashboard.findMany({
      where: { OR: [{ members: { some: { userId: session.userId, dashboardHidden: false } } }, { userId: session.userId }] },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    });
    if (dashboards.length === 1) redirect(`/d/${dashboards[0].id}`);
    // Attached for the private bot only (dashboard hidden): the assistant is their space.
    if (dashboards.length === 0 && (await countEnabledBotAccess(session.userId)) > 0) redirect("/bot");
    // Attached for the creatives' approval only.
    if (dashboards.length === 0 && (await countClientGonogo(session.userId)) > 0) redirect("/go-no-go");
    return (
      <div className="max-w-2xl mx-auto px-6 py-12 space-y-8">
        <div>
          <h1 className="text-3xl font-normal text-ui-fg">Vos dashboards</h1>
          <p className="text-[15px] text-ui-fg2 mt-2">
            Espace privé : seuls vous, votre consultant et l&apos;équipe Impulse Analytics y avez accès
          </p>
        </div>
        <div className="border-t border-ui-line">
          {dashboards.map((d) => (
            <Link
              key={d.id}
              href={`/d/${d.id}`}
              className="group flex items-center justify-between h-14 px-1 border-b border-ui-line"
            >
              <span className="text-sm text-ui-fg group-hover:text-ui-accent-ink transition-colors duration-150">{d.name}</span>
              <span className="text-ui-muted text-sm" aria-hidden>→</span>
            </Link>
          ))}
          {dashboards.length === 0 && (
            <p className="text-sm text-ui-fg2 py-6">
              Aucun dashboard ne vous a encore été ouvert. Votre consultant peut vous en ouvrir un.
            </p>
          )}
        </div>
      </div>
    );
  }

  return <ClientDashboardsList session={session} />;
}
