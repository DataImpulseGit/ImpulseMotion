// Funnel MCP client (read-only system user). Usage: node funnel.mjs <tool|tools> ['{"json":"args"}']
import fs from "node:fs";
const c = JSON.parse(fs.readFileSync("/root/.config/impulsemotion/funnel-mcp.json", "utf8"));
const tk = await (await fetch(c.token_url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.client_id, client_secret: c.client_secret, audience: c.audience }) })).json();
if (!tk.access_token) { console.log("token KO", tk.error, tk.error_description); process.exit(1); }
let sid = null, id = 0;
const rpc = async (method, params, notify = false) => {
  const res = await fetch(c.server_url, { method: "POST", headers: { authorization: "Bearer " + tk.access_token, "content-type": "application/json", accept: "application/json, text/event-stream", ...(sid ? { "mcp-session-id": sid } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", ...(notify ? {} : { id: ++id }), method, ...(params ? { params } : {}) }) });
  sid = res.headers.get("mcp-session-id") || sid;
  const t = await res.text(); if (notify) return null;
  const line = /^(event|data):/m.test(t) ? t.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join("") : t;
  try { return JSON.parse(line); } catch { return { raw: t.slice(0, 500), status: res.status }; }
};
await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "impulsemotion", version: "1.0.0" } });
await rpc("notifications/initialized", undefined, true);
const tool = process.argv[2];
const allTools = async () => { let out = [], cursor; do { const r = await rpc("tools/list", cursor ? { cursor } : undefined); out.push(...(r.result?.tools ?? [])); cursor = r.result?.nextCursor; } while (cursor); return out; };
if (tool === "schema") { const t = (await allTools()).find((x) => x.name === process.argv[3]); console.log(JSON.stringify(t, null, 1).slice(0, 6000)); } else if (tool === "tools") { const r = {result:1}; for (const t of await allTools()) console.log("-", t.name, ":", (t.description || "").slice(0, 140).replace(/\n/g, " "), "| args:", Object.keys(t.inputSchema?.properties || {}).join(",")); if (!r.result) console.log(JSON.stringify(r).slice(0, 600)); }
else { const r = await rpc("tools/call", { name: tool, arguments: process.argv[3] ? JSON.parse(process.argv[3]) : {} }); const txt = r.result?.content?.map((x) => x.text).join("\n") ?? JSON.stringify(r); console.log(txt.slice(0, Number(process.argv[4] || 4000))); }
