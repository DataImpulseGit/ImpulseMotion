// Chiffres de référence Funnel (la source des Looker) par source de données, pour une période.
// Usage : node scripts/funnel/reference.mjs <dir des extractions> <dir de sortie> <since> <until> [Fichier,…]
// Lecture seule. Chaque source garde son libellé Funnel : mots-clés, termes de recherche, géographie… redisent les dépenses de la source principale.
import fs from "node:fs";
import path from "node:path";
const [src, out, since, until, only] = process.argv.slice(2);
if (!src || !out || !since || !until) { console.error("usage : reference.mjs <dir extractions> <dir sortie> <since> <until> [Fichier,…]"); process.exit(1); }
const c = JSON.parse(fs.readFileSync("/root/.config/impulsemotion/funnel-mcp.json", "utf8"));
const tk = await (await fetch(c.token_url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.client_id, client_secret: c.client_secret, audience: c.audience }) })).json();
let sid = null, id = 0;
const rpc = async (method, params, notify = false) => {
  const res = await fetch(c.server_url, { method: "POST", headers: { authorization: "Bearer " + tk.access_token, "content-type": "application/json", accept: "application/json, text/event-stream", ...(sid ? { "mcp-session-id": sid } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", ...(notify ? {} : { id: ++id }), method, ...(params ? { params } : {}) }) });
  sid = res.headers.get("mcp-session-id") || sid; const t = await res.text(); if (notify) return null;
  const line = /^(event|data):/m.test(t) ? t.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join("") : t;
  try { return JSON.parse(line); } catch { return { error: t.slice(0, 200) }; }
};
const call = async (name, args) => { const r = await rpc("tools/call", { name, arguments: args }); const txt = r.result?.content?.map((x) => x.text).join("\n"); try { return JSON.parse(txt); } catch { return { error: (txt || JSON.stringify(r)).slice(0, 300) }; } };
await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "impulsemotion", version: "1.0.0" } });
await rpc("notifications/initialized", undefined, true);
fs.mkdirSync(out, { recursive: true });
const MAIN = [/^(total )?(web )?(purchases?|achats?)$/i, /^(total )?leads?$/i, /purchase|achat/i, /lead/i];
for (const file of fs.readdirSync(src).filter((f) => f.endsWith(".json")).sort()) {
  const key = file.replace(/\.json$/, "");
  if (key.startsWith("Impulse") || (only && !only.split(",").includes(key))) continue;
  const dump = JSON.parse(fs.readFileSync(path.join(src, file), "utf8"));
  const measures = dump.fields.filter((f) => f.field_id && !f.is_dimension && f.rules);
  // Same pick as the dashboards' « métrique du rapport » (lib/dashboard-page-templates mainMetric), plus the first amount.
  const counts = measures.filter((f) => f.unit !== "monetary");
  const main = MAIN.map((re) => counts.find((f) => re.test(f.field_name))).find(Boolean) ?? counts[0] ?? null;
  const value = measures.find((f) => f.unit === "monetary" && /value|revenue|valeur/i.test(f.field_name)) ?? null;
  const ask = ["common-cost", "common-clicks", "common-impressions", ...(main ? [main.field_id] : []), ...(value ? [value.field_id] : [])];
  await call("load_workspace", { workspace_id: dump.workspace_id });
  const sources = [];
  for (const g of dump.sources.source_groups ?? []) {
    for (const s of g.sources) {
      const r = await call("query_data", { mode: "query", workspace_id: dump.workspace_id, dimensions: [], measures: ask, date_start: since, date_end: until, scope: { type: "data_source", id: s.id } });
      const row = (r.rows ?? r.data ?? r.results ?? [])[0] ?? null;
      sources.push({ platform: g.platform, account: g.remote_key.split(":").pop(), name: s.name, label: s.definition_label ?? "", row, ...(row ? {} : { answer: JSON.stringify(r).slice(0, 300) }) });
    }
  }
  fs.writeFileSync(path.join(out, file), JSON.stringify({ name: dump.name, since, until, main: main ? { id: main.field_id, name: main.field_name } : null, value: value ? { id: value.field_id, name: value.field_name } : null, sources }, null, 1));
  console.log("ok", dump.name, sources.length, "sources,", sources.filter((s) => !s.row).length, "sans réponse");
}
