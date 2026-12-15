/**
 * The board of Mo as one small API (spec v3 F2): what a command, a button, a
 * key or a hand may do to the cards and to the view. One implementation for
 * all of them, so « élargis » said out loud and an edge pulled by hand obey
 * the same grid, the same limits, the same « Annuler ».
 *
 * No browser and no React here: the page hands in its state and its DOM
 * (`BoardHost`, plugged by components/mo/use-board-api.ts), so the whole
 * behaviour is unit-tested. Two rhythms: a command writes once and is saved; a
 * continuous gesture (`grab`, `live` views) writes to the DOM at each image and
 * is saved when it is let go.
 */

import { creativesGrid } from "@/lib/mo/card-edit";
import { CARD_SIZES, COL_GAP, ROW_GAP, creativesHeight, type MoCard, type MoCardPatch } from "@/lib/mo/model";
import { FRAME_FOLDED_H, FRAME_HEADER, frameChildren, frameForMovedCard, grownFrame, isFrame, moveFrameChildren, type ArrangeLayout, type MoFrame } from "@/lib/mo/frames";
import { layoutChanges } from "@/lib/mo/board-layout";
import type { MoLayout } from "@/lib/mo/layout-spec";
import { GRID, SNAP_SCREEN_PX, arrangeCards, fitView, rectOf, resizeRect, snapMove, type Guide, type HandleDir, type Rect } from "@/lib/mo/geometry";

export interface View { x: number; y: number; k: number }
/** Zoom bounds of the board. */
export const MIN_K = 0.2, MAX_K = 2.2;
export const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));

export type Axis = "x" | "y" | "both";
export type Side = "left" | "right" | "both";
export interface Rails { left: boolean; right: boolean }
export type Changes = Map<string, MoCardPatch>;
export interface Size { w: number; h: number }

// ── Pure geometry ────────────────────────────────────────────────────────────

/** Room kept (screen px) around what must stay visible: the bar above, the composer below. */
export const SAFE = { top: 60, right: 24, bottom: 130, left: 24 };
/** One « pousse à droite » (screen px). */
export const PUSH_PX = 200;
export const FIT_PADDING = 90;
/** « Montre-la en gros » may go past 100 %. */
export const FOCUS_MAX_K = 1.6;

/** The same world point stays under (px, py) while the zoom changes. */
export const zoomedView = (v: View, k: number, px: number, py: number): View => { const kk = clampK(k); return { k: kk, x: px - (px - v.x) * (kk / v.k), y: py - (py - v.y) * (kk / v.k) }; };

/** The board starts further right (a menu opened) or left: the cards stay where they are on the screen. */
export const compensatedView = (v: View, leftBefore: number, leftAfter: number): View => ({ ...v, x: v.x - (leftAfter - leftBefore) });

/** The part of the world that is really visible. */
export function visibleRect(v: View, size: Size): Rect {
  return { x: (SAFE.left - v.x) / v.k, y: (SAFE.top - v.y) / v.k, w: Math.max(1, size.w - SAFE.left - SAFE.right) / v.k, h: Math.max(1, size.h - SAFE.top - SAFE.bottom) / v.k };
}

/** The view moved just enough to show the rect; the same object when it already shows; zoomed out when it is too big. */
export function viewShowing(v: View, size: Size, r: Rect): View {
  const z = visibleRect(v, size);
  if (r.w > z.w + 1 || r.h > z.h + 1) return fitView([r], size.w, size.h, FIT_PADDING, MIN_K, v.k) ?? v;
  const dx = r.x < z.x ? z.x - r.x : Math.min(0, z.x + z.w - r.x - r.w);
  const dy = r.y < z.y ? z.y - r.y : Math.min(0, z.y + z.h - r.y - r.h);
  return Math.abs(dx) < 1 && Math.abs(dy) < 1 ? v : { ...v, x: v.x + dx * v.k, y: v.y + dy * v.k };
}

const READABLE = 0.55;
/** What an answer brought: whole, between the bar above and what Mo says below, at most a little larger than life. */
export function shownView(rects: Rect[], size: Size): View | null {
  const above = 64, below = 210, h = Math.max(200, size.h - above - below);
  const v = fitView(rects, size.w, h, 24, MIN_K, 1.25);
  if (!v) return null;
  if (v.k >= READABLE) return { ...v, y: v.y + above };
  // Too tall to be read whole: its top, at a size that can be read (the hand or the mouse slides down the board).
  const x0 = Math.min(...rects.map((r) => r.x)), x1 = Math.max(...rects.map((r) => r.x + r.w)), y0 = Math.min(...rects.map((r) => r.y));
  const k = Math.max(v.k, Math.min(READABLE, (size.w - 48) / (x1 - x0)));
  return { k, x: size.w / 2 - ((x0 + x1) / 2) * k, y: above + 24 - y0 * k };
}

