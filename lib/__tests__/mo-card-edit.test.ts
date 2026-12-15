import { describe, expect, it } from "vitest";
import { editedCard, figure, sanitizeEdit } from "@/lib/mo/card-edit";
import { direction, tonesOf } from "@/lib/mo/highlight";
import { parseBoardCommands, runBoardCommands } from "@/lib/mo/commands";
import { applyCardUpdates, creativesHeight, parseMoAnswer, type MoCard } from "@/lib/mo/model";
import { fakeBoard } from "./mo-board-fake";

const base = { at: "2026-12-15T09:00:00Z", turn: 0, x: 0, y: 0, w: 1300, h: 1400 };
const visuals = (n: number, over: object = {}) => ({ ...base, id: "crea", type: "creatives", title: "Créas Meta", items: Array.from({ length: n }, (_, i) => ({ name: `Pub ${i + 1}`, image: "https://x.test/a.jpg", metrics: { CPL: `${10 + ((i * 7) % n)} €`, "Dépense": `${i} €`, CTR: "1 %" } })), ...over }) as unknown as MoCard;
const note = { ...base, id: "note", type: "note", title: "À retenir", x: 1324, w: 300, h: 200, text: "ok" } as unknown as MoCard;
const creas = (c: MoCard) => c as Extract<MoCard, { type: "creatives" }>;

describe("changer l'intérieur d'une carte", () => {
  it("trie, garde, retire, sans toucher à un chiffre", () => {
    const c = visuals(5);
    expect(creas(editedCard(c, { sort: { by: "cpl", desc: false }, keep: [1, 2] })).items.map((i) => i.metrics.CPL)).toEqual(["10 €", "11 €"]);
    expect(creas(editedCard(c, { drop: [1] })).items.map((i) => i.name)).toEqual(["Pub 2", "Pub 3", "Pub 4", "Pub 5"]);
    expect(Object.keys(creas(editedCard(c, { hide: ["ctr"] })).items[0].metrics)).toEqual(["CPL", "Dépense"]);
    expect(Object.keys(creas(editedCard(c, { only: ["CPL"] })).items[0].metrics)).toEqual(["CPL"]);
  });
  it("rien à changer : la carte reste la même", () => {
    const c = visuals(3);
    expect(editedCard(c, { keep: [40] })).toBe(c); expect(editedCard(c, { only: ["inconnu"] })).toBe(c); expect(editedCard(note, { cols: 2 })).toBe(note);
  });
  it("tableau et graphique", () => {
    const t = { ...base, id: "tab", type: "table", title: "T", columns: ["Campagne", "CPL", "CTR"], rows: [["A", "12,5 €", "1 %"], ["B", "1 050 €", "2 %"], ["C", "9 €", "3 %"]] } as unknown as MoCard;
    expect(editedCard(t, { sort: { by: "CPL", desc: true }, hide: ["CTR"] })).toMatchObject({ columns: ["Campagne", "CPL"], rows: [["B", "1 050 €"], ["A", "12,5 €"], ["C", "9 €"]] });
    const g = { ...base, id: "gra", type: "chart", title: "G", kind: "line", labels: ["a", "b"], series: [{ name: "Leads", values: [1, 2] }, { name: "CPL", values: [3, 4] }] } as unknown as MoCard;
    expect(editedCard(g, { kind: "bar", only: ["leads"] })).toMatchObject({ kind: "bar", labels: ["a", "b"], series: [{ name: "Leads" }] });
  });
  it("la réponse de Mo : « edit » seul suffit, et la carte prend sa hauteur", () => {
    const a = parseMoAnswer(JSON.stringify({ say: "", cards: [], update: [{ id: "crea", edit: { rows: 2 } }] }));
    expect(a.updates).toEqual([{ id: "crea", edit: { rows: 2 } }]);
    const next = creas(applyCardUpdates([visuals(12)], { updates: a.updates, remove: [] }, 1, base.at).cards.find((c) => c.id === "crea")!);
    expect(next.cols).toBe(6); expect(next.items).toHaveLength(12); expect(next.w).toBe(1580); expect(next.h).toBe(creativesHeight(next.items, next.w, 6));
  });
  it("un « edit » illisible est ignoré", () => { for (const x of [null, [], {}, { cols: 0 }, { cols: 99 }, { keep: ["a"] }, { kind: "pie" }]) expect(sanitizeEdit(x)).toBeNull(); });
});

