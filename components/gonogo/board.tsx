"use client";

/**
 * Créas Go / No go board (app/go-no-go/[dashboardId]). Each creative shows its
 * formats side by side; the client (or the staff) picks Validée / À revoir /
 * No go — saved on click — and comments — saved when leaving the field. The
 * history under each card says what the team took into account. The staff
 * also add creatives (files sent straight to the relay on a signed link),
 * mark one « corrigée, à revalider », mark a comment « intégré », and find
 * here how to connect their Claude (MCP server /api/mcp).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ClientLogo } from "@/components/gonogo/client-logo";
import type { Board, BoardItem, Verdict } from "@/lib/gonogo";

const VERDICT_LABEL: Record<Verdict, string> = { ok: "Validée", revoir: "À revoir", non: "No go" };
const VERDICT_SEL: Record<Verdict, string> = {
  ok: "bg-emerald-600 border-emerald-600 text-white",
  revoir: "bg-amber-500 border-amber-500 text-white",
  non: "bg-rose-600 border-rose-600 text-white",
};
const CARD_BORDER: Record<Verdict, string> = { ok: "border-emerald-500/70", revoir: "border-amber-500/70", non: "border-rose-500/70" };
const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const monthName = (m: string) => { const [y, n] = m.split("-"); return `${MONTHS[Number(n) - 1]?.replace(/^./, (c) => c.toUpperCase()) ?? m} ${y}`; };
const fmt = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" }).format(new Date(iso)).replace(" ", " · ");

const fmtDay = (iso: string) => new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Paris" }).format(new Date(iso));
/** « site.fr/page » : the tracking parameters stay in the link, not on the card. */
const shortUrl = (url: string) => { try { const u = new URL(url); return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/$/, "")}`; } catch { return url; } };

type Tab = "all" | "pending" | "revoir" | "non" | "ok" | "tolaunch" | "live";
type Status = "pending" | "fix" | Verdict;
/** The two steps of a creative: the consultant in charge, then the client. */
type View = "internal" | "client";
const statusOf = (i: BoardItem): Status => (i.verdict ? i.verdict : i.teamStatus === "fix" ? "fix" : "pending");

export function GonogoBoard({ initial }: { initial: Board }) {
  const [board, setBoard] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const months = useMemo(() => [...new Set(board.items.map((i) => i.month))].sort().reverse(), [board.items]);
  const [month, setMonth] = useState<string>(() => months[0] ?? "all");
  const [tab, setTab] = useState<Tab>("all");
  const [lightbox, setLightbox] = useState<{ url: string; kind: "image" | "video" } | null>(null);
  const [showGeneral, setShowGeneral] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [showClaude, setShowClaude] = useState(false);
  const id = board.dashboard.id;
  const [view, setView] = useState<View>(() => (initial.canManage && initial.items.some((i) => i.stage === "internal") ? "internal" : "client"));
  const internal = board.canManage && view === "internal";
  // In the consultant's step, the verdict shown is the consultant's. A client also keeps the ones being corrected.
  const steps = {
    internal: board.items.filter((i) => i.stage === "internal").map((i) => ({ ...i, verdict: i.internalVerdict, verdictBy: i.internalBy, verdictAt: i.internalAt })),
    client: board.canManage ? board.items.filter((i) => i.stage === "client") : board.items,
  };

  const reload = useCallback(async () => {
    const res = await fetch(`/api/go-no-go/${id}`, { cache: "no-store" });
    if (res.ok) setBoard(await res.json());
  }, [id]);

  // Someone else (client, Claude of the team) may change the board: refresh when the tab comes back.
  useEffect(() => {
    const on = () => { if (document.visibilityState === "visible" && !(document.activeElement instanceof HTMLTextAreaElement)) void reload(); };
    document.addEventListener("visibilitychange", on);
    const t = setInterval(on, 60_000);
    return () => { document.removeEventListener("visibilitychange", on); clearInterval(t); };
  }, [reload]);

  const act = useCallback(async (body: Record<string, unknown>) => {
    setError(null);
    const res = await fetch(`/api/go-no-go/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setError(typeof data.error === "string" ? data.error : `Erreur ${res.status}`); return null; }
    await reload();
    return data as Record<string, unknown>;
  }, [id, reload]);

  const inMonth = (i: BoardItem) => month === "all" || i.month === month;
  const scoped = steps[internal ? "internal" : "client"].filter(inMonth);
  const count = (f: (i: BoardItem) => boolean) => scoped.filter(f).length;
  const ALL_TABS: Array<[Tab, string, (i: BoardItem) => boolean]> = [
    ["all", "Toutes", () => true],
    ["pending", "En attente", (i) => statusOf(i) === "pending" || statusOf(i) === "fix"],
    ["revoir", "À revoir", (i) => i.verdict === "revoir"],
    ["non", "No go", (i) => i.verdict === "non"],
    ["ok", "Validées", (i) => i.verdict === "ok"],
    ["tolaunch", "À lancer", (i) => i.verdict === "ok" && !i.live],
    ["live", "En ligne", (i) => !!i.live],
  ];
  // A creative validated by the consultant has left that step.
  const TABS = internal ? ALL_TABS.filter(([k]) => k !== "ok" && k !== "tolaunch" && k !== "live") : ALL_TABS;
  const filter = (TABS.find((t) => t[0] === tab) ?? TABS[0])[2];
  const shown = scoped.filter(filter);
  const waves = [...new Set(shown.map((i) => i.wave || "Sans vague"))];

  return (
    <div className="px-4 sm:px-6 pb-24">
      <div className="sticky top-0 z-10 -mx-4 sm:-mx-6 px-4 sm:px-6 py-3 bg-ui-bg/95 backdrop-blur border-b border-ui-line flex flex-wrap items-center gap-3">
        <ClientLogo dashboardId={id} name={board.dashboard.name} size={36} />
        <h1 className="text-lg font-medium text-ui-fg mr-2">Créas Go / No go · <span className="text-ui-accent-ink">{board.dashboard.name}</span></h1>
        <label className="text-xs text-ui-fg2 flex items-center gap-2">
          Mois
          <select value={month} onChange={(e) => setMonth(e.target.value)} className="bg-ui-card border border-ui-line rounded-full px-3 py-1.5 text-xs text-ui-fg">
            {months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
            <option value="all">Tous les mois</option>
          </select>
        </label>
        <div className="ml-auto flex items-center gap-2">
          {board.canManage && (
            <>
              <button type="button" onClick={() => setShowClaude((v) => !v)} className="px-3 py-1.5 rounded-lg text-xs font-medium border border-ui-line text-ui-fg2 hover:text-ui-fg">Depuis Claude</button>
              <button type="button" onClick={() => setShowAdd((v) => !v)} className="px-3 py-1.5 rounded-lg text-xs font-medium bg-ui-accent text-ui-on-accent hover:brightness-110">+ Ajouter une créa</button>
            </>
          )}
          <button type="button" onClick={() => setShowGeneral(true)} className="px-3 py-1.5 rounded-lg text-xs font-medium border border-ui-accent text-ui-accent-ink hover:bg-ui-accent-soft">Commentaire général{board.general.length ? ` (${board.general.length})` : ""}</button>
        </div>
      </div>

      {error && <p className="mt-3 text-sm text-rose-500">{error}</p>}
      {showClaude && board.canManage && <ClaudeHelp clientName={board.dashboard.name} />}
      {showAdd && board.canManage && <AddCreative dashboardId={id} defaultMonth={month === "all" ? undefined : month} waves={[...new Set(board.items.map((i) => i.wave).filter(Boolean))]} onDone={async () => { setShowAdd(false); await reload(); }} onError={setError} />}

      {board.canManage && (
        <div className="pt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div role="group" aria-label="Étape" className="inline-flex rounded-lg border border-ui-line overflow-hidden">
            {([["internal", "1. Go / No go consultant"], ["client", "2. Go / No go client"]] as Array<[View, string]>).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={view === k} onClick={() => { setView(k); setTab("all"); }} className={`px-4 py-2 text-[13px] font-medium transition-colors ${view === k ? "bg-ui-accent text-ui-on-accent" : "text-ui-fg2 hover:text-ui-fg"}`}>{l} ({steps[k].filter(inMonth).length})</button>
            ))}
          </div>
          <span className={`text-xs ${board.reviewers.length ? "text-ui-muted" : "text-amber-500"}`}>
            {board.reviewers.length ? `En charge : ${board.reviewers.join(", ")}` : <>Aucun consultant en charge : personne n&apos;est prévenu sur Slack. <Link href={`/portfolio/${id}/acces`} className="underline">Choisir dans Accès client</Link></>}
          </span>
        </div>
      )}
      <div className="flex flex-wrap gap-2 pt-4">
        {TABS.map(([k, l, f]) => (
          <button key={k} type="button" onClick={() => setTab(k)} className={`px-3.5 py-1.5 rounded-full text-xs font-medium border transition-colors ${tab === k ? "bg-ui-accent border-ui-accent text-ui-on-accent" : "border-ui-line text-ui-fg2 hover:text-ui-fg"}`}>
            {l} ({count(f)})
          </button>
        ))}
      </div>
      <p className="pt-3 text-sm text-ui-fg2 max-w-3xl leading-relaxed">
        {internal && <>Le client ne voit pas encore ces créas. « Valider » envoie la créa sur son tableau ; « À revoir » ou « No go » prévient la personne qui l&apos;a déposée. </>}
        {!internal && <>Pour chaque créa : choisissez « Validée », « À revoir » ou « No go », ajoutez un commentaire si besoin. Tout s&apos;enregistre seul : l&apos;avis dès le clic, le commentaire dès que vous sortez du champ. Cliquez sur un visuel pour l&apos;agrandir ; l&apos;historique des commentaires est sous chaque créa.</>}
      </p>

      {waves.map((w) => (
        <section key={w} className="pt-8">
          <h2 className="text-[13px] font-semibold uppercase tracking-wide text-ui-accent-ink">{w}</h2>
          <div className="grid gap-4 mt-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(330px, 1fr))" }}>
            {shown.filter((i) => (i.wave || "Sans vague") === w).map((i) => (
              <Card key={i.id} item={i} canManage={board.canManage} canApprove={board.canApprove} act={act} onOpen={setLightbox} />
            ))}
          </div>
        </section>
      ))}
      {shown.length === 0 && (
        <p className="pt-10 text-sm text-ui-muted">
          {board.items.length === 0 ? (board.canManage ? "Aucune créa pour ce client : ajoutez-en une, ou déposez-les depuis votre Claude." : "Aucune créa à valider pour le moment.") : "Aucune créa dans cet onglet pour ce mois."}
        </p>
      )}

      {lightbox && (
        <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget) setLightbox(null); }}>
          {lightbox.kind === "video"
            ? <video src={lightbox.url} controls autoPlay playsInline className="max-h-[94vh] max-w-[94vw]" />
            : <img src={lightbox.url} alt="" className="max-h-[94vh] max-w-[94vw]" />}
          <button type="button" onClick={() => setLightbox(null)} className="absolute top-4 right-5 text-white/80 hover:text-white text-2xl" aria-label="Fermer">×</button>
        </div>
      )}
      {showGeneral && <GeneralComment board={board} act={act} onClose={() => setShowGeneral(false)} />}
    </div>
  );
}

