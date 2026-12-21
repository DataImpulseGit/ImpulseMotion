import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRealAdmin } from "@/lib/auth-helpers";
import { botIdOf, runMcpTest } from "../../shared";

type Ctx = { params: Promise<{ dashboardId: string; mcpId: string }> };

export const maxDuration = 60;

/** Se connecte au serveur et relit la liste de ses outils (runMcpTest). */
export async function POST(_req: Request, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { dashboardId, mcpId } = await params;
  const botId = await botIdOf(dashboardId);
  const row = botId ? await prisma.botMcpServer.findFirst({ where: { id: mcpId, botId }, select: { id: true } }) : null;
  if (!row) return NextResponse.json({ error: "connecteur introuvable" }, { status: 404 });
  const r = await runMcpTest(row.id);
  if ("status" in r) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json(r);
}