/** Every card across the width (or the height) of the screen; the other axis starts at the top (left) when it does not fit. */
export function viewAcross(rects: Rect[], size: Size, axis: "x" | "y"): View | null {
  if (!rects.length) return null;
  const x0 = Math.min(...rects.map((r) => r.x)), y0 = Math.min(...rects.map((r) => r.y));
  const w = Math.max(1, Math.max(...rects.map((r) => r.x + r.w)) - x0), h = Math.max(1, Math.max(...rects.map((r) => r.y + r.h)) - y0);
  const k = clampK(axis === "x" ? (size.w - SAFE.left - SAFE.right) / w : (size.h - SAFE.top - SAFE.bottom) / h);
  const place = (total: number, before: number, after: number, start: number, len: number) => (len * k <= total - before - after ? before + (total - before - after - len * k) / 2 : before) - start * k;
  return { k, x: place(size.w, SAFE.left, SAFE.right, x0, w), y: place(size.h, SAFE.top, SAFE.bottom, y0, h) };
}

const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;

/**
 * One rect grew along an axis: those it would now cover are pushed along the
 * same axis, and push the next ones in turn. Returns how far each one goes.
 * What already overlapped, and what is clear of it, does not move.
 */
export function pushAside(items: Array<{ id: string; r: Rect }>, grown: { id: string; before: Rect; after: Rect }, axis: "x" | "y"): Map<string, number> {
  const [p, l, q, m] = axis === "x" ? (["x", "w", "y", "h"] as const) : (["y", "h", "x", "w"] as const);
  const gap = axis === "x" ? COL_GAP : ROW_GAP;
  const out = new Map<string, number>();
  const pushers = [{ before: grown.before, after: grown.after }];
  // A pusher always ends before what it pushes starts: one pass, in order.
  for (const o of items.filter((i) => i.id !== grown.id).sort((a, b) => a.r[p] - b.r[p])) {
    let at = o.r[p];
    for (const s of pushers) {
      const room = o.r[p] - (s.before[p] + s.before[l]);
      if (room < -1 || !overlaps(s.after[q], s.after[q] + s.after[m], o.r[q], o.r[q] + o.r[m])) continue;
      const end = s.after[p] + s.after[l];
      if (at < end + Math.max(0, Math.min(room, GRID))) at = Math.round(end + Math.max(GRID, Math.min(room, gap)));
    }
    if (at > o.r[p]) { out.set(o.id, at - o.r[p]); pushers.push({ before: o.r, after: { ...o.r, [p]: at } }); }
  }
  return out;
}

const fullRect = (c: MoCard): Rect => ({ x: c.x, y: c.y, w: c.w, h: c.h ?? CARD_SIZES[c.type].h });
const withChanges = (cards: MoCard[], changes: Changes): MoCard[] => cards.map((c) => { const p = changes.get(c.id); return p ? patched(c, p) : c; });
/** The card once the patch is applied (`frame: null` = out of its frame). */
export function patched(c: MoCard, p: MoCardPatch): MoCard {
  const { frame, removed: _r, cols, ...rest } = p; void _r;
  return { ...c, ...rest, ...(cols === undefined ? {} : { cols: cols ?? undefined }), ...(frame === undefined ? {} : { frame: frame ?? undefined }) } as MoCard;
}

export type Amount = { factor: number } | { size: number };
export type Limit = "max" | "min" | null;

/**
 * A card made wider (x), taller (y) or both, its top left corner fixed, on the
 * grid and within the limits of its type. The neighbours it would cover are
 * pushed, its frame grows, and what the frame would cover is pushed too.
 * Returns every card that changes, and the limit hit when nothing could.
 */
