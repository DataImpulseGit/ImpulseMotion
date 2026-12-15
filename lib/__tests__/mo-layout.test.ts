import { describe, expect, it } from "vitest";
import { layoutChanges } from "@/lib/mo/board-layout";
import { patched } from "@/lib/mo/board-api";
import { parseBoardCommands } from "@/lib/mo/commands";
import { isMumble } from "@/lib/mo/conversation";
import { rectOf } from "@/lib/mo/geometry";
import { sanitizeLayout } from "@/lib/mo/layout-spec";
import { parseMoAnswer, parseMoEntries, type MoCard } from "@/lib/mo/model";
import { fakeBoard } from "./mo-board-fake";

/** The board of the first real try (15/12): a client's frame, its figures inside, the creatives and the chart outside. */
const card = (id: string, type: string, x: number, y: number, w: number, h: number, over: object = {}) => ({ id, type, title: id, at: "2026-12-15T15:00:00Z", turn: 0, x, y, w, h, ...over }) as unknown as MoCard;
const inFrame = { frame: "cadre1", clientId: "c1" };
const board = (): MoCard[] => [
  card("cadre1", "frame", 520, 0, 1168, 869, { clientId: "c1", clientName: "Cours Legendre" }),
  card("creas1", "creatives", -660, 940, 660, 1040, { items: [] }),
  card("kpis01", "kpis", 544, 68, 440, 220, inFrame), card("kpis02", "kpis", 544, 358, 440, 220, inFrame), card("table1", "table", 1020, 278, 640, 380, { ...inFrame, columns: [], rows: [] }),
  card("graph1", "chart", 0, 2320, 560, 360, { series: [], x: [] }),
];
const laid = (cards: MoCard[], layout: Parameters<typeof layoutChanges>[1]) => { const ch = layoutChanges(cards, layout); const out = cards.map((c) => (ch.has(c.id) ? patched(c, ch.get(c.id)!) : c)); return { out, r: (id: string) => rectOf(out.find((c) => c.id === id)!), c: (id: string) => out.find((c) => c.id === id)! }; };
const apart = (cards: MoCard[]) => { const top = cards.filter((c) => c.type !== "frame"); for (const a of top) for (const b of top) if (a.id < b.id) { const p = rectOf(a), q = rectOf(b); expect(p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h, `${a.id} / ${b.id}`).toBe(false); } };

