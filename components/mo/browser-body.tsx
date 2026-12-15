"use client";

/**
 * Body of the « Mon Chrome » card: installs the extension (4 steps, the card
 * moves on by itself), says how to share a tab, then shows that tab live. The
 * picture is watched, not driven: the real tab is one click away. The link
 * itself lives in lib/mo/my-chrome.ts; the checks live in the extension and on
 * the relay, nothing here grants anything.
 */

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useSession } from "next-auth/react";
import { Check, Columns2, Copy, Download, ExternalLink, Hand, Loader2, MousePointerClick, Puzzle, Square } from "lucide-react";
import { EXTENSION_ARCHIVE, EXTENSION_FOLDER, MO_ORIGIN, SHARE_SITES, myChrome, type ChromeState } from "@/lib/mo/my-chrome";
import { ServerBrowserBody } from "@/components/mo/server-browser-body";

const SERVER_STATE: ChromeState = { phase: "checking" };
const BTN = "inline-flex items-center gap-1.5 rounded-full border border-ui-line bg-ui-raised px-3 py-1.5 text-[12px] text-ui-fg hover:bg-ui-hover disabled:opacity-40";
const MAIN = "inline-flex items-center gap-1.5 rounded-full bg-ui-accent px-3.5 py-1.5 text-[12px] font-medium text-ui-on-accent hover:brightness-110";
const LINK = "text-[11px] text-ui-muted underline underline-offset-2 hover:text-ui-fg";

const Center = ({ children }: { children: ReactNode }) => <div className="mo-scroll h-full min-h-[240px] overflow-y-auto"><div className="mx-auto flex min-h-full max-w-[520px] flex-col justify-center gap-3 px-6 py-5 text-[13px] text-ui-fg">{children}</div></div>;

function CopyAddress() {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const t = window.setTimeout(() => setCopied(false), 2000); return () => window.clearTimeout(t); }, [copied]);
  return <button type="button" className={BTN} onClick={() => void navigator.clipboard.writeText("chrome://extensions").then(() => setCopied(true), () => undefined)}>{copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />} {copied ? "Copié" : "Copier l'adresse"}</button>;
}

const Step = ({ n, children }: { n: number; children: ReactNode }) => (
  <li className="flex gap-2.5"><span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ui-accent-soft text-[11px] font-medium text-ui-accent-ink">{n}</span><div className="flex min-w-0 flex-col items-start gap-1.5">{children}</div></li>
);

/** Chrome opens neither its settings page nor a folder from a web page: the address is copied, the rest is said. */
function Install({ update, onSpare }: { update: boolean; onSpare: () => void }) {
  return (
    <Center>
      <div>
        <h3 className="text-[15px] font-medium">{update ? "L'extension a une nouvelle version" : "Relie ton Chrome à Mo"}</h3>
        <p className="mt-1 text-[12px] text-ui-fg2">{update ? "Télécharge-la, remplace l'ancien dossier, puis clique sur la flèche ronde de l'extension dans chrome://extensions." : "Une seule fois. Ensuite Mo ouvre lui-même Meta, Google Ads ou TikTok dans ton Chrome, et tu gardes le dernier clic."}</p>
      </div>
      <ol className="flex flex-col gap-3">
        <Step n={1}><span>Télécharge l&apos;extension.</span><a href={EXTENSION_ARCHIVE} download className={MAIN}><Download className="h-3.5 w-3.5" /> Télécharger</a></Step>
        <Step n={2}><span>Décompresse l&apos;archive et garde le dossier « {EXTENSION_FOLDER} » à un endroit fixe.</span></Step>
        <Step n={3}><span>Ouvre <b className="font-medium">chrome://extensions</b>, active « Mode développeur », clique sur « Charger l&apos;extension non empaquetée » et choisis ce dossier.</span><CopyAddress /></Step>
        <Step n={4}><span className="inline-flex flex-wrap items-center gap-1">Épingle l&apos;icône Mo : la pièce de puzzle <Puzzle className="h-3.5 w-3.5" />, puis la punaise.</span></Step>
      </ol>
      <p className="flex items-center gap-2 text-[12px] text-ui-muted" role="status"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {update ? "J'attends la nouvelle version…" : "J'attends l'extension…"}</p>
      <button type="button" className={`${LINK} self-start`} onClick={onSpare}>Navigateur de secours</button>
    </Center>
  );
}

