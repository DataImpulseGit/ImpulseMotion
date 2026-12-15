/**
 * Direct MCP client for HQ (hq-mcp.hq.computer), authenticated with the
 * relay's own bearer (server/hq-oauth.mjs). Used by code only: the writes the
 * app makes on the consultant's behalf (journal d'un projet client), and Mo's
 * HQ (server/hq-mo.mjs), which decides what is open before calling here.
 *
 * Streamable HTTP transport: initialize → notifications/initialized once,
 * then tools/call on the same session while it is used. Answers may come as
 * JSON or SSE.
 */
import * as hqOauth from "./hq-oauth.mjs";

const HQ_MCP_URL = process.env.HQ_MCP_URL || "https://hq-mcp.hq.computer/mcp";
const PROTOCOL = "2025-03-26";

class HqHttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function post(body, token, sessionId) {
  const res = await fetch(HQ_MCP_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
      ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const sid = res.headers.get("mcp-session-id") || sessionId || null;
  if (res.status === 202 || res.status === 204) return { sid, json: null };
  if (!res.ok) throw new HqHttpError(res.status, `HQ ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
  const ctype = res.headers.get("content-type") || "";
  if (ctype.includes("text/event-stream")) {
    const text = await res.text();
    // Last JSON-RPC message with our id wins (progress notifications may precede it).
    let last = null;
    for (const line of text.split("\n")) {
      if (!line.startsWith("data:")) continue;
      try {
        const msg = JSON.parse(line.slice(5).trim());
        if (msg && msg.id === body.id) last = msg;
      } catch { /* keepalive */ }
    }
    return { sid, json: last };
  }
  return { sid, json: await res.json() };
}

/** The server no longer knows this session: nothing was run, the call may be sent again on a new one. */
const sessionLost = (err) => err instanceof HqHttpError && (err.status === 404 || (err.status === 400 && /session/i.test(err.message)));

// One open session, kept between calls: a call then costs one round trip
// instead of three (initialize, initialized, the call). Tied to the bearer.
const SESSION_IDLE_MS = 4 * 60 * 1000;
/** @type {{ token: string, ready: Promise<string | null>, usedAt: number } | null} */
let session = null;
let nextId = 10;

async function openSession(token) {
  const init = await post({
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "impulsemotion-relay", version: "1.0.0" } },
  }, token, null);
  if (init.json?.error) throw new Error(`HQ initialize: ${init.json.error.message}`);
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }, token, init.sid).catch(() => {});
  return init.sid;
}

function sessionFor(token) {
  if (!session || session.token !== token || Date.now() - session.usedAt > SESSION_IDLE_MS) {
    const opened = { token, ready: openSession(token), usedAt: Date.now() };
    opened.ready.catch(() => { if (session === opened) session = null; });
    session = opened;
  }
  session.usedAt = Date.now();
  return session;
}

async function request(method, params) {
  const token = await hqOauth.getAccessToken();
  if (!token) throw new Error("aucun jeton HQ valide (server/hq-oauth.mjs)");
  const send = async () => {
    const s = sessionFor(token);
    const sid = await s.ready;
    try {
      return await post({ jsonrpc: "2.0", id: nextId++, method, params }, token, sid);
    } catch (err) {
      if (sessionLost(err) && session === s) session = null;
      throw err;
    }
  };
  let answer;
  // Only a lost session is tried again: any other failure may have reached HQ (a write must not go twice).
  try { answer = await send(); } catch (err) { if (!sessionLost(err)) throw err; answer = await send(); }
  if (!answer.json) throw new Error("HQ: réponse vide");
  return answer.json;
}

/** Calls one HQ tool and returns its text content (joined), or throws. */
export async function hqToolCall(name, args) {
  const json = await request("tools/call", { name, arguments: args });
  if (json.error) throw new Error(`HQ ${name}: ${json.error.message}`);
  const result = json.result ?? {};
  const text = (result.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  if (result.isError) throw new Error(`HQ ${name}: ${text.slice(0, 300) || "erreur"}`);
  return text;
}

/** The tools HQ exposes right now: [{ name, description, inputSchema }] (tools/list, every page). */
export async function hqListTools() {
  const tools = [];
  let cursor;
  for (let page = 0; page < 10; page++) {
    const json = await request("tools/list", cursor ? { cursor } : {});
    if (json.error) throw new Error(`HQ tools/list: ${json.error.message}`);
    tools.push(...(json.result?.tools ?? []));
    cursor = json.result?.nextCursor;
    if (!cursor) break;
  }
  return tools;
}

/** Test hook. */
export function _resetSession() { session = null; }
