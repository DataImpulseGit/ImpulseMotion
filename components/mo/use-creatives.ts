/**
 * The library and Variations cards on the page: what their buttons ask of the
 * server (lib/mo/creative-acts.ts), and what goes on by itself — a library
 * answer served while it is read again, the composition of another brand's
 * visual, a batch started before the page was reloaded. Kept out of
 * mo-page.tsx, which only plugs it in.
 *
 * None of it goes through `act`, which locks the board: a batch lasts one to
 * three minutes, the person goes on working.
 */

import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { fold } from "@/lib/mo/intents";
import { isLibraryCard, withLibraryView, type LibraryMedia } from "@/lib/mo/library";
import { readLibraryView } from "@/lib/mo/library-intents";
import type { MoBoardData, MoCard } from "@/lib/mo/model";
import { applyVariationsEdit, isRunning, isVariationsCard, type VariationsEdit } from "@/lib/mo/variations";

export type CreativeOp =
  | { view: { media?: LibraryMedia; minDays?: number; more?: boolean } }
  | { read: { brand: string; past?: boolean } }
  | { edit: VariationsEdit }
  | { client: string }
  | { generate: { batch: number; usd: number } };

interface Page {
  board: MoBoardData | null;
  boardRef: MutableRefObject<MoBoardData | null>;
  selectedRef: MutableRefObject<Set<string>>;
  setBoard: Dispatch<SetStateAction<MoBoardData | null>>;
  setError: (message: string | null) => void;
  /** Mo says it, on screen and out loud when he speaks. */
  say: (text: string, failed?: boolean) => void;
}
interface Answer { say?: string; card?: MoCard; error?: string }

/** What the server wrote, in the place the person gave the card meanwhile. */
const inPlace = (mine: MoCard, theirs: MoCard): MoCard => ({ ...theirs, x: mine.x, y: mine.y, w: mine.w, h: mine.h, z: mine.z, minimized: mine.minimized, frame: mine.frame }) as MoCard;
/** The fresh reading announced with an older answer takes about this long at Meta's. */
const REFRESH_MS = 30_000;
const POLL_MS = 6_000;