function ChooseTab({ state, onSpare }: { state: ChromeState; onSpare: () => void }) {
  const connecting = state.phase === "connecting";
  return (
    <Center>
      {state.why && <p className="rounded-lg border border-amber-300/40 bg-amber-500/10 px-3 py-2 text-[12px]" role="status">{state.why}</p>}
      <div>
        <h3 className="text-[15px] font-medium">Autorise Mo dans ton Chrome</h3>
        <p className="mt-1 text-[12px] text-ui-fg2">Clique sur l&apos;icône Mo en haut à droite de Chrome, puis sur « Autoriser Mo ». Une seule fois : ensuite, dis « ouvre Meta » et il ouvre la page.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {SHARE_SITES.map((s) => <a key={s.url} href={s.url} target="_blank" rel="noreferrer" className={BTN}><ExternalLink className="h-3.5 w-3.5" /> Ouvrir {s.name}</a>)}
      </div>
      <p className="flex items-center gap-2 text-[12px] text-ui-muted">{connecting ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Liaison avec ton onglet…</> : "Quand il travaille, Mo lit le texte de cet onglet. Tes autres onglets, tes mots de passe et tes cookies ne quittent pas ton ordinateur."}</p>
      {!connecting && <button type="button" className={`${LINK} self-start`} onClick={onSpare}>Navigateur de secours</button>}
    </Center>
  );
}

/** The whole Chrome is given: a sentence, or a button, opens the page. */
function Ready({ state }: { state: ChromeState }) {
  return (
    <Center>
      {state.why && <p className="rounded-lg border border-amber-300/40 bg-amber-500/10 px-3 py-2 text-[12px]" role="status">{state.why}</p>}
      <div>
        <h3 className="flex items-center gap-2 text-[15px] font-medium"><span className="h-2 w-2 rounded-full bg-emerald-400" /> Ton Chrome est relié</h3>
        <p className="mt-1 text-[12px] text-ui-fg2">Dis « ouvre Meta », ou demande directement ce que tu veux faire.</p>
      </div>
      <div className="flex flex-wrap gap-2">{SHARE_SITES.map((s) => <button key={s.url} type="button" className={BTN} onClick={() => myChrome.open(s.url)}><ExternalLink className="h-3.5 w-3.5" /> {s.name}</button>)}</div>
      <button type="button" className={`${LINK} self-start`} onClick={() => myChrome.revoke()}>Ne plus autoriser Mo dans ce Chrome</button>
    </Center>
  );
}