export function resizedCards(cards: MoCard[], id: string, axis: Axis, by: Amount): { changes: Changes; limit: Limit } {
  const changes: Changes = new Map();
  const set = (cid: string, p: MoCardPatch) => changes.set(cid, { ...changes.get(cid), ...p });
  const now = () => withChanges(cards, changes);
  const card = cards.find((c) => c.id === id);
  if (!card) return { changes, limit: null };
  const start = fullRect(card);
  let limit: Limit = null, changed = false;

  for (const a of axis === "both" ? (["x", "y"] as const) : [axis]) {
    const dim = a === "x" ? "w" : "h";
    const wanted = "factor" in by ? start[dim] * by.factor : by.size;
    const r = resizeRect(start, a === "x" ? "e" : "s", wanted - start.w, wanted - start.h, card.type);
    const next = r[dim];
    // Only the axis asked: resizeRect also brings the other one within the limits.
    if (next === start[dim]) { limit = wanted >= start[dim] ? "max" : "min"; if (!(a === "y" && card.minimized)) continue; }
    changed = true;
    const before = rectOf(now().find((c) => c.id === id)!);
    // A folded card shows no height: it opens.
    set(id, { [dim]: next, ...(a === "y" && card.minimized ? { minimized: false } : {}) });
    const after = rectOf(now().find((c) => c.id === id)!);
    const frame = card.frame ? cards.find((c): c is MoFrame => c.id === card.frame && isFrame(c)) : undefined;
    if (frame) {
      const kids = frameChildren(now(), frame.id);
      for (const [kid, d] of pushAside(kids.map((c) => ({ id: c.id, r: rectOf(c) })), { id, before, after }, a)) { const k = kids.find((c) => c.id === kid)!; set(kid, a === "x" ? { x: k.x + d } : { y: k.y + d }); }
      const f = now().find((c) => c.id === frame.id) as MoFrame;
      const grown = grownFrame(f, frameChildren(now(), f.id));
      if (grown !== f) { const was = rectOf(f); set(f.id, { w: grown.w, h: grown.h }); pushTop(f.id, was, rectOf(grown), a); }
    } else pushTop(id, before, after, a);
  }
  return { changes, limit: changed ? null : limit };

  /** Frames and free cards, side by side on the board; a frame goes with its cards. */
  function pushTop(gid: string, before: Rect, after: Rect, a: "x" | "y") {
    const all = now();
    const frameIds = new Set(all.filter(isFrame).map((f) => f.id));
    const top = all.filter((c) => !(c.frame && frameIds.has(c.frame)));
    for (const [oid, d] of pushAside(top.map((c) => ({ id: c.id, r: rectOf(c) })), { id: gid, before, after }, a)) {
      const o = all.find((c) => c.id === oid)!;
      for (const c of isFrame(o) ? [o, ...frameChildren(all, o.id)] : [o]) set(c.id, a === "x" ? { x: c.x + d } : { y: c.y + d });
    }
  }
}

/** Cards moved together by a delta: a frame takes its cards along, a card joins or leaves the frame it lands on. */
export function movedCards(cards: MoCard[], ids: string[], dx: number, dy: number): Changes {
  const changes: Changes = new Map();
  if (!dx && !dy) return changes;
  const moving = cards.filter((c) => ids.includes(c.id));
  const framesMoved = moving.filter(isFrame);
  for (const f of framesMoved) { changes.set(f.id, { x: Math.round(f.x + dx), y: Math.round(f.y + dy) }); for (const [kid, p] of moveFrameChildren(cards, f.id, dx, dy)) changes.set(kid, p); }
  for (const c of moving) {
    if (changes.has(c.id)) continue;
    const at = { x: Math.round(c.x + dx), y: Math.round(c.y + dy) };
    const frame = frameForMovedCard(cards, { ...c, ...at });
    changes.set(c.id, { ...at, ...((frame ?? undefined) !== c.frame ? { frame } : {}) });
  }
  return changes;
}

export interface Spot { x?: "start" | "center" | "end"; y?: "start" | "center" | "end" }
/** How far a group goes to reach an edge (or the middle) of what is visible. */
export function deltaToSpot(r: Rect, zone: Rect, spot: Spot): { dx: number; dy: number } {
  const to = (want: Spot["x"], at: number, len: number, z0: number, zl: number) => (!want ? 0 : (want === "start" || len > zl ? z0 : want === "end" ? z0 + zl - len : z0 + (zl - len) / 2) - at);
  return { dx: Math.round(to(spot.x, r.x, r.w, zone.x, zone.w)), dy: Math.round(to(spot.y, r.y, r.h, zone.y, zone.h)) };
}

export const unionRect = (rects: Rect[]): Rect => { const x = Math.min(...rects.map((r) => r.x)), y = Math.min(...rects.map((r) => r.y)); return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y }; };

/** Cards one can see (those of a folded frame are hidden). */
export const shownCards = (cards: MoCard[]): MoCard[] => { const folded = new Set(cards.filter((c) => isFrame(c) && c.minimized).map((c) => c.id)); return cards.filter((c) => !(c.frame && folded.has(c.frame))); };

