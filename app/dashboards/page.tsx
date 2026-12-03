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
 * The former free-HTML dashboards are no longer listed (2026-11-30): they are being
 * rebuilt as widget dashboards. Their pages and data stay in place until that is done.
 */
export default async function DashboardsHub({ searchParams }: { searchParams: Promise<{ tab?: string; from?: string }> }) {
  const session = await auth();
  if (!session?.userId) redirect("/login?callbackUrl=/dashboards");
  const params = await searchParams;
  // « ← » clicked on a dashboard that had not finished loading: the tab is the one of that dashboard.
  let fromKind: string | null = null;
  if (!params.tab && params.from) {
    fromKind = (await prisma.dashboard.findUnique({ where: { id: params.from }, select: { kind: true } }).catch(() => null))?.kind ?? null;
  }
  const tab = (params.tab ?? fromKind) === "client" ? "client" : "consultant";
  const tabCls = (on: boolean) =>
    `px-3 py-2 text-sm border-b-2 -mb-px transition-colors ${on ? "border-ui-accent text-ui-fg font-medium" : "border-transparent text-ui-fg2 hover:text-ui-fg"}`;
  return (
    <div className="max-w-5xl mx-auto px-6 py-8 space-y-6">
      <h1 className="text-2xl font-medium text-ui-fg">Mes dashboards</h1>
      <nav className="flex gap-1 border-b border-ui-line" aria-label="Type de dashboard">
        <Link href="/dashboards?tab=consultant" className={tabCls(tab === "consultant")} aria-current={tab === "consultant" ? "page" : undefined}>Dashboards consultant</Link>
        <Link href="/dashboards?tab=client" className={tabCls(tab === "client")} aria-current={tab === "client" ? "page" : undefined}>Dashboards client</Link>
      </nav>
      {tab === "client" ? <ClientDashboardsList session={session} embedded /> : <ConsultantDashboardsList session={session} />}
    </div>
  );
}
