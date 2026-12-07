"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, CircleSlash, Loader2, Radar, Search } from "lucide-react";
import { Card, Kpi, PageHeader, Pill } from "@/components/ui/surface";
import { cn } from "@/lib/utils";
import { LAYERS, LAYER_LABEL, type Layer } from "@/lib/tracking/types";
import type { ClientView, LayerState } from "@/lib/tracking/view";

type Filter = "all" | "critical" | "warning" | "ok" | "out";

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "Suivis" }, { id: "critical", label: "En rupture" }, { id: "warning", label: "À corriger" }, { id: "ok", label: "Sains" }, { id: "out", label: "Accès manquants" },
];
const DOT: Record<LayerState, string> = { critical: "bg-ui-neg", warning: "bg-ui-warn", ok: "bg-ui-pos", none: "bg-ui-line-strong" };
const STATE_WORD: Record<LayerState, string> = { critical: "rupture", warning: "à corriger", ok: "en place", none: "non lu" };
const nf = (n: number) => n.toLocaleString("fr-FR");
const dayLabel = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const since = (iso: string) => {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86400_000);
  return days <= 0 ? "depuis cette nuit" : days === 1 ? "depuis hier" : `depuis ${days} jours`;
};
/** Followed = every needed access is there and the night judged it. The rest (access missing, paused, never read) sits in the last tab. */
const followed = (c: ClientView) => !c.target.muted && (c.status === "critical" || c.status === "warning" || c.status === "ok");
const inFilter = (c: ClientView, f: Filter) => (f === "out" ? !followed(c) : followed(c) && (f === "all" || c.status === f));

function StatusPill({ c }: { c: ClientView }) {
  if (c.target.muted) return <Pill>En pause</Pill>;
  if (c.status === "critical") return <Pill tone="red">Rupture</Pill>;
  if (c.status === "warning") return <Pill tone="amber">À corriger</Pill>;
  if (c.status === "ok") return <Pill tone="emerald">Sain</Pill>;
  if (c.status === "out") return <Pill>Accès manquant</Pill>;
  return <Pill>{c.status === "never" ? "Pas encore contrôlé" : "Rien de lisible"}</Pill>;
}

function Settings({ c, onSaved }: { c: ClientView; onSaved: () => void }) {
  const [siteUrl, setSiteUrl] = useState(c.target.siteUrl);
  const [ga4, setGa4] = useState(c.target.ga4PropertyId);
  const [muted, setMuted] = useState(c.target.muted);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = siteUrl !== c.target.siteUrl || ga4 !== c.target.ga4PropertyId || muted !== c.target.muted;

  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(`/api/tracking/${c.clientId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ siteUrl, ga4PropertyId: ga4, muted }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Erreur ${res.status}`);
      setMsg({ ok: true, text: "Enregistré : pris en compte au prochain contrôle de nuit." });
      onSaved();
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Erreur" }); } finally { setBusy(false); }
  };
  const field = "w-full rounded-lg bg-ui-sunken border border-ui-line px-3 py-2 text-sm text-ui-fg placeholder:text-ui-muted focus:outline-none focus:border-ui-accent";

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="text-xs text-ui-fg2">Page ouverte par le robot</span>
          <textarea rows={2} value={siteUrl} onChange={(e) => setSiteUrl(e.target.value)} placeholder={c.autoSites.length ? c.autoSites.join("\n") : "https://www.exemple.fr/"} className={cn(field, "mt-1 resize-y")} />
          <span className="text-[11px] text-ui-muted">Vide = choix automatique : là où les publicités envoient les visiteurs{c.autoSites.length ? "" : " (aucune page connue pour ce client)"}. Une adresse par ligne, trois au plus.</span>
        </label>
        <label className="block">
          <span className="text-xs text-ui-fg2">Propriété GA4 (identifiant)</span>
          <input value={ga4} onChange={(e) => setGa4(e.target.value)} placeholder={c.ga4 ? `${c.ga4.propertyId} — ${c.ga4.propertyName}` : "348823772"} inputMode="numeric" className={cn(field, "mt-1")} />
          <span className="text-[11px] text-ui-muted">Vide = choix automatique : propriété du dashboard, sinon celle du tag vu sur le site. Vérifiée chez Google à l&apos;enregistrement.</span>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm text-ui-fg2"><input type="checkbox" checked={muted} onChange={(e) => setMuted(e.target.checked)} className="accent-[var(--ui-accent)]" /> Ne pas contrôler ce client la nuit</label>
        <button onClick={save} disabled={!dirty || busy} className="ml-auto inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-ui-accent text-ui-on-accent text-sm font-medium disabled:opacity-40">
          {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Enregistrer
        </button>
      </div>
      {msg && <p className={cn("text-xs", msg.ok ? "text-ui-pos" : "text-ui-neg")}>{msg.text}</p>}
    </div>
  );
}