describe("ranger les cartes comme demandé à Mo", () => {
  it("« les chiffres en pile à gauche, les créas à droite » : dans le cadre du client, rien ne se chevauche", () => {
    const { out, r, c } = laid(board(), { rows: [[["kpis01", "kpis02"], ["creas1"]], [["graph1"]]], resize: { creas1: 0.7 } });
    expect(r("kpis01").x).toBe(r("kpis02").x); expect(r("kpis02").y).toBeGreaterThan(r("kpis01").y); expect(r("creas1").x).toBeGreaterThan(r("kpis01").x + r("kpis01").w); expect(r("creas1").y).toBe(r("kpis01").y); expect(r("graph1").y).toBeGreaterThan(r("creas1").y + r("creas1").h);
    expect(r("creas1").w).toBeLessThan(480); for (const id of ["creas1", "graph1", "table1"]) expect(c(id).frame).toBe("cadre1");
    const f = r("cadre1"); for (const k of out.filter((x) => x.frame)) { const q = rectOf(k); expect(q.x >= f.x && q.y >= f.y && q.x + q.w <= f.x + f.w && q.y + q.h <= f.y + f.h, k.id).toBe(true); }
    apart(out);
  });
  it("deux clients : les cartes sortent de leurs cadres, côte à côte, le reste dessous", () => {
    const cards = [...board(), card("cadre2", "frame", 2000, 0, 1168, 400, { clientId: "c2" }), card("kpis03", "kpis", 2024, 68, 440, 220, { frame: "cadre2", clientId: "c2" })];
    const { out, r, c } = laid(cards, { rows: [[["kpis01"], ["kpis03"]]] });
    expect(c("kpis01").frame).toBeUndefined(); expect(r("kpis01").y).toBe(r("kpis03").y); expect(r("table1").y).toBeGreaterThan(r("kpis01").y + r("kpis01").h); apart(out);
  });
  it("le cadre qui grandit pousse ce qu'il couvre", () => {
    const cards = [...board(), card("note01", "note", 600, 950, 440, 320, { markdown: "x" })];
    const { out } = laid(cards, { rows: [[["creas1"]], [["kpis01", "kpis02", "table1"]]] }); apart(out);
    const f = rectOf(out[0]), n = rectOf(out.at(-1)!); expect(n.y).toBeGreaterThanOrEqual(f.y + f.h);
  });
  it("s'annule d'un coup ; un id inconnu ne fait rien", () => {
    const b = fakeBoard(board()); const before = JSON.stringify(b.api.cards().map(rectOf));
    expect(b.api.layOut({ rows: [[["graph1"], ["kpis01"]]] })).toBe(true); expect(JSON.stringify(b.api.cards().map(rectOf))).not.toBe(before);
    b.api.undo(); expect(JSON.stringify(b.api.cards().map(rectOf))).toBe(before);
    expect(b.api.layOut({ rows: [[["zzzzzz"]]] })).toBe(false);
  });
  it("la réponse de Mo est lue et bornée, puis gardée avec le message", () => {
    const a = parseMoAnswer('```mo\n{"say":"Rangé.","cards":[],"layout":{"rows":[[["kpis01","kpis01"],"creas1",42],[]],"resize":{"creas1":99,"x":0.5,"kpis01":"a"}}}\n```');
    expect(a.layout).toEqual({ rows: [[["kpis01"], ["creas1"]]], resize: { creas1: 3 } }); expect(a.cards).toEqual([]);
    expect(parseMoEntries(JSON.stringify([{ role: "assistant", content: "x", at: "a", layout: a.layout }]))[0].layout).toEqual(a.layout);
    for (const bad of [null, [], {}, { arrange: "spirale" }, { rows: [] }]) expect(sanitizeLayout(bad)).toBeNull();
  });
});

describe("les phrases du premier essai", () => {
  const cmd = (s: string) => parseBoardCommands(s, { cards: board(), clients: [{ id: "c1", name: "Cours Legendre" }] } as unknown as Parameters<typeof parseBoardCommands>[1]);
  it("rangent le tableau sans passer par le modèle", () => {
    for (const s of ["Est-ce que tu peux mettre tout ensemble en horizontal?", "mets tout en horizontal", "réorganise les cartes en ligne", "regroupe tout en horizontal"]) expect(cmd(s), s).toEqual([{ verb: "arrange", layout: "row" }]);
    for (const s of ["réorganise les cartes", "organise mieux les cartes", "mets tout ensemble", "range tout par client", "rassemble les cartes"]) expect(cmd(s), s).toEqual([{ verb: "arrange", layout: "grid" }]);
    expect(cmd("réorganise tout en colonne")).toEqual([{ verb: "arrange", layout: "column" }]);
  });
  it("« dézoomer la carte des créas » la réduit", () => {
    for (const s of ["Est-ce que tu peux dézoomer la carte des créants?", "dézoome les créas"]) expect(cmd(s)?.[0], s).toMatchObject({ verb: "resize", axis: "both", target: { ids: ["creas1"] } });
  });
  it("laissent au modèle ce qui n'est pas un rangement simple", () => {
    for (const s of ["mets la campagne en ligne", "mets tout en ligne", "réorganise les campagnes de Naturalia", "regroupe les dépenses par plateforme", "mets les chiffres à gauche et les créas à droite du graphique"]) expect(cmd(s), s).toBeNull();
  });
  it("un bruit transcrit en anglais n'est pas une demande", () => {
    for (const s of ["The", "Yeah.", "Like", "Thank you."]) expect(isMumble(s), s).toBe(true);
    for (const s of ["oui", "non", "stop", "annule", "Meta", "encore"]) expect(isMumble(s), s).toBe(false);
  });
});
