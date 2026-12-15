"use client";

/**
 * The space of Mo's board in the browser: plugs lib/mo/board-api.ts (what may
 * be done to the cards and the view, tested) to the page — its state, its DOM,
 * its saves — and holds what goes with it: the side menus, the full screen,
 * the mouse drags, the orders said or typed (lib/mo/commands.ts) and what they
 * write on screen. Buttons, keys, voice and hands all go through `api`.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { BoardHandle } from "@/components/mo/board";
import { applyRect } from "@/components/mo/card";
import { useBigBoard, type UseBigBoard } from "@/components/mo/use-big-board";
import { compensatedView, createBoardApi, patched, type BoardApi, type Grab, type Rails, type View } from "@/lib/mo/board-api";
import { parseBoardCommands, runBoardCommands, type Repeat } from "@/lib/mo/commands";
import type { Guide, HandleDir, Rect } from "@/lib/mo/geometry";
import type { IntentClient } from "@/lib/mo/intents";
import type { MoBoardData, MoCard, MoCardPatch } from "@/lib/mo/model";

/** The menus stay as the person left them. */
const RAIL_KEYS = { left: "mo:rail-left", right: "mo:rail-right" } as const;
const readRail = (side: keyof Rails, fallback: boolean) => { try { const v = localStorage.getItem(RAIL_KEYS[side]); return v === null ? fallback : v === "1"; } catch { return fallback; } };
const keepRail = (side: keyof Rails, open: boolean) => { try { localStorage.setItem(RAIL_KEYS[side], open ? "1" : "0"); } catch { /* this visit only */ } };
/** What an open menu takes from the board. */
const INSET = { left: 272, right: 320 };
/** Under this width, the menus open over the board instead of beside it. */
const NARROW = "(max-width: 1099px)";
const GLIDE_MS = 260, NOTE_MS = 5_000, LIT_MS = 1_500;

const sameGuides = (a: Guide[], b: Guide[]) => a.length === b.length && a.every((g, i) => g.axis === b[i].axis && g.pos === b[i].pos && g.from === b[i].from && g.to === b[i].to);

export interface BoardNote { text: string; undoable: boolean }
/** Cards an order just acted on: a ring and a word, a moment. */
export interface LitCards { rects: Rect[]; text: string; k: number }

interface Options {
  boardRef: RefObject<BoardHandle | null>;
  /** The box around the board: where the glide is set and the hands write. */
  stageRef: RefObject<HTMLDivElement | null>;
  boardStateRef: MutableRefObject<MoBoardData | null>;
  setBoard: (next: (b: MoBoardData | null) => MoBoardData | null) => void;
  /** Saves a change of a card (debounced PATCH). */
  save: (id: string, p: MoCardPatch) => void;
  selected: Set<string>;
  setSelected: (ids: Set<string>) => void;
  /** Takes cards off with 5 s of « Annuler », and puts them back (false = too late). */
  remove: (ids: string[]) => void;
  restore: (ids: string[]) => boolean;
  clientsRef: MutableRefObject<IntentClient[]>;
}

export interface BoardSpace {
  api: BoardApi;
  big: UseBigBoard;
  /** The menus on screen now. */
  rails: Rails;
  /** Where the board starts and ends (px). */
  insets: { left: number; right: number };
  /** The menus lie over the board: a click on it closes them. */
  overlay: boolean;
  toggleRail: (side: "left" | "right") => void;
  /** M: both at once. */
  toggleRails: () => void;
  closeOverlay: () => void;
  guides: Guide[];
  /** The mouse on a card: the functions components/mo/card.tsx and frame.tsx call. */
  onMove: (id: string, dx: number, dy: number, free: boolean) => { x: number; y: number };
  onMoveEnd: (id: string, moved: boolean) => void;
  onResizeStart: (id: string) => void;
  onResize: (id: string, dir: HandleDir, dx: number, dy: number, free: boolean) => Rect;
  onResizeEnd: (id: string) => void;
  /** Written at the top of the board for 5 s, with « Annuler » when there is something to undo. */
  note: BoardNote | null;
  say: (text: string, undoable?: boolean) => void;
  undo: () => void;
  lit: LitCards | null;
  /**
   * An order for the board, typed or spoken: done at once (true), or it needs
   * to know which card to close (`ask`), or it is not one (false).
   */
  command: (text: string, turnAt: number | null) => boolean | { ask: MoCard[] };
  /** The camera as if the menus were as usual, to keep it from one visit to the next whatever is open now; and back. */
  toHome: (v: View) => View;
  fromHome: (v: View) => View;
}

