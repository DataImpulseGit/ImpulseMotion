import { describe, expect, it } from "vitest";
import { LineReader, MAX_ORDERS, parseLine } from "../../server/pilot-lines.mjs";

type Order = { verb?: string; rejected?: string; n?: number; text?: string };
const read = (text: string, cuts: number[] = [], ended = true) => {
  const r = new LineReader(); const out: Order[] = []; let from = 0;
  for (const c of [...cuts, text.length]) { out.push(...(r.feed(text.slice(from, c)) as Order[])); from = c; }
  if (ended) out.push(...(r.flush() as Order[]));
  return { out, r };
};

describe("Boucle rapide — lecture des lignes (S4.13)", () => {
  const batch = 'click #12\ntype #7 "50 €, « Noël » \\"x\\""\r\npress Enter\nscroll 0 600\nsay "Voilà"\ndone "Budget à 50 €"';
  const whole = read(batch).out;
  it("un ordre par ligne, avec ses arguments", () => {
    expect(whole).toEqual([{ verb: "click", n: 12 }, { verb: "type", n: 7, text: '50 €, « Noël » "x"' }, { verb: "press", key: "Enter" }, { verb: "scroll", dx: 0, dy: 600 }, { verb: "say", text: "Voilà" }, { verb: "done", text: "Budget à 50 €" }]);
  });
  it("coupé n'importe où, en deux ou lettre par lettre : les mêmes ordres", () => {
    for (let i = 1; i < batch.length; i++) expect(read(batch, [i]).out, `coupé à ${i}`).toEqual(whole);
    expect(read(batch, Array.from({ length: batch.length - 1 }, (_, i) => i + 1)).out).toEqual(whole);
  });
  it("une ligne ne part qu'à son retour à la ligne : « click #1 » n'est jamais lu dans « click #12 »", () => {
    const r = new LineReader();
    expect(r.feed("click #1")).toEqual([]); expect(r.feed("2")).toEqual([]); expect(r.feed("\n")).toEqual([{ verb: "click", n: 12 }]);
  });
  it("dernière ligne : lue si le message s'est terminé, perdue s'il a été coupé", () => {
    expect(read("click #1\nclick #2").out.length).toBe(2);
    expect(read("click #1\nclick #2", [], false).out).toEqual([{ verb: "click", n: 1 }]);
    expect(read('type #4 "50', []).out[0].rejected).toMatch(/guillemets/);
  });
  it("la prose est ignorée, jamais jouée", () => {
    for (const t of ["Je clique sur Suivant.", "Done, voilà", "D'accord !", "Click on the button", "La page « click #3 » est ouverte", "", "   ", "Press the button Enter", "# Plan", "Open the campaign"]) expect(read(t).out, t).toEqual([]);
  });
  it("les ornements d'un modèle ne gênent pas", () => {
    for (const t of ["- click #3", "1. click #3", "`click #3`", "```\nclick #3\n```", "click(#3)", "CLICK #3", "Click #3"]) expect(read(t).out, t).toEqual([{ verb: "click", n: 3 }]);
    expect(read("type #3 “50”").out).toEqual([{ verb: "type", n: 3, text: "50" }]);
    expect(read("type #3 « Été »").out).toEqual([{ verb: "type", n: 3, text: "Été" }]);
  });
  it("ordre inconnu ou mal écrit : refusé, et la suite du lot ne part pas", () => {
    for (const t of ["hover #3", 'eval "x"', "drag 10 20", "click 3", "click #3 #4", "click Suivant", "type #3 50", 'type 3 "50"', "type #3 \"\"", "press F13", "scroll", "scroll 1 2 3", "wait bientôt", "constructor #3", "__proto__ #3"]) {
      const { out, r } = read(`${t}\nclick #9`);
      expect(out.length, t).toBe(1); expect(out[0].rejected, t).toBeTruthy(); expect(r.dropped, t).toBe(1);
    }
  });
  it(`plus de ${MAX_ORDERS} ordres : coupé`, () => {
    const { out, r } = read(Array.from({ length: 9 }, (_, i) => `click #${i + 1}`).join("\n"));
    expect(out.length).toBe(6); expect(r.dropped).toBe(3);
  });
  it("rien après « done » ni « tools »", () => {
    expect(read('done "ok"\nclick #3').out.length).toBe(1);
    expect(read('tools "chiffres"\nclick #3').out.length).toBe(1);
  });
  it("une attente est bornée, un texte aussi", () => {
    expect(parseLine("wait 99999")).toEqual({ verb: "wait", ms: 3000 });
    expect((parseLine(`type #1 "${"a".repeat(3000)}"`) as Order).rejected).toBeTruthy();
    expect((parseLine("x".repeat(5000)) as Order).rejected).toBeTruthy();
  });
});
