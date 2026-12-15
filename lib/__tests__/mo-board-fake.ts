import { createBoardApi, patched, type BoardHost, type Rails, type View } from "@/lib/mo/board-api";
import type { MoCard, MoCardPatch } from "@/lib/mo/model";
import type { Rect } from "@/lib/mo/geometry";

/** A board without a browser: the host of lib/mo/board-api.ts held in memory. */
export function fakeBoard(start: MoCard[], size = { w: 1200, h: 900 }) {
  let cards = start, selection: string[] = [], view: View = { x: 0, y: 0, k: 1 }, rails: Rails = { left: true, right: true }, big = false, now = 1_000_000;
  let removed: MoCard[] = [];
  const drawn = new Map<string, Rect>();
  const log = { places: 0, live: 0, settle: 0, glide: 0 };
  const host: BoardHost = {
    cards: () => cards,
    place: (changes) => { log.places++; cards = cards.map((c) => { const p = changes.get(c.id); return p ? patched(c, p) : c; }); },
    draw: (rects) => { for (const [id, r] of rects) drawn.set(id, r); },
    remove: (ids) => { removed = cards.filter((c) => ids.includes(c.id)); cards = cards.filter((c) => !ids.includes(c.id)); },
    restore: (ids) => { const back = removed.filter((c) => ids.includes(c.id)); cards = [...cards, ...back]; removed = []; return back.length > 0; },
    selection: () => selection, select: (ids) => { selection = ids; },
    view: () => view, setView: (v, how) => { log[how]++; view = v; }, size: () => size,
    rails: () => rails, setRails: (r) => { rails = r; }, big: () => big, setBig: (on) => { big = on; }, now: () => now,
  };
  return {
    api: createBoardApi(host), host, drawn, log,
    cards: () => cards, now: () => now, tick: (ms: number) => { now += ms; }, tooLate: () => { removed = []; },
    add: (c: MoCard) => { cards = [...cards, c]; }, patch: (id: string, p: MoCardPatch) => { cards = cards.map((c) => (c.id === id ? patched(c, p) : c)); },
    card: (id: string) => cards.find((c) => c.id === id)!,
  };
}
