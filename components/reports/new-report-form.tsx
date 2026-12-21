"use client";

/**
 * "Nouveau rapport" form: pick a client (dashboard), a period preset or free
 * range, and a comparison mode. Generation takes 1–3 minutes: the form shows
 * progress and hands the id back once the row exists (the page then polls).
 */

import { useEffect, useMemo, useState } from "react";

export interface ReportClient {
  id: string;
  name: string;
  metaAccountId: string | null;
  googleCustomerId: string | null;
  reportFrequency: string | null;
  lastReport: { id: string; status: string; periodSince: string; periodUntil: string; createdAt: string } | null;
}

const fmt = (d: Date) => d.toISOString().split("T")[0];

/* Draft kept in the browser: the instructions written for each client and the
 * last period/comparison chosen survive a tab change (Persona), a reload or a
 * closed page — they were lost on 2026-12-21. Cleared once the report is created. */
const DRAFT_KEY = "impulsemotion:report-draft:v1";
const DRAFT_MAX_AGE_MS = 30 * 86_400_000;
type Draft = {
  clientId?: string;
  preset?: string;
  since?: string;
  until?: string;
  compare?: "prev" | "year" | "none";
  instructions?: Record<string, { text: string; at: number }>;
};
function readDraft(): Draft {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "{}") as Draft;
    const now = Date.now();
    for (const [k, v] of Object.entries(d.instructions ?? {})) if (!v?.text || now - v.at > DRAFT_MAX_AGE_MS) delete d.instructions![k];
    return d;
  } catch { return {}; }
}
function writeDraft(patch: (d: Draft) => Draft) {
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify(patch(readDraft()))); } catch { /* storage full or blocked */ }
}

function presets(now = new Date()) {
  const y = new Date(now); y.setUTCDate(y.getUTCDate() - 1);
  const last7 = new Date(y); last7.setUTCDate(last7.getUTCDate() - 6);
  const last30 = new Date(y); last30.setUTCDate(last30.getUTCDate() - 29);
  const firstThis = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const lastMonthEnd = new Date(firstThis); lastMonthEnd.setUTCDate(0);
  const lastMonthStart = new Date(Date.UTC(lastMonthEnd.getUTCFullYear(), lastMonthEnd.getUTCMonth(), 1));
  return [
    { key: "last_month", label: "Mois dernier", since: fmt(lastMonthStart), until: fmt(lastMonthEnd) },
    { key: "last_30", label: "30 derniers jours", since: fmt(last30), until: fmt(y) },
    { key: "last_7", label: "7 derniers jours", since: fmt(last7), until: fmt(y) },
    { key: "mtd", label: "Mois en cours", since: fmt(firstThis), until: fmt(y) },
  ];
}

