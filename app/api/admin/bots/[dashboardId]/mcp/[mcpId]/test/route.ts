import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRealAdmin } from "@/lib/auth-helpers";
import { decryptSecret } from "@/lib/secrets";
import { parseAllowedTools, parseToolList, probeBotMcp } from "@/lib/bot-mcp";
import { botIdOf, mcpSelect, serializeMcp } from "../../shared";

type Ctx = { params: Promise<{ dashboardId: string; mcpId: string }> };

export const maxDuration = 60;

/**
 * Se connecte au serveur et relit la liste de ses outils. Au premier test, les
 * outils qui ressemblent à de la lecture sont cochés ; ensuite les choix de
 * l'admin sont gardés (un outil disparu est retiré).
 */
export async function POST(_req: Request, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { dashboardId, mcpId } = await params;
  const botId = await botIdOf(dashboardId);
  const row = botId ? await prisma.botMcpServer.findFirst({ where: { id: mcpId, botId }, select: { ...mcpSelect, urlEnc: true } }) : null;
  if (!row) return NextResponse.json({ error: "connecteur introuvable" }, { status: 404 });

  let url: string;
  let headerValue: string | null = null;
  try {
    url = decryptSecret(row.urlEnc);
    if (row.headerValueEnc) headerValue = decryptSecret(row.headerValueEnc);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "secret illisible" }, { status: 500 });
  }
  const probe = await probeBotMcp(url, row.headerName, headerValue);
  if ("error" in probe) {
    const updated = await prisma.botMcpServer.update({ where: { id: row.id }, data: { lastCheckedAt: new Date(), lastError: probe.error }, select: mcpSelect });
    return NextResponse.json({ server: serializeMcp(updated), error: probe.error });
  }
  const firstTest = parseToolList(row.toolsJson).length === 0;
  const names = new Set(probe.tools.map((t) => t.name));
  const allowed = firstTest
    ? probe.tools.filter((t) => t.readOnly).map((t) => t.name)
    : parseAllowedTools(row.allowedToolsJson).filter((t) => names.has(t));
  const updated = await prisma.botMcpServer.update({
    where: { id: row.id },
    data: { transport: probe.transport, toolsJson: JSON.stringify(probe.tools), allowedToolsJson: JSON.stringify(allowed), lastCheckedAt: new Date(), lastError: null },
    select: mcpSelect,
  });
  return NextResponse.json({ server: serializeMcp(updated) });
}
