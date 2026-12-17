import { prisma } from "@/lib/prisma";
import { parseAllowedTools, parseToolList } from "@/lib/bot-mcp";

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
  createdAt: true,
} as const;

type Row = { id: string; name: string; description: string; urlHost: string; transport: string; headerName: string | null; headerValueEnc: string | null; enabled: boolean; allowedToolsJson: string; toolsJson: string; lastCheckedAt: Date | null; lastError: string | null; createdAt: Date };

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
    createdAt: r.createdAt,
  };
}

export async function botIdOf(dashboardId: string): Promise<string | null> {
  const bot = await prisma.clientBot.findUnique({ where: { dashboardId }, select: { id: true } });
  return bot?.id ?? null;
}
