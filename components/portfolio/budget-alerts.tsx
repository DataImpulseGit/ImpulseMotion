"use client";

/**
 * Monthly budget of a client (agency sheet) and who gets the private Slack
 * message when it is exceeded: one client at the top of its sheet
 * (BudgetAlertCard), all of them on /portfolio/budgets (BudgetAlertList).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Bell, Loader2, X } from "lucide-react";
import { Card, Pill, Section } from "@/components/ui/surface";
import { fmtMoney } from "@/components/portfolio/format";
import type { BudgetPerson, BudgetRow, BudgetView } from "@/lib/budget-alerts";

const PLAT = { meta: "Meta", google: "Google", tiktok: "TikTok" } as const;

function useBudgets(dashboardId?: string) {
  const [view, setView] = useState<BudgetView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ key: string; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/budget-alerts${dashboardId ? `?dashboardId=${dashboardId}` : ""}`, { cache: "no-store" })
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`); return j as BudgetView; })
      .then((v) => { if (!cancelled) setView(v); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : "erreur"); });
    return () => { cancelled = true; };
  }, [dashboardId]);

  const setRecipient = useCallback(async (row: BudgetRow, userId: string, enabled: boolean) => {
    setBusy(row.key);
    setNotice(null);
    try {
      const res = await fetch("/api/budget-alerts", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: row.key, userId, enabled }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      setView((v) => v && {
        ...v,
        people: enabled && typeof j.slackUnknown === "boolean" ? v.people.map((p) => (p.id === userId ? { ...p, slackUnknown: j.slackUnknown } : p)) : v.people,
        rows: v.rows.map((r) => (r.key === row.key ? { ...r, recipients: [...r.recipients.filter((id) => id !== userId), ...(enabled ? [userId] : [])] } : r)),
      });
      if (j.warning) setNotice({ key: row.key, text: j.warning });
    } catch (e) {
      setNotice({ key: row.key, text: `Enregistrement impossible : ${e instanceof Error ? e.message : "erreur"}` });
    } finally {
      setBusy(null);
    }
  }, []);

  return { view, error, notice, busy, setRecipient };
}

type Budgets = ReturnType<typeof useBudgets>;

/** The people chosen, each removable, and a list to add one. */
function Recipients({ row, view, busy, notice, setRecipient }: { row: BudgetRow; view: BudgetView } & Pick<Budgets, "busy" | "notice" | "setRecipient">) {
  const saving = busy === row.key;
  const blocked = row.limit?.level === "blocked";
  const chosen = row.recipients.flatMap((id) => view.people.find((p) => p.id === id) ?? []);
  const others = view.people.filter((p) => !row.recipients.includes(p.id));
  const label = (p: BudgetPerson) => (p.id === view.me ? `${p.name} (moi)` : p.name);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 flex-wrap">
        {chosen.map((p) => (
          <span key={p.id} className="inline-flex items-center gap-1.5 h-8 pl-3 pr-1 rounded-full bg-ui-accent-soft text-ui-accent-ink text-sm">
            {label(p)}
            {p.slackUnknown && <span className="text-xs text-ui-warn">introuvable sur Slack</span>}
            <button type="button" disabled={saving} onClick={() => void setRecipient(row, p.id, false)} aria-label={`Ne plus prévenir ${p.name} pour ${row.name}`} className="w-6 h-6 inline-flex items-center justify-center rounded-full hover:bg-ui-raised disabled:opacity-50"><X className="w-3.5 h-3.5" /></button>
          </span>
        ))}
        {!chosen.length && !blocked && <span className="text-sm text-ui-muted">Personne n&apos;est prévenu</span>}
        {!blocked && others.length > 0 && (
          <select value="" disabled={saving} onChange={(e) => { if (e.target.value) void setRecipient(row, e.target.value, true); }} aria-label={`Ajouter une personne à prévenir pour ${row.name}`}
            className="h-8 px-2 rounded-lg border border-ui-line bg-ui-card text-sm text-ui-fg disabled:opacity-50">
            <option value="">+ Ajouter une personne</option>
            {[...others].sort((a, b) => Number(b.id === view.me) - Number(a.id === view.me)).map((p) => <option key={p.id} value={p.id}>{label(p)}</option>)}
          </select>
        )}
        {saving && <Loader2 className="w-4 h-4 animate-spin text-ui-muted" />}
      </div>
      {notice?.key === row.key && <p role="status" className="text-xs text-ui-warn">{notice.text}</p>}
    </div>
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

export function BudgetAlertCard({ clientId }: { clientId: string }) {
  const { view, error, ...actions } = useBudgets(clientId);
  const row = view?.rows[0];
  return (
    <Section title="Alerte budget Slack" icon={<Bell className="w-4 h-4 text-ui-accent-ink" />} action={<Link href="/portfolio/budgets" className="text-xs text-ui-accent-ink hover:text-ui-fg">Tous les clients →</Link>} bodyClassName="p-4">
      {error ? <p className="text-sm text-ui-muted">Budget de la feuille indisponible : {error}</p>
        : !view ? <Loader2 className="w-4 h-4 animate-spin text-ui-muted" />
        : !row ? <p className="text-sm text-ui-muted">Alerte impossible : ce client n&apos;a pas de ligne ce mois-ci dans la feuille des budgets, ou ses comptes n&apos;y sont pas rattachés.</p>
        : (
          <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
            <div className="space-y-2">
              <h3 className="text-sm font-medium text-ui-fg">Qui prévenir en message privé si le budget est dépassé ?</h3>
              <Recipients row={row} view={view} {...actions} />
            </div>
            <div className="space-y-2">
              <h3 className="text-sm font-medium text-ui-fg" title={`Lignes de la feuille : ${row.sheetNames.join(", ")}`}>Budget de {view.monthLabel}</h3>
              <BudgetFigures row={row} />
            </div>
          </div>
        )}
    </Section>
  );
}

export function BudgetAlertList() {
  const { view, error, ...actions } = useBudgets();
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
      <Card className="divide-y divide-ui-line">
        {rows.map((r) => (
          <div key={r.key} className="px-4 py-3 grid gap-x-6 gap-y-3 md:grid-cols-3 items-center">
            <div className="min-w-0">
              <div className="text-sm font-medium text-ui-fg truncate">{r.name}</div>
              <div className="text-[11px] text-ui-muted truncate" title={r.accounts.map((a) => `${PLAT[a.plat]} : ${a.name}`).join("\n")}>
                {r.sheetNames.length > 1 ? `${r.sheetNames.join(" + ")} · ` : ""}{r.accounts.length ? r.accounts.map((a) => a.name).join(", ") : "aucun compte relié"}
              </div>
            </div>
            <BudgetFigures row={r} />
            <Recipients row={r} view={view} {...actions} />
          </div>
        ))}
        {!rows.length && <p className="px-4 py-6 text-sm text-ui-muted">Aucun client trouvé.</p>}
      </Card>
    </div>
  );
}