/** Row by row, left to right: « la deuxième carte ». */
export const readingOrder = (cards: MoCard[]): MoCard[] => [...cards].sort((a, b) => Math.round(a.y / 200) - Math.round(b.y / 200) || a.x - b.x);

// ── Which card ───────────────────────────────────────────────────────────────

export const HOVER_MS = 5_000;
export const LAST_COMMAND_MS = 60_000;

export interface Aim {
  cards: MoCard[];
  selected: string[];
  /** The card last under the mouse or the hand, and when. */
  hovered: { id: string; at: number } | null;
  /** The cards of the last command, and when. */
  last: { ids: string[]; at: number } | null;
  /** Middle of the view (world). */
  center: { x: number; y: number };
  now: number;
}

/**
 * The card an order is about when several could be: the selection, the one
 * under the mouse or the hand (5 s), the one of the last command (60 s), the
 * last one laid, the nearest to the middle. `among` = the cards that answer to
 * the name said. `strict` (closing) stops before guessing: empty = ask.
 */
export function aimAt(a: Aim, opts: { among?: string[]; strict?: boolean } = {}): string[] {
  const shown = shownCards(a.cards);
  const pool = opts.among ? shown.filter((c) => opts.among!.includes(c.id)) : shown;
  const ids = new Set(pool.map((c) => c.id));
  if (opts.among && pool.length === 1) return [pool[0].id];
  const selected = a.selected.filter((id) => ids.has(id));
  if (selected.length) return selected;
  if (a.hovered && a.now - a.hovered.at < HOVER_MS && ids.has(a.hovered.id)) return [a.hovered.id];
  const last = a.last && a.now - a.last.at < LAST_COMMAND_MS ? a.last.ids.filter((id) => ids.has(id)) : [];
  if (last.length) return last;
  if (opts.strict) return [];
  // A frame is only meant when it is named.
  const cards = opts.among ? pool : pool.filter((c) => !isFrame(c));
  if (!cards.length) return [];
  const newest = cards.reduce((m, c) => (c.at > m ? c.at : m), "");
  if (newest) return [cards.filter((c) => c.at === newest).at(-1)!.id];
  const far = (c: MoCard) => { const r = rectOf(c); return Math.hypot(r.x + r.w / 2 - a.center.x, r.y + r.h / 2 - a.center.y); };
  return [cards.reduce((m, c) => (far(c) < far(m) ? c : m)).id];
}

// ── The API ──────────────────────────────────────────────────────────────────

export interface BoardHost {
  cards(): MoCard[];
  /** Applies and saves; `cards()` answers with them at once. `glide` = a short transition. */
  place(changes: Changes, opts: { glide: boolean }): void;
  /** Writes positions to the DOM only (a gesture in progress). */
  draw(rects: Map<string, Rect>): void;
  /** Takes cards off the board, with its few seconds of « Annuler ». */
  remove(ids: string[]): void;
  /** Puts these back; false when it is too late. */
  restore(ids: string[]): boolean;
  selection(): string[];
  select(ids: string[]): void;
  /** Where the view is, or is going. */
  view(): View;
  /** `live` writes to the DOM only, `settle` commits, `glide` goes there smoothly. */
  setView(v: View, how: "live" | "settle" | "glide"): void;
  size(): Size;
  rails(): Rails;
  setRails(r: Rails): void;
  big(): boolean;
  setBig(on: boolean): void;
  now(): number;
}

/** A card held by the mouse or a hand: deltas in world px, since the last call. Nothing is saved before `drop`. */
export interface Grab {
  readonly id: string;
  move(dx: number, dy: number, free?: boolean): { rect: Rect; guides: Guide[] };
  stretch(dir: HandleDir, dx: number, dy: number, free?: boolean): Rect;
  /** Lets go: true when the card changed. */
  drop(): boolean;
  /** Back where it was. */
  cancel(): void;
}

