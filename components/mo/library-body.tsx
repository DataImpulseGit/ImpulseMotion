"use client";

/**
 * Body of a card coming from Meta's Ad Library (lib/mo/library.ts): the
 * filters, then one section per brand with its age, its own failure and its
 * own « Relancer ». The filters only hide: nothing is read again for them.
 */

import { Loader2, RotateCcw } from "lucide-react";
import type { CardBusy } from "@/components/mo/card";
import type { CreativeAction } from "@/components/mo/card-actions";
import { Creatives } from "@/components/mo/creatives-grid";
import type { CreativeOp } from "@/components/mo/use-creatives";
import { LIBRARY_AGES, ageLabel, librarySections, sectionNote, type LibraryCard, type LibraryMedia } from "@/lib/mo/library";

const MEDIA: Array<[LibraryMedia, string]> = [["all", "Tout"], ["image", "Images"], ["video", "Vidéos"]];
const chip = (on: boolean) => `rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${on ? "border-ui-accent bg-ui-accent-soft text-ui-accent-ink" : "border-ui-line bg-ui-raised text-ui-fg2 hover:text-ui-fg"}`;
const link = "inline-flex items-center gap-1 text-[11px] text-ui-accent-ink hover:text-ui-fg disabled:opacity-50";

export function LibraryBody({ card, width, selected, busy, onOp, onAction, onHover }: { card: LibraryCard; width: number; selected: boolean; busy: CardBusy; onOp?: (op: CreativeOp) => void; onAction?: (index: number, action: CreativeAction) => void; onHover?: (index: number | null) => void }) {
  const { library } = card;
  const sections = librarySections(card);
  const ages = [...new Set([...LIBRARY_AGES, library.minDays])].sort((a, b) => a - b);
  const hidden = sections.reduce((n, s) => n + s.matching - s.shown.length, 0);
  const several = sections.length > 1;
  return (
    <div className="flex flex-col gap-3" onPointerDown={(e) => e.stopPropagation()}>
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <span role="group" aria-label="Format" className="flex flex-wrap gap-1">
            {MEDIA.map(([v, label]) => <button key={v} type="button" data-library-media={v} aria-pressed={library.media === v} disabled={!onOp} onClick={() => onOp?.({ view: { media: v } })} className={chip(library.media === v)}>{label}</button>)}
          </span>
          <span className="mx-1 h-4 w-px bg-ui-line" aria-hidden />
          <span role="group" aria-label="Ancienneté" className="flex flex-wrap gap-1">
            {ages.map((d) => <button key={d} type="button" data-library-age={d} aria-pressed={library.minDays === d} disabled={!onOp} onClick={() => onOp?.({ view: { minDays: d } })} className={chip(library.minDays === d)}>{d ? `Plus de ${d} j` : "Toutes les dates"}</button>)}
          </span>
        </div>
        <p className="text-[11px] text-ui-muted">Les plus anciennes d&apos;abord. Une pub qui dure marche souvent. Meta ne donne pas ses résultats.</p>
      </div>
      {sections.map((s) => {
        const { brand } = s;
        const note = sectionNote(s, library);
        const reading = busy === `library:${brand.name}`;
        const again = () => onOp?.({ read: { brand: brand.name } });
        return (
          <section key={brand.name} data-library-brand={brand.name} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <h3 className="text-[12px] font-medium">{brand.name}</h3>
              {!brand.error && <span className="text-[11px] text-ui-muted tabular-nums">{s.matching} pub{s.matching > 1 ? "s" : ""}{brand.past ? ", passées comprises" : ""}{brand.at ? ` · ${ageLabel(brand.at)}` : ""}{brand.refreshing ? " · je relis en même temps" : ""}</span>}
              {!brand.error && <button type="button" onClick={again} disabled={!onOp || reading} className={`ml-auto ${link}`}>{reading ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />} Relancer</button>}
            </div>
            {brand.kept && <p className="text-[11px] text-ui-fg2">Meta n&apos;a pas répondu à l&apos;instant : voici la lecture d&apos;avant.</p>}
            {note && (
              <div className={`flex flex-wrap items-center gap-2 text-[12px] ${brand.error ? "text-rose-200" : "text-ui-fg2"}`}>
                <span>{note}</span>
                {brand.error && <button type="button" onClick={again} disabled={!onOp || reading} className={link}>{reading ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />} Réessayer</button>}
                {!brand.error && !brand.count && !brand.past && <button type="button" onClick={() => onOp?.({ read: { brand: brand.name, past: true } })} disabled={!onOp || reading} className={link}>{reading && <Loader2 className="w-3 h-3 animate-spin" />} Voir les pubs passées</button>}
              </div>
            )}
            {s.shown.length > 0 && (
              <Creatives cardId={card.id} items={card.items} only={s.shown} solo={!several} width={width} selected={selected} busy={busy} onAction={onAction} onHover={onHover}
                gone={<span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-ui-raised text-[11px] text-ui-fg2">Image expirée<button type="button" onClick={(e) => { e.stopPropagation(); again(); }} disabled={!onOp || reading} className={link}>{reading ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />} Relancer</button></span>} />
            )}
          </section>
        );
      })}
      {(hidden > 0 || library.more) && <button type="button" data-library-more disabled={!onOp} onClick={() => onOp?.({ view: { more: !library.more } })} className={`self-start ${chip(false)}`}>{library.more ? "Voir moins" : `Voir les ${hidden} autres`}</button>}
    </div>
  );
}