function Badge({ tone, children, title }: { tone: "ok" | "fix" | "revoir" | "non" | "pending" | "live" | "paused"; children: React.ReactNode; title?: string }) {
  const cls = {
    ok: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
    revoir: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
    non: "bg-rose-500/15 text-rose-600 dark:text-rose-400",
    fix: "bg-violet-500/15 text-violet-600 dark:text-violet-300",
    pending: "bg-ui-raised text-ui-fg2",
    live: "bg-ui-fg text-ui-bg",
    paused: "bg-ui-raised text-ui-fg2",
  }[tone];
  return <span title={title} className={`text-[11px] font-medium rounded-full px-2.5 py-0.5 ${cls}`}>{children}</span>;
}

function Card({ item, canManage, canApprove, act, onOpen }: { item: BoardItem; canManage: boolean; canApprove: boolean; act: (b: Record<string, unknown>) => Promise<Record<string, unknown> | null>; onOpen: (m: { url: string; kind: "image" | "video" }) => void }) {
  const [comment, setComment] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const st = statusOf(item);
  const internal = canManage && item.stage === "internal";
  /** Client side: taken back by the team, the visual comes back once corrected. */
  const reworking = !canManage && item.stage === "internal";
  const open = item.history.filter((h) => h.comment && !h.done && !h.byStaff).length;

  async function verdict(v: Verdict) {
    setBusy(true); setMsg("Enregistrement…");
    const r = await act({ action: "verdict", itemId: item.id, verdict: item.verdict === v ? "" : v, stage: item.stage });
    setBusy(false); setMsg(r ? "Enregistré ✔" : "");
  }
  async function saveComment() {
    const text = comment.trim();
    if (!text) return;
    setMsg("Enregistrement…");
    const r = await act({ action: "comment", itemId: item.id, comment: text });
    if (r) { setComment(""); setMsg("Commentaire enregistré ✔"); } else setMsg("Pas enregistré : vérifiez la connexion");
  }

  return (
    <div className={`rounded-xl border-2 bg-ui-card overflow-hidden flex flex-col ${item.verdict ? CARD_BORDER[item.verdict] : "border-transparent"}`}>
      <div className="flex gap-2 p-2.5 bg-ui-raised overflow-x-auto justify-center items-start">
        {reworking && <p className="h-[230px] flex items-center text-sm text-ui-fg2">Nouvelle version en préparation</p>}
        {item.media.map((m) => (
          <figure key={m.file} className="m-0 flex-none">
            {m.kind === "video"
              ? <video src={m.url} muted loop playsInline preload="metadata" className="h-[230px] rounded-md bg-black cursor-zoom-in" onMouseEnter={(e) => void e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()} onClick={() => onOpen({ url: m.url, kind: "video" })} />
              : <img src={m.url} alt={m.label} loading="lazy" className="h-[230px] rounded-md bg-black/5 cursor-zoom-in" onClick={() => onOpen({ url: m.url, kind: "image" })} />}
            {m.label && <figcaption className="text-[11px] text-ui-muted mt-1 text-center">{m.label}</figcaption>}
          </figure>
        ))}
      </div>
      <div className="p-3.5 flex flex-col gap-2 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-ui-fg">
          {item.code && <span className="text-ui-accent-ink text-xs font-semibold">{item.code}</span>}
          <span>{item.title}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {reworking && <Badge tone="fix">En cours de correction</Badge>}
          {!reworking && st === "pending" && <Badge tone="pending">{internal ? "À valider par le consultant" : "En attente"}</Badge>}
          {!reworking && st === "fix" && <Badge tone="fix">Corrigée, à revalider</Badge>}
          {!reworking && item.verdict && <Badge tone={item.verdict} title={item.verdictBy ? `par ${item.verdictBy}${item.verdictAt ? `, ${fmt(item.verdictAt)}` : ""}` : undefined}>{VERDICT_LABEL[item.verdict]}</Badge>}
          {item.live && <Badge tone={item.live.status} title={item.live.detail}>{item.live.status === "live" ? "En ligne" : "En ligne, en pause"}</Badge>}
          {canManage && open > 0 && <Badge tone="revoir">{open} commentaire{open > 1 ? "s" : ""} à traiter</Badge>}
        </div>
        {(item.concept || item.angle) && (
          <div className="flex flex-wrap gap-1.5">
            {item.concept && <span className="text-[11px] rounded-full px-2 py-0.5 bg-ui-bg text-ui-fg2"><b className="text-ui-accent-ink font-medium">Concept</b> {item.concept}</span>}
            {item.angle && <span className="text-[11px] rounded-full px-2 py-0.5 bg-ui-bg text-ui-fg2"><b className="text-ui-accent-ink font-medium">Angle</b> {item.angle}</span>}
          </div>
        )}
        {item.inspiLabel && (
          <div className="text-xs text-ui-muted">
            Inspi de base : {item.inspiLinks[0] ? <a href={item.inspiLinks[0]} target="_blank" rel="noopener noreferrer" className="text-ui-accent-ink font-medium">{item.inspiLabel}</a> : item.inspiLabel}
            {item.inspiLinks.slice(1).map((u, k) => <span key={u}> · <a href={u} target="_blank" rel="noopener noreferrer" className="text-ui-accent-ink font-medium">exemple {k + 2}</a></span>)}
          </div>
        )}
        {!reworking && <Destination item={item} canManage={canManage} act={act} />}
        {!reworking && (!internal || canApprove) && <div className="flex gap-1.5">
          {(Object.keys(VERDICT_LABEL) as Verdict[]).map((v) => (
            <button key={v} type="button" disabled={busy} onClick={() => verdict(v)} className={`flex-1 rounded-lg border px-2 py-1.5 text-[13px] transition-colors ${item.verdict === v ? VERDICT_SEL[v] : "border-ui-line text-ui-fg hover:border-ui-line-strong"}`}>
              {internal && v === "ok" ? "Valider → client" : VERDICT_LABEL[v]}
            </button>
          ))}
        </div>}
        {!reworking && <textarea value={comment} onChange={(e) => { setComment(e.target.value); setMsg(""); }} onBlur={saveComment} placeholder={internal ? "Votre retour (le client ne le voit pas)…" : "Votre commentaire…"} className="w-full min-h-[64px] rounded-lg border border-ui-line bg-ui-bg p-2 text-[13px] text-ui-fg resize-y focus:outline-none focus:border-ui-accent" />}
        <div className="flex items-center gap-3 text-xs text-ui-muted min-h-4">
          <span>{msg}</span>
          {canManage && (
            <span className="ml-auto flex gap-3">
              {canApprove && !internal && !item.verdict && <button type="button" className="underline hover:text-ui-fg" onClick={() => { if (confirm(`Reprendre « ${item.title} » ? Le client ne verra plus le visuel tant qu'elle n'est pas revalidée.`)) void act({ action: "recall", itemId: item.id }); }}>Reprendre</button>}
              <button type="button" className="underline hover:text-ui-fg" onClick={() => { const note = prompt("La créa repasse devant le consultant, puis chez le client. Un mot pour le consultant (facultatif) :") ?? null; if (note !== null) void act({ action: "fixed", itemId: item.id, note }); }}>Corrigée, à revalider</button>
              <button type="button" className="underline hover:text-rose-500" onClick={() => { if (confirm(`Retirer « ${item.title} » du tableau du client ?`)) void act({ action: "delete", itemId: item.id }); }}>Retirer</button>
            </span>
          )}
        </div>
        <History item={item} canManage={canManage} act={act} />
      </div>
    </div>
  );
}