export function NewReportForm({
  clients,
  defaultClientId,
  onCreated,
  onCancel,
}: {
  clients: ReportClient[];
  defaultClientId?: string | null;
  onCreated: (reportId: string) => void;
  onCancel?: () => void;
}) {
  const P = useMemo(() => presets(), []);
  const [clientId, setClientId] = useState(defaultClientId ?? clients[0]?.id ?? "");
  const [preset, setPreset] = useState(P[0].key);
  const [since, setSince] = useState(P[0].since);
  const [until, setUntil] = useState(P[0].until);
  const [compare, setCompare] = useState<"prev" | "year" | "none">("prev");
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (defaultClientId) setClientId(defaultClientId);
  }, [defaultClientId]);

  // Draft: restored once on mount, then saved on every change.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    // localStorage exists only in the browser: read after the first render (no hydration mismatch), outside the effect's own tick.
    void Promise.resolve().then(() => {
    const d = readDraft();
    const cid = defaultClientId || (d.clientId && clients.some((c) => c.id === d.clientId) ? d.clientId : null);
    if (cid) setClientId(cid);
    if (d.preset === "custom" && d.since && d.until) { setPreset("custom"); setSince(d.since); setUntil(d.until); }
    else { const p = P.find((x) => x.key === d.preset); if (p) { setPreset(p.key); setSince(p.since); setUntil(p.until); } }
    if (d.compare) setCompare(d.compare);
    const text = d.instructions?.[cid || clientId]?.text;
    if (text) setInstructions(text);
    setRestored(true);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on mount
  }, []);
  useEffect(() => {
    if (!restored) return;
    writeDraft((d) => ({ ...d, clientId, preset, since, until, compare }));
  }, [restored, clientId, preset, since, until, compare]);
  function changeInstructions(text: string) {
    setInstructions(text);
    writeDraft((d) => {
      const all = { ...(d.instructions ?? {}) };
      if (text.trim()) all[clientId] = { text, at: Date.now() }; else delete all[clientId];
      return { ...d, instructions: all };
    });
  }
  function changeClient(id: string) {
    setClientId(id);
    setInstructions(readDraft().instructions?.[id]?.text ?? "");
  }

  useEffect(() => {
    if (!busy) return;
    const steps = ["Collecte des données Meta / Google…", "Analyse des campagnes et créas…", "Rédaction du rapport par l'IA…", "Finalisation…"];
    let i = 0;
    setPhase(steps[0]);
    const t = setInterval(() => { i = Math.min(i + 1, steps.length - 1); setPhase(steps[i]); }, 25000);
    return () => clearInterval(t);
  }, [busy]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!clientId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dashboardId: clientId, since, until, compare, instructions: instructions.trim() || undefined }),
      });
      const j = await res.json().catch(() => ({}));
      if (j.report?.id) {
        writeDraft((d) => { const all = { ...(d.instructions ?? {}) }; delete all[clientId]; return { ...d, instructions: all }; });
        onCreated(j.report.id);
        return;
      }
      throw new Error(j.error ?? `Erreur ${res.status}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur");
    } finally {
      setBusy(false);
      setPhase(null);
    }
  }

  const selectCls = "w-full bg-ui-bg border border-ui-line rounded-lg px-3 py-2 text-sm text-ui-fg focus:outline-none focus:border-ui-accent";

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label className="block text-[11px] text-ui-muted font-medium mb-1">Client</label>
        <select value={clientId} onChange={(e) => changeClient(e.target.value)} className={selectCls} disabled={busy}>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}{c.metaAccountId && c.googleCustomerId ? " · Meta + Google" : c.metaAccountId ? " · Meta" : " · Google"}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label className="block text-[11px] text-ui-muted font-medium mb-1">Période</label>
        <div className="flex flex-wrap gap-1.5 mb-2">
          {P.map((p) => (
            <button
              key={p.key}
              type="button"
              disabled={busy}
              onClick={() => { setPreset(p.key); setSince(p.since); setUntil(p.until); }}
              className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${preset === p.key ? "bg-ui-accent border-ui-accent text-ui-on-accent" : "bg-ui-bg border-ui-line text-ui-fg2 hover:text-ui-fg"}`}
            >
              {p.label}
            </button>
          ))}
          <button
            type="button"
            disabled={busy}
            onClick={() => setPreset("custom")}
            className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${preset === "custom" ? "bg-ui-accent border-ui-accent text-ui-on-accent" : "bg-ui-bg border-ui-line text-ui-fg2 hover:text-ui-fg"}`}
          >
            Personnalisée
          </button>
        </div>
        <div className="flex items-center gap-2">
          <input type="date" value={since} max={until} onChange={(e) => { setSince(e.target.value); setPreset("custom"); }} disabled={busy} className={`${selectCls}`} />
          <span className="text-ui-muted text-xs">→</span>
          <input type="date" value={until} min={since} onChange={(e) => { setUntil(e.target.value); setPreset("custom"); }} disabled={busy} className={`${selectCls}`} />
        </div>
      </div>

      <div>
        <label className="block text-[11px] text-ui-muted font-medium mb-1">Comparaison</label>
        <select value={compare} onChange={(e) => setCompare(e.target.value as typeof compare)} className={selectCls} disabled={busy}>
          <option value="prev">vs période précédente</option>
          <option value="year">vs année précédente</option>
          <option value="none">sans comparaison</option>
        </select>
      </div>

      <div>
        <label className="block text-[11px] text-ui-muted font-medium mb-1">Consignes pour l&apos;IA <span className="normal-case tracking-normal font-normal text-ui-muted">(optionnel)</span></label>
        <textarea
          value={instructions}
          onChange={(e) => changeInstructions(e.target.value.slice(0, 2000))}
          disabled={busy}
          rows={3}
          placeholder="Ex. : insiste sur les créas vidéo, compare les campagnes retargeting, ne parle pas du budget…"
          className={`${selectCls} resize-y min-h-[72px]`}
        />
        <div className="text-[11px] text-ui-muted mt-1">L&apos;IA suit ces consignes pour l&apos;angle et les priorités, sans changer le format ni inventer de chiffre.</div>
      </div>

      {error && <div className="text-xs text-red-400 bg-red-500/10 border border-red-900/40 rounded-lg px-3 py-2">{error}</div>}

      <div className="flex items-center gap-2 pt-1">
        <button
          type="submit"
          disabled={busy || !clientId}
          className="px-4 py-2 rounded-lg bg-ui-accent hover:brightness-110 disabled:opacity-50 text-ui-on-accent text-sm font-medium"
        >
          {busy ? "Génération en cours…" : "Générer le rapport IA"}
        </button>
        {onCancel && !busy && (
          <button type="button" onClick={onCancel} className="px-3 py-2 rounded-lg text-sm text-ui-fg2 hover:text-ui-fg">Annuler</button>
        )}
        {busy && phase && <span className="text-xs text-ui-muted animate-pulse">{phase} (1 à 3 min)</span>}
      </div>
    </form>
  );
}
