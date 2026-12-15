"use client";

/**
 * The visuals of a creatives card: picture, name, figures, the hover toolbar
 * and its keys. Used by the card itself, by each section of a library card
 * and by the results of a Variations card.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Image as ImageIcon } from "lucide-react";
import { CardActions, VerdictBadge, actionForKey, actionsFor, type CreativeAction } from "@/components/mo/card-actions";
import type { CardBusy } from "@/components/mo/card";
import { boardKeysHeld } from "@/lib/mo/board-keys";
import { creativeCols } from "@/lib/mo/card-edit";
import { tonesOf } from "@/lib/mo/highlight";
import type { MoCard } from "@/lib/mo/model";

const TONE = { good: "bg-emerald-500/25 text-emerald-300", mid: "bg-amber-500/20 text-amber-300", bad: "bg-rose-500/25 text-rose-300" } as const;
const TONE_TITLE = { good: "Parmi les meilleurs de cette carte", mid: "Dans la moyenne de cette carte", bad: "Parmi les moins bons de cette carte" } as const;

/** What a dragged creative carries (dropped into a monthly card, components/mo/monthly-card.tsx). */
export const CREATIVE_DRAG_TYPE = "application/x-mo-creative";

export function CreativeImage({ src, alt, ratio = "aspect-[4/5]", gone }: { src: string; alt: string; ratio?: string; /** What to show when the picture no longer loads (a Meta link expired). */ gone?: ReactNode }) {
  const [state, setState] = useState<"loading" | "ok" | "error">("loading");
  // Our own files and local previews (blob:, data:) load as they are; a platform picture goes through the proxy.
  const url = /^(\/|blob:|data:)/.test(src) ? src : `/api/media/proxy-image?url=${encodeURIComponent(src)}`;
  return (
    <div className={`${ratio} bg-black/50 flex items-center justify-center relative overflow-hidden`}>
      {state === "loading" && <div className="absolute inset-0 animate-pulse bg-ui-raised" />}
      {state === "error" ? gone ?? <ImageIcon className="w-6 h-6 text-ui-muted" /> : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={alt} className={`w-full h-full object-cover transition-opacity ${state === "ok" ? "opacity-100" : "opacity-0"}`} loading="lazy" onLoad={() => setState("ok")} onError={() => setState("error")} />
      )}
    </div>
  );
}

export const isTyping = () => { const el = document.activeElement as HTMLElement | null; return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable); };

/** The visuals of a card. `only` = the places shown (a section of a library card); the others keep their number. */
export function Creatives({ cardId, items, only, solo = true, cols: wanted, width, selected, busy, onAction, onHover, gone }: { cols?: number; only?: number[]; /** The only grid of its card: a key acts on its single visual without pointing at it. */ solo?: boolean; gone?: ReactNode; cardId: string; items: Extract<MoCard, { type: "creatives" }>["items"]; width: number; selected: boolean; busy: CardBusy; onAction?: (index: number, action: CreativeAction) => void; onHover?: (index: number | null) => void }) {
  const cols = creativeCols(width, wanted);
  const tones = useMemo(() => tonesOf(items), [items]);
  const places = only ?? items.map((_, i) => i);
  const single = solo && places.length === 1 ? places[0] : null;
  const [hot, setHot] = useState<number | null>(null);
  const hotRef = useRef<number | null>(null);
  const setHover = (i: number | null) => { hotRef.current = i; setHot(i); onHover?.(i); };
  // G / X / P on the selected card act on the visual the pointer or the focus is on (the only one when there is one).
  useEffect(() => {
    if (!selected || !onAction) return;
    const onKey = (e: KeyboardEvent) => {
      if (boardKeysHeld() || isTyping() || e.metaKey || e.ctrlKey || e.altKey) return;
      const a = actionForKey(e.key);
      if (!a) return;
      const i = hotRef.current ?? single;
      if (i === null || !items[i] || !actionsFor(items[i]).includes(a)) return;
      e.preventDefault(); e.stopPropagation();
      onAction(i, a);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [selected, onAction, items, single]);
  const busyOf = (i: number): CreativeAction | null => { const m = busy?.match(/^item:(\d+):(\w+)$/); return m && Number(m[1]) === i ? (m[2] as CreativeAction) : null; };
  return (
    <div className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {places.filter((i) => items[i]).map((i) => [items[i], i] as const).map(([it, i]) => (
        <div key={it.adId ?? it.assetId ?? i} data-item={i} data-item-verdict={it.verdict ?? undefined} tabIndex={onAction ? 0 : undefined}
          // A visual can be dragged into a monthly card (components/mo/monthly-card.tsx): it carries its card and its place, nothing else.
          draggable onDragStart={(e) => { e.stopPropagation(); e.dataTransfer.setData(CREATIVE_DRAG_TYPE, JSON.stringify({ cardId, index: i })); e.dataTransfer.setData("text/plain", it.name); e.dataTransfer.effectAllowed = "copy"; }}
          onMouseEnter={() => setHover(i)} onMouseLeave={() => { if (hotRef.current === i) setHover(null); }} onFocus={() => setHover(i)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null) && hotRef.current === i) setHover(null); }}
          className={`group relative rounded-xl overflow-hidden border bg-ui-raised outline-none focus-visible:ring-2 focus-visible:ring-ui-accent/40 ${it.verdict === "keep" ? "border-emerald-400/40" : it.verdict === "cut" ? "border-ui-line opacity-60" : hot === i && selected ? "border-ui-accent" : "border-ui-line"}`}>
          <div className="relative">
            {it.image ? <CreativeImage key={it.image} src={it.image} alt={it.name} gone={gone} /> : <div className="aspect-[4/5] bg-black/50 flex items-center justify-center"><ImageIcon className="w-6 h-6 text-ui-muted" /></div>}
            <VerdictBadge verdict={it.verdict} />
            {onAction && <CardActions item={it} busy={busyOf(i)} onAction={(a) => onAction(i, a)} />}
          </div>
          <div className="px-2.5 py-2">
            <div className="text-[12px] font-medium truncate" title={it.name}>{it.link ? <a href={it.link} target="_blank" rel="noreferrer" className="hover:underline" onClick={(e) => e.stopPropagation()}>{it.name}</a> : it.name}</div>
            <div className="mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5">
              {Object.entries(it.metrics).map(([k, v]) => <span key={k} className={`text-[11px] text-ui-fg2 truncate ${k === "En ligne" || k === "Lancée" ? "col-span-2" : ""}`}><span className="text-ui-muted">{k}</span> <span data-tone={tones[i]?.[k]} title={tones[i]?.[k] && TONE_TITLE[tones[i][k]]} className={`tabular-nums font-medium ${tones[i]?.[k] ? `rounded px-1 ${TONE[tones[i][k]]}` : ""}`}>{v}</span></span>)}
            </div>
            {it.note && <div className="text-[11px] text-ui-accent-ink mt-1 line-clamp-2">{it.note}</div>}
          </div>
        </div>
      ))}
    </div>
  );
}