/** Where the ad leads and since when it is out: the address typed by the team, else the one of the live ad. */
function Destination({ item, canManage, act }: { item: BoardItem; canManage: boolean; act: (b: Record<string, unknown>) => Promise<Record<string, unknown> | null> }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const url = item.destinationUrl || item.live?.landingUrl || "";
  if (!canManage && !url && !item.live) return null;
  const out = !item.live ? "Pas encore en ligne"
    : `${item.live.launchedAt ? `Sortie le ${fmtDay(item.live.launchedAt)}` : "Sortie"}${item.live.status === "paused" ? " · en pause" : ""}`;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await act({ action: "update", itemId: item.id, fields: { destinationUrl: draft ?? "" } });
    setBusy(false);
    if (r) setDraft(null);
  }

  return (
    <div className="rounded-lg border border-ui-line bg-ui-bg px-2.5 py-2 text-xs flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-ui-muted">
        <span className="font-medium text-ui-fg2">URL de destination</span>
        <span className={`ml-auto ${item.live?.status === "live" ? "font-medium text-emerald-600 dark:text-emerald-400" : ""}`}>{out}</span>
      </div>
      {draft === null ? (
        <div className="flex items-center gap-2 min-w-0">
          {url
            ? <a href={url} target="_blank" rel="noopener noreferrer" title={url} className="truncate min-w-0 text-ui-accent-ink font-medium hover:underline">{shortUrl(url)}</a>
            : <span className="text-ui-muted">{canManage ? "À renseigner" : "Non renseignée"}</span>}
          {canManage && <button type="button" onClick={() => setDraft(url)} className="ml-auto flex-none underline text-ui-muted hover:text-ui-fg">{url ? "Modifier" : "Ajouter"}</button>}
        </div>
      ) : (
        <form onSubmit={save} className="flex items-center gap-2">
          <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setDraft(null); }} inputMode="url" aria-label="URL de destination" placeholder="https://www.site.fr/page" className="flex-1 min-w-0 rounded-md border border-ui-line bg-ui-card px-2 py-1 text-ui-fg focus:outline-none focus:border-ui-accent" />
          <button type="submit" disabled={busy} className="flex-none font-medium text-ui-accent-ink disabled:opacity-50">Enregistrer</button>
          <button type="button" onClick={() => setDraft(null)} className="flex-none text-ui-muted hover:text-ui-fg">Annuler</button>
        </form>
      )}
    </div>
  );
}