const hour = (at: number) => new Date(at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const AWAY = "Page non partagée : reviens sur une page de l'agence pour continuer.";
const readyText = (label: string) => `Vérifie, puis clique toi-même sur « ${label || "le bouton"} » dans ton onglet.`;

/** The dot and the sentence of each situation, in the order they win. */
function sign(s: ChromeState): { dot: string; text: string } {
  if (!s.allowed) return { dot: "bg-ui-muted", text: AWAY };
  if (s.yours !== null && s.yours !== undefined) return { dot: "bg-amber-400", text: s.human ? "Quand c'est fait : « Rendre la main à Mo », ou « Mo, continue »." : readyText(s.yours) };
  if (s.human) return { dot: "bg-amber-400", text: "Tu as la main. Mo attend." };
  if (s.working) return { dot: "bg-ui-accent animate-pulse", text: s.working };
  const last = s.last ? `${s.last.text} · ${hour(s.last.at)}` : "";
  if (s.hidden) return { dot: "bg-ui-muted", text: last ? `${last} (onglet en arrière-plan : image ralentie)` : "L'onglet est en arrière-plan : image ralentie." };
  return { dot: "bg-emerald-400", text: last || "Mo voit cet onglet. Demande-lui ce que tu veux faire." };
}

function Live({ state }: { state: ChromeState }) {
  const img = useRef<HTMLImageElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState(false);
  const [history, setHistory] = useState(false);
  useEffect(() => {
    let fade = 0;
    const stop = myChrome.watch({
      frame: (src) => { if (img.current) img.current.src = src; setDrawn(true); },
      blank: () => { img.current?.removeAttribute("src"); setDrawn(false); },
      cursor: (c) => {
        const el = cursor.current; const pic = img.current; if (!el || !pic) return;
        // The picture keeps the tab's shape inside the card: the point follows the picture, not the box.
        const k = Math.min(pic.clientWidth / (pic.naturalWidth || 1), pic.clientHeight / (pic.naturalHeight || 1));
        const w = pic.naturalWidth * k, h = pic.naturalHeight * k;
        el.style.left = `${(pic.clientWidth - w) / 2 + c.x * w}px`; el.style.top = `${(pic.clientHeight - h) / 2 + c.y * h}px`;
        el.lastElementChild!.textContent = c.label ? `Mo : ${c.label}` : "Mo";
        el.style.opacity = "1"; window.clearTimeout(fade); fade = window.setTimeout(() => { el.style.opacity = "0"; }, 2500);
      },
    });
    return () => { stop(); window.clearTimeout(fade); };
  }, []);
  const s = sign(state);
  const yours = !!state.allowed && state.yours !== null && state.yours !== undefined;
  const sideBySide = () => { const sc = window.screen as Screen & { availLeft?: number; availTop?: number }; myChrome.sideBySide({ left: sc.availLeft ?? 0, top: sc.availTop ?? 0, width: sc.availWidth, height: sc.availHeight }); };
  return (
    <div className={`flex h-full min-h-[240px] flex-col overflow-hidden rounded-lg border ${yours ? "border-amber-400 ring-2 ring-amber-400/50" : "border-ui-line"}`}>
      <div className="flex flex-wrap items-center gap-1.5 border-b border-ui-line bg-ui-bg px-2.5 py-1.5">
        <div className="flex min-w-[120px] flex-1 items-baseline gap-2 text-[12px]"><span className="truncate font-medium">{state.allowed ? state.title || state.site : "Page non partagée"}</span>{state.allowed && <span className="shrink-0 text-[11px] text-ui-muted">{state.site}</span>}</div>
        {state.hidden && <button type="button" className={BTN} onClick={sideBySide}><Columns2 className="h-3.5 w-3.5" /> Côte à côte</button>}
        <button type="button" className={yours && !state.human ? MAIN : BTN} onClick={() => myChrome.focusTab()}><ExternalLink className="h-3.5 w-3.5" /> Aller à l&apos;onglet</button>
        <button type="button" className={state.human ? MAIN : BTN} onClick={() => myChrome.hand(!state.human)}><Hand className="h-3.5 w-3.5" /> {state.human ? "Rendre la main à Mo" : "Je prends la main"}</button>
        <button type="button" className={`${BTN} hover:border-rose-400/60 hover:bg-rose-500/15`} onClick={() => myChrome.stop()}><Square className="h-3 w-3" /> Arrêter</button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden bg-ui-raised">
        {/* A live picture, replaced many times a second by the extension: next/image has nothing to optimise here. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={img} alt={`Onglet partagé : ${state.title || state.site || ""}`} draggable={false} className={`absolute inset-0 h-full w-full object-contain ${drawn ? "" : "invisible"}`} />
        <div ref={cursor} aria-hidden className="pointer-events-none absolute z-10 -translate-x-1 -translate-y-1 opacity-0 transition-opacity duration-300"><i className="block h-3.5 w-3.5 rounded-full bg-ui-accent ring-4 ring-ui-accent/35" /><span className="absolute left-5 -top-1 max-w-[220px] truncate rounded-md bg-ui-accent px-1.5 py-0.5 text-[11px] text-ui-on-accent" /></div>
        {!drawn && <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-[12px] text-ui-fg2">{state.allowed ? <span className="inline-flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> L&apos;image arrive…</span> : AWAY}</div>}
        {history && (
          <div className="mo-scroll absolute inset-x-0 bottom-0 z-20 max-h-[60%] overflow-y-auto border-t border-ui-line bg-ui-bg px-3 py-2 text-[12px]">
            {state.entries?.length ? <ol className="flex flex-col gap-1">{state.entries.map((e, i) => <li key={`${e.at}-${i}`} className="flex gap-2"><span className="shrink-0 tabular-nums text-ui-muted">{hour(e.at)}</span><span>{e.text}</span></li>)}</ol> : <p className="text-ui-muted">Rien encore.</p>}
          </div>
        )}
      </div>
      <button type="button" aria-expanded={history} onClick={() => setHistory((v) => !v)} title="Voir les dernières actions de Mo" className="flex items-center gap-2 border-t border-ui-line bg-ui-bg px-2.5 py-1.5 text-left text-[12px] hover:bg-ui-hover">
        <span className={`h-2 w-2 shrink-0 rounded-full ${s.dot}`} /><span className="min-w-0 flex-1" role="status">{yours && !state.human ? <b className="font-medium">Tout est prêt. </b> : null}{s.text}</span>
      </button>
    </div>
  );
}

export function MoBrowserBody({ selected }: { selected: boolean }) {
  const state = useSyncExternalStore(myChrome.subscribe, myChrome.getState, () => SERVER_STATE);
  const [spare, setSpare] = useState(false);
  // Shown in the extension's window, so the person sees whose Mo the tab goes to.
  const name = useSession().data?.user?.name ?? "";
  useEffect(() => { myChrome.setName(name); }, [name]);
  const sharing = state.phase === "live" || state.phase === "connecting";
  if (spare && !sharing) return (
    <div className="flex h-full flex-col gap-1.5">
      <div className="flex items-center gap-2 px-1 text-[11px] text-ui-muted"><span className="min-w-0 flex-1 truncate">Navigateur de secours : un Chrome sur notre serveur, sans tes connexions.</span><button type="button" className={LINK} onClick={() => setSpare(false)}>Revenir à Mon Chrome</button></div>
      <div className="min-h-0 flex-1"><ServerBrowserBody selected={selected} /></div>
    </div>
  );
  const openSpare = () => setSpare(true);
  switch (state.phase) {
    case "live": return <Live state={state} />;
    case "ready": return <Ready state={state} />;
    case "checking": return <Center><p className="flex items-center justify-center gap-2 text-[12px] text-ui-muted"><Loader2 className="h-4 w-4 animate-spin" /> Je cherche ton Chrome…</p></Center>;
    case "missing": case "outdated": return <Install update={state.phase === "outdated"} onSpare={openSpare} />;
    case "elsewhere": return <Center><p>Mon Chrome est ouvert dans une autre fenêtre de Mo.</p><button type="button" className={`${MAIN} self-start`} onClick={() => myChrome.useHere()}><MousePointerClick className="h-3.5 w-3.5" /> Utiliser ici</button></Center>;
    case "unsupported": return <Center><p>Mon Chrome marche dans Chrome, Edge et Brave, sur ordinateur.</p><button type="button" className={`${LINK} self-start`} onClick={openSpare}>Navigateur de secours</button></Center>;
    case "wrong-address": return <Center><p>Mon Chrome marche à l&apos;adresse principale de Mo.</p><a href={`${MO_ORIGIN}/mo`} className={`${MAIN} self-start`}><ExternalLink className="h-3.5 w-3.5" /> Ouvrir {MO_ORIGIN.replace("https://", "")}</a><button type="button" className={`${LINK} self-start`} onClick={openSpare}>Navigateur de secours</button></Center>;
    default: return <ChooseTab state={state} onSpare={openSpare} />;
  }
}
