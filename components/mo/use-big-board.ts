"use client";

/** « Plein écran » of Mo's board in the browser: plugs lib/mo/big-board.ts (the behaviour, tested) to the Fullscreen API. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { BigBoard, type BigBoardState } from "@/lib/mo/big-board";

/** « Tout l'écran » stays this long on screen. */
const OFFER_MS = 6_000;

export interface UseBigBoard extends BigBoardState {
  /** Read at once, between two renders. */
  isBig: () => boolean;
  set: (on: boolean) => void;
  /** The click on « Tout l'écran ». */
  fill: () => void;
  justLeft: () => boolean;
}

export function useBigBoard(): UseBigBoard {
  const [state, setState] = useState<BigBoardState>({ big: false, offer: false });
  const board = useRef<BigBoard | null>(null);
  useEffect(() => {
    const b = new BigBoard({
      supported: () => !!document.fullscreenEnabled && typeof document.documentElement.requestFullscreen === "function",
      // The whole document, not the board alone: the palette and the menus must stay above it.
      request: () => document.documentElement.requestFullscreen({ navigationUI: "hide" }),
      exit: () => (document.fullscreenElement ? document.exitFullscreen() : Promise.resolve()),
      native: () => !!document.fullscreenElement,
      // At once: the order that follows in the same sentence (« plein écran et tout voir ») measures the new board.
      onState: (s) => flushSync(() => setState(s)),
      now: () => Date.now(),
    });
    board.current = b;
    const onChange = () => b.changed();
    document.addEventListener("fullscreenchange", onChange);
    return () => { document.removeEventListener("fullscreenchange", onChange); board.current = null; if (b.state.big && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined); };
  }, []);
  useEffect(() => {
    if (!state.offer) return;
    const t = window.setTimeout(() => board.current?.hideOffer(), OFFER_MS);
    return () => window.clearTimeout(t);
  }, [state.offer]);
  const isBig = useCallback(() => !!board.current?.state.big, []);
  const set = useCallback((on: boolean) => { if (board.current) board.current.big = on; }, []);
  const fill = useCallback(() => board.current?.fill(), []);
  const justLeft = useCallback(() => !!board.current?.justLeft(), []);
  return useMemo(() => ({ ...state, isBig, set, fill, justLeft }), [state, isBig, set, fill, justLeft]);
}
