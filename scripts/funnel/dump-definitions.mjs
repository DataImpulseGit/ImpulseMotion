// Dumps every custom field definition (with rules) of each active Funnel workspace → funnel-defs/<name>.json. Read-only.
import fs from "node:fs";
const c = JSON.parse(fs.readFileSync("/root/.config/impulsemotion/funnel-mcp.json", "utf8"));
const tk = await (await fetch(c.token_url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.client_id, client_secret: c.client_secret, audience: c.audience }) })).json();
let sid = null, id = 0;
const rpc = async (method, params, notify = false) => {
  const res = await fetch(c.server_url, { method: "POST", headers: { authorization: "Bearer " + tk.access_token, "content-type": "application/json", accept: "application/json, text/event-stream", ...(sid ? { "mcp-session-id": sid } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", ...(notify ? {} : { id: ++id }), method, ...(params ? { params } : {}) }), signal: AbortSignal.timeout(90000) });
  sid = res.headers.get("mcp-session-id") || sid; const t = await res.text(); if (notify) return null;
  const line = /^(event|data):/m.test(t) ? t.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join("") : t;
  return JSON.parse(line);
};
const call = async (name, args) => { const r = await rpc("tools/call", { name, arguments: args }); const txt = r.result?.content?.map((x) => x.text).join("\n"); try { return JSON.parse(txt); } catch { return { error: (txt || JSON.stringify(r)).slice(0, 300) }; } };
await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "impulsemotion", version: "1.0.0" } });
await rpc("notifications/initialized", undefined, true);
const ws = fs.readFileSync(process.env.FUNNEL_WORKSPACES || "workspaces.txt", "utf8").trim().split("\n").map((l) => l.split(" | ")).filter(([, n]) => !/\(OFF|Standby|Template/i.test(n));
// Funnel's own fields listed in the custom groups (not agency definitions).
const BUILT_IN = /^(ad|adGroup|campaign|media-type|paid-organic|traffic-source|budget_remaining|budget_pacing|common-.+)$/;
const OUT = process.env.FUNNEL_OUT || "funnel-defs";
fs.mkdirSync(OUT, { recursive: true });
for (const [wid, name] of ws) {
  const file = OUT + "/" + name.replace(/[^A-Za-z0-9]+/g, "_") + ".json";
  if (fs.existsSync(file)) continue;
  try {
    const loaded = await call("load_workspace", { workspace_id: wid });
    const ids = [];
    for (const category of ["dimension", "measure", "metric"]) {
      // Custom fields live in the « custom » groups. Their ids start with cf1… (recent) or dim-… / other prefixes (older):
      // searching "cf1" alone missed the older ones (Liferay « Zone », « Brand / Non-Brand »).
      const r = await call("search_fields", { mode: "browse", workspace_id: wid, category, group: category === "dimension" ? "custom-dims" : "custom", limit: 200 });
      for (const k of Object.keys(r)) if (Array.isArray(r[k])) for (const f of r[k]) if (f?.id && !BUILT_IN.test(f.id)) ids.push(f.id);
    }
    const fields = [];
    for (let i = 0; i < ids.length; i += 8) { const d = await call("describe_field", { workspace_id: wid, field_ids: ids.slice(i, i + 8), include_rules: true }); fields.push(...(d.fields ?? [{ error: d.error, ids: ids.slice(i, i + 8) }])); }
    // « Clicks » is defined per workspace (link clicks or every click on Meta…): its rules say which.
    const common = (await call("describe_field", { workspace_id: wid, field_ids: ["common-clicks"], include_rules: true })).fields ?? [];
    const sources = await call("search_fields", { mode: "browse", workspace_id: wid, category: "source", limit: 200 });
    fs.writeFileSync(file, JSON.stringify({ workspace_id: wid, name, currency: loaded.currency, platforms: (loaded.dataset_groups ?? []).map((g) => g.platform_name), fields, common, sources }, null, 1));
    console.log("ok", name, "champs:", fields.length);
  } catch (e) { console.log("KO", name, e.message); }
}