function History({ item, canManage, act }: { item: BoardItem; canManage: boolean; act: (b: Record<string, unknown>) => Promise<Record<string, unknown> | null> }) {
  const rows = item.history;
  if (!rows.length) return null;
  return (
    <details className="text-xs border-t border-ui-line pt-2 mt-1">
      <summary className="cursor-pointer font-medium text-ui-accent-ink">Historique ({rows.length})</summary>
      <ol className="mt-2 flex flex-col gap-1.5">
        {rows.map((h) => (
          <li key={h.id} className="rounded-md bg-ui-bg px-2.5 py-1.5">
            <div className="flex flex-wrap gap-2 text-[11px] text-ui-muted">
              <span>{fmt(h.at)}</span>
              <span>{h.by}{h.byStaff ? " (équipe)" : ""}</span>
              {h.internal && <span className="text-ui-fg2">interne</span>}
              {h.kind === "fixed" && <span className="text-violet-500">corrigée, à revalider</span>}
              {h.kind === "verdict" && <span>{h.verdict ? VERDICT_LABEL[h.verdict as Verdict] : "avis retiré"}</span>}
              {h.comment && !h.byStaff && (canManage
                ? <button type="button" onClick={() => void act({ action: "done", eventId: h.id, done: !h.done })} className={`ml-auto underline ${h.done ? "text-emerald-500" : "text-amber-500"}`}>{h.done ? "intégré" : "à traiter — marquer intégré"}</button>
                : <span className={`ml-auto ${h.done ? "text-emerald-500" : "text-amber-500"}`}>{h.done ? "intégré" : "à traiter"}</span>)}
            </div>
            {h.comment && <div className="whitespace-pre-wrap text-ui-fg mt-0.5">{h.comment}</div>}
          </li>
        ))}
      </ol>
    </details>
  );
}