export interface BoardApi {
  // Reading
  cards(): MoCard[];
  selection(): string[];
  view(): View;
  toWorld(px: number, py: number): { x: number; y: number };
  /** The topmost card under a world point (a frame by its header only), else the nearest within `slop` screen px. */
  cardAt(x: number, y: number, slop?: number): string | null;
  /** The mouse or the hand is over this card. */
  aim(id: string): void;
  /** The cards an order is about (see `aimAt`). */
  target(opts?: { among?: string[]; strict?: boolean }): string[];
  // Cards
  select(ids: string[], additive?: boolean): void;
  move(ids: string[], dx: number, dy: number): boolean;
  moveTo(ids: string[], spot: Spot): boolean;
  resize(ids: string[], axis: Axis, by: Amount): Limit;
  close(ids: string[]): void;
  focus(ids: string[]): void;
  /** `draw` replaces the host's: the mouse also updates React, a hand does not. */
  grab(id: string, draw?: (rects: Map<string, Rect>) => void): Grab | null;
  // View
  zoomBy(factor: number, at?: { x: number; y: number }): boolean;
  zoomTo(k: number, opts?: { at?: { x: number; y: number }; live?: boolean }): boolean;
  panBy(dx: number, dy: number, live?: boolean): void;
  /** The end of a `live` gesture on the view. */
  settle(): void;
  fitAll(): void;
  /** Every card across the width or the height of the screen. */
  fitAcross(axis: "x" | "y"): void;
  // Space
  /** The card takes the size its content needs (no scrolling in a card); its neighbours make room. Not a step of « Annuler ». */
  fitContent(id: string, need: { w?: number; h?: number }): void;
  /** So many visuals side by side. */
  setCols(ids: string[], cols: { cols: number } | { rows: number }): boolean;
  /** The cards just laid, whole and as large as they can be, above the composer. */
  show(ids: string[]): void;
  arrange(layout?: ArrangeLayout): void;
  /** The cards laid as Mo was asked; false when nothing moves. */
  layOut(layout: MoLayout): boolean;
  rails(): Rails;
  setRail(side: Side, open: boolean): void;
  isFullscreen(): boolean;
  setFullscreen(on: boolean): void;
  // Undo
  /** `late` = a closed card that can no longer come back. */
  undo(): "done" | "late" | null;
  /** When the last thing that can be undone was done. */
  changedAt(): number | null;
  /** Everything done inside counts as one for « Annuler ». */
  together(fn: () => void): void;
  /** The cards an order just acted on (« encore », and the next order without a name). */
  remember(ids: string[]): void;
  /** Another page: nothing of the previous one can be undone here. */
  reset(): void;
  /** A menu moved the left edge of the board: the views kept for « Annuler » follow. */
  shifted(dx: number): void;
}

export const UNDO_MAX = 20;
/** Arrow keys held: one « Annuler » for the whole run. */
const NUDGE_MS = 800;

interface Step { at: number; places?: Map<string, MoCardPatch>; view?: { before: View; after: View; /** The view only followed the cards. */ side: boolean }; selection?: string[]; rails?: Rails; big?: boolean; closed?: string[]; nudge?: string }
const sameView = (a: View, b: View) => Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.k - b.k) < 0.001;

