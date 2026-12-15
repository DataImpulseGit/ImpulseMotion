/**
 * Escape on Mo: one press, one level (spec v3 §0.5). What is in front goes
 * first; the running work is never stopped by Escape. One handler reads this
 * (components/mo/mo-page.tsx), so two listeners never act on the same press.
 */

export interface EscapeState {
  /** A panel, the palette, a menu, a bubble or chips are open. */
  panel: boolean;
  /** Mo is talking. */
  speaking: boolean;
  /** The camera reads the hands. */
  hands: boolean;
  /** The board fills the window. */
  bigBoard: boolean;
  /** A microphone is open (conversation, or the key held). */
  mic: boolean;
  selection: boolean;
}
export type EscapeLevel = "panel" | "voice" | "hands" | "board" | "mic" | "selection";

export function nextEscape(s: EscapeState): EscapeLevel | null {
  return s.panel ? "panel" : s.speaking ? "voice" : s.hands ? "hands" : s.bigBoard ? "board" : s.mic ? "mic" : s.selection ? "selection" : null;
}