describe("les créas à la voix", () => {
  const say = (text: string, cards: MoCard[]) => { const b = fakeBoard(cards); const c = parseBoardCommands(text, { cards, clients: [] }); if (c) runBoardCommands(c, { api: b.api, now: b.now(), turnAt: null, repeat: null }); return { b, c, crea: creas(b.card("crea")) }; };
  it.each([["deux par deux", 2], ["mets les créas deux par deux", 2], ["les créas en trois colonnes", 3], ["mets les créas en horizontal deux par deux", 6], ["les créas sur deux lignes", 6], ["mets les créas en horizontal", 6], ["les visuels 4 par 4", 4], ["mets les créas en vertical", 1]])("« %s »", (text, cols) => {
    const { c, crea } = say(text, [visuals(12), note]); expect(c, text).toBeTruthy(); expect(crea.cols).toBe(cols);
  });
  it("la voisine se pousse, et « annule » remet tout", () => {
    const { b, crea } = say("mets les créas sur deux lignes", [visuals(12), note]);
    expect(crea.w).toBe(1580); expect(b.card("note").x).toBeGreaterThanOrEqual(1580); b.api.undo(); expect(creas(b.card("crea")).cols).toBeUndefined(); expect(b.card("crea").w).toBe(1300); expect(b.card("note").x).toBe(1324);
  });
  it("sans créa au tableau, ou une phrase de plus : pas pour le tableau", () => {
    expect(parseBoardCommands("deux par deux", { cards: [note], clients: [] })).toBeFalsy();
    expect(parseBoardCommands("mets les créas deux par deux avec le CPA du mois dernier", { cards: [visuals(4)], clients: [] })).toBeFalsy();
    expect(parseBoardCommands("mets les cartes en horizontal", { cards: [visuals(4), note], clients: [] })).toMatchObject([{ verb: "arrange", layout: "row" }]);
  });
});

describe("cartes sans défilement", () => {
  it("la carte grandit, sa voisine du dessous descend, sans étape « annuler »", () => {
    const below = { ...note, id: "bas", x: 0, y: 220 } as MoCard, b = fakeBoard([{ ...note, x: 0 } as MoCard, below]);
    b.api.fitContent("note", { h: 500 }); expect(b.card("note").h).toBeGreaterThanOrEqual(500); expect(b.card("bas").y).toBeGreaterThanOrEqual(500); expect(b.api.undo()).toBeFalsy();
  });
  it("regarder une carte : entière dans l'écran, au-dessus de la réponse", () => {
    const b = fakeBoard([{ ...note, x: 5000, y: 4000 } as MoCard]); b.api.show(["note"]); const v = b.host.view(), r = b.card("note");
    expect(r.x * v.k + v.x).toBeGreaterThanOrEqual(0); expect((r.x + r.w) * v.k + v.x).toBeLessThanOrEqual(1200); expect(r.y * v.k + v.y).toBeGreaterThanOrEqual(64); expect((r.y + r.h!) * v.k + v.y).toBeLessThanOrEqual(900 - 200);
  });
});

it("une carte trop haute : son début, lisible", () => {
  const b = fakeBoard([{ ...note, x: 0, y: 0, w: 900, h: 4000 } as MoCard]); b.api.show(["note"]); const v = b.host.view(); expect(v.k).toBe(0.55); expect(v.y).toBe(88);
});

describe("la couleur des chiffres", () => {
  it("le meilleur en vert, le moins bon en rouge ; la dépense sans couleur", () => {
    const t = tonesOf([{ metrics: { CPL: "10 €", CTR: "1 %", "Dépense": "5 €" } }, { metrics: { CPL: "15 €", CTR: "2 %", "Dépense": "9 €" } }, { metrics: { CPL: "40 €", CTR: "3 %", "Dépense": "1 €" } }]);
    expect(t).toEqual([{ CPL: "good", CTR: "bad" }, { CPL: "mid", CTR: "mid" }, { CPL: "bad", CTR: "good" }]);
  });
  it("tous pareils, une seule créa, un coût à zéro : pas de couleur trompeuse", () => {
    expect(tonesOf([{ metrics: { CPL: "10 €" } }, { metrics: { CPL: "10 €" } }])).toEqual([{}, {}]); expect(tonesOf([{ metrics: { CTR: "3 %" } }])).toEqual([{}]);
    expect(tonesOf([{ metrics: { CPL: "0 €" } }, { metrics: { CPL: "10 €" } }, { metrics: { CPL: "20 €" } }])).toEqual([{}, { CPL: "good" }, { CPL: "bad" }]);
  });
  it("le sens de chaque chiffre", () => {
    for (const m of ["CPA", "Coût par lead", "CPM", "Coût / achat", "Fréquence"]) expect(direction(m), m).toBe(-1);
    for (const m of ["ROAS", "CTR", "Leads", "Achats", "Hook rate", "Taux de conversion"]) expect(direction(m), m).toBe(1);
    for (const m of ["Dépense", "Budget", "Impressions"]) expect(direction(m), m).toBe(0);
    expect([figure("1 234,50 €"), figure("3.2 %"), figure("12 k€"), figure("-5"), figure("—")]).toEqual([1234.5, 3.2, 12000, -5, null]);
  });
});
