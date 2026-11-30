"use client";

/**
 * « Nouveau dashboard consultant » on /dashboards: a staff member's own working
 * dashboard — same widgets and same copilot as a client dashboard, on the
 * accounts of one client, never opened to that client. Once created, the page
 * opens in edit mode with the copilot beside it.
 */

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { TemplatePicker, type CopySource, type StartingPoint } from "@/components/dashboard/template-picker";

interface ClientOption { id: string; name: string; metaAccountId: string | null; googleCustomerId: string | null; tiktokAdvertiserId: string | null; hasClientDashboard: boolean }

const inputCls = "w-full px-3 py-2 rounded-lg text-sm bg-ui-bg border border-ui-line text-ui-fg focus:border-ui-accent focus:outline-none";

export function NewConsultantDashboard() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<{ clients: ClientOption[]; dashboards: CopySource[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState("");
  const [name, setName] = useState("");
  const [start, setStart] = useState<StartingPoint>({ template: "overview", copyFromId: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || options) return;
    fetch("/api/dashboards/new-options")
      .then(async (r) => { if (!r.ok) throw new Error(`Erreur ${r.status}`); return r.json(); })
      .then((j) => setOptions({ clients: j.clients ?? [], dashboards: j.dashboards ?? [] }))
      .catch((e) => setLoadError(e instanceof Error ? e.message : "Erreur"));
  }, [open, options]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = options?.clients ?? [];
    return (q ? list.filter((c) => c.name.toLowerCase().includes(q)) : list).slice(0, 60);
  }, [options, query]);
  const client = options?.clients.find((c) => c.id === picked) ?? null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!client) { setError("Choisissez un client"); return; }
    setSaving(true);
    setError(null);
    const res = await fetch("/api/dashboards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "consultant",
        name: name.trim() || `${client.name} — consultant`,
        clientName: client.name,
        metaAccountId: client.metaAccountId ?? undefined,
        googleCustomerId: client.googleCustomerId ?? undefined,
        tiktokAdvertiserId: client.tiktokAdvertiserId ?? undefined,
        ...(start.copyFromId ? { copyFromId: start.copyFromId } : { template: start.template }),
      }),
    });
    const body = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok || !body.dashboard?.id) { setError(body.error ?? `Erreur ${res.status}`); return; }
    router.push(`/d/${body.dashboard.id}?copilot=1&edit=1`);
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="px-3 py-1.5 rounded-lg text-xs font-medium bg-ui-accent hover:brightness-110 text-ui-on-accent transition-colors">
        + Nouveau dashboard consultant
      </button>
    );
  }

  return (
    <form onSubmit={submit} className="bg-ui-card border border-ui-accent rounded-xl p-4 space-y-4 w-full">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium text-ui-fg">Nouveau dashboard consultant</h2>
        <button type="button" onClick={() => setOpen(false)} className="text-xs text-ui-muted hover:text-ui-fg2">Annuler</button>
      </div>
      <p className="text-xs text-ui-fg2 leading-relaxed">
        Votre dashboard de travail sur les comptes d&apos;un client : mêmes widgets et même copilote IA que le dashboard client, mais le client ne le voit jamais.
        Toute l&apos;équipe peut l&apos;ouvrir.
      </p>

      <div className="space-y-2">
        <label className="block text-xs font-medium text-ui-fg2" htmlFor="ncd-client">1. Client</label>
        {loadError ? (
          <p className="text-xs text-ui-neg">Les clients n&apos;ont pas pu être chargés ({loadError}).</p>
        ) : !options ? (
          <p className="text-xs text-ui-muted">Chargement des clients…</p>
        ) : (
          <>
            <input id="ncd-client" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Rechercher un client…" className={inputCls} />
            <div className="max-h-44 overflow-y-auto rounded-lg border border-ui-line divide-y divide-ui-line">
              {shown.map((c) => (
                <button
                  key={c.id} type="button" onClick={() => { setPicked(c.id); if (!name.trim()) setName(`${c.name} — consultant`); }}
                  className={`w-full text-left px-3 py-2 text-sm flex items-center justify-between gap-3 ${picked === c.id ? "bg-ui-accent/10 text-ui-fg" : "text-ui-fg2 hover:bg-ui-raised"}`}
                >
                  <span className="truncate">{c.name}</span>
                  <span className="text-[11px] text-ui-muted shrink-0">
                    {[c.metaAccountId && "Meta", c.googleCustomerId && "Google", c.tiktokAdvertiserId && "TikTok"].filter(Boolean).join(" · ")}
                  </span>
                </button>
              ))}
              {shown.length === 0 && <p className="px-3 py-2 text-xs text-ui-muted">Aucun client à ce nom.</p>}
            </div>
          </>
        )}
      </div>

      <div className="space-y-2">
        <label className="block text-xs font-medium text-ui-fg2" htmlFor="ncd-name">2. Nom du dashboard</label>
        <input id="ncd-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex. Decathlon Travel — suivi hebdo" className={inputCls} maxLength={80} />
      </div>

      <div className="space-y-2">
        <span className="block text-xs font-medium text-ui-fg2">3. Modèle de départ</span>
        <TemplatePicker value={start} onChange={setStart} sources={options?.dashboards ?? null} />
      </div>

      {error && <p className="text-xs text-ui-neg">{error}</p>}
      <div className="flex items-center gap-3">
        <button type="submit" disabled={saving || !client} className="px-3 py-1.5 rounded-lg text-xs font-medium bg-ui-accent hover:brightness-110 text-ui-on-accent disabled:opacity-50">
          {saving ? "Création…" : "Créer et ouvrir avec le copilote"}
        </button>
        <span className="text-xs text-ui-muted">Le dashboard s&apos;ouvre en modification, copilote IA à côté.</span>
      </div>
    </form>
  );
}
