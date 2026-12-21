"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, Pill } from "@/components/ui/surface";

type Tool = { name: string; description: string; readOnly: boolean };
type Server = {
  id: string;
  name: string;
  description: string;
  urlHost: string;
  transport: string;
  headerName: string | null;
  hasHeader: boolean;
  enabled: boolean;
  allowedTools: string[];
  tools: Tool[];
  lastCheckedAt: string | null;
  lastError: string | null;
  oauthConnectedAt: string | null;
  needsOAuth: boolean;
  staffAccess: boolean;
};

const inputCls =
  "px-3 py-2 rounded-lg text-sm bg-ui-bg border border-ui-line text-ui-fg focus:border-ui-accent focus:outline-none";
const sectionTitleCls = "text-sm font-medium mb-3 text-ui-fg";
const primaryBtnCls =
  "px-4 py-2 rounded-lg font-medium text-sm bg-ui-accent hover:brightness-110 text-ui-on-accent transition-colors disabled:opacity-50";
const secondaryBtnCls =
  "px-3 py-1.5 rounded-lg font-medium text-xs bg-ui-accent-soft text-ui-accent-ink border border-ui-accent transition-colors disabled:opacity-50";
const dangerBtnCls =
  "text-xs px-2 py-1 rounded bg-red-500/10 hover:bg-red-500/20 text-red-300 border border-red-500/30 transition-colors";

async function call(url: string, init?: RequestInit): Promise<{ ok: boolean; json: Record<string, unknown> }> {
  const res = await fetch(url, { cache: "no-store", headers: { "Content-Type": "application/json" }, ...init });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, json };
}

/** Connecteurs MCP du bot client (CRM du client…), page /admin/bots/[id]. */
export function BotMcpSection({ dashboardId, hasBot }: { dashboardId: string; hasBot: boolean }) {
  const base = `/api/admin/bots/${dashboardId}/mcp`;
  const [servers, setServers] = useState<Server[] | null>(null);
  const [form, setForm] = useState({ label: "", url: "", description: "", headerName: "", headerValue: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { json } = await call(base);
    setServers((json.servers as Server[]) ?? []);
  }, [base]);
  useEffect(() => { if (hasBot) void load(); }, [hasBot, load]);

  // Back from the OAuth consent page (/api/mcp-oauth/callback).
  const [oauthResult, setOauthResult] = useState<string | null>(null);
  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get("mcpOauth");
    if (!r) return;
    void Promise.resolve().then(() => setOauthResult(r));
    const u = new URL(window.location.href); u.searchParams.delete("mcpOauth"); window.history.replaceState(null, "", u.toString());
  }, []);

  const replace = (s: Server) => setServers((list) => (list ?? []).map((x) => (x.id === s.id ? s : x)));

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { ok, json } = await call(base, { method: "POST", body: JSON.stringify(form) });
    if (!ok) { setError(String(json.error ?? "Ajout impossible")); setBusy(false); return; }
    const created = json.server as Server;
    setServers((list) => [...(list ?? []), created]);
    setForm({ label: "", url: "", description: "", headerName: "", headerValue: "" });
    setBusy(false);
    // Lists its tools at once: nothing is allowed before.
    const t = await call(`${base}/${created.id}/test`, { method: "POST" });
    if (t.json.server) replace(t.json.server as Server);
  }

  if (!hasBot) {
    return (
      <section>
        <h2 className={sectionTitleCls}>Connecteurs MCP du client</h2>
        <p className="text-sm text-ui-muted">Créez le bot pour lui brancher les outils du client.</p>
      </section>
    );
  }

  return (
    <section>
      <h2 className={sectionTitleCls}>Connecteurs MCP du client</h2>
      <div className="flex flex-col gap-3">
        <Card padded className="!p-4">
          <p className="text-xs text-ui-fg2 leading-relaxed">
            Branchez ici un serveur MCP du client, par exemple son CRM (Zoho, HubSpot…). Seul ce bot s&apos;en sert.
            Collez l&apos;adresse du serveur : elle contient souvent la clé d&apos;accès et elle est donc enregistrée
            chiffrée. Ensuite, cette page n&apos;en montre que le domaine. Après l&apos;ajout, la liste des outils
            s&apos;affiche. Seuls les outils cochés sont utilisables par le bot. Les outils de lecture sont cochés
            d&apos;office. Une écriture (créer, modifier, supprimer) n&apos;est permise que si vous la cochez.
          </p>
        </Card>

        {oauthResult && (
          <p className={`text-xs ${oauthResult === "ok" ? "text-emerald-400" : "text-red-400"}`}>
            {oauthResult === "ok" ? "Connexion OAuth réussie : les outils ont été relus, vérifiez ceux qui sont cochés." : oauthResult}
          </p>
        )}

        {servers === null ? (
          <p className="text-sm text-ui-muted">Chargement</p>
        ) : (
          servers.map((s) => <ServerCard key={s.id} base={base} server={s} onChange={replace} onRemoved={() => setServers((l) => (l ?? []).filter((x) => x.id !== s.id))} />)
        )}

        <Card padded>
          <form onSubmit={add} className="flex flex-col gap-2">
            <div className="text-xs font-medium text-ui-fg">Ajouter un connecteur</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <input className={inputCls} placeholder="Nom (ex. Zoho CRM)" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} required />
              <input className={`${inputCls} font-mono text-xs`} placeholder="https://…/mcp/message?key=…" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} required autoComplete="off" />
            </div>
            <input className={inputCls} placeholder="Ce qu'il contient, pour le bot (ex. CRM : contacts, leads, affaires, inscriptions)" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            <details className="text-xs text-ui-muted">
              <summary className="cursor-pointer">En-tête d&apos;authentification (si la clé n&apos;est pas dans l&apos;adresse)</summary>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mt-2">
                <input className={inputCls} placeholder="Authorization" value={form.headerName} onChange={(e) => setForm({ ...form, headerName: e.target.value })} />
                <input className={`${inputCls} font-mono text-xs`} type="password" placeholder="Bearer …" value={form.headerValue} onChange={(e) => setForm({ ...form, headerValue: e.target.value })} autoComplete="off" />
              </div>
            </details>
            <div className="flex items-center gap-3">
              <button type="submit" disabled={busy} className={primaryBtnCls}>{busy ? "Ajout…" : "Ajouter et tester"}</button>
              {error && <span className="text-xs text-red-400">{error}</span>}
            </div>
          </form>
        </Card>
      </div>
    </section>
  );
}