export function useCreatives({ board, boardRef, selectedRef, setBoard, setError, say }: Page) {
  const [reading, setReading] = useState<{ cardId: string; brand: string } | null>(null);
  /** Edits go up in order, and a batch waits for them. */
  const saves = useRef<Promise<unknown>>(Promise.resolve());
  /** Cards with an edit the server refused or never got: the whole form goes up again before their batch, whatever was saved since. */
  const unsaved = useRef(new Set<string>());
  const started = useRef(new Set<string>());
  const once = useRef(new Set<string>());

  const show = useCallback((boardId: string, cardId: string, fn: (c: MoCard) => MoCard) => setBoard((b) => (b?.id === boardId ? { ...b, cards: b.cards.map((c) => (c.id === cardId ? fn(c) : c)) } : b)), [setBoard]);
  const post = useCallback(async (boardId: string, body: Record<string, unknown>): Promise<Answer> => {
    const res = await fetch(`/api/mo/${boardId}/act`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = (await res.json().catch(() => ({}))) as Answer;
    if (!res.ok) throw new Error(j.error ?? "L'action n'a pas abouti.");
    if (j.card) { const card = j.card; show(boardId, card.id, (c) => inPlace(c, card)); }
    return j;
  }, [show]);
  const fail = useCallback((e: unknown) => { const m = e instanceof Error ? e.message : "L'action n'a pas abouti."; setError(m); say(m, true); }, [setError, say]);

  const onOp = useCallback((cardId: string, op: CreativeOp) => {
    const id = boardRef.current?.id; if (!id) return;
    setError(null);
    if ("view" in op) {
      show(id, cardId, (c) => withLibraryView(c, op.view));
      saves.current = saves.current.then(() => fetch(`/api/mo/${id}/act`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "library", cardId, ...op.view }) })).catch(() => undefined);
      return;
    }
    if ("read" in op) {
      setReading({ cardId, brand: op.read.brand });
      void post(id, { action: "library_read", cardId, ...op.read }).then((j) => { if (j.say) say(j.say); }).catch(fail).finally(() => setReading((r) => (r?.cardId === cardId && r.brand === op.read.brand ? null : r)));
      return;
    }
    if ("edit" in op) {
      const price = !Object.keys(op.edit).length;
      show(id, cardId, (c) => (isVariationsCard(c) ? { ...c, variations: applyVariationsEdit(c.variations, op.edit) } : c));
      // What was typed since is not in the answer: only its refusal matters — except the price, which was asked for.
      saves.current = saves.current.then(async () => {
        if (price) { await post(id, { action: "variations_edit", cardId }); return; }
        const r = await fetch(`/api/mo/${id}/act`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "variations_edit", cardId, ...op.edit }) });
        if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as Answer).error ?? "La carte n'a pas pu être enregistrée.");
      }).catch((e) => { if (!price) unsaved.current.add(cardId); fail(e); });
      return;
    }
    if ("client" in op) {
      saves.current = saves.current.then(() => post(id, { action: "variations_edit", cardId, clientId: op.client })).catch(fail);
      return;
    }
    if (started.current.has(cardId)) return;
    started.current.add(cardId);
    const before = boardRef.current?.cards.find((c) => c.id === cardId);
    show(id, cardId, (c) => (isVariationsCard(c) ? { ...c, variations: { ...c.variations, run: { state: "running", at: new Date().toISOString(), n: c.variations.axes.filter((a) => a.on).length } } } : c));
    const back = () => show(id, cardId, (c) => (isVariationsCard(c) && isVariationsCard(before) ? { ...c, variations: { ...c.variations, run: before.variations.run } } : c));
    void saves.current.then(async () => {
      const form = boardRef.current?.cards.find((c) => c.id === cardId);
      if (unsaved.current.has(cardId) && isVariationsCard(form)) {
        const r = await fetch(`/api/mo/${id}/act`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "variations_edit", cardId, axes: form.variations.axes, ratio: form.variations.ratio }) }).catch(() => null);
        if (!r?.ok) throw new Error("La carte n'a pas pu être enregistrée : rien n'est lancé. Vérifie-la et clique à nouveau.");
        unsaved.current.delete(cardId);
      }
      const j = await post(id, { action: "variations_generate", cardId, ...op.generate });
      if (!j.card) back();
      if (j.say) say(j.say);
    }).catch((e) => {
      // The connection was cut while the server may well be working: the board is read again (below) rather than guessed.
      if (e instanceof TypeError) { setError("La connexion a coupé. Je regarde où en est la génération."); return; }
      back(); fail(e);
    }).finally(() => started.current.delete(cardId));
  }, [boardRef, setError, show, post, say, fail]);

  // What goes on without a click: read again behind an older answer, the composition of another brand's visual.
  const cards = board?.cards;
  const boardId = board?.id;
  useEffect(() => {
    if (!cards || !boardId) return;
    for (const c of cards) {
      if (isLibraryCard(c) && Date.now() - Date.parse(c.at) < 3_600_000) for (const b of c.library.brands) {
        const key = `${c.id}:${b.name}:${b.at}`;
        if (!b.refreshing || once.current.has(key)) continue;
        once.current.add(key);
        window.setTimeout(() => { void post(boardId, { action: "library_read", cardId: c.id, brand: b.name, soft: true }).catch(() => undefined); }, REFRESH_MS);
      }
      if (isVariationsCard(c) && c.variations.source.kind === "competitor" && !c.variations.reading && !once.current.has(`${c.id}:read`)) {
        once.current.add(`${c.id}:read`);
        void post(boardId, { action: "variations_read", cardId: c.id }).catch(() => undefined);
      }
    }
  }, [cards, boardId, post]);

  // A batch this page is not waiting for (reloaded, another tab, a cut connection): the board is read until it is there.
  const waiting = !!cards?.some((c) => isVariationsCard(c) && isRunning(c.variations));
  useEffect(() => {
    if (!waiting || !boardId) return;
    const t = window.setInterval(() => {
      const mine = boardRef.current?.cards.filter((c) => isVariationsCard(c) && isRunning(c.variations) && !started.current.has(c.id)) ?? [];
      if (!mine.length) return;
      void fetch(`/api/mo/${boardId}`, { cache: "no-store" }).then(async (r) => {
        if (!r.ok) return;
        const theirs = ((await r.json()) as { board: MoBoardData }).board.cards;
        for (const m of mine) { const c = theirs.find((x) => x.id === m.id); if (isVariationsCard(c) && c.variations.run?.state !== "running") show(boardId, m.id, (was) => inPlace(was, c)); }
      }).catch(() => undefined);
    }, POLL_MS);
    return () => window.clearInterval(t);
  }, [waiting, boardId, boardRef, show]);

  /** « Que les vidéos », « celles de plus de 30 jours » over the library card at hand; null when the sentence is something else. */
  const order = useCallback((text: string): string | null => {
    const all = boardRef.current?.cards ?? [];
    const picked = all.filter((c) => selectedRef.current.has(c.id));
    const card = picked.length === 1 ? picked[0] : [...all].filter((c) => c.type !== "frame").sort((a, b) => b.at.localeCompare(a.at))[0];
    if (!isLibraryCard(card)) return null;
    const view = readLibraryView(fold(text));
    if (!view) return null;
    onOp(card.id, { view });
    const media = view.media === "video" ? "Les vidéos seulement" : view.media === "image" ? "Les images seulement" : view.media === "all" ? "Toutes les pubs" : "";
    const age = view.minDays ? `en ligne depuis plus de ${view.minDays} jours` : "";
    return view.more ? "Voilà toutes les pubs de la carte." : `${media && age ? `${media}, ${age}` : media || `Celles ${age}`}.`;
  }, [boardRef, selectedRef, onOp]);

  return { onOp, order, busyOf: (cardId: string) => (reading?.cardId === cardId ? `library:${reading.brand}` : null) };
}
