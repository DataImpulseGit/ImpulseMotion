import { describe, expect, it } from "vitest";
import { nextEscape, type EscapeState } from "@/lib/mo/escape";

describe("Échap : un appui, un niveau", () => {
  it("dans l'ordre : panneau, voix, mains, grand tableau, micro, sélection", () => {
    const s: EscapeState = { panel: true, speaking: true, hands: true, bigBoard: true, mic: true, selection: true };
    const seen: string[] = [];
    const off: Record<string, keyof EscapeState> = { panel: "panel", voice: "speaking", hands: "hands", board: "bigBoard", mic: "mic", selection: "selection" };
    for (let l = nextEscape(s); l; l = nextEscape(s)) { seen.push(l); s[off[l]] = false; }
    expect(seen).toEqual(["panel", "voice", "hands", "board", "mic", "selection"]);
  });
});
