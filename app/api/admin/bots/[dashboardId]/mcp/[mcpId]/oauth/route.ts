import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRealAdmin } from "@/lib/auth-helpers";
import { forgetBotMcpOAuth, startBotMcpOAuth } from "@/lib/bot-mcp-oauth";
import { botIdOf, mcpSelect, serializeMcp } from "../../shared";

type Ctx = { params: Promise<{ dashboardId: string; mcpId: string }> };

export const maxDuration = 30;

async function rowOf(dashboardId: string, mcpId: string) {
  const botId = await botIdOf(dashboardId);
  return botId ? prisma.botMcpServer.findFirst({ where: { id: mcpId, botId }, select: { id: true, urlEnc: true, oauthEnc: true } }) : null;
}

/** « Connecter » : prépare la connexion OAuth et renvoie l'adresse de la page de consentement du serveur. */
export async function POST(_req: Request, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { dashboardId, mcpId } = await params;
  const row = await rowOf(dashboardId, mcpId);
  if (!row) return NextResponse.json({ error: "connecteur introuvable" }, { status: 404 });
  const r = await startBotMcpOAuth(row);
  if ("error" in r) return NextResponse.json({ error: r.error }, { status: 502 });
  return NextResponse.json(r);
}

/** « Déconnecter » : oublie les jetons ; le bot n'utilise plus ce serveur tant qu'il n'est pas reconnecté. */
export async function DELETE(_req: Request, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { dashboardId, mcpId } = await params;
  const row = await rowOf(dashboardId, mcpId);
  if (!row) return NextResponse.json({ error: "connecteur introuvable" }, { status: 404 });
  await forgetBotMcpOAuth(row.id);
  const updated = await prisma.botMcpServer.findUniqueOrThrow({ where: { id: row.id }, select: mcpSelect });
  return NextResponse.json({ server: serializeMcp(updated) });
}
