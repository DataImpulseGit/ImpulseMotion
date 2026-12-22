"use client";

/** Clients a staff member is in charge of (/admin/users/[id]): they approve the creatives before the client and get the Slack messages. */

import { useCallback, useEffect, useState } from "react";
import { Card } from "@/components/ui/surface";

type Client = { ids: string[]; name: string; followed: boolean };
type Slack = { status: "found" | "unknown" | "unchecked" | "error"; email: string | null; error?: string };

export function ClientFollows({ userId }: { userId: string }) {
  const [clients, setClients] = useState<Client[] | null>(null);
  const [slack, setSlack] = useState<Slack | null>(null);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const url = `/api/admin/users/${userId}/follows`;

  const call = useCallback(async (init?: RequestInit) => {
    const res = await fetch(url, { cache: "no-store", ...init });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `Erreur ${res.status}`);
    if (data.slack) setSlack(data.slack);
    return data;
  }, [url]);

  useEffect(() => {
    call().then((d) => setClients(d.clients)).catch((e) => setError(e.message));
  }, [call]);

  async function toggle(c: Client) {
    setBusy(c.ids[0]);
    setError(null);
    try {
      await call({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dashboardIds: c.ids, follow: !c.followed }) });
      setClients((l) => l?.map((x) => (x.ids[0] === c.ids[0] ? { ...x, followed: !c.followed } : x)) ?? null);
    } catch (e) { setError(e instanceof Error ? e.message : "Erreur"); }
    setBusy(null);
  }

  async function recheck() {
    setBusy("slack");
    setError(null);
    try { await call({ method: "POST" }); } catch (e) { setError(e instanceof Error ? e.message : "Erreur"); }
    setBusy(null);
  }

  const q = search.trim().toLowerCase();
  const shown = (clients ?? []).filter((c) => !q || c.name.toLowerCase().includes(q)).sort((a, b) => Number(b.followed) - Number(a.followed));
  const n = (clients ?? []).filter((c) => c.followed).length;

  return (
    <section>
      <h2 className="text-sm font-medium mb-1 text-ui-accent-ink">Clients en charge{n ? ` (${n})` : ""}</h2>
      <p className="text-xs text-ui-muted mb-3">
        Pour ces clients, cette personne valide les créas Go / No go avant qu'elles partent au client. Elle reçoit un message privé Slack quand une créa est à valider et quand le client répond. Ses autres accès ne changent pas.
      </p>
      <Card padded>
        <div className="flex flex-wrap items-center gap-2 text-xs mb-3">
          {slack?.status === "found" && <span className="text-emerald-500">Compte Slack trouvé</span>}
          {slack?.status === "unchecked" && <span className="text-ui-muted">Compte Slack pas encore vérifié</span>}
          {slack?.status === "unknown" && <span className="text-amber-500">Slack ne connaît pas {slack.email ?? "cette personne"} : aucun message ne partira</span>}
          {slack?.status === "error" && <span className="text-rose-500">{slack.error}</span>}
          {slack && slack.status !== "found" && (
            <button type="button" onClick={recheck} disabled={busy !== null} className="underline text-ui-fg2 hover:text-ui-fg disabled:opacity-50">{busy === "slack" ? "Vérification…" : "Vérifier"}</button>
          )}
        </div>
        <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Rechercher un client…" aria-label="Rechercher un client" className="w-full px-3 py-2 rounded-lg text-sm bg-ui-bg border border-ui-line text-ui-fg focus:border-ui-accent focus:outline-none" />
        <div className="mt-2 max-h-72 overflow-y-auto">
          {!clients && !error && <p className="text-sm text-ui-muted py-2">Chargement…</p>}
          {clients && !shown.length && <p className="text-sm text-ui-muted py-2">Aucun client trouvé.</p>}
          {shown.map((c) => (
            <label key={c.ids[0]} className="flex items-center gap-3 px-1 py-2 text-sm text-ui-fg cursor-pointer border-b border-ui-line last:border-0">
              <input type="checkbox" checked={c.followed} disabled={busy !== null} onChange={() => toggle(c)} />
              {c.name}
            </label>
          ))}
        </div>
        {error && <p className="text-xs text-rose-500 mt-2">{error}</p>}
      </Card>
    </section>
  );
}
