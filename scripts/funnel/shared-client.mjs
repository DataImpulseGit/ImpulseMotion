// Extraction Funnel d'UN client de l'espace partagé « Impulse Analytics » : ses sources (cherchées par nom) et les seuls champs
// que son rapport Looker utilise, avec leurs dépendances. Même forme que dump-definitions.mjs → toute la chaîne s'en sert telle quelle.
// Usage : node scripts/funnel/shared-client.mjs <structure.json du Looker> <fichier de sortie> "<Nom du client>" "<mot cherché dans les sources>" [autres mots…]
// Lecture seule.
import fs from "node:fs";
const [structureFile, outFile, clientName, ...terms] = process.argv.slice(2);
if (!structureFile || !outFile || !clientName || !terms.length) { console.error("usage : shared-client.mjs <structure.json> <sortie.json> <nom> <mot source> [mots…]"); process.exit(1); }
const WORKSPACE = "-MoXfgfA8DchJV--LlO7";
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
const loaded = await call("load_workspace", { workspace_id: WORKSPACE });
const norm = (s) => (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "");
const created = (fid) => /^(?:cf[0-9a-z]+|dim-[0-9a-z]+)_(.+)$/.exec(fid ?? "")?.[1] ?? null;

// 1. Sources of the client
const groups = new Map();
for (const term of terms) {
  const r = await call("search_fields", { mode: "browse", workspace_id: WORKSPACE, category: "source", search: term, limit: 200 });
  for (const g of r.source_groups ?? []) {
    const key = `${g.platform}:${g.remote_key}`;
    const known = groups.get(key) ?? { ...g, sources: [] };
    for (const s of g.sources) if (!known.sources.some((x) => x.id === s.id)) known.sources.push(s);
    groups.set(key, known);
  }
}

// 2. Fields the Looker report names (dimensions, metrics, filters), by the name they were created with
const report = JSON.parse(fs.readFileSync(structureFile, "utf8"));
const wanted = new Map();
const note = (f) => { const raw = String(f ?? "").replace(/^_+|_+$/g, ""); if (raw && !/^(qt_|calc_|n?\d+$)/.test(raw) && !/__(Google_Ads|Facebook_Ads|LinkedIn|TikTok|Pinterest|Bing|Google_Sheets|Funnel_Plan)/.test(raw)) wanted.set(norm(raw), raw); };
const leaves = (e) => (!e ? [] : e.and || e.or ? (e.and ?? e.or).flatMap(leaves) : [e]);
for (const p of report.pages) {
  for (const f of p.filters) for (const l of leaves(f.expr)) note(l.field);
  for (const comp of p.components) {
    for (const x of [...(comp.dimensions ?? []), ...(comp.metrics ?? [])]) { note(x.field); for (const m of String(x.formula ?? "").matchAll(/t0\.(\w+)/g)) note(m[1]); }
    for (const f of comp.filters ?? []) for (const l of leaves(f.expr)) note(l.field);
  }
}
const ids = new Set();
for (const [key, raw] of wanted) {
  for (const category of ["dimension", "measure", "metric"]) {
    const r = await call("search_fields", { mode: "browse", workspace_id: WORKSPACE, category, group: category === "dimension" ? "custom-dims" : "custom", search: raw.replace(/_+/g, " ").trim().slice(0, 60), limit: 50 });
    for (const k of Object.keys(r)) if (Array.isArray(r[k])) for (const f of r[k]) if (f?.id && (norm(created(f.id)) === key || norm(f.label) === key)) ids.add(f.id);
  }
}

// 3. Their definitions, and those of the custom fields they depend on
const fields = new Map();
let todo = [...ids];
for (let depth = 0; depth < 4 && todo.length; depth++) {
  const next = new Set();
  for (let i = 0; i < todo.length; i += 8) {
    const d = await call("describe_field", { workspace_id: WORKSPACE, field_ids: todo.slice(i, i + 8), include_rules: true });
    for (const f of d.fields ?? []) {
      if (!f.field_id) continue;
      fields.set(f.field_id, f);
      for (const dep of f.dependencies ?? []) if (created(dep.id) && !fields.has(dep.id)) next.add(dep.id);
      for (const m of String(f.formula ?? "").matchAll(/'([^']+)'/g)) if (created(m[1]) && !fields.has(m[1])) next.add(m[1]);
    }
  }
  todo = [...next].filter((x) => !fields.has(x));
}
const common = (await call("describe_field", { workspace_id: WORKSPACE, field_ids: ["common-clicks"], include_rules: true })).fields ?? [];
fs.writeFileSync(outFile, JSON.stringify({ workspace_id: WORKSPACE, name: clientName, shared: true, currency: loaded.currency, fields: [...fields.values()], common, sources: { source_groups: [...groups.values()], total: [...groups.values()].reduce((n, g) => n + g.sources.length, 0) } }, null, 1));
console.log(clientName, ":", groups.size, "comptes,", [...groups.values()].reduce((n, g) => n + g.sources.length, 0), "sources,", wanted.size, "champs nommés par le Looker,", fields.size, "définitions récupérées");
for (const g of groups.values()) console.log("  ", g.platform, g.remote_key.split(":").pop(), g.sources.map((s) => s.name).join(" | ").slice(0, 150));
