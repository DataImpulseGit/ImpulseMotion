"use client";

/**
 * The handle stuck to each side of Mo's board: « Pages » on the left,
 * « Journal » on the right. Always there, at mid-height, menu open or closed
 * (the chevron says which way it goes), so the menus are never lost. 24 px to
 * see, 32 to click. It sits on the outer edge of the open menu.
 */

import { ChevronLeft, ChevronRight } from "lucide-react";

const SIDES = {
  left: { name: "Pages", open: "Afficher les pages (M : les deux menus)", close: "Cacher les pages (M : les deux menus)" },
  right: { name: "Journal", open: "Afficher le journal (M : les deux menus)", close: "Cacher le journal (M : les deux menus)" },
} as const;

export function EdgeHandle({ side, open, offset, quiet, onToggle }: { side: "left" | "right"; open: boolean; /** px from the edge of the window (width of the open menu). */ offset: number; /** Full screen: discreet until it is wanted. */ quiet: boolean; onToggle: () => void }) {
  const t = SIDES[side];
  const Chevron = (side === "left") === open ? ChevronLeft : ChevronRight;
  return (
    <button type="button" data-rail-toggle={side} onClick={onToggle} aria-expanded={open} aria-controls={`mo-rail-${side}`} aria-label={open ? t.close : t.open} title={open ? t.close : t.open}
      className={`group absolute top-1/2 -translate-y-1/2 z-20 w-8 h-[88px] flex pointer-events-auto outline-none transition-opacity ${side === "left" ? "justify-start" : "justify-end"} ${quiet && !open ? "opacity-40 hover:opacity-100 focus-visible:opacity-100" : ""}`}
      style={{ [side]: offset }}>
      <span className={`w-6 h-full flex flex-col items-center justify-center gap-1.5 border border-ui-line bg-ui-bg/85 backdrop-blur text-ui-fg2 group-hover:text-ui-fg group-hover:bg-ui-raised group-focus-visible:ring-2 group-focus-visible:ring-ui-accent ${side === "left" ? "rounded-r-lg border-l-0" : "rounded-l-lg border-r-0"}`}>
        <Chevron className="w-3.5 h-3.5 shrink-0" />
        <span className="text-[11px] leading-none" style={{ writingMode: "vertical-rl", ...(side === "left" ? { transform: "rotate(180deg)" } : {}) }}>{t.name}</span>
      </span>
    </button>
  );
}
