"use client";

/** « Accès client »: the client's people and what each one sees, then the consultants in charge (lib/client-access.ts). */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/surface";
import { ClientLogo } from "@/components/gonogo/client-logo";
import type { AccessKey, ClientAccess, ClientPerson } from "@/lib/client-access";

const LABEL: Record<AccessKey, string> = { gonogo: "Go / No go", dashboard: "Dashboard", bot: "Assistant IA" };
const KEYS: AccessKey[] = ["gonogo", "dashboard", "bot"];
const input = "px-3 py-2 rounded-lg text-sm bg-ui-bg border border-ui-line text-ui-fg focus:border-ui-accent focus:outline-none";

export function ClientAccessPanel({ clientId }: { clientId: string }) {
  const [state, setState] = useState<ClientAccess | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ email: "", name: "", gonogo: true, dashboard: false, bot: false });
  const [message, setMessage] = useState<{ text: string; password: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  const url = `/api/dashboards/${clientId}/access`;

  const call = useCallback(async (method: string, body?: object, qs = "") => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(url + qs, { method, cache: "no-store", ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `Erreur ${res.status}`);
      setState(data.state);
      return data as { created?: boolean; tempPassword?: string; email?: string };
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur");
      return null;
    } finally { setBusy(false); }
  }, [url]);

  useEffect(() => { void Promise.resolve().then(() => call("GET")); }, [call]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const r = await call("POST", form);
    if (!r) return;
    const what = KEYS.filter((k) => form[k]).map((k) => LABEL[k]).join(", ");
    setCopied(false);
    setMessage({
      password: !!r.tempPassword,
      text: [
        "Bonjour,", "",
        `Votre espace ${state?.client.name ?? ""} est ouvert (${what}) :`,
        `${window.location.origin}/login`, "",
        `Email : ${r.email}`,
        r.tempPassword ? `Mot de passe temporaire : ${r.tempPassword}\nVous pourrez le changer dans les réglages.` : "Connectez-vous avec votre mot de passe habituel.",
      ].join("\n"),
    });
    setForm({ email: "", name: "", gonogo: true, dashboard: false, bot: false });
  }

  if (!state) return <p className={`text-sm ${error ? "text-rose-500" : "text-ui-muted"}`}>{error ?? "Chargement…"}</p>;
  const { isAdmin, bot } = state;
  const canUse = (k: AccessKey) => k !== "bot" || (isAdmin && !!bot);
  const who = (p: ClientPerson) => p.name || p.email || "—";
  const inCharge = state.staff.filter((s) => s.inCharge);

  return (
    <div className="space-y-8">
      <div className="flex items-center gap-3">
        <ClientLogo dashboardId={clientId} name={state.client.name} size={40} />
        <div>
          <h1 className="text-2xl font-medium text-ui-fg">Accès client · {state.client.name}</h1>
          <p className="text-sm text-ui-fg2">Qui, chez le client, peut se connecter, et ce que chacun voit.</p>
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-rose-500">{error}</p>}

      <section className="space-y-3">
        <h2 className="text-base font-medium text-ui-fg">Donner un accès</h2>
        <Card padded>
          <form onSubmit={add} className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="Email du client" aria-label="Email du client" className={`${input} flex-1 min-w-56`} />
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Prénom (facultatif)" aria-label="Prénom" className={`${input} w-48`} />
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              {KEYS.filter(canUse).map((k) => (
                <label key={k} className="flex items-center gap-2 text-sm text-ui-fg cursor-pointer">
                  <input type="checkbox" checked={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.checked })} />{LABEL[k]}
                </label>
              ))}
              <button type="submit" disabled={busy || !KEYS.some((k) => form[k])} className="ml-auto px-4 py-2 rounded-lg text-sm font-medium bg-ui-accent text-ui-on-accent hover:brightness-110 disabled:opacity-50">Donner l&apos;accès</button>
            </div>
          </form>
        </Card>
        {message && (
          <Card padded className="space-y-2">
            <p className="text-sm font-medium text-ui-fg">Accès ouvert. Message à envoyer au client :</p>
            <pre className="whitespace-pre-wrap text-sm text-ui-fg2 font-sans bg-ui-bg rounded-lg p-3 select-all">{message.text}</pre>
            <div className="flex items-center gap-3">
              <button type="button" onClick={() => { void navigator.clipboard.writeText(message.text).then(() => setCopied(true)); }} className="px-3 py-1.5 rounded-lg text-xs font-medium border border-ui-accent text-ui-accent-ink hover:bg-ui-accent-soft">{copied ? "Copié" : "Copier le message"}</button>
              {message.password && <span className="text-xs text-amber-500">Le mot de passe ne sera plus affiché ensuite.</span>}
            </div>
          </Card>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-medium text-ui-fg">Personnes du client ({state.people.length})</h2>
        {state.people.length === 0 ? <p className="text-sm text-ui-muted">Personne pour l&apos;instant : le client ne voit rien.</p> : (
          <div className="border-t border-ui-line">
            {state.people.map((p) => (
              <div key={p.userId} className="flex flex-wrap items-center gap-x-5 gap-y-2 py-3 border-b border-ui-line">
                <div className="min-w-0 flex-1 basis-52">
                  <div className="text-sm text-ui-fg truncate">{who(p)}</div>
                  {p.name && <div className="text-xs text-ui-muted truncate">{p.email}</div>}
                </div>
                {KEYS.filter((k) => k !== "bot" || bot).map((k) => (
                  <label key={k} title={canUse(k) ? undefined : "Ouvert ou fermé par un admin"} className={`flex items-center gap-2 text-sm ${p[k] ? "text-ui-fg" : "text-ui-muted"} ${canUse(k) ? "cursor-pointer" : "opacity-60"}`}>
                    <input type="checkbox" checked={p[k]} disabled={busy || !canUse(k)} onChange={() => void call("PATCH", { userId: p.userId, access: k, on: !p[k] })} />{LABEL[k]}
                  </label>
                ))}
                <button type="button" disabled={busy} onClick={() => { if (confirm(`Retirer tous les accès de ${who(p)} à ${state.client.name} ?`)) void call("DELETE", undefined, `?userId=${encodeURIComponent(p.userId)}`); }} className="text-xs underline text-ui-muted hover:text-rose-500">Retirer</button>
              </div>
            ))}
          </div>
        )}
        {bot && !bot.enabled && <p className="text-xs text-amber-500">L&apos;assistant IA de ce client est désactivé : personne n&apos;y accède pour l&apos;instant.</p>}
        {!bot && isAdmin && <p className="text-xs text-ui-muted">Pas encore d&apos;assistant IA pour ce client. <Link href={`/admin/bots/${clientId}`} className="underline hover:text-ui-fg">Le créer</Link></p>}
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-medium text-ui-fg">Consultants en charge</h2>
        <p className="text-sm text-ui-fg2">Ils valident les créas avant le client et reçoivent les messages Slack du Go / No go.{isAdmin ? "" : " Un admin les choisit."}</p>
        {isAdmin ? (
          <div className="flex flex-wrap gap-2">
            {state.staff.map((s) => (
              <button key={s.userId} type="button" aria-pressed={s.inCharge} disabled={busy} onClick={() => void call("PATCH", { userId: s.userId, inCharge: !s.inCharge })} className={`px-3 py-1.5 rounded-full text-sm border transition-colors ${s.inCharge ? "bg-ui-accent border-ui-accent text-ui-on-accent" : "border-ui-line text-ui-fg2 hover:text-ui-fg"}`}>{s.name}</button>
            ))}
          </div>
        ) : <p className="text-sm text-ui-fg">{inCharge.map((s) => s.name).join(", ") || "Aucun pour l'instant."}</p>}
        {inCharge.length === 0 && <p className="text-xs text-amber-500">Personne n&apos;est prévenu sur Slack pour ce client.</p>}
      </section>
    </div>
  );
}