function GeneralComment({ board, act, onClose }: { board: Board; act: (b: Record<string, unknown>) => Promise<Record<string, unknown> | null>; onClose: () => void }) {
  const [text, setText] = useState("");
  const [msg, setMsg] = useState("");
  return (
    <div className="fixed inset-0 z-40 bg-black/50 flex items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="w-full max-w-xl max-h-[85vh] overflow-auto rounded-xl bg-ui-card border border-ui-line p-5 flex flex-col gap-3">
        <strong className="text-ui-fg">Commentaire général</strong>
        <textarea value={text} onChange={(e) => setText(e.target.value)} className="min-h-[120px] rounded-lg border border-ui-line bg-ui-bg p-2 text-sm text-ui-fg" placeholder="Un retour sur l'ensemble des créas…" />
        <div className="flex items-center gap-3">
          <button type="button" disabled={!text.trim()} onClick={async () => { setMsg("Enregistrement…"); const r = await act({ action: "comment", itemId: null, comment: text }); if (r) { setText(""); setMsg("Enregistré ✔"); } else setMsg(""); }} className="px-3 py-1.5 rounded-lg text-xs font-medium bg-ui-accent text-ui-on-accent disabled:opacity-50">Envoyer</button>
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg text-xs font-medium border border-ui-line text-ui-fg2">Fermer</button>
          <span className="text-xs text-ui-muted">{msg}</span>
        </div>
        {board.general.length > 0 && (
          <ol className="flex flex-col gap-1.5 text-xs">
            {board.general.map((g) => (
              <li key={g.id} className="rounded-md bg-ui-bg px-2.5 py-1.5">
                <div className="flex gap-2 text-[11px] text-ui-muted">
                  <span>{fmt(g.at)}</span><span>{g.by}{g.byStaff ? " (équipe)" : ""}</span>
                  {!g.byStaff && (board.canManage
                    ? <button type="button" onClick={() => void act({ action: "done", eventId: g.id, done: !g.done })} className={`ml-auto underline ${g.done ? "text-emerald-500" : "text-amber-500"}`}>{g.done ? "intégré" : "à traiter — marquer intégré"}</button>
                    : <span className={`ml-auto ${g.done ? "text-emerald-500" : "text-amber-500"}`}>{g.done ? "intégré" : "à traiter"}</span>)}
                </div>
                <div className="whitespace-pre-wrap text-ui-fg mt-0.5">{g.comment}</div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

/** « 4:5 », « 9:16 »… from the pixel size, when it is a usual ad format. */
function ratioLabel(w: number, h: number): string {
  if (!w || !h) return "";
  const r = w / h;
  const known: Array<[number, string]> = [[1, "1:1"], [4 / 5, "4:5"], [9 / 16, "9:16"], [16 / 9, "16:9"], [2 / 3, "2:3"], [1.91, "1.91:1"], [3 / 4, "3:4"]];
  const hit = known.find(([k]) => Math.abs(r - k) / k < 0.02);
  return hit ? hit[1] : `${w}×${h}`;
}
function mediaSize(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve) => {
    const done = (w: number, h: number) => { URL.revokeObjectURL(url); resolve(ratioLabel(w, h)); };
    if (file.type.startsWith("video/") || /\.(mp4|mov|m4v)$/i.test(file.name)) {
      const v = document.createElement("video");
      v.preload = "metadata"; v.onloadedmetadata = () => done(v.videoWidth, v.videoHeight); v.onerror = () => done(0, 0); v.src = url;
    } else {
      const i = new Image(); i.onload = () => done(i.naturalWidth, i.naturalHeight); i.onerror = () => done(0, 0); i.src = url;
    }
  });
}

type Pending = { file: File; label: string; progress: number };

function AddCreative({ dashboardId, defaultMonth, waves, onDone, onError }: { dashboardId: string; defaultMonth?: string; waves: string[]; onDone: () => Promise<void>; onError: (m: string | null) => void }) {
  const now = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);
  const [f, setF] = useState({ title: "", code: "", wave: waves[0] ?? "", month: defaultMonth ?? now, concept: "", angle: "", inspiLabel: "", inspiLink: "", destinationUrl: "" });
  const [files, setFiles] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const field = "px-3 py-2 rounded-lg text-sm bg-ui-bg border border-ui-line text-ui-fg focus:border-ui-accent focus:outline-none";

  async function pick(list: FileList | null) {
    if (!list) return;
    const added: Pending[] = [];
    for (const file of Array.from(list)) added.push({ file, label: await mediaSize(file), progress: 0 });
    setFiles((x) => [...x, ...added].slice(0, 12));
  }

  function put(url: string, file: File, onProgress: (p: number) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open("PUT", url);
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
      x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new Error((() => { try { return JSON.parse(x.responseText).error; } catch { return `envoi refusé (${x.status})`; } })())));
      x.onerror = () => reject(new Error("envoi interrompu"));
      x.send(file);
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!files.length) { onError("Ajoutez au moins un visuel"); return; }
    setBusy(true); onError(null);
    try {
      const media = [];
      for (const [k, p] of files.entries()) {
        const res = await fetch(`/api/go-no-go/${dashboardId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "upload-link", filename: p.file.name || p.file.type }) });
        const link = await res.json();
        if (!res.ok) throw new Error(link.error ?? "lien de dépôt refusé");
        await put(link.upload_url, p.file, (pr) => setFiles((x) => x.map((y, j) => (j === k ? { ...y, progress: pr } : y))));
        media.push({ upload_id: link.upload_id, label: p.label });
      }
      const res = await fetch(`/api/go-no-go/${dashboardId}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", fields: { title: f.title, code: f.code, wave: f.wave, month: f.month, concept: f.concept, angle: f.angle, inspiLabel: f.inspiLabel, inspiLinks: f.inspiLink ? [f.inspiLink] : [], destinationUrl: f.destinationUrl }, media }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error ?? `Erreur ${res.status}`);
      await onDone();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-4 rounded-xl border border-ui-line bg-ui-card p-4 grid gap-3">
      <div className="grid gap-2 sm:grid-cols-[1fr_140px_1fr_140px]">
        <input required value={f.title} onChange={set("title")} placeholder="Titre de la créa" className={field} />
        <input value={f.code} onChange={set("code")} placeholder="Code (ex. S2-A)" title="Repris dans le nom de la pub, il affiche « En ligne » sur la carte" className={field} />
        <input value={f.wave} onChange={set("wave")} list="gonogo-waves" placeholder="Vague (ex. Résolutions 2027)" className={field} />
        <input type="month" value={f.month} onChange={set("month")} className={field} />
        <datalist id="gonogo-waves">{waves.map((w) => <option key={w} value={w} />)}</datalist>
      </div>
      <div className="grid gap-2 sm:grid-cols-4">
        <input value={f.concept} onChange={set("concept")} placeholder="Concept" className={field} />
        <input value={f.angle} onChange={set("angle")} placeholder="Angle" className={field} />
        <input value={f.inspiLabel} onChange={set("inspiLabel")} placeholder="Inspi de base" className={field} />
        <input value={f.inspiLink} onChange={set("inspiLink")} placeholder="Lien de l'inspi (https)" className={field} />
      </div>
      <input value={f.destinationUrl} onChange={set("destinationUrl")} inputMode="url" placeholder="URL de destination, visible par le client (facultatif)" title="Laissée vide, celle de la pub en ligne s'affiche toute seule, grâce au code" className={field} />
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); void pick(e.dataTransfer.files); }}
        onClick={() => input.current?.click()}
        className="rounded-lg border border-dashed border-ui-line-strong p-4 text-sm text-ui-fg2 text-center cursor-pointer hover:border-ui-accent"
      >
        Glissez les visuels ici (un par format : 4:5, 9:16…) ou cliquez — PNG, JPEG, WebP, MP4, MOV, 45 Mo max
        <input ref={input} type="file" multiple accept="image/png,image/jpeg,image/webp,video/mp4,video/quicktime" className="hidden" onChange={(e) => void pick(e.target.files)} />
      </div>
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {files.map((p, k) => (
            <span key={k} className="inline-flex items-center gap-2 rounded-lg border border-ui-line bg-ui-bg px-2 py-1 text-xs text-ui-fg2">
              <span className="max-w-[180px] truncate">{p.file.name}</span>
              <input value={p.label} onChange={(e) => setFiles((x) => x.map((y, j) => (j === k ? { ...y, label: e.target.value } : y)))} className="w-16 bg-transparent border-b border-ui-line text-ui-fg" title="Format affiché sous le visuel" />
              {busy ? <span>{p.progress} %</span> : <button type="button" onClick={() => setFiles((x) => x.filter((_, j) => j !== k))} aria-label="Retirer">×</button>}
            </span>
          ))}
        </div>
      )}
      <div className="flex justify-end">
        <button type="submit" disabled={busy} className="px-4 py-2 rounded-lg text-sm font-medium bg-ui-accent text-ui-on-accent disabled:opacity-50">{busy ? "Envoi…" : "Envoyer au consultant"}</button>
      </div>
    </form>
  );
}

