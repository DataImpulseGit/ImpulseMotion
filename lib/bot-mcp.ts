/**
 * Remote MCP servers of a client bot (the client's own CRM, e.g. Zoho for
 * Vocation CRPE), set by an admin on /admin/bots/[id].
 *
 * - The URL (Zoho puts the access key in it) and the auth header value are
 *   stored encrypted (lib/secrets.ts); the page only ever sees the host.
 * - "Tester" lists the server's tools; the admin ticks those the bot may call.
 *   Nothing ticked = the server is not mounted. Read-looking tools are the
 *   ones pre-ticked: a client's bot never writes unless an admin decided so.
 * - On each turn the app decrypts and hands { name, url, headers, tools } to
 *   the relay (lib/bot-turn.ts), which mounts them as HTTP MCP entries and
 *   allows exactly those tools.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { decryptSecret } from "@/lib/secrets";

/** Name given to the model: `client-<slug>` (the relay refuses anything else). */
export const BOT_MCP_NAME_RE = /^client-[a-z0-9][a-z0-9-]{0,29}$/;
export const BOT_MCP_TOOL_RE = /^[A-Za-z0-9_.-]{1,64}$/;
export const BOT_MCP_HEADER_RE = /^[A-Za-z0-9-]{1,64}$/;
export const BOT_MCP_MAX_PER_BOT = 5;
export const BOT_MCP_MAX_TOOLS = 80;

export type BotMcpTool = { name: string; description: string; readOnly: boolean };

/** What the relay receives for one server (RelayChatBody.extraMcp). */
export type RelayExtraMcp = { name: string; transport: "http" | "sse"; url: string; headers?: Record<string, string>; tools: string[]; description?: string };

/** "Zoho CRM" → "client-zoho-crm". */
export function botMcpName(label: string): string {
  const slug = label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/^client-/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/, "");
  return `client-${slug || "mcp"}`;
}

/** https only (http allowed on localhost for tests); returns the parsed URL or an error in French. */
export function checkBotMcpUrl(raw: string): { url: URL } | { error: string } {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return { error: "Adresse invalide : collez l'URL complète du serveur MCP (https://…)." }; }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && process.env.NODE_ENV !== "production")) {
    return { error: "Seules les adresses https:// sont acceptées." };
  }
  if (url.username || url.password) return { error: "Mettez la clé dans l'en-tête d'authentification, pas dans l'adresse user:pass@." };
  return { url };
}

const READ_WORDS = new Set(["get", "list", "search", "fetch", "read", "find", "query", "describe", "count", "retrieve", "lookup", "view", "show", "export", "download", "aggregate", "report"]);
const WRITE_WORDS = new Set(["create", "update", "delete", "remove", "insert", "upsert", "add", "send", "mass", "convert", "merge", "post", "put", "patch", "set", "upload", "write", "edit", "modify", "assign", "move", "transfer", "cancel", "approve", "archive", "restore", "execute", "run", "trigger", "schedule", "clone", "change", "associate", "link", "unlink", "tag", "untag", "mark", "close", "reopen"]);

/** Words of a tool name: ZohoCRM_getRecords → ["zoho", "crm", "get", "records"]. */
function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

/** Read-only guess: the server's own hint first, else the verbs of the name. Unsure = not read-only. */
export function looksReadOnly(name: string, annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } | null): boolean {
  if (annotations?.readOnlyHint === true) return true;
  if (annotations?.readOnlyHint === false || annotations?.destructiveHint === true) return false;
  const w = words(name);
  if (w.some((x) => WRITE_WORDS.has(x))) return false;
  return w.some((x) => READ_WORDS.has(x));
}

export function parseToolList(json: string | null | undefined): BotMcpTool[] {
  try {
    const v = JSON.parse(json || "[]");
    if (!Array.isArray(v)) return [];
    return v
      .filter((t) => t && typeof t.name === "string" && BOT_MCP_TOOL_RE.test(t.name))
      .map((t) => ({ name: t.name, description: typeof t.description === "string" ? t.description : "", readOnly: t.readOnly === true }));
  } catch { return []; }
}

export function parseAllowedTools(json: string | null | undefined): string[] {
  try {
    const v = JSON.parse(json || "[]");
    return Array.isArray(v) ? [...new Set(v.filter((t): t is string => typeof t === "string" && BOT_MCP_TOOL_RE.test(t)))].slice(0, BOT_MCP_MAX_TOOLS) : [];
  } catch { return []; }
}

