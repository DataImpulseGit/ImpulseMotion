/**
 * /go-no-go/[dashboardId] — the Créas Go / No go board of a client
 * (lib/gonogo.ts for the rules, components/gonogo/board.tsx for the page).
 */

import { redirect, notFound } from "next/navigation";
import { auth } from "@/auth";
import { GonogoError, loadBoard } from "@/lib/gonogo";
import { ClientTabs } from "@/components/portfolio/client-tabs";
import { GonogoBoard } from "@/components/gonogo/board";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ dashboardId: string }> };

export async function generateMetadata({ params }: Props) {
  const session = await auth();
  if (!session?.userId) return { title: "Créas Go / No go" };
  try {
    const b = await loadBoard({ userId: session.userId, role: session.role }, (await params).dashboardId);
    return { title: `Créas Go / No go — ${b.dashboard.name}` };
  } catch { return { title: "Créas Go / No go" }; }
}

export default async function GonogoPage({ params }: Props) {
  const { dashboardId } = await params;
  const session = await auth();
  if (!session?.userId) redirect(`/login?callbackUrl=/go-no-go/${dashboardId}`);
  let board;
  try {
    board = await loadBoard({ userId: session.userId, role: session.role }, dashboardId);
  } catch (e) {
    if (e instanceof GonogoError && (e.status === 404 || e.status === 403)) notFound();
    throw e;
  }
  return (
    <>
      {board.canManage && <div className="px-4 sm:px-6"><ClientTabs clientId={dashboardId} /></div>}
      <GonogoBoard initial={board} />
    </>
  );
}