function ServerCard({ base, server: s, onChange, onRemoved }: { base: string; server: Server; onChange: (s: Server) => void; onRemoved: () => void }) {
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set(s.allowedTools));
  const [description, setDescription] = useState(s.description);
  const [newUrl, setNewUrl] = useState("");
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  useEffect(() => { setPicked(new Set(s.allowedTools)); }, [s.allowedTools]);

  const dirty = description !== s.description || picked.size !== s.allowedTools.length || s.allowedTools.some((t) => !picked.has(t));
  const writes = s.tools.filter((t) => !t.readOnly && picked.has(t.name)).length;

  async function test() {
    setTesting(true);
    setMsg(null);
    const { json } = await call(`${base}/${s.id}/test`, { method: "POST" });
    if (json.server) onChange(json.server as Server);
    setMsg(json.error ? { tone: "err", text: String(json.error) } : { tone: "ok", text: "Connexion réussie" });
    setTesting(false);
  }
  async function patch(body: Record<string, unknown>, okText = "Enregistré") {
    setSaving(true);
    setMsg(null);
    const { ok, json } = await call(`${base}/${s.id}`, { method: "PATCH", body: JSON.stringify(body) });
    if (ok && json.server) { onChange(json.server as Server); setMsg({ tone: "ok", text: okText }); }
    else setMsg({ tone: "err", text: String(json.error ?? "Enregistrement impossible") });
    setSaving(false);
  }
  async function connect() {
    setSaving(true);
    setMsg(null);
    const { ok, json } = await call(`${base}/${s.id}/oauth`, { method: "POST" });
    if (ok && typeof json.authorizationUrl === "string") { window.location.href = json.authorizationUrl; return; }
    setMsg({ tone: "err", text: String(json.error ?? "Connexion impossible") });
    setSaving(false);
  }
  async function disconnect() {
    if (!confirm(`Déconnecter ${s.name} ? Le bot ne pourra plus l'utiliser tant qu'il n'est pas reconnecté.`)) return;
    const { ok, json } = await call(`${base}/${s.id}/oauth`, { method: "DELETE" });
    if (ok && json.server) { onChange(json.server as Server); setMsg({ tone: "ok", text: "Déconnecté" }); }
  }
  async function remove() {
    if (!confirm(`Retirer le connecteur ${s.name} ? Le bot ne pourra plus l'utiliser.`)) return;
    const { ok } = await call(`${base}/${s.id}`, { method: "DELETE" });
    if (ok) onRemoved();
  }
  const toggle = (name: string) => setPicked((p) => { const n = new Set(p); if (n.has(name)) n.delete(name); else n.add(name); return n; });

  return (
    <Card padded className="!p-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <div className="text-sm text-ui-fg font-mono">{s.name}</div>
          <div className="text-[11px] text-ui-muted">
            {s.urlHost} · {s.transport === "sse" ? "SSE" : "HTTP"}{s.hasHeader ? ` · en-tête ${s.headerName}` : ""}
            {s.oauthConnectedAt ? ` · OAuth connecté le ${new Date(s.oauthConnectedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}` : ""}
            {s.lastCheckedAt ? ` · testé le ${new Date(s.lastCheckedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}` : " · jamais testé"}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {!s.enabled ? <Pill tone="amber">Coupé</Pill> : s.allowedTools.length ? <Pill tone="emerald">Actif · {s.allowedTools.length} outil{s.allowedTools.length > 1 ? "s" : ""}</Pill> : <Pill tone="amber">Aucun outil coché</Pill>}
          {(s.needsOAuth || s.oauthConnectedAt) && (
            <button type="button" className={s.oauthConnectedAt ? secondaryBtnCls : primaryBtnCls} onClick={connect} disabled={saving}>
              {s.oauthConnectedAt ? "Reconnecter" : "Connecter"}
            </button>
          )}
          {s.oauthConnectedAt && <button type="button" className={secondaryBtnCls} onClick={disconnect} disabled={saving}>Déconnecter</button>}
          <button type="button" className={secondaryBtnCls} onClick={test} disabled={testing}>{testing ? "Test…" : "Tester"}</button>
          <button type="button" className={secondaryBtnCls} onClick={() => patch({ enabled: !s.enabled }, s.enabled ? "Coupé" : "Activé")} disabled={saving}>{s.enabled ? "Couper" : "Activer"}</button>
          <button type="button" className={dangerBtnCls} onClick={remove}>Retirer</button>
        </div>
      </div>

      {s.lastError && <p className="text-xs text-red-400 mt-2">{s.lastError}</p>}
      {s.needsOAuth && (
        <p className="text-xs text-ui-fg2 mt-1">
          Ce serveur demande une connexion OAuth. Cliquez sur « Connecter » et identifiez-vous avec un compte qui a accès aux données du client.
          Le bot utilisera ensuite les droits de ce compte, en lecture seulement si vous ne cochez que des outils de lecture.
        </p>
      )}

      <label className="flex items-start gap-2 mt-3 text-xs text-ui-fg2 cursor-pointer">
        <input type="checkbox" className="mt-0.5" checked={s.staffAccess} disabled={saving} onChange={() => patch({ staffAccess: !s.staffAccess }, s.staffAccess ? "Retiré de l'assistant des consultants" : "Ouvert à l'assistant des consultants")} />
        <span>
          Aussi dans l&apos;assistant des consultants (console IA, copilotes des dashboards), avec les mêmes outils cochés.
          Le copilote d&apos;un dashboard client ne voit que les connecteurs de ce client.
        </span>
      </label>

      <label className="flex flex-col gap-1 mt-3">
        <span className="text-xs text-ui-fg2">Ce qu&apos;il contient (dit au bot)</span>
        <input className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>

      {s.tools.length > 0 && (
        <div className="mt-3">
          <div className="flex items-center justify-between gap-2 text-xs text-ui-fg2 mb-1">
            <span>Outils permis au bot ({picked.size}/{s.tools.length})</span>
            <span className="flex gap-2">
              <button type="button" className="underline" onClick={() => setPicked(new Set(s.tools.filter((t) => t.readOnly).map((t) => t.name)))}>lecture seule</button>
              <button type="button" className="underline" onClick={() => setPicked(new Set())}>aucun</button>
            </span>
          </div>
          <div className="max-h-72 overflow-auto border border-ui-line rounded-lg divide-y divide-ui-line">
            {s.tools.map((t) => (
              <label key={t.name} className="flex items-start gap-2 px-3 py-1.5 text-xs cursor-pointer hover:bg-ui-bg">
                <input type="checkbox" className="mt-0.5" checked={picked.has(t.name)} onChange={() => toggle(t.name)} />
                <span className="min-w-0">
                  <span className="font-mono text-ui-fg">{t.name}</span>
                  {!t.readOnly && <span className="ml-2 text-amber-400">écriture ?</span>}
                  {t.description && <span className="block text-ui-muted truncate" title={t.description}>{t.description}</span>}
                </span>
              </label>
            ))}
          </div>
          {writes > 0 && <p className="text-xs text-amber-400 mt-1">{writes} outil{writes > 1 ? "s" : ""} coché{writes > 1 ? "s" : ""} peu{writes > 1 ? "vent" : "t"} modifier le CRM du client, et le bot y aura accès pour tous ses utilisateurs.</p>}
        </div>
      )}

      <div className="flex items-center gap-3 mt-3 flex-wrap">
        <button type="button" className={primaryBtnCls} disabled={!dirty || saving} onClick={() => patch({ description, allowedTools: [...picked] })}>{saving ? "Enregistrement…" : "Enregistrer"}</button>
        <details className="text-xs text-ui-muted">
          <summary className="cursor-pointer">Changer l&apos;adresse</summary>
          <div className="flex gap-2 mt-2">
            <input className={`${inputCls} font-mono text-xs`} placeholder="https://…" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} autoComplete="off" />
            <button type="button" className={secondaryBtnCls} disabled={!newUrl.trim() || saving} onClick={async () => { await patch({ url: newUrl }, "Adresse changée : testez à nouveau puis cochez les outils"); setNewUrl(""); }}>Remplacer</button>
          </div>
        </details>
        {msg && <span className={`text-xs ${msg.tone === "ok" ? "text-emerald-400" : "text-red-400"}`}>{msg.text}</span>}
      </div>
    </Card>
  );
}
