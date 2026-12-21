/**
 * Client MCP servers offered to the staff assistants (console /ai, dashboard
 * copilots, Mo): the connectors of the client bots that an admin marked
 * « aussi pour les consultants » on /admin/bots/[id] (e.g. Zoho CRM of
 * Vocation CRPE). Same ticked tools as the bot — read-only unless an admin
 * ticked a write.
 *
 * Several clients may each have a « client-zoho-crm »: for the staff the name
 * carries the client (« client-vocation-crpe-zoho-crm ») so the model knows
 * whose CRM it reads and the relay never sees two servers with one name.
 */

import { prisma } from "@/lib/prisma";
import { BOT_MCP_NAME_RE, relayExtraMcpOf, type RelayExtraMcp } from "@/lib/bot-mcp";
import { withOAuthBearers } from "@/lib/bot-mcp-oauth";

/** Persistent staff processes live up to 50 min: hand them a token that outlives them. */
const STAFF_TOKEN_MIN_VALID_MS = 52 * 60_000;

const slug = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** « Vocation CRPE » + « client-zoho-crm » → « client-vocation-crpe-zoho-crm » (≤ 30 after « client- »), unique in `taken`. */
export function staffMcpName(clientName: string, botServerName: string, taken: Set<string>): string {
  const base = botServerName.replace(/^client-/, "");
  const client = slug(clientName) || "client";
  let body = `${client}-${base}`.slice(0, 30).replace(/-+$/, "");
  if (body.length > 30 || !body) body = base.slice(0, 30);
  let name = `client-${body}`;
  for (let i = 2; taken.has(name) || !BOT_MCP_NAME_RE.test(name); i++) {
    const suffix = `-${i}`;
    name = `client-${body.slice(0, 30 - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (i > 20) break;
  }
  taken.add(name);
  return name;
}

export type StaffExtraMcp = RelayExtraMcp & { clientName: string };

/** The servers to mount for a staff turn, with their bearer resolved. Never throws: an unreadable server is left out. */
export async function staffExtraMcp(opts: { dashboardId?: string } = {}): Promise<StaffExtraMcp[]> {
  try {
    const rows = await prisma.botMcpServer.findMany({
      // A client dashboard's copilot only gets that client's servers.
      where: { enabled: true, staffAccess: true, ...(opts.dashboardId ? { bot: { dashboardId: opts.dashboardId } } : {}) },
      select: { id: true, name: true, description: true, urlEnc: true, transport: true, headerName: true, headerValueEnc: true, enabled: true, allowedToolsJson: true, oauthEnc: true, bot: { select: { dashboard: { select: { name: true } } } } },
      orderBy: { createdAt: "asc" },
      take: 5, // the relay mounts at most 5 (server/extra-mcp.mjs)
    });
    const resolved = await withOAuthBearers(rows, STAFF_TOKEN_MIN_VALID_MS);
    const taken = new Set<string>();
    const out: StaffExtraMcp[] = [];
    for (const r of resolved) {
      const [server] = relayExtraMcpOf([r]);
      if (!server) continue;
      const clientName = r.bot.dashboard?.name || "client";
      out.push({ ...server, name: staffMcpName(clientName, r.name, taken), clientName });
    }
    return out;
  } catch (e) {
    console.error(`[bot-mcp-staff] ignoré : ${e instanceof Error ? e.message : e}`);
    return [];
  }
}

/** Prompt lines for the staff: which client each server belongs to. Empty when none. */
export function staffExtraMcpPromptBlock(servers: StaffExtraMcp[]): string {
  if (!servers.length) return "";
  return [
    "## Outils propres à certains clients",
    "Ces serveurs appartiennent à un seul client chacun. Utilisez-les seulement pour une question sur ce client, et citez la source dans la réponse :",
    ...servers.map((s) => `- \`${s.name}\` — ${s.clientName}${s.description ? ` : ${s.description}` : ""} (outils mcp__${s.name}__…)`),
    "Si un de ces outils renvoie une erreur d'accès, dites-le simplement : la connexion se refait sur /admin/bots, fiche du client.",
  ].join("\n");
}

/** Adds the client servers to a staff relay body (extraMcp + prompt lines). */
export function withStaffExtraMcp<T extends { systemPrompt?: string; extraMcp?: RelayExtraMcp[] }>(body: T, servers: StaffExtraMcp[]): T {
  if (!servers.length) return body;
  const block = staffExtraMcpPromptBlock(servers);
  return {
    ...body,
    extraMcp: [...(body.extraMcp ?? []), ...servers.map(({ clientName: _c, ...s }) => s)],
    ...(body.systemPrompt ? { systemPrompt: `${body.systemPrompt}\n\n${block}` } : {}),
  };
}
