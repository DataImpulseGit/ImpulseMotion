"use client";

/**
 * Body of a Variations card (lib/mo/variations.ts): where it starts from, the
 * client's brand, two to four axes, the format, and one button carrying the
 * price. That button is the only thing in Mo that makes these visuals.
 *
 * The same checks as the server's are shown while typing (`axisProblem`), so
 * a click is never refused for something the card could have said.
 */

import { createContext, useContext, useEffect, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import type { CardBusy } from "@/components/mo/card";
import type { CreativeAction } from "@/components/mo/card-actions";
import { CreativeImage, Creatives } from "@/components/mo/creatives-grid";
import type { CreativeOp } from "@/components/mo/use-creatives";
import { AXES, AXES_MIN, AXIS_VALUE_MAX, RATIO_LABELS, VARIATION_RATIOS, axisProblem, batchUsd, generateLabel, isLost, isRunning, onAxes, type AxisKey, type VariationsCard } from "@/lib/mo/variations";

/** The clients of the person, for the card that does not know who it works for. */
export const MoClients = createContext<ReadonlyArray<{ id: string; name: string }>>([]);

const field = "w-full rounded-md border bg-ui-bg px-2 py-1.5 text-[12px] text-ui-fg outline-none placeholder:text-ui-muted focus:border-ui-accent disabled:opacity-60";
const chip = (on: boolean) => `rounded-full border px-2.5 py-0.5 text-[11px] transition-colors disabled:opacity-60 ${on ? "border-ui-accent bg-ui-accent-soft text-ui-accent-ink" : "border-ui-line bg-ui-raised text-ui-fg2 hover:text-ui-fg"}`;

/** A reading that has not come back after two minutes never will. */
const isFresh = (at: string) => Date.now() - Date.parse(at) < 120_000;

function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(t); }, []);
  const s = Math.max(0, Math.round((now - Date.parse(since)) / 1000));
  return <span className="tabular-nums">{s} s{s >= 90 ? " · C'est plus long que d'habitude, je continue." : ""}</span>;
}

function ClientPicker({ onPick }: { onPick?: (id: string) => void }) {
  const clients = useContext(MoClients);
  const [q, setQ] = useState("");
  const list = clients.filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-[12px] font-medium">Pour quel client ?</p>
      {clients.length > 8 && <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Chercher un client" aria-label="Chercher un client" className={`${field} border-ui-line`} />}
      <div className="flex flex-wrap gap-1.5">{list.slice(0, 8).map((c) => <button key={c.id} type="button" data-variations-client={c.id} disabled={!onPick} onClick={() => onPick?.(c.id)} className={chip(false)}>{c.name}</button>)}</div>
    </div>
  );
}

