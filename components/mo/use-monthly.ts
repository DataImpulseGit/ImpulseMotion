/**
 * The monthly card on the page: what each of its buttons asks of the server.
 * Kept out of mo-page.tsx, which only plugs it in.
 *
 * A text goes up as soon as it is left, in order (`saves`). Whatever reads the document on the server — the writing, the deck,
 * the sharing — waits for those saves: what was just typed counts.
 *
 * The writing lasts 20 to 60 s: it does not go through `act`, which would lock
 * the actions of the board; the person goes on typing and talking meanwhile.
 */

import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { MoBoardData, MoCard } from "@/lib/mo/model";
import { applyMonthlyEdit, type MonthlyDoc } from "@/lib/mo/monthly";
import type { MonthlyOp } from "@/components/mo/monthly-card";

interface Page {
  boardRef: MutableRefObject<MoBoardData | null>;
  setBoard: Dispatch<SetStateAction<MoBoardData | null>>;
  setError: (message: string | null) => void;
  act: (body: Record<string, unknown>, opts: { cardId: string | null; key: string | null }) => Promise<unknown>;
}

export function useMonthly({ boardRef, setBoard, setError, act }: Page) {
  const writing = useRef(new Set<string>());
  const saves = useRef<Promise<unknown>>(Promise.resolve());

  return useCallback((cardId: string, op: MonthlyOp) => {
    const id = boardRef.current?.id; if (!id) return;
    const post = (body: Record<string, unknown>) => fetch(`/api/mo/${id}/act`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, cardId }) });
    const show = (fn: (doc: MonthlyDoc) => MonthlyDoc) => setBoard((b) => (b?.id === id ? { ...b, cards: b.cards.map((c): MoCard => (c.id === cardId && c.type === "monthly" ? { ...c, doc: fn(c.doc) } : c)) } : b));
    /** The document as it is on the server, once everything typed here is there. */
    const reread = async (): Promise<void> => {
      const typed = saves.current; await typed;
      const r = await fetch(`/api/mo/${id}`, { cache: "no-store" });
      if (!r.ok) return;
      // A text left while this was being read is not in it: showing it would bring the old text back on screen.
      if (saves.current !== typed) return reread();
      const card = ((await r.json()) as { board: MoBoardData }).board.cards.find((c) => c.id === cardId);
      if (card?.type === "monthly") show(() => card.doc);
    };

    if ("edit" in op) {
      show((doc) => applyMonthlyEdit(doc, op.edit));
      saves.current = saves.current.then(() => post({ action: "monthly", edit: op.edit }))
        .then((res) => { if (res instanceof Response && !res.ok) setError("Le monthly n'a pas pu être enregistré."); })
        .catch(() => setError("Le monthly n'a pas pu être enregistré."));
      return;
    }
    if ("reread" in op) { void reread().catch(() => undefined); return; }
    if ("draft" in op) {
      if (writing.current.has(cardId)) return;
      writing.current.add(cardId);
      show((doc) => applyMonthlyEdit(doc, { writing: { state: "running", at: new Date().toISOString() } }));
      // The server keeps the figures and says why when it fails; the card then shows « Rédiger » again.
      void saves.current.then(() => post({ action: "monthly_draft" })).then(() => reread()).catch(() => {
        show((doc) => applyMonthlyEdit(doc, { writing: { state: "failed", at: new Date().toISOString(), error: "La connexion a coupé pendant la rédaction. Les chiffres sont là." } }));
      }).finally(() => writing.current.delete(cardId));
      return;
    }
    const [body, key] = "from" in op ? [{ action: "monthly", from: op.from }, "monthly_drop"]
      : "refresh" in op ? [{ action: "monthly_refresh" }, "monthly_refresh"]
      : "share" in op ? [{ action: "monthly_share", ...op.share }, "monthly_share"]
      : [{ action: "monthly_publish" }, "monthly_publish"];
    const typed = saves.current;
    void typed.then(() => act({ ...body, cardId }, { cardId, key })).then(() => (saves.current === typed ? undefined : reread())).catch(() => undefined);
  }, [act, boardRef, setBoard, setError]);
}