function ClaudeHelp({ clientName }: { clientName: string }) {
  // Only rendered after a click (never on the server): the address of this very site.
  const [origin] = useState(() => (typeof window === "undefined" ? "" : window.location.origin));
  const url = `${origin}/api/mcp`;
  return (
    <div className="mt-4 rounded-xl border border-ui-line bg-ui-card p-4 text-sm text-ui-fg2 space-y-2 max-w-3xl">
      <p className="text-ui-fg font-medium">Déposer les créas depuis votre Claude</p>
      <p>1. Dans Claude : <b>Paramètres → Connecteurs → Ajouter un connecteur personnalisé</b>, nom « ImpulseMotion », adresse :</p>
      <p><code className="px-2 py-1 rounded bg-ui-bg text-ui-fg select-all">{url}</code></p>
      <p>Claude Code : <code className="px-2 py-1 rounded bg-ui-bg text-ui-fg select-all">claude mcp add --transport http impulsemotion {url}</code></p>
      <p>2. Connectez-vous avec votre compte ImpulseMotion et cliquez « Autoriser ».</p>
      <p>3. Demandez par exemple : « Mets ces 3 créas sur le Go / No go de {clientName}, vague Résolutions 2027 » en joignant les liens Drive (partagés avec data@impulse-analytics.com), ou depuis Claude Code les fichiers de votre dossier.</p>
      <p className="text-xs text-ui-muted">Le consultant en charge est prévenu sur Slack et valide avant que le client voie la créa. Claude lit aussi les retours (« quels sont les retours à traiter sur {clientName} ? ») et remet les créas corrigées « à revalider ».</p>
    </div>
  );
}