export function useBoardSpace(options: Options): BoardSpace {
  const big = useBigBoard();
  /** As the person left them; in full screen, `peek` takes over and nothing is kept. */
  const [usual, setUsual] = useState<Rails>({ left: true, right: true });
  const [peek, setPeek] = useState<Rails>({ left: false, right: false });
  const [narrow, setNarrow] = useState(false);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [note, setNote] = useState<BoardNote | null>(null);
  const [lit, setLit] = useState<LitCards | null>(null);
  const noteTimer = useRef(0), litTimer = useRef(0), glideTimer = useRef(0), liveRaf = useRef(0);
  const repeat = useRef<Repeat | null>(null);

  const rails = big.big ? peek : usual;
  const overlay = big.big || narrow;
  const insets = useMemo(() => ({ left: rails.left && !overlay ? INSET.left : 0, right: rails.right && !overlay ? INSET.right : 0 }), [rails, overlay]);
  const usualLeft = usual.left && !narrow ? INSET.left : 0;

  const now = useRef({ options, big, usual, peek, insets, usualLeft });
  useLayoutEffect(() => { now.current = { options, big, usual, peek, insets, usualLeft }; });

  useEffect(() => {
    const m = window.matchMedia(NARROW);
    const onChange = () => setNarrow(m.matches);
    queueMicrotask(() => { onChange(); setUsual({ left: readRail("left", !m.matches), right: readRail("right", !m.matches) }); });
    m.addEventListener("change", onChange);
    return () => m.removeEventListener("change", onChange);
  }, []);
  useEffect(() => () => { for (const t of [noteTimer, litTimer, glideTimer]) window.clearTimeout(t.current); cancelAnimationFrame(liveRaf.current); }, []);

  const setRails = useCallback((r: Rails) => {
    const { big: b, usual: was } = now.current;
    // At once: what follows in the same sentence measures the board as it is now.
    flushSync(() => { if (b.isBig()) setPeek(r); else setUsual(r); });
    if (!b.isBig()) for (const side of ["left", "right"] as const) if (r[side] !== was[side]) keepRail(side, r[side]);
  }, []);

  const glide = useCallback((on: boolean) => {
    const el = now.current.options.stageRef.current; if (!el) return;
    window.clearTimeout(glideTimer.current);
    if (!on) { delete el.dataset.moGlide; return; }
    el.dataset.moGlide = "1";
    glideTimer.current = window.setTimeout(() => { delete el.dataset.moGlide; }, GLIDE_MS);
  }, []);

  /** Built once: it reads the page through `now`, when it is called and never while rendering. */
  // eslint-disable-next-line react-hooks/refs -- the refs are only read inside the functions of the host
  const [api] = useState<BoardApi>(() => {
    const o = () => now.current.options;
    const raw = createBoardApi({
      cards: () => o().boardStateRef.current?.cards ?? [],
      place: (changes, opts) => {
        cancelAnimationFrame(liveRaf.current); liveRaf.current = 0;
        if (opts.glide) glide(true);
        const apply = (b: MoBoardData | null) => (b ? { ...b, cards: b.cards.map((c) => { const p = changes.get(c.id); return p ? patched(c, p) : c; }) } : b);
        // Read again before React renders (two orders in a sentence).
        o().boardStateRef.current = apply(o().boardStateRef.current);
        o().setBoard(apply);
        for (const [id, p] of changes) o().save(id, p);
      },
      draw: (rects) => { for (const [id, r] of rects) applyRect(o().stageRef.current?.querySelector<HTMLDivElement>(`[data-card][data-card-id="${CSS.escape(id)}"], [data-frame][data-card-id="${CSS.escape(id)}"]`) ?? null, r); },
      // The page writes « Carte retirée · Annuler »: one « Annuler » at a time.
      remove: (ids) => { setNote(null); o().remove(ids); },
      restore: (ids) => o().restore(ids),
      selection: () => [...o().selected],
      select: (ids) => o().setSelected(new Set(ids)),
      view: () => o().boardRef.current?.getTarget() ?? { x: 0, y: 0, k: 1 },
      setView: (v, how) => o().boardRef.current?.moveTo(v, how),
      size: () => o().boardRef.current?.size() ?? { w: 0, h: 0 },
      rails: () => (now.current.big.isBig() ? now.current.peek : now.current.usual),
      setRails,
      big: () => now.current.big.isBig(),
      setBig: (on) => { if (on) setPeek({ left: false, right: false }); now.current.big.set(on); },
      now: () => Date.now(),
    });
    return { ...raw, grab: (id, draw) => { glide(false); return raw.grab(id, draw); } };
  });

  // A menu opens or closes: the board starts elsewhere, the cards do not move on the screen.
  const leftWas = useRef(insets.left);
  useLayoutEffect(() => {
    const dx = compensatedView({ x: 0, y: 0, k: 1 }, leftWas.current, insets.left).x;
    leftWas.current = insets.left;
    if (!dx) return;
    options.boardRef.current?.shiftBy(dx);
    api.shifted(dx);
  }, [insets.left, api, options.boardRef]);

  const toggleRail = useCallback((side: "left" | "right") => api.setRail(side, !api.rails()[side]), [api]);
  const toggleRails = useCallback(() => { const r = api.rails(); api.setRail("both", !(r.left || r.right)); }, [api]);
  const closeOverlay = useCallback(() => setRails({ left: false, right: false }), [setRails]);

  // ── The mouse on a card ──
  const held = useRef<{ grab: Grab; stretching: boolean } | null>(null);
  const hold = useCallback((id: string, stretching: boolean): Grab | null => {
    if (held.current?.grab.id === id) { held.current.stretching = stretching; return held.current.grab; }
    held.current?.grab.drop();
    // The mouse also moves the React state, once per image: links and the body of the card follow.
    const grab = api.grab(id, (rects) => {
      const resize = held.current?.stretching;
      const apply = () => { liveRaf.current = 0; now.current.options.setBoard((b) => (b ? { ...b, cards: b.cards.map((c) => { const r = rects.get(c.id); return r ? patched(c, resize && c.id === id ? r : { x: r.x, y: r.y }) : c; }) } : b)); };
      cancelAnimationFrame(liveRaf.current);
      liveRaf.current = requestAnimationFrame(apply);
    });
    held.current = grab ? { grab, stretching } : null;
    return grab;
  }, [api]);
  const letGo = useCallback((id: string) => { const h = held.current; if (h?.grab.id !== id) return; held.current = null; setGuides((g) => (g.length ? [] : g)); h.grab.drop(); }, []);
  const onMove = useCallback((id: string, dx: number, dy: number, free: boolean) => {
    const r = hold(id, false)?.move(dx, dy, free);
    if (!r) return { x: 0, y: 0 };
    setGuides((g) => (sameGuides(g, r.guides) ? g : r.guides));
    return { x: r.rect.x, y: r.rect.y };
  }, [hold]);
  const onMoveEnd = useCallback((id: string, moved: boolean) => { if (moved) letGo(id); }, [letGo]);
  const onResizeStart = useCallback((id: string) => { hold(id, true); }, [hold]);
  const onResize = useCallback((id: string, dir: HandleDir, dx: number, dy: number, free: boolean) => hold(id, true)?.stretch(dir, dx, dy, free) ?? { x: 0, y: 0, w: 300, h: 200 }, [hold]);

  // ── What is written ──
  const say = useCallback((text: string, undoable = false) => {
    window.clearTimeout(noteTimer.current);
    setNote({ text, undoable });
    noteTimer.current = window.setTimeout(() => setNote(null), NOTE_MS);
  }, []);
  const undo = useCallback(() => { window.clearTimeout(noteTimer.current); setNote(null); api.undo(); }, [api]);
  const light = useCallback((ids: string[], text: string) => {
    const rects = api.cards().filter((c) => ids.includes(c.id)).map((c) => ({ x: c.x, y: c.y, w: c.w, h: c.minimized ? 56 : c.h ?? 200 }));
    window.clearTimeout(litTimer.current);
    setLit(rects.length ? { rects, text, k: api.view().k } : null);
    litTimer.current = window.setTimeout(() => setLit(null), LIT_MS);
  }, [api]);

  const command = useCallback((text: string, turnAt: number | null): boolean | { ask: MoCard[] } => {
    const orders = parseBoardCommands(text, { cards: api.cards(), clients: now.current.options.clientsRef.current });
    if (!orders) return false;
    const out = runBoardCommands(orders, { api, now: Date.now(), turnAt, repeat: repeat.current });
    if (!out.done) return false;
    if ("ask" in out) return { ask: out.ask.map((id) => api.cards().find((c) => c.id === id)!) };
    repeat.current = out.repeat;
    if (out.note) say(out.note, out.undoable);
    if (out.ids.length) light(out.ids, out.note ?? "");
    return true;
  }, [api, say, light]);

  const toHome = useCallback((v: View): View => compensatedView(v, now.current.insets.left, now.current.usualLeft), []);
  const fromHome = useCallback((v: View): View => compensatedView(v, now.current.usualLeft, now.current.insets.left), []);

  return useMemo(() => ({ api, big, rails, insets, overlay, toggleRail, toggleRails, closeOverlay, guides, onMove, onMoveEnd, onResizeStart, onResize, onResizeEnd: letGo, note, say, undo, lit, command, toHome, fromHome }),
    [api, big, rails, insets, overlay, toggleRail, toggleRails, closeOverlay, guides, onMove, onMoveEnd, onResizeStart, onResize, letGo, note, say, undo, lit, command, toHome, fromHome]);
}
