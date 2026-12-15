/**
 * The board laid out as the person asked Mo in their own words (« les chiffres
 * à gauche, les créas à droite, plus petites »). The model only names the
 * cards; the geometry is done here, and the page carries it out through
 * lib/mo/board-api.ts, so « Annuler » brings everything back. Pure.
 */

import { CARD_SIZES, COL_GAP, ROW_GAP, type MoCard, type MoCardPatch } from "@/lib/mo/model";
import { FRAME_HEADER, FRAME_PAD, frameChildren, isFrame, type MoFrame } from "@/lib/mo/frames";
import { arrangeCards, rectOf, resizeRect, type Rect } from "@/lib/mo/geometry";
import type { MoLayout } from "@/lib/mo/layout-spec";

/** What changes on the board for this layout; empty when nothing it names is there. */
export function layoutChanges(cards: MoCard[], layout: MoLayout): Map<string, MoCardPatch> {
  const now = new Map(cards.map((c) => [c.id, { ...c }]));
  const all = () => [...now.values()];
  const set = (id: string, p: Partial<MoCard>) => now.set(id, { ...now.get(id)!, ...p } as MoCard);

  for (const [id, f] of Object.entries(layout.resize ?? {})) {
    const c = now.get(id); if (!c || isFrame(c)) continue;
    const h = c.h ?? CARD_SIZES[c.type].h, r = resizeRect({ x: c.x, y: c.y, w: c.w, h }, "se", c.w * (f - 1), h * (f - 1), c.type);
    set(id, { w: r.w, h: r.h });
  }

  const rows = (layout.rows ?? []).map((row) => row.map((cell) => cell.filter((id) => now.has(id) && !isFrame(now.get(id)!))).filter((c) => c.length)).filter((r) => r.length);
  if (!rows.length) {
    // Sizes alone: tidied too, or a card made bigger would cover its neighbour.
    if (layout.arrange || [...now.values()].some((c, i) => c.w !== cards[i].w || c.h !== cards[i].h)) place(arrangeCards(all(), undefined, layout.arrange ?? "grid"));
    return diff();
  }

  const listed = new Set(rows.flat(2));
  const named = all().filter((c) => listed.has(c.id));
  const frames = [...new Set(named.map((c) => c.frame).filter((f): f is string => !!f && !!now.get(f)))];
  // One client's frame, and cards that are nobody else's: they all live in it. Several clients: the cards stand free, side by side.
  const home = frames.length === 1 && named.every((c) => c.frame || !c.clientId || c.clientId === (now.get(frames[0]) as MoFrame).clientId) ? (now.get(frames[0]) as MoFrame) : null;
  for (const c of named) set(c.id, { frame: home?.id });

  const rel = new Map<string, { x: number; y: number }>();
  let y = 0, right = 0;
  for (const row of rows) {
    let x = 0, rowH = 0;
    for (const cell of row) {
      let cy = 0, w = 0;
      for (const id of cell) { const r = rectOf(now.get(id)!); rel.set(id, { x, y: y + cy }); cy += r.h + COL_GAP; w = Math.max(w, r.w); }
      x += w + COL_GAP; rowH = Math.max(rowH, cy - COL_GAP);
    }
    right = Math.max(right, x - COL_GAP); y += rowH + ROW_GAP;
  }

  if (home) {
    const rest = frameChildren(all(), home.id).filter((c) => !listed.has(c.id));
    for (const [id, p] of arrangeCards(rest, Math.max(right, CARD_SIZES.frame.w - 2 * FRAME_PAD))) rel.set(id, { x: p.x, y: y + p.y });
    for (const [id, p] of rel) set(id, { x: home.x + FRAME_PAD + p.x, y: home.y + FRAME_HEADER + FRAME_PAD + p.y });
    const kids = frameChildren(all(), home.id).map(rectOf);
    set(home.id, { w: Math.max(CARD_SIZES.frame.w, Math.max(...kids.map((r) => r.x + r.w)) + FRAME_PAD - home.x), h: Math.max(...kids.map((r) => r.y + r.h)) + FRAME_PAD - home.y, minimized: false });
    clear(home.id);
  } else {
    for (const [id, p] of rel) set(id, p);
    const others = all().filter((c) => !listed.has(c.id));
    for (const [id, p] of arrangeCards(others)) set(id, { ...p, y: p.y + y });
  }
  return diff();

  function place(m: Map<string, Partial<Rect>>) { for (const [id, p] of m) set(id, p); }
  /** What the frame now covers goes under it, in the same order, a frame with its cards. */
  function clear(frameId: string) {
    const cover = rectOf(now.get(frameId)!);
    const hit = (r: Rect) => r.x < cover.x + cover.w && r.x + r.w > cover.x && r.y < cover.y + cover.h && r.y + r.h > cover.y;
    const top = all().filter((c) => c.id !== frameId && !(c.frame && now.has(c.frame)));
    const covered = top.filter((c) => hit(rectOf(c)));
    if (!covered.length) return;
    const bottom = cover.y + cover.h, down = bottom + ROW_GAP - Math.min(...covered.map((c) => c.y));
    const from = Math.min(...covered.map((c) => c.y));
    for (const c of top.filter((x) => x.y >= from)) for (const m of isFrame(c) ? [c, ...frameChildren(all(), c.id)] : [c]) set(m.id, { y: m.y + down });
  }
  function diff(): Map<string, MoCardPatch> {
    const out = new Map<string, MoCardPatch>();
    for (const c of cards) {
      const n = now.get(c.id)!;
      if (n.x === c.x && n.y === c.y && n.w === c.w && n.h === c.h && n.frame === c.frame && !!n.minimized === !!c.minimized) continue;
      out.set(c.id, { x: Math.round(n.x), y: Math.round(n.y), w: n.w, ...(n.h !== undefined ? { h: n.h } : {}), ...(n.frame !== c.frame ? { frame: n.frame ?? null } : {}), ...(!!n.minimized !== !!c.minimized ? { minimized: !!n.minimized } : {}) });
    }
    return out;
  }
}
