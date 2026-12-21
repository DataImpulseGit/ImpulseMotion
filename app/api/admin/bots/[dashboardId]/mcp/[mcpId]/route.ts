import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRealAdmin } from "@/lib/auth-helpers";
import { encryptSecret } from "@/lib/secrets";
import { BOT_MCP_HEADER_RE, BOT_MCP_MAX_TOOLS, BOT_MCP_TOOL_RE, checkBotMcpUrl, parseToolList } from "@/lib/bot-mcp";
import { botIdOf, mcpSelect, serializeMcp } from "../shared";

type Ctx = { params: Promise<{ dashboardId: string; mcpId: string }> };

async function rowOf(dashboardId: string, mcpId: string) {
  const botId = await botIdOf(dashboardId);
  if (!botId) return null;
  return prisma.botMcpServer.findFirst({ where: { id: mcpId, botId }, select: { ...mcpSelect, botId: true } });
}

/** Modification : { enabled?, staffAccess?, description?, allowedTools?, url?, headerName?, headerValue? } ("" retire l'en-tête). */
export async function PATCH(req: Request, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { dashboardId, mcpId } = await params;
  const row = await rowOf(dashboardId, mcpId);
  if (!row) return NextResponse.json({ error: "connecteur introuvable" }, { status: 404 });

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  if (typeof body.enabled === "boolean") data.enabled = body.enabled;
  if (typeof body.staffAccess === "boolean") data.staffAccess = body.staffAccess;
  if (typeof body.description === "string") data.description = body.description.trim().slice(0, 300);
  if (Array.isArray(body.allowedTools)) {
    // Only tools the last test saw: a name typed by hand is never allowed.
    const known = new Set(parseToolList(row.toolsJson).map((t) => t.name));
    const tools = [...new Set(body.allowedTools.filter((t): t is string => typeof t === "string" && BOT_MCP_TOOL_RE.test(t) && known.has(t)))].slice(0, BOT_MCP_MAX_TOOLS);
    data.allowedToolsJson = JSON.stringify(tools);
  }
  if (typeof body.url === "string" && body.url.trim()) {
    const checked = checkBotMcpUrl(body.url);
    if ("error" in checked) return NextResponse.json({ error: checked.error }, { status: 400 });
    data.urlEnc = encryptSecret(checked.url.toString());
    data.urlHost = checked.url.host;
    // Another server: its tools must be tested and ticked again.
    data.toolsJson = "[]";
    data.allowedToolsJson = "[]";
    data.lastCheckedAt = null;
    data.lastError = null;
    // Its OAuth connection belonged to the old server.
    data.oauthEnc = null;
    data.oauthConnectedAt = null;
  }
  if (body.headerName === "" || body.headerValue === "") {
    data.headerName = null;
    data.headerValueEnc = null;
  } else if (typeof body.headerName === "string" && typeof body.headerValue === "string") {
    const name = body.headerName.trim();
    if (!BOT_MCP_HEADER_RE.test(name) || !body.headerValue.trim()) return NextResponse.json({ error: "En-tête invalide." }, { status: 400 });
    data.headerName = name;
    data.headerValueEnc = encryptSecret(body.headerValue.trim());
  }
  const updated = await prisma.botMcpServer.update({ where: { id: row.id }, data, select: mcpSelect });
  return NextResponse.json({ server: serializeMcp(updated) });
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const guard = await requireRealAdmin();
  if ("error" in guard) return guard.error;
  const { dashboardId, mcpId } = await params;
  const row = await rowOf(dashboardId, mcpId);
  if (!row) return NextResponse.json({ error: "connecteur introuvable" }, { status: 404 });
  await prisma.botMcpServer.delete({ where: { id: row.id } });
  return NextResponse.json({ ok: true });
}
