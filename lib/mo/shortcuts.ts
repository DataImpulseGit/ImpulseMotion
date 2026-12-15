/**
 * The keys of Mo's board, in one table (spec v3 F2): which key does what, read
 * by one listener (components/mo/mo-page.tsx). Never in a text field nor in a
 * cell of a table (`typing`). The keys of a selected card (G, X, P, S) live in
 * components/mo/card.tsx and are listened to first. Pure, unit-tested.
 */

export interface KeyPress { key: string; shift?: boolean; meta?: boolean; alt?: boolean; repeat?: boolean; /** The focus is in a field, a list or a cell. */ typing?: boolean }
export type BoardKey =
  | "escape" | "fit_all" | "zoom_in" | "zoom_out" | "conversation" | "hands" | "rails" | "fullscreen" | "fit_fresh"
  | "arrange" | "arrange_row" | "arrange_column" | "remove" | "left" | "right" | "up" | "down";

const ARROWS: Record<string, BoardKey> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };

export function boardKey(e: KeyPress): BoardKey | null {
  if (e.typing) return null;
  if (e.key === "Escape") return "escape";
  if (e.meta) return e.key === "0" ? "fit_all" : e.key === "=" || e.key === "+" ? "zoom_in" : e.key === "-" ? "zoom_out" : null;
  if (e.alt) return ARROWS[e.key] ?? null;
  // Shift is read from the key itself, not from the capital letter: Caps Lock changes nothing.
  switch (e.key.toLowerCase()) {
    case "c": return e.repeat ? null : "conversation";
    case "m": return e.repeat ? null : e.shift ? "hands" : "rails";
    case "f": return e.shift ? (e.repeat ? null : "fullscreen") : "fit_fresh";
    case "r": return "arrange";
    case "h": return "arrange_row";
    case "v": return "arrange_column";
    case "delete": case "backspace": return "remove";
    default: return ARROWS[e.key] ?? null;
  }
}

/** True when a key would be written somewhere: field, list, cell (the tables listen through a hidden textarea). */
export function isTypingIn(el: { tagName: string; isContentEditable?: boolean } | null): boolean {
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || !!el.isContentEditable);
}