function Detail({ c, onSaved }: { c: ClientView; onSaved: () => void }) {
  const h = "text-xs font-medium text-ui-fg2 mb-2";
  return (
    <div className="px-4 pb-5 pt-1 space-y-5 border-t border-ui-line">
      {c.missing.length > 0 && (
        <div className="pt-4">
          <p className={h}>Client non suivi : il manque un accès</p>
          <ul className="space-y-2">
            {c.missing.map((m) => (
              <li key={m.code} className="flex gap-3">
                <span className="mt-1.5 w-2 h-2 rounded-full shrink-0 bg-ui-line-strong" />
                <div className="min-w-0">
                  <p className="text-sm text-ui-fg first-letter:uppercase">{m.label}</p>
                  <p className="text-sm text-ui-fg2 leading-relaxed">{m.help}</p>
                </div>
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-ui-muted mt-2">Tant qu&apos;un accès manque, aucun constat n&apos;est ouvert et aucune alerte ne part pour ce client. Ce qui a pu être lu reste affiché ci-dessous.</p>
        </div>
      )}

      {c.findings.length > 0 && (
        <div className="pt-4">
          <p className={h}>Constats ouverts</p>
          <ul className="space-y-2">
            {c.findings.map((f) => (
              <li key={f.key} className="flex gap-3">
                <span className={cn("mt-1.5 w-2 h-2 rounded-full shrink-0", f.severity === "critical" ? "bg-ui-neg" : f.severity === "warning" ? "bg-ui-warn" : "bg-ui-line-strong")} />
                <div className="min-w-0">
                  <p className="text-sm text-ui-fg">{f.title} <span className="text-xs text-ui-muted">· {LAYER_LABEL[f.layer]} · {since(f.firstSeenAt)}</span></p>
                  <p className="text-sm text-ui-fg2 leading-relaxed">{f.detail}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {c.sites.length > 0 && (
        <div className={c.findings.length || c.missing.length ? "" : "pt-4"}>
          <p className={h}>Ce que le robot a vu sur le site</p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-ui-muted"><th className="font-normal pb-1 pr-4">Page</th><th className="font-normal pb-1 pr-4">Consentement</th><th className="font-normal pb-1 pr-4">GTM</th><th className="font-normal pb-1 pr-4">GA4</th><th className="font-normal pb-1 pr-4">Pixel Meta</th><th className="font-normal pb-1">Google Ads</th></tr></thead>
              <tbody>
                {c.sites.map((s) => (
                  <tr key={s.url} className="align-top text-ui-fg2 border-t border-ui-line">
                    <td className="py-1.5 pr-4"><a href={s.url} target="_blank" rel="noreferrer" className="text-ui-fg hover:underline">{s.host}</a>{s.state !== "ok" && <span className="block text-xs text-ui-warn">{s.state === "down" ? `ne répond pas (${s.error})` : s.state === "blocked" ? "bloque le robot" : `erreur ${s.status}`}</span>}</td>
                    <td className="py-1.5 pr-4">{s.cmp ? `${s.cmp}${s.consentClicked ? ", accepté" : ", non accepté"}` : "pas de bandeau"}{s.beforeConsent.length > 0 && <span className="block text-xs text-ui-muted">avant consentement : {s.beforeConsent.join(", ")}</span>}</td>
                    <td className="py-1.5 pr-4 font-mono text-xs">{s.gtm.join(", ") || "—"}</td>
                    <td className="py-1.5 pr-4 font-mono text-xs">{s.ga4.join(", ") || "—"}</td>
                    <td className="py-1.5 pr-4 font-mono text-xs">{s.metaPixels.join(", ") || "—"}</td>
                    <td className="py-1.5 font-mono text-xs">{s.googleAds.join(", ") || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-ui-muted mt-1.5">Tags relevés après acceptation du bandeau. Le robot n&apos;écrit rien dans les outils du client : ses envois sont interceptés.</p>
        </div>
      )}

      {c.figures.length > 0 && c.day && (
        <div>
          <p className={h}>Reçu par les outils — {dayLabel(c.day)}, face à un jour normal{c.ga4 ? ` · GA4 « ${c.ga4.propertyName} »` : ""}</p>
          <div className="grid gap-x-8 gap-y-1 sm:grid-cols-2">
            {c.figures.map((f) => {
              const low = f.usual >= 5 && f.yesterday <= 0.3 * f.usual;
              return (
                <div key={f.label} className="flex items-baseline justify-between gap-3 text-sm border-b border-ui-line py-1">
                  <span className="text-ui-fg2 truncate">{f.label}</span>
                  <span className="shrink-0 tabular-nums"><span className={low ? "text-ui-neg font-medium" : "text-ui-fg"}>{nf(f.yesterday)}</span> <span className="text-xs text-ui-muted">/ {nf(f.usual)}</span></span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {c.errors.length > 0 && (
        <div>
          <p className={h}>Lectures en échec cette nuit (aucune alerte n&apos;en est tirée)</p>
          <ul className="text-sm text-ui-fg2 space-y-0.5">{c.errors.map((e, i) => <li key={i}>{e.source} — {e.message}</li>)}</ul>
        </div>
      )}

      <div>
        <p className={h}>Réglages du contrôle</p>
        <Settings c={c} onSaved={onSaved} />
      </div>
    </div>
  );
}

export default function TrackingPage() {
  const [clients, setClients] = useState<ClientView[] | null>(null);
  const [lastRunAt, setLastRunAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/tracking");
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Erreur ${res.status}`);
      setClients(Array.isArray(body.clients) ? body.clients : []);
      setLastRunAt(body.lastRunAt ?? null);
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Erreur"); }
  }, []);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const sorted = useMemo(() => {
    const rank: Record<string, number> = { critical: 0, warning: 1, ok: 2, out: 3, unknown: 4, never: 5 };
    return [...(clients ?? [])].sort((a, b) => (a.target.muted ? 9 : rank[a.status]) - (b.target.muted ? 9 : rank[b.status]) || a.name.localeCompare(b.name, "fr"));
  }, [clients]);
  const shown = sorted.filter((c) => inFilter(c, filter) && (!query.trim() || c.name.toLowerCase().includes(query.trim().toLowerCase())));
  const count = (f: Filter) => (clients ?? []).filter((c) => inFilter(c, f)).length;

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-6">
      <PageHeader
        title="Tracking"
        subtitle="Chaque nuit, un robot ouvre le site des clients dont nous lisons tout (site, GA4, plateformes), vérifie que GTM, GA4, le pixel Meta et Google Ads se déclenchent, puis compare ce que les outils ont reçu entre eux."
      />

      {error && <Card padded className="text-sm text-ui-neg">{error}</Card>}
      {clients === null && !error && <div className="flex items-center gap-2 text-sm text-ui-muted"><Loader2 className="w-4 h-4 animate-spin" /> Chargement…</div>}

      {clients !== null && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Kpi label="Clients en rupture" value={String(count("critical"))} sub="un tag ou un outil s'est arrêté" icon={<AlertTriangle className="w-4 h-4" />} accent="red" />
            <Kpi label="À corriger" value={String(count("warning"))} sub="écart ou défaut installé" icon={<Radar className="w-4 h-4" />} accent="amber" />
            <Kpi label="Sains" value={String(count("ok"))} sub="rien à signaler" icon={<CheckCircle2 className="w-4 h-4" />} accent="emerald" />
            <Kpi label="Dernier contrôle" value={lastRunAt ? new Date(lastRunAt).toLocaleDateString("fr-FR", { day: "numeric", month: "short" }) : "—"} sub={lastRunAt ? `à ${new Date(lastRunAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}` : "le premier passage aura lieu cette nuit"} icon={<CircleSlash className="w-4 h-4" />} accent="gray" />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {FILTERS.map((f) => (
              <button key={f.id} onClick={() => setFilter(f.id)} className={cn("px-3 py-1.5 rounded-lg text-sm", filter === f.id ? "bg-ui-accent-soft text-ui-accent-ink" : "text-ui-fg2 hover:bg-ui-raised")}>
                {f.label} <span className="text-xs text-ui-muted">{count(f.id)}</span>
              </button>
            ))}
            <div className="relative ml-auto">
              <Search className="w-4 h-4 text-ui-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Chercher un client" className="pl-8 pr-3 py-1.5 rounded-lg bg-ui-card border border-ui-line text-sm text-ui-fg placeholder:text-ui-muted focus:outline-none focus:border-ui-accent w-56" />
            </div>
          </div>

          <Card className="overflow-hidden">
            <div className="hidden sm:flex items-center gap-3 px-4 py-2 text-xs text-ui-muted border-b border-ui-line">
              <span className="flex-1">Client</span>
              {LAYERS.map((l) => <span key={l} className="w-16 text-center">{LAYER_LABEL[l]}</span>)}
              <span className="w-28 text-right">État</span>
              <span className="w-4" />
            </div>
            {shown.length === 0 && <p className="p-6 text-sm text-ui-muted">Aucun client dans cette vue.</p>}
            {shown.map((c) => {
              const isOpen = open === c.clientId;
              const top = c.findings.find((f) => f.severity !== "info");
              return (
                <div key={c.clientId} className="border-b border-ui-line last:border-b-0">
                  <button onClick={() => setOpen(isOpen ? null : c.clientId)} aria-expanded={isOpen} className="w-full flex flex-wrap sm:flex-nowrap items-center gap-3 px-4 py-3 text-left hover:bg-ui-raised/50">
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm text-ui-fg truncate">{c.name}</span>
                      <span className="block text-xs text-ui-muted truncate">{c.missing.length ? `Manque : ${c.missing.map((m) => m.label).join(", ")}` : top ? top.title : c.sites.map((s) => s.host).join(", ") || (c.status === "never" ? "en attente du premier passage" : "aucun site connu")}</span>
                    </span>
                    {LAYERS.map((l: Layer) => (
                      <span key={l} className="w-16 hidden sm:flex justify-center" title={`${LAYER_LABEL[l]} : ${STATE_WORD[c.layers[l]]}`}>
                        <span className={cn("w-2.5 h-2.5 rounded-full", DOT[c.layers[l]])} /><span className="sr-only">{LAYER_LABEL[l]} : {STATE_WORD[c.layers[l]]}</span>
                      </span>
                    ))}
                    <span className="w-28 text-right"><StatusPill c={c} /></span>
                    <ChevronDown className={cn("w-4 h-4 text-ui-muted transition-transform", isOpen && "rotate-180")} />
                  </button>
                  {isOpen && <Detail c={c} onSaved={() => { void load(); }} />}
                </div>
              );
            })}
          </Card>

          <p className="text-xs text-ui-muted leading-relaxed">
            Point rouge : rupture nette depuis hier ou depuis le dernier contrôle (tag qui ne part plus, outil qui ne reçoit plus, deux outils qui s&apos;accordaient et ne s&apos;accordent plus). Point orange : défaut installé, à corriger sans urgence. Point vert : lu et en place. Point gris : pas lu pour ce client (pas de compte sur la plateforme, par exemple). Un client n&apos;est suivi que si son site, une propriété GA4 et au moins une plateforme publicitaire sont lisibles ; les autres sont dans « Accès manquants », avec ce qu&apos;il faut obtenir. Un constat disparaît après deux nuits sans réapparaître.
          </p>
        </>
      )}
    </div>
  );
}
