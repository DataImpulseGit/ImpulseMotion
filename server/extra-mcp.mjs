/**
 * Validation of RelayChatBody.extraMcp (server/relay.mjs).
 */

// The client bot's own remote MCP servers (lib/bot-mcp.ts, set by an admin on
// /admin/bots/[id]): HTTP entries named client-<slug>, each with the closed
// list of tools the admin ticked. Anything malformed is dropped, never passed.
export const EXTRA_MCP_NAME_RE = /^client-[a-z0-9][a-z0-9-]{0,29}$/;
const EXTRA_MCP_TOOL_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const EXTRA_MCP_HEADER_RE = /^[A-Za-z0-9-]{1,64}$/;
export function sanitizeExtraMcp(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const e of raw.slice(0, 5)) {
    if (!e || typeof e !== "object" || typeof e.name !== "string" || !EXTRA_MCP_NAME_RE.test(e.name) || seen.has(e.name)) continue;
    let url;
    try { url = new URL(String(e.url)); } catch { continue; }
    if (url.protocol !== "https:" || url.username || url.password) continue;
    const tools = Array.isArray(e.tools) ? [...new Set(e.tools.filter((t) => typeof t === "string" && EXTRA_MCP_TOOL_RE.test(t)))].slice(0, 80) : [];
    if (!tools.length) continue;
    const headers = {};
    if (e.headers && typeof e.headers === "object") {
      for (const [k, v] of Object.entries(e.headers).slice(0, 3)) {
        if (EXTRA_MCP_HEADER_RE.test(k) && typeof v === "string" && v.length <= 4000 && !/[\r\n]/.test(v)) headers[k] = v;
      }
    }
    seen.add(e.name);
    out.push({ name: e.name, type: e.transport === "sse" ? "sse" : "http", url: url.toString(), headers, tools });
  }
  return out;
}
