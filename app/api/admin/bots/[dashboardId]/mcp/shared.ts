import { prisma } from "@/lib/prisma";
import { parseAllowedTools, parseToolList, probeBotMcp } from "@/lib/bot-mcp";
import { botMcpBearer, looksLikeOAuthRequired } from "@/lib/bot-mcp-oauth";
import { decryptSecret } from "@/lib/secrets";

export const mcpSelect = {
  id: true,
  name: true,
  description: true,
  urlHost: true,
  transport: true,
  headerName: true,
  headerValueEnc: true,
  enabled: true,
  allowedToolsJson: true,
  toolsJson: true,
  lastCheckedAt: true,
  lastError: true,
  oauthConnectedAt: true,
  staffAccess: true,
  createdAt: true,
} as const;

type Row = { id: string; name: string; description: string; urlHost: string; transport: string; headerName: string | null; headerValueEnc: string | null; enabled: boolean; allowedToolsJson: string; toolsJson: string; lastCheckedAt: Date | null; lastError: string | null; oauthConnectedAt: Date | null; staffAccess: boolean; createdAt: Date };

/** What the page sees: never the URL nor the header value. */
export function serializeMcp(r: Row) {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    urlHost: r.urlHost,
    transport: r.transport,
    headerName: r.headerName,
    hasHeader: Boolean(r.headerValueEnc),
    enabled: r.enabled,
    allowedTools: parseAllowedTools(r.allowedToolsJson),
    tools: parseToolList(r.toolsJson),
    lastCheckedAt: r.lastCheckedAt,
    lastError: r.lastError,
    oauthConnectedAt: r.oauthConnectedAt,
    staffAccess: r.staffAccess,
    /** The server asked for OAuth: the page offers « Connecter ». */
    needsOAuth: !r.oauthConnectedAt && looksLikeOAuthRequired(r.lastError),
    createdAt: r.createdAt,
  };
}

export async function botIdOf(dashboardId: string): Promise<string | null> {
  const bot = await prisma.clientBot.findUnique({ where: { dashboardId }, select: { id: true } });
  return bot?.id ?? null;
}

/**
 * Connects to the server and reads its tools again. On the first successful
 * test the read-looking tools are ticked; afterwards the admin's choices are
 * kept (a tool that disappeared is dropped). Used by « Tester » and right
 * after an OAuth connection.
 */
export async function runMcpTest(id: string) {
  const row = await prisma.botMcpServer.findUnique({ where: { id }, select: { ...mcpSelect, urlEnc: true, oauthEnc: true } });
  if (!row) return { error: "connecteur introuvable" as const, status: 404 };
  let url: string;
  let headerName = row.headerName;
  let headerValue: string | null = null;
  try {
    url = decryptSecret(row.urlEnc);
    if (row.headerValueEnc) headerValue = decryptSecret(row.headerValueEnc);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "secret illisible", status: 500 };
  }
  if (row.oauthEnc) {
    const bearer = await botMcpBearer(row);
    if (bearer) { headerName = "Authorization"; headerValue = `Bearer ${bearer}`; }
  }
  const probe = await probeBotMcp(url, headerName, headerValue);
  if ("error" in probe) {
    const updated = await prisma.botMcpServer.update({ where: { id: row.id }, data: { lastCheckedAt: new Date(), lastError: probe.error }, select: mcpSelect });
    return { server: serializeMcp(updated), error: probe.error };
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
  return { server: serializeMcp(updated) };
}