export function createBoardApi(host: BoardHost): BoardApi {
  let steps: Step[] = [];
  let group: Step | null = null;
  let hovered: Aim["hovered"] = null;
  let last: Aim["last"] = null;
  /** Where the view was when a live gesture started. */
  let liveFrom: View | null = null;

  const record = (s: Omit<Step, "at">) => {
    const at = host.now();
    const into = group ?? (s.nudge && steps.at(-1)?.nudge === s.nudge && at - steps.at(-1)!.at < NUDGE_MS ? steps.at(-1)! : null);
    if (!into) { steps = [...steps, { ...s, at }].slice(-UNDO_MAX); return; }
    into.at = at;
    if (s.places) { const was = into.places ?? new Map<string, MoCardPatch>(); for (const [id, p] of s.places) if (!was.has(id)) was.set(id, p); into.places = was; }
    if (s.view) into.view = into.view ? { before: into.view.before, after: s.view.after, side: into.view.side && s.view.side } : s.view;
    into.selection ??= s.selection; into.rails ??= s.rails; into.big ??= s.big; if (s.closed) into.closed = [...(into.closed ?? []), ...s.closed];
  };
  const placeOf = (c: MoCard): MoCardPatch => ({ ...(c.type === "creatives" ? { cols: c.cols ?? null } : {}), x: c.x, y: c.y, w: c.w, ...(c.h !== undefined ? { h: c.h } : {}), minimized: !!c.minimized, frame: c.frame ?? null });
  const commit = (changes: Changes, opts: { glide?: boolean; nudge?: string; show?: string[] } = {}) => {
    if (!changes.size) return false;
    const places = new Map(host.cards().filter((c) => changes.has(c.id)).map((c) => [c.id, placeOf(c)]));
    host.place(changes, { glide: opts.glide ?? true });
    record({ places, ...(opts.nudge ? { nudge: opts.nudge } : {}) });
    const shown = opts.show ? host.cards().filter((c) => opts.show!.includes(c.id)).map(rectOf) : [];
    if (shown.length) { const before = host.view(), after = viewShowing(before, host.size(), unionRect(shown)); if (after !== before) { host.setView(after, "glide"); followed(before, after); } }
    return true;
  };
  /** The view that followed a card belongs to the step of that card. */
  const followed = (before: View, after: View) => { const s = group ?? steps.at(-1); if (s) s.view = { before: s.view?.before ?? before, after, side: s.view ? s.view.side : true }; };
  const goTo = (after: View | null) => { if (!after) return false; const before = host.view(); if (sameView(before, after)) return false; host.setView(after, "glide"); record({ view: { before, after, side: false } }); return true; };
  const rectsOf = (ids: string[]) => host.cards().filter((c) => ids.includes(c.id)).map(rectOf);
  const middle = () => { const s = host.size(); return { x: s.w / 2, y: s.h / 2 }; };
  const toWorld = (px: number, py: number) => { const v = host.view(); return { x: (px - v.x) / v.k, y: (py - v.y) / v.k }; };

  const api: BoardApi = {
    cards: () => host.cards(),
    selection: () => host.selection(),
    view: () => host.view(),
    toWorld,
    cardAt(x, y, slop = 0) {
      const tol = slop / host.view().k;
      let best: { id: string; d: number; z: number; i: number } | null = null;
      shownCards(host.cards()).forEach((c, i) => {
        const full = rectOf(c);
        const r = isFrame(c) ? { ...full, h: Math.min(full.h, Math.max(FRAME_HEADER, FRAME_FOLDED_H)) } : full;
        const d = Math.hypot(Math.max(r.x - x, 0, x - r.x - r.w), Math.max(r.y - y, 0, y - r.y - r.h));
        // Frames lie under the cards.
        const z = isFrame(c) ? -1 : c.z ?? 0;
        if (d <= tol && (!best || d < best.d || (d === best.d && (z > best.z || (z === best.z && i > best.i))))) best = { id: c.id, d, z, i };
      });
      return (best as { id: string } | null)?.id ?? null;
    },
    aim(id) { hovered = { id, at: host.now() }; },
    target(opts) { const m = middle(); return aimAt({ cards: host.cards(), selected: host.selection(), hovered, last, center: toWorld(m.x, m.y), now: host.now() }, opts); },

    select(ids, additive) {
      const was = host.selection();
      const next = additive ? [...new Set([...was, ...ids])] : ids;
      if (was.length === next.length && next.every((id) => was.includes(id))) return;
      host.select(next); record({ selection: was });
    },
    move(ids, dx, dy) { return commit(movedCards(host.cards(), ids, dx, dy), { glide: Math.hypot(dx, dy) > GRID, nudge: Math.hypot(dx, dy) > GRID ? undefined : `nudge:${ids.join()}` }); },
    moveTo(ids, spot) {
      const rects = rectsOf(ids); if (!rects.length) return false;
      const { dx, dy } = deltaToSpot(unionRect(rects), visibleRect(host.view(), host.size()), spot);
      return commit(movedCards(host.cards(), ids, dx, dy));
    },
    resize(ids, axis, by) {
      let limit: Limit = null, changed = false;
      const all: Changes = new Map();
      let cards = host.cards();
      for (const id of ids) {
        const r = resizedCards(cards, id, axis, by);
        if (r.changes.size) changed = true; else limit ??= r.limit;
        for (const [cid, p] of r.changes) all.set(cid, { ...all.get(cid), ...p });
        cards = withChanges(cards, r.changes);
      }
      commit(all, { show: ids });
      return changed ? null : limit;
    },
    close(ids) {
      const cards = host.cards().filter((c) => ids.includes(c.id));
      if (!cards.length) return;
      host.remove(cards.map((c) => c.id));
      record({ closed: cards.map((c) => c.id) });
    },
    focus(ids) { const s = host.size(); goTo(fitView(rectsOf(ids), s.w, s.h, FIT_PADDING, MIN_K, FOCUS_MAX_K)); },

    grab(id, draw = host.draw) {
      const card = host.cards().find((c) => c.id === id);
      if (!card) return null;
      const start = fullRect(card);
      const kids = isFrame(card) ? frameChildren(host.cards(), id) : [];
      const kidIds = new Set(kids.map((k) => k.id));
      let rect = start, raw = { x: start.x, y: start.y }, pulling: { dir: HandleDir; from: Rect; dx: number; dy: number } | null = null;
      let moved = false, stretched = false, over = false;
      const paint = () => {
        const rects = new Map([[id, card.minimized ? { ...rect, h: rectOf(card).h } : rect]]);
        for (const k of kids) { const r = rectOf(k); rects.set(k.id, { ...r, x: k.x + rect.x - start.x, y: k.y + rect.y - start.y }); }
        draw(rects);
      };
      return {
        id,
        move(dx, dy, free) {
          if (over) return { rect, guides: [] };
          if (pulling) { pulling = null; raw = { x: rect.x, y: rect.y }; }
          raw = { x: raw.x + dx, y: raw.y + dy };
          // A frame lines up with the other frames and the free cards, not with its own; a card not with the frame it moves in.
          const others = host.cards().filter((c) => c.id !== id && !kidIds.has(c.id) && c.id !== card.frame).map(rectOf);
          const s = snapMove({ ...rect, ...raw }, others, SNAP_SCREEN_PX / (host.view().k || 1), free ? null : GRID);
          rect = { ...rect, x: s.x, y: s.y }; moved = true;
          paint();
          return { rect, guides: s.guides };
        },
        stretch(dir, dx, dy, free) {
          if (over || card.minimized) return rect;
          if (!pulling || pulling.dir !== dir) pulling = { dir, from: rect, dx: 0, dy: 0 };
          pulling.dx += dx; pulling.dy += dy;
          rect = resizeRect(pulling.from, dir, pulling.dx, pulling.dy, card.type, free ? null : GRID);
          raw = { x: rect.x, y: rect.y }; stretched = true;
          paint();
          return rect;
        },
        drop() {
          if (over) return false;
          over = true;
          const changes: Changes = new Map();
          // A frame pulled by its left or top edge keeps its cards where they are.
          if (moved && isFrame(card)) { changes.set(id, { x: rect.x, y: rect.y }); for (const [kid, p] of moveFrameChildren(kids, id, rect.x - start.x, rect.y - start.y)) changes.set(kid, p); }
          else if (moved) { const frame = frameForMovedCard(host.cards(), { ...card, ...rect }); changes.set(id, { x: rect.x, y: rect.y, ...((frame ?? undefined) !== card.frame ? { frame } : {}) }); }
          if (stretched) changes.set(id, { ...changes.get(id), x: rect.x, y: rect.y, w: rect.w, h: rect.h });
          if (!changes.size) return false;
          const same = rect.x === start.x && rect.y === start.y && rect.w === start.w && rect.h === start.h;
          // The state may already hold the live position (mouse): what « Annuler » gives back is the place at the grab.
          const places = new Map([[id, placeOf(card)], ...kids.filter((k) => changes.has(k.id)).map((k) => [k.id, placeOf(k)] as [string, MoCardPatch])]);
          host.place(changes, { glide: false });
          if (!same) record({ places });
          return !same;
        },
        cancel() { if (over) return; over = true; rect = start; paint(); },
      };
    },

    zoomBy(factor, at = middle()) { const v = host.view(); return goTo(zoomedView(v, v.k * factor, at.x, at.y)); },
    zoomTo(k, { at = middle(), live } = {}) {
      const v = host.view(), next = zoomedView(v, k, at.x, at.y);
      if (!live) return goTo(next);
      liveFrom ??= v; host.setView(next, "live"); return true;
    },
    panBy(dx, dy, live) { const v = host.view(), next = { ...v, x: v.x + dx, y: v.y + dy }; if (live) { liveFrom ??= v; host.setView(next, "live"); } else goTo(next); },
    settle() { if (!liveFrom) return; const before = liveFrom, after = host.view(); liveFrom = null; host.setView(after, "settle"); if (!sameView(before, after)) record({ view: { before, after, side: false } }); },
    fitAll() { const s = host.size(); goTo(fitView(shownCards(host.cards()).map(rectOf), s.w, s.h, FIT_PADDING, MIN_K, 1)); },
    fitAcross(axis) { goTo(viewAcross(shownCards(host.cards()).map(rectOf), host.size(), axis)); },

    arrange(layout = "grid") {
      const cards = host.cards(); if (!cards.length) return;
      const changes: Changes = new Map();
      for (const [id, p] of arrangeCards(cards, undefined, layout)) {
        const c = cards.find((x) => x.id === id)!;
        if (p.x !== c.x || p.y !== c.y || (p.w ?? c.w) !== c.w || (p.h ?? c.h) !== c.h) changes.set(id, { x: p.x, y: p.y, ...(p.w !== undefined ? { w: p.w } : {}), ...(p.h !== undefined ? { h: p.h } : {}) });
      }
      api.together(() => { commit(changes); api.fitAll(); });
    },
    layOut(layout) {
      const asked = !!(layout.arrange || layout.rows || layout.resize), changes = asked ? layoutChanges(host.cards(), layout) : new Map<string, MoCardPatch>();
      const focus = (layout.focus ?? []).filter((id) => host.cards().some((c) => c.id === id));
      if (!changes.size && !focus.length) return false;
      api.together(() => { commit(changes); if (focus.length) { host.select(focus); api.show(focus); } else api.fitAll(); });
      return true;
    },
    show(ids) { const s = host.size(); goTo(shownView(rectsOf(ids), s)); },
    fitContent(id, need) {
      let cards = host.cards(); const all: Changes = new Map();
      for (const axis of ["x", "y"] as const) {
        const size = axis === "x" ? need.w : need.h; if (size === undefined) continue;
        const r = resizedCards(cards, id, axis, { size: Math.ceil(size / GRID) * GRID });
        for (const [cid, p] of r.changes) all.set(cid, { ...all.get(cid), ...p });
        cards = withChanges(cards, r.changes);
      }
      if (all.size) host.place(all, { glide: false });
    },
    setCols(ids, wanted) {
      let cards = host.cards(); const all: Changes = new Map();
      for (const id of ids) {
        const c = cards.find((x) => x.id === id);
        if (c?.type !== "creatives" || c.library || c.variations) continue;
        const g = creativesGrid(c.items, "cols" in wanted ? wanted.cols : Math.ceil(c.items.length / wanted.rows)), h = creativesHeight(c.items, g.w, g.cols);
        if (c.cols === g.cols && c.w === g.w) continue;
        all.set(id, { ...all.get(id), cols: g.cols }); cards = withChanges(cards, new Map([[id, { cols: g.cols }]]));
        for (const [axis, size] of [["x", g.w], ["y", Math.ceil(h / GRID) * GRID]] as const) {
          const r = resizedCards(cards, id, axis, { size });
          for (const [cid, p] of r.changes) all.set(cid, { ...all.get(cid), ...p });
          cards = withChanges(cards, r.changes);
        }
      }
      return commit(all, { show: ids });
    },
    rails: () => host.rails(),
    setRail(side, open) {
      const was = host.rails();
      const next = { left: side === "right" ? was.left : open, right: side === "left" ? was.right : open };
      if (next.left === was.left && next.right === was.right) return;
      record({ rails: was }); host.setRails(next);
    },
    isFullscreen: () => host.big(),
    setFullscreen(on) { if (host.big() === on) return; record({ big: !on }); host.setBig(on); },

    undo() {
      const s = steps.at(-1);
      if (!s) return null;
      steps = steps.slice(0, -1);
      const here = new Set(host.cards().map((c) => c.id));
      // Already brought back by its own « Annuler »: the step before is the one meant.
      if (s.closed?.every((id) => here.has(id)) && !s.places) return api.undo();
      const back = s.closed ? host.restore(s.closed) : true;
      if (s.big !== undefined) host.setBig(s.big);
      if (s.rails) host.setRails(s.rails);
      if (s.places) { const alive = new Set(host.cards().map((c) => c.id)); const places = new Map([...s.places].filter(([id]) => alive.has(id))); if (places.size) host.place(places, { glide: true }); }
      if (s.selection) host.select(s.selection);
      // The person moved the view since: it is theirs, it stays.
      if (s.view && (!s.view.side || sameView(host.view(), s.view.after))) host.setView(s.view.before, "glide");
      return back ? "done" : "late";
    },
    changedAt: () => steps.at(-1)?.at ?? null,
    together(fn) {
      if (group) { fn(); return; }
      const g: Step = { at: host.now() };
      group = g;
      try { fn(); } finally { group = null; }
      if (g.places || g.view || g.selection || g.rails || g.big !== undefined || g.closed) steps = [...steps, g].slice(-UNDO_MAX);
    },
    remember(ids) { if (ids.length) last = { ids, at: host.now() }; },
    reset() { steps = []; hovered = null; last = null; liveFrom = null; },
    shifted(dx) {
      const to = (v: View): View => ({ ...v, x: v.x + dx });
      for (const s of group ? [...steps, group] : steps) if (s.view) s.view = { ...s.view, before: to(s.view.before), after: to(s.view.after) };
      if (liveFrom) liveFrom = to(liveFrom);
    },
  };
  return api;
}
