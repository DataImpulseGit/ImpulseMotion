import { describe, expect, it } from "vitest";
import { layoutWithFrames } from "@/lib/mo/frames";
import { describeCards, parseMoAnswer } from "@/lib/mo/model";
import { parseMoCards } from "@/lib/mo/thread";

const answer = (key: string) => parseMoAnswer('```mo\n' + JSON.stringify({ say: "Voilà.", cards: [{ type: "chart", title: "Dépense par jour", kind: "line", [key]: ["1", "2", "3"], series: [{ name: "Dépense", values: [500.44, 802.47, 453.52] }], unit: "€" }] }) + '\n```');

describe("les dates d'un graphique et sa place sur le tableau", () => {
  it("posé sur le tableau, il garde ses dates, dites « labels » ou « x »", () => {
    for (const key of ["labels", "x"]) {
      const laid = layoutWithFrames([], answer(key).cards, 0, "2026-12-15T15:46:30Z");
      expect(parseMoCards(JSON.stringify(laid.cards))[0], key).toMatchObject({ type: "chart", labels: ["1", "2", "3"], x: 0 });
    }
  });
  it("un graphique enregistré sans ses dates s'ouvre quand même (panne du 15/12)", () => {
    const old = { id: "szswsy", type: "chart", title: "Dépense", kind: "line", x: 0, y: 2320, w: 560, h: 360, turn: 13, at: "2026-12-15T15:46:30Z", series: [{ name: "Dépense", values: [5, 8, 4] }] };
    const [c] = parseMoCards(JSON.stringify([old]));
    expect(c).toMatchObject({ labels: ["1", "2", "3"], x: 0 }); expect(describeCards([c])).toContain("3 points");
    expect(parseMoCards(JSON.stringify([{ ...old, series: undefined }]))[0]).toMatchObject({ labels: [], series: [] });
  });
});