export function VariationsBody({ card, width, selected, busy, onOp, onAction, onHover }: { card: VariationsCard; width: number; selected: boolean; busy: CardBusy; onOp?: (op: CreativeOp) => void; onAction?: (index: number, action: CreativeAction) => void; onHover?: (index: number | null) => void }) {
  const doc = card.variations;
  const { source, brand, reading, run } = doc;
  const client = card.clientName ?? "";
  // What is being typed, until the field is left.
  const [typed, setTyped] = useState<Partial<Record<AxisKey, string>>>({});
  const axes = doc.axes.map((a) => ({ ...a, value: typed[a.key] ?? a.value }));
  const running = isRunning(doc), lost = isLost(doc);
  const locked = running || !onOp;
  const on = axes.filter((a) => a.on);
  const blocked = on.some((a) => axisProblem(a, source, client));
  const other = source.kind === "competitor";
  const leave = (key: AxisKey) => {
    const value = typed[key]; if (value === undefined) return;
    if (value !== doc.axes.find((a) => a.key === key)?.value) onOp?.({ edit: { axes: [{ key, value }] } });
    setTyped(({ [key]: _done, ...rest }) => { void _done; return rest; });
  };
  return (
    <div className="flex flex-col gap-3 text-[12px]" onPointerDown={(e) => e.stopPropagation()}>
      {running && <div data-variations-running className="flex items-center gap-2 rounded-lg border border-ui-accent bg-ui-accent-soft px-2.5 py-2 text-ui-accent-ink"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Je génère {run!.n} visuels · <Elapsed since={run!.at} /></div>}
      {card.items.length > 0 && <Creatives cardId={card.id} items={card.items} width={width} selected={selected} busy={busy} onAction={onAction} onHover={onHover} />}
      {!running && (lost || run?.error || run?.state === "failed") && (
        <p className="rounded-lg border border-amber-500/40 bg-amber-400/10 px-2.5 py-2 text-ui-fg">{lost ? "La génération n'est pas revenue. Regarde dans les Créas du client avant de relancer : je ne sais pas si elle a été comptée." : run?.error || "Aucun visuel n'est venu."}</p>
      )}

      <div className="flex gap-3">
        {source.image && <div className="w-28 shrink-0 self-start overflow-hidden rounded-lg border border-ui-line"><CreativeImage src={source.image} alt={source.name} gone={<span className="absolute inset-0 flex items-center justify-center bg-ui-raised px-2 text-center text-[11px] text-ui-fg2">Image expirée</span>} /></div>}
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <p className="truncate font-medium" title={source.name}>{source.name}</p>
          {source.video && <p className="text-[11px] text-ui-muted">C&apos;est une vidéo : je pars de son image.</p>}
          {other ? (
            <p className="text-[11px] text-ui-fg2">{reading?.state === "done" && reading.structure ? `Ce que je reprends : ${reading.structure}` : reading?.state === "failed" || (reading?.state === "running" && !isFresh(reading.at)) ? "Je n'ai pas pu lire sa composition : je partirai d'une mise en page simple." : "Je lis sa composition…"} Son image, son nom et ses phrases ne sont pas envoyés.</p>
          ) : <p className="text-[11px] text-ui-fg2">Même marque, même produit : un point change par visuel.</p>}
          {client && (
            <div data-variations-brand className="flex flex-wrap items-center gap-1.5 text-[11px] text-ui-fg2">
              <span>Pour <span className="font-medium text-ui-fg">{client}</span></span>
              {brand?.colors.map((c) => <span key={c} title={c} className="h-3.5 w-3.5 rounded-full border border-ui-line" style={{ background: c }} />)}
              {brand?.tone && <span className="min-w-0 truncate" title={brand.tone}>· {brand.tone}</span>}
            </div>
          )}
          {client && brand && !!brand.images?.length && (
            <div data-variations-pictures className="flex flex-wrap items-center gap-1.5 text-[11px] text-ui-fg2">
              <span>{other ? "Images envoyées :" : "Envoyées avec ce visuel :"}</span>
              {brand.images.map((src, i) => (
                // eslint-disable-next-line @next/next/no-img-element -- our own file, behind the session
                <img key={src} src={src} alt={`Image de ${client} ${i + 1}`} title={`Élément de marque de ${client}`} className="h-9 w-9 rounded border border-ui-line bg-ui-raised object-contain" />
              ))}
            </div>
          )}
          {client && brand && !brand.known && <p className="text-[11px] text-ui-fg2">Je n&apos;ai pas la charte de {client}{brand.pictures ? " : je m'appuie sur ses images." : " ni ses images : le résultat sera plus générique."}</p>}
        </div>
      </div>
      {!client && <ClientPicker onPick={onOp ? (id) => onOp({ client: id }) : undefined} />}

      <div className="flex flex-col gap-2">
        <p className="text-[11px] text-ui-muted">Un visuel par axe coché, de 2 à 4.</p>
        {axes.map((a) => {
          const bad = a.on ? axisProblem(a, source, client) : null;
          const last = a.on && on.length <= AXES_MIN;
          return (
            <div key={a.key} className="grid grid-cols-[92px_1fr] items-start gap-x-2">
              <label className="flex items-center gap-1.5 pt-1.5" title={last ? "Deux axes au minimum" : AXES[a.key].hint}>
                <input type="checkbox" data-variations-axis={a.key} checked={a.on} disabled={locked || last} onChange={(e) => onOp?.({ edit: { axes: [{ key: a.key, on: e.target.checked }] } })} className="accent-[var(--ui-accent)]" /> {AXES[a.key].label}
              </label>
              <div>
                <input value={a.value} maxLength={AXIS_VALUE_MAX} aria-label={AXES[a.key].label} aria-invalid={!!bad} placeholder={AXES[a.key].hint} disabled={locked}
                  onChange={(e) => setTyped((t) => ({ ...t, [a.key]: e.target.value }))} onBlur={() => leave(a.key)} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                  className={`${field} ${bad ? "border-rose-400/70" : "border-ui-line"} ${a.on ? "" : "opacity-60"}`} />
                {bad && <p className="mt-0.5 text-[11px] text-rose-200">{bad}</p>}
              </div>
            </div>
          );
        })}
      </div>

      <div role="group" aria-label="Format" className="flex flex-wrap gap-1.5">
        {VARIATION_RATIOS.map((r) => <button key={r} type="button" data-variations-ratio={r} aria-pressed={doc.ratio === r} disabled={locked} onClick={() => onOp?.({ edit: { ratio: r } })} className={chip(doc.ratio === r)}>{RATIO_LABELS[r]}</button>)}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" data-variations-generate disabled={locked || !client || blocked || doc.unitUsd === null}
          onClick={(e) => { e.stopPropagation(); if (doc.unitUsd !== null) onOp?.({ generate: { batch: doc.batch, usd: batchUsd(doc.unitUsd, onAxes(doc).length) } }); }}
          className="inline-flex items-center gap-1.5 rounded-full bg-ui-accent px-3.5 py-1.5 text-[12px] font-medium text-ui-on-accent hover:brightness-110 disabled:opacity-40">
          {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />} {generateLabel(doc)}
        </button>
        {doc.unitUsd === null && <button type="button" disabled={locked} onClick={() => onOp?.({ edit: {} })} className="text-[11px] text-ui-accent-ink hover:text-ui-fg disabled:opacity-50">Redemander le prix</button>}
        <span className="text-[11px] text-ui-muted">{other ? "On s'inspire, on ne copie pas : vérifie avant de publier." : "Rien n'est lancé avant ce clic."}</span>
      </div>
    </div>
  );
}
