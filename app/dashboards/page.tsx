import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { ClientDashboardsList, ConsultantDashboardsList } from "@/components/dashboard/staff-lists";

/**
 * « Mes dashboards » (staff): every dashboard the team works with, in two tabs.
 *   Dashboards client     — the one each client sees; the staff edits it here.
 *   Dashboards consultant — the team's own working dashboards, never shown to a client.
 * Both are the same widget dashboards (/d/[id]) with the copilot beside them.
 * The former free-HTML dashboards stay reachable under /dashboards/html.
 */
export default async function DashboardsHub({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const session = await auth();
  if (!session?.userId) redirect("/login?callbackUrl=/dashboards");
  const tab = (await searchParams).tab === "client" ? "client" : "consultant";
  const htmlCount = await prisma.staffDashboard.count({ where: { OR: [{ ownerId: session.userId }, { shared: true }] } }).catch(() => 0);
  const tabCls = (on: boolean) =>
    `px-3 py-2 text-sm border-b-2 -mb-px transition-colors ${on ? "border-ui-accent text-ui-fg font-medium" : "border-transparent text-ui-fg2 hover:text-ui-fg"}`;
  return (
    <div className="max-w-5xl mx-auto px-6 py-8 space-y-6">
      <div className="flex items-end justify-between gap-4 flex-wrap">
        <h1 className="text-2xl font-medium text-ui-fg">Mes dashboards</h1>
        {htmlCount > 0 && (
          <Link href="/dashboards/html" className="text-xs text-ui-muted hover:text-ui-fg2 underline underline-offset-2">
            Anciens dashboards HTML ({htmlCount})
          </Link>
        )}
      </div>
      <nav className="flex gap-1 border-b border-ui-line" aria-label="Type de dashboard">
        <Link href="/dashboards?tab=consultant" className={tabCls(tab === "consultant")} aria-current={tab === "consultant" ? "page" : undefined}>Dashboards consultant</Link>
        <Link href="/dashboards?tab=client" className={tabCls(tab === "client")} aria-current={tab === "client" ? "page" : undefined}>Dashboards client</Link>
      </nav>
      {tab === "client" ? <ClientDashboardsList session={session} embedded /> : <ConsultantDashboardsList session={session} />}
    </div>
  );
}