function headersOf(headerName: string | null, headerValue: string | null): Record<string, string> | undefined {
  return headerName && headerValue ? { [headerName]: headerValue } : undefined;
}

/**
 * Connects to the server and lists its tools (streamable HTTP, then SSE).
 * Errors come back as French text, without the URL (it may hold the key).
 */
export async function probeBotMcp(url: string, headerName: string | null, headerValue: string | null, timeoutMs = 20_000): Promise<{ tools: BotMcpTool[]; transport: "http" | "sse" } | { error: string }> {
  const headers = headersOf(headerName, headerValue);
  const attempt = async (kind: "http" | "sse") => {
    const client = new Client({ name: "impulsemotion-bot-admin", version: "1.0.0" });
    const transport = kind === "http"
      ? new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } })
      : new SSEClientTransport(new URL(url), { requestInit: { headers } });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const run = (async () => {
        await client.connect(transport);
        const out: BotMcpTool[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 10; page++) {
          const res = await client.listTools(cursor ? { cursor } : undefined);
          for (const t of res.tools) {
            if (!BOT_MCP_TOOL_RE.test(t.name)) continue;
            out.push({ name: t.name, description: (t.description ?? "").slice(0, 400), readOnly: looksReadOnly(t.name, t.annotations) });
          }
          cursor = res.nextCursor;
          if (!cursor) break;
        }
        return out;
      })();
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("délai dépassé")), timeoutMs); });
      return await Promise.race([run, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
      await client.close().catch(() => undefined);
    }
  };
  const clean = (e: unknown) => (e instanceof Error ? e.message : String(e))
    .split(url).join("<adresse>")
    .replace(/([?&](?:key|token|api_?key|access_token|secret)=)[^&\s"']+/gi, "$1…")
    .slice(0, 300);
  try {
    return { tools: await attempt("http"), transport: "http" };
  } catch (first) {
    try {
      return { tools: await attempt("sse"), transport: "sse" };
    } catch {
      return { error: `Connexion impossible : ${clean(first)}` };
    }
  }
}

type StoredRow = {
  name: string;
  description: string;
  urlEnc: string;
  transport: string;
  headerName: string | null;
  headerValueEnc: string | null;
  enabled: boolean;
  allowedToolsJson: string;
  /** Set when the server is connected through OAuth (lib/bot-mcp-oauth.ts). */
  oauthEnc?: string | null;
  /** Access token resolved by withOAuthBearers(); null = OAuth server not usable right now. */
  oauthBearer?: string | null;
};

/** Decrypts the bot's enabled servers that have at least one allowed tool. A server that cannot be read is skipped (logged). */
export function relayExtraMcpOf(rows: StoredRow[]): RelayExtraMcp[] {
  const out: RelayExtraMcp[] = [];
  for (const r of rows) {
    if (!r.enabled || !BOT_MCP_NAME_RE.test(r.name)) continue;
    const tools = parseAllowedTools(r.allowedToolsJson);
    if (!tools.length) continue;
    try {
      const url = decryptSecret(r.urlEnc);
      const headerValue = r.headerValueEnc ? decryptSecret(r.headerValueEnc) : null;
      // An OAuth server without a valid token is not mounted: every call would fail.
      if (r.oauthEnc && !r.oauthBearer) continue;
      const headers = r.oauthBearer ? { Authorization: `Bearer ${r.oauthBearer}` } : headersOf(r.headerName, headerValue);
      out.push({ name: r.name, transport: r.transport === "sse" ? "sse" : "http", url, tools, ...(headers ? { headers } : {}), ...(r.description.trim() ? { description: r.description.trim().slice(0, 300) } : {}) });
    } catch (e) {
      console.error(`[bot-mcp] ${r.name} ignoré : ${e instanceof Error ? e.message : e}`);
    }
  }
  return out;
}

/** Prompt lines announcing the client's own connectors (lib/bot-prompt.ts). */
export function extraMcpPromptBlock(servers: Array<Pick<RelayExtraMcp, "name" | "description" | "tools">>): string {
  if (!servers.length) return "";
  const lines = servers.map((s) => `- \`${s.name}\`${s.description ? ` : ${s.description}` : ""} (outils mcp__${s.name}__…)`);
  return [
    "## Outils propres au client",
    "Le client a branché ses propres outils. Utilisez-les quand la question porte sur ce qu'ils contiennent, et citez la source dans la réponse :",
    ...lines,
    "N'utilisez que les outils proposés ; si l'outil renvoie une erreur, dites-le simplement au client plutôt que d'inventer.",
  ].join("\n");
}
