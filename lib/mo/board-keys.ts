/**
 * Who has the keyboard: the board, or a panel over it. A selected card hears
 * its keys first (capture, on the window, since before the panel opened), so a
 * panel cannot keep a key from it by stopping the event: it arrives too late.
 * The panel holds the keys here instead, and whoever listens on the window for
 * the board or a card asks before acting. Holds add up: the keys come back when
 * the last one is let go.
 */

const holds = new Set<symbol>();

/** Keeps the keys from the board and its cards; returns how to give them back. */
export function holdBoardKeys(): () => void {
  const mine = Symbol("hold");
  holds.add(mine);
  return () => { holds.delete(mine); };
}

/** A panel has the keyboard: the board and its cards do nothing. */
export const boardKeysHeld = () => holds.size > 0;
