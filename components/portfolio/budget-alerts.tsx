"use client";

/**
 * Monthly budget of a client (agency sheet) and the « Me prévenir sur Slack »
 * switch of the person signed in: one client on its sheet (BudgetAlertCard),
 * all of them on /portfolio/budgets (BudgetAlertList).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Card, Pill } from "@/components/ui/surface";
import { fmtMoney } from "@/components/portfolio/format";
import type { BudgetRow, BudgetView } from "@/lib/budget-alerts";

const PLAT = { meta: "Meta", google: "Google", tiktok: "TikTok" } as const;

function useBudgets(dashboardId?: string) {
  const [view, setView] = useState<BudgetView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/budget-alerts${dashboardId ? `?dashboardId=${dashboardId}` : ""}`, { cache: "no-store" })
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`); return j as BudgetView; })
      .then((v) => { if (!cancelled) setView(v); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : "erreur"); });
    return () => { cancelled = true; };
  }, [dashboardId]);

  const toggle = useCallback(async (row: BudgetRow) => {
    setBusy(row.key);
    setNotice(null);
    try {
      const res = await fetch("/api/budget-alerts", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: row.key, enabled: !row.enabled }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      setView((v) => v && { ...v, rows: v.rows.map((r) => (r.key === row.key ? { ...r, enabled: !row.enabled } : r)) });
      if (j.warning) setNotice(j.warning);
    } catch (e) {
      setNotice(`Enregistrement impossible : ${e instanceof Error ? e.message : "erreur"}`);
    } finally {
      setBusy(null);
    }
  }, []);

  return { view, error, notice, busy, toggle };
}

function Switch({ row, busy, onToggle }: { row: BudgetRow; busy: boolean; onToggle: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={row.enabled} aria-label={`Me prévenir sur Slack si le budget de ${row.name} est dépassé`} disabled={busy || (row.limit?.level === "blocked" && !row.enabled)} onClick={onToggle}
      className={`relative w-9 h-5 rounded-full shrink-0 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${row.enabled ? "bg-ui-accent" : "bg-ui-line-strong"}`}>
      <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${row.enabled ? "translate-x-4" : ""}`} />
    </button>
  );
}

function BudgetFigures({ row }: { row: BudgetRow }) {
  const s = row.status;
  if (!s?.platforms.length || row.limit?.level === "blocked") {
    const blocked = row.limit?.level === "blocked";
    return (
      <div className="space-y-1">
        <Pill tone={blocked ? "amber" : "default"}>{blocked ? "Alerte impossible" : "En attente du budget"}</Pill>
        <p className="text-xs text-ui-muted">{row.limit?.reason}</p>
      </div>
    );
  }
  const pct = Math.round((s.spent / s.budget) * 100);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="text-ui-fg2 tabular-nums">{s.complete ? fmtMoney(s.spent, s.currency, { digits: 0 }) : "Dépense non lue"} sur {fmtMoney(s.budget, s.currency, { digits: 0 })}</span>
        {s.complete && (s.over ? <Pill tone="red">Dépassé, {pct} %</Pill> : <span className="text-ui-muted tabular-nums">{pct} %</span>)}
      </div>
      <div className="h-1.5 rounded-full bg-ui-raised overflow-hidden">
        <div className={`h-full ${s.over ? "bg-red-500" : "bg-emerald-500"}`} style={{ width: `${s.complete ? Math.min(pct, 100) : 0}%` }} />
      </div>
      {row.limit && <p className="text-[11px] text-ui-warn">{row.limit.reason}</p>}
    </div>
  );
}

const asOfLabel = (view: BudgetView) => view.asOf ? `Dépense jusqu'à la veille, relevée le ${new Date(view.asOf).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}` : "Dépense du mois pas encore relevée";

export function BudgetAlertCard({ clientId, empty }: { clientId: string; empty?: React.ReactNode }) {
  const { view, error, notice, busy, toggle } = useBudgets(clientId);
  if (error) return <>{empty}<p className="text-xs text-ui-muted mt-2">Budget de la feuille indisponible : {error}</p></>;
  if (!view) return <Loader2 className="w-4 h-4 animate-spin text-ui-muted" />;
  const row = view.rows[0];
  if (!row) return <>{empty}</>;
  return (
    <div className="space-y-3">
      <div>
        <div className="text-xs text-ui-muted mb-1.5" title={`Lignes de la feuille : ${row.sheetNames.join(", ")}`}>Budget de {view.monthLabel} (feuille de l&apos;agence)</div>
        <BudgetFigures row={row} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm text-ui-fg">Me prévenir sur Slack si le budget est dépassé</span>
        <Switch row={row} busy={busy === row.key} onToggle={() => void toggle(row)} />
      </div>
      {notice && <p role="status" className="text-xs text-ui-warn">{notice}</p>}
    </div>
  );
}

export function BudgetAlertList() {
  const { view, error, notice, busy, toggle } = useBudgets();
  const [q, setQ] = useState("");
  const rows = useMemo(() => {
    const rank = (r: BudgetRow) => (r.limit?.level === "blocked" ? 2 : r.limit?.level === "waiting" ? 3 : r.status?.over ? 0 : 1);
    const share = (r: BudgetRow) => (r.status?.budget ? r.status.spent / r.status.budget : 0);
    const needle = q.trim().toLowerCase();
    return (view?.rows ?? []).filter((r) => !needle || [r.name, ...r.sheetNames].some((n) => n.toLowerCase().includes(needle)))
      .sort((a, b) => rank(a) - rank(b) || share(b) - share(a) || a.name.localeCompare(b.name, "fr"));
  }, [view, q]);

  if (error) return <Card padded className="text-sm text-ui-neg">Budgets indisponibles : {error}</Card>;
  if (!view) return <div className="text-sm text-ui-muted inline-flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Lecture des budgets…</div>;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Chercher un client" aria-label="Chercher un client" className="px-3 py-2 rounded-lg border border-ui-line bg-ui-card text-sm text-ui-fg w-full sm:w-64" />
        <span className="text-xs text-ui-muted">Budget de {view.monthLabel}. {asOfLabel(view)}</span>
      </div>
      {notice && <p role="status" className="text-sm text-ui-warn">{notice}</p>}
      <Card className="divide-y divide-ui-line">
        {rows.map((r) => (
          <div key={r.key} className="px-4 py-3 grid gap-x-6 gap-y-2 grid-cols-[1fr_auto] sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] items-center">
            <div className="min-w-0">
              <div className="text-sm font-medium text-ui-fg truncate">{r.name}</div>
              <div className="text-[11px] text-ui-muted truncate" title={r.accounts.map((a) => `${PLAT[a.plat]} : ${a.name}`).join("\n")}>
                {r.sheetNames.length > 1 ? `${r.sheetNames.join(" + ")} · ` : ""}{r.accounts.length ? r.accounts.map((a) => a.name).join(", ") : "aucun compte relié"}
              </div>
            </div>
            <div className="col-span-2 sm:col-span-1 order-3 sm:order-none"><BudgetFigures row={r} /></div>
            <Switch row={r} busy={busy === r.key} onToggle={() => void toggle(r)} />
          </div>
        ))}
        {!rows.length && <p className="px-4 py-6 text-sm text-ui-muted">Aucun client trouvé.</p>}
      </Card>
    </div>
  );
}
