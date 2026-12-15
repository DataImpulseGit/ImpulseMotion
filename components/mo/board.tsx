"use client";

/**
 * The infinite board of Mo: pan with the wheel or by dragging the background,
 * zoom with ctrl/⌘ + wheel, a two-finger pinch or the buttons; cards are
 * dragged by their header (useCardDrag). Coordinates: world units = CSS px at
 * zoom 1; the view is a translate + scale.
 *
 * Gestures write the transform straight to the DOM and commit to React state
 * once per frame (wheel) or at the end (pan), so a board of thirty cards stays
 * smooth.
 */

import { useCallback, useEffect, useImperativeHandle, useRef, useState, forwardRef, type ReactNode } from "react";
import { boardKeysHeld } from "@/lib/mo/board-keys";
import { fitView, type Rect } from "@/lib/mo/geometry";
import { MAX_K, MIN_K, zoomedView, type View } from "@/lib/mo/board-api";

export type { View };
export interface BoardHandle {
  /** Fit the given rectangles (world) in the viewport; k clamped to [kMin, kMax]. */
  fit(rects: Rect[], padding?: number, opts?: { kMin?: number; kMax?: number }): void;
  /** Centre the viewport on a rectangle (world). */
  focus(rect: Rect): void;
  getView(): View;
  /** Put the camera there at once (k clamped), e.g. the page's camera of last time. */
  setView(v: View): void;
  /** Where the view is going (the end of the running animation), else where it is. */
  getTarget(): View;
  /** `live` = the DOM only, at each image of a gesture; `settle` = commit it; `glide` = go there smoothly. */
  moveTo(v: View, how: "live" | "settle" | "glide"): void;
  /** The board's left edge moved (a menu opened): the view follows at once, a running animation too. */
  shiftBy(dx: number): void;
  size(): { w: number; h: number };
  /** World coordinates of a point of the viewport (CSS px from its top-left corner). */
  toWorld(px: number, py: number): { x: number; y: number };
  /** World coordinates of the centre of the viewport. */
  center(): { x: number; y: number };
}

const DRAG_THRESHOLD = 4;

interface Props {
  children: ReactNode;
  /** Something drawn in world space under the cards (links). */
  underlay?: ReactNode;
  /** Something drawn in world space over the cards (alignment guides). */
  overlay?: ReactNode;
  onViewChange?: (v: View) => void;
  /** A click (no drag) on the empty background. */
  onBackgroundClick?: () => void;
  /** Files dropped on the board (from the desktop), with the world point of the drop. */
  onDropFiles?: (files: File[], world: { x: number; y: number }) => void;
  /** Files pasted (⌘V outside a text field), placed at the centre of the view. */
  onPasteFiles?: (files: File[], world: { x: number; y: number }) => void;
  /** The − and + buttons (so « annule » knows them). */
  onZoom: (factor: number) => void;
  className?: string;
}

const prefersReducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export const Board = forwardRef<BoardHandle, Props>(function Board({ children, underlay, overlay, onViewChange, onBackgroundClick, onDropFiles, onPasteFiles, onZoom, className }, ref) {
  const el = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 120, y: 120, k: 1 });
  const [dragOver, setDragOver] = useState(false);
  const dragDepth = useRef(0);
  const viewRef = useRef(view);
  const anim = useRef<number>(0);
  /** The running animation: kept apart from its closure so `shiftBy` can move both ends. */
  const travel = useRef<{ from: View; to: View } | null>(null);
  const label = useRef<HTMLSpanElement>(null);
  const commitRaf = useRef<number>(0);
  /** Active pointers on the background (one = pan, two = pinch). */
  const pointers = useRef<Map<number, { x: number; y: number }>>(new Map());
  const gesture = useRef<{ kind: "pan" | "pinch"; moved: boolean; sx: number; sy: number; ox: number; oy: number; dist?: number; k0?: number; mx?: number; my?: number } | null>(null);

  /** Writes the view to the DOM now; commits to React state now or at the next frame. */
  const applyView = useCallback((v: View, commit: "now" | "frame" | "none") => {
    viewRef.current = v;
    if (layer.current) layer.current.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.k})`;
    if (label.current) label.current.textContent = `${Math.round(v.k * 100)} %`;
    if (commit === "now") { cancelAnimationFrame(commitRaf.current); setView(v); }
    else if (commit === "frame" && !commitRaf.current) commitRaf.current = requestAnimationFrame(() => { commitRaf.current = 0; setView(viewRef.current); });
  }, []);

  const stopTravel = useCallback(() => { cancelAnimationFrame(anim.current); travel.current = null; }, []);

  const setViewAnimated = useCallback((target: View) => {
    stopTravel();
    if (prefersReducedMotion()) { applyView(target, "now"); return; }
    travel.current = { from: { ...viewRef.current }, to: target };
    const t0 = performance.now();
    const dur = 420;
    const step = (now: number) => {
      const way = travel.current; if (!way) return;
      const { from, to } = way;
      const p = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - p, 3);
      applyView({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k + (to.k - from.k) * e }, p < 1 ? "none" : "now");
      if (p >= 1) travel.current = null; else anim.current = requestAnimationFrame(step);
    };
    anim.current = requestAnimationFrame(step);
  }, [applyView, stopTravel]);

  const zoomAround = useCallback((k: number, px: number, py: number) => applyView(zoomedView(viewRef.current, k, px, py), "frame"), [applyView]);

  useImperativeHandle(ref, () => ({
    fit(rects, padding = 80, opts) {
      const host = el.current; if (!host) return;
      const v = fitView(rects, host.clientWidth, host.clientHeight, padding, opts?.kMin ?? MIN_K, opts?.kMax ?? 1);
      if (v) setViewAnimated(v);
    },
    focus(rect) {
      const host = el.current; if (!host) return;
      const v = fitView([rect], host.clientWidth, host.clientHeight, 100, MIN_K, 1);
      if (v) setViewAnimated({ ...v, y: v.y - 20 });
    },
    getView: () => viewRef.current,
    getTarget: () => travel.current?.to ?? viewRef.current,
    moveTo(v, how) { if (how === "glide") setViewAnimated(v); else { stopTravel(); applyView(v, how === "settle" ? "now" : "none"); } },
    shiftBy(dx) {
      const way = travel.current;
      if (way) travel.current = { from: { ...way.from, x: way.from.x + dx }, to: { ...way.to, x: way.to.x + dx } };
      applyView({ ...viewRef.current, x: viewRef.current.x + dx }, "now");
    },
    size: () => ({ w: el.current?.clientWidth ?? 0, h: el.current?.clientHeight ?? 0 }),
    setView(v) { stopTravel(); applyView({ x: v.x, y: v.y, k: Math.min(MAX_K, Math.max(MIN_K, v.k)) }, "now"); },
    toWorld: (px, py) => toWorld(px, py),
    center() { const host = el.current; return toWorld((host?.clientWidth ?? 0) / 2, (host?.clientHeight ?? 0) / 2); },
  }), [applyView, setViewAnimated, stopTravel]);

  function toWorld(px: number, py: number) { const v = viewRef.current; return { x: (px - v.x) / v.k, y: (py - v.y) / v.k }; }

  // ⌘V of a picture (outside a text field): the files land at the centre of the view.
  useEffect(() => {
    if (!onPasteFiles) return;
    const onPaste = (e: ClipboardEvent) => {
      if (boardKeysHeld()) return;
      const a = document.activeElement as HTMLElement | null;
      if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable)) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (!files.length) return;
      e.preventDefault();
      const host = el.current;
      onPasteFiles(files, toWorld((host?.clientWidth ?? 0) / 2 - 150, (host?.clientHeight ?? 0) / 2 - 190));
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [onPasteFiles]);

  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const onDragEnter = (e: React.DragEvent) => { if (!onDropFiles || !hasFiles(e)) return; e.preventDefault(); dragDepth.current += 1; setDragOver(true); };
  const onDragOver = (e: React.DragEvent) => { if (!onDropFiles || !hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; };
  const onDragLeave = (e: React.DragEvent) => { if (!onDropFiles || !hasFiles(e)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragOver(false); };
  const onDrop = (e: React.DragEvent) => {
    if (!onDropFiles) return;
    const files = Array.from(e.dataTransfer?.files ?? []);
    dragDepth.current = 0; setDragOver(false);
    if (!files.length) return;
    e.preventDefault();
    const host = el.current; if (!host) return;
    const rect = host.getBoundingClientRect();
    onDropFiles(files, toWorld(e.clientX - rect.left, e.clientY - rect.top));
  };

  useEffect(() => { onViewChange?.(view); }, [view, onViewChange]);
  useEffect(() => () => { cancelAnimationFrame(anim.current); cancelAnimationFrame(commitRaf.current); }, []);

  // Wheel: pan (shift = horizontal), or zoom around the pointer with ctrl/⌘ (trackpad pinch sends ctrlKey).
  useEffect(() => {
    const host = el.current; if (!host) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      stopTravel();
      // deltaMode 1 = lines (Firefox), 2 = pages.
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? host.clientHeight : 1;
      const dx = e.deltaX * unit, dy = e.deltaY * unit;
      const v = viewRef.current;
      if (e.ctrlKey || e.metaKey) {
        const rect = host.getBoundingClientRect();
        zoomAround(v.k * Math.exp(-dy * 0.0022), e.clientX - rect.left, e.clientY - rect.top);
      } else if (e.shiftKey && !dx) {
        applyView({ ...v, x: v.x - dy }, "frame");
      } else {
        applyView({ ...v, x: v.x - dx, y: v.y - dy }, "frame");
      }
    };
    host.addEventListener("wheel", onWheel, { passive: false });
    return () => host.removeEventListener("wheel", onWheel);
  }, [applyView, stopTravel, zoomAround]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as HTMLElement).closest("[data-card], button, a, input, select, textarea")) return;
    stopTravel();
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const v = viewRef.current;
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = { kind: "pinch", moved: true, sx: 0, sy: 0, ox: v.x, oy: v.y, dist: Math.hypot(a.x - b.x, a.y - b.y), k0: v.k, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    } else {
      gesture.current = { kind: "pan", moved: false, sx: e.clientX, sy: e.clientY, ox: v.x, oy: v.y };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const g = gesture.current; if (!g || !pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.kind === "pinch" && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const host = el.current; if (!host) return;
      const rect = host.getBoundingClientRect();
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const k = Math.min(MAX_K, Math.max(MIN_K, (g.k0 ?? 1) * (dist / Math.max(1, g.dist ?? 1))));
      const mx = (a.x + b.x) / 2 - rect.left, my = (a.y + b.y) / 2 - rect.top;
      // Zoom around the start midpoint, then follow the midpoint's travel.
      const px = (g.mx ?? 0) - rect.left, py = (g.my ?? 0) - rect.top;
      const x = px - (px - g.ox) * (k / (g.k0 ?? 1)) + (mx - px);
      const y = py - (py - g.oy) * (k / (g.k0 ?? 1)) + (my - py);
      applyView({ x, y, k }, "none");
      return;
    }
    if (g.kind === "pan") {
      const dx = e.clientX - g.sx, dy = e.clientY - g.sy;
      if (!g.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      g.moved = true;
      applyView({ ...viewRef.current, x: g.ox + dx, y: g.oy + dy }, "none");
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    const g = gesture.current;
    if (!g) return;
    if (pointers.current.size === 0) {
      gesture.current = null;
      if (!g.moved) onBackgroundClick?.();
      applyView(viewRef.current, "now");
    } else if (g.kind === "pinch") {
      // One finger left: continue as a pan from here.
      const [p] = [...pointers.current.values()];
      gesture.current = { kind: "pan", moved: true, sx: p.x, sy: p.y, ox: viewRef.current.x, oy: viewRef.current.y };
    }
  };

  return (
    // The caller positions and sizes the board (« absolute inset-0 »). No `relative` here: Tailwind emits
    // `.relative` after `.absolute`, so it won the position and the board, with no height of its own,
    // was a 0 px strip whose overflow hid every card.
    <div ref={el} data-board data-drag-over={dragOver ? "1" : undefined} className={`overflow-hidden touch-none select-none cursor-grab active:cursor-grabbing ${dragOver ? "ring-2 ring-inset ring-ui-accent/40" : ""} ${className ?? "relative w-full h-full"}`} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <div ref={layer} className="absolute left-0 top-0 origin-top-left will-change-transform" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
        {underlay}
        {children}
        {overlay}
      </div>
      {dragOver && <div className="absolute inset-x-0 top-14 flex justify-center pointer-events-none"><span className="rounded-full border border-ui-accent bg-ui-bg/90 px-4 py-1.5 text-xs text-ui-accent-ink">Lâche ici : visuel → Créas du client · PDF / Word → Briefs</span></div>}
      {/* Above the input bar, which would cover it on a window of ordinary width. */}
      <div className="absolute bottom-24 min-[1640px]:bottom-5 right-5 flex items-center gap-1 rounded-full border border-ui-line bg-black/50 backdrop-blur px-1.5 py-1 text-xs text-ui-fg2">
        <button type="button" onClick={() => onZoom(1 / 1.25)} className="w-7 h-7 rounded-full hover:bg-ui-raised" aria-label="Zoom arrière">−</button>
        {/* One text node: a live zoom writes it without a render (applyView). */}
        <span ref={label} className="tabular-nums w-11 text-center">{`${Math.round(view.k * 100)} %`}</span>
        <button type="button" onClick={() => onZoom(1.25)} className="w-7 h-7 rounded-full hover:bg-ui-raised" aria-label="Zoom avant">+</button>
      </div>
    </div>
  );
});

/**
 * Drag by a handle: world deltas (scaled by the view) once the pointer moved
 * 4 px; a plain click never calls onMove. onEnd says whether it moved.
 */
export function useCardDrag(
  getK: () => number,
  onMove: (dx: number, dy: number, e: React.PointerEvent) => void,
  onEnd?: (moved: boolean) => void,
  onStart?: (e: React.PointerEvent) => void,
) {
  const d = useRef<{ id: number; sx: number; sy: number; lx: number; ly: number; moving: boolean } | null>(null);
  const finish = (e: React.PointerEvent) => {
    const c = d.current; if (!c || c.id !== e.pointerId) return;
    d.current = null;
    try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); } catch { /* already released */ }
    onEnd?.(c.moving);
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest("button, a, input, textarea, select")) return;
      e.stopPropagation();
      d.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, moving: false };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const c = d.current; if (!c || c.id !== e.pointerId) return;
      if (!c.moving) {
        if (Math.hypot(e.clientX - c.sx, e.clientY - c.sy) < DRAG_THRESHOLD) return;
        c.moving = true;
        onStart?.(e);
      }
      const k = getK() || 1;
      onMove((e.clientX - c.lx) / k, (e.clientY - c.ly) / k, e);
      c.lx = e.clientX; c.ly = e.clientY;
    },
    onPointerUp: finish,
    onPointerCancel: finish,
    onLostPointerCapture: (e: React.PointerEvent) => { if (d.current?.id === e.pointerId) finish(e); },
  };
}
