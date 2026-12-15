import { describe, expect, it } from "vitest";
import { aimAt, compensatedView, resizedCards, viewAcross, viewShowing, visibleRect, MAX_K, UNDO_MAX, type Aim, type Axis } from "@/lib/mo/board-api";
import { GRID, MAX_SIZE, MIN_SIZES, rectOf } from "@/lib/mo/geometry";
import type { MoCard } from "@/lib/mo/model";
import { boardKey, isTypingIn } from "@/lib/mo/shortcuts";
import { BigBoard, type BigBoardState } from "@/lib/mo/big-board";
import { fakeBoard } from "./mo-board-fake";

const card = (id: string, x: number, y: number, over: Partial<MoCard> = {}): MoCard => ({ id, type: "note", title: id, markdown: "", at: "2026-12-15T09:00:00Z", turn: 0, x, y, w: 400, h: 300, ...over }) as unknown as MoCard;
const frame = (id: string, x: number, y: number, w = 900, h = 400) => card(id, x, y, { type: "frame", w, h, clientId: id, clientName: id, color: "#a78bfa" } as Partial<MoCard>);
const after = (cards: MoCard[], id: string, axis: Axis, factor: number) => { const r = resizedCards(cards, id, axis, { factor }); return { ...r, at: (cid: string) => ({ ...cards.find((c) => c.id === cid)!, ...r.changes.get(cid) }) as MoCard }; };

describe("F2.5 — un seul axe, sur la grille, dans les bornes", () => {
  it("élargir ne change que la largeur, allonger que la hauteur", () => {
    const cards = [card("a", 13, 27)];
    expect([...after(cards, "a", "x", 1.35).changes]).toEqual([["a", { w: 540 }]]);
    expect([...after(cards, "a", "y", 1.35).changes]).toEqual([["a", { h: 400 }]]);
    expect([...after(cards, "a", "x", 1 / 1.35).changes]).toEqual([["a", { w: 300 }]]);
  });
  it("même quand l'autre côté est hors bornes", () => {
    expect([...after([card("a", 0, 0, { h: 60 })], "a", "x", 1.35).changes]).toEqual([["a", { w: 540 }]]);
  });
  it("bornes du type et butée", () => {
    const big = [card("a", 0, 0, { w: 1500 })];
    expect(after(big, "a", "x", 2).at("a").w).toBe(MAX_SIZE.w);
    expect(after([card("a", 0, 0, { w: MAX_SIZE.w })], "a", "x", 1.35)).toMatchObject({ limit: "max" });
    expect(after([card("a", 0, 0, { w: MIN_SIZES.note.w })], "a", "x", 1 / 1.35)).toMatchObject({ limit: "min" });
    for (const f of [1.15, 1.35, 1.8, 2, 1 / 1.15, 1 / 1.35]) expect(after([card("a", 0, 0)], "a", "x", f).at("a").w % GRID).toBe(0);
  });
  it("une carte repliée s'ouvre quand on l'allonge", () => {
    expect(after([card("a", 0, 0, { minimized: true })], "a", "y", 1.35).changes.get("a")).toEqual({ h: 400, minimized: false });
  });
});

describe("les voisines sont poussées, pas recouvertes", () => {
  it("dans l'axe, en cascade, sans toucher aux autres", () => {
    const cards = [card("a", 0, 0), card("b", 440, 0), card("c", 880, 0), card("below", 0, 400), card("far", 3000, 0), card("left", -500, 0)];
    const r = after(cards, "a", "x", 1.35);
    expect(r.at("b").x).toBe(580); expect(r.at("c").x).toBe(1020);
    expect([...r.changes.keys()].sort()).toEqual(["a", "b", "c"]);
  });
  it("une carte étroite n'est pas sautée", () => {
    const r = after([card("a", 0, 0, { w: 800 }), card("n", 840, 0, { w: 260 })], "a", "x", 2);
    expect(r.at("n").x).toBeGreaterThanOrEqual(1600);
  });
  it("le cadre grandit avec sa carte, et pousse le cadre voisin avec ses cartes", () => {
    const cards = [frame("f", 0, 0), card("a", 24, 68, { frame: "f" }), card("b", 464, 68, { frame: "f" }), frame("g", 980, 0), card("c", 1004, 68, { frame: "g" })];
    const r = after(cards, "a", "x", 1.35);
    expect(r.at("b").x).toBe(604);
    expect(r.at("f").w).toBe(604 + 400 + 24);
    const d = r.at("g").x - 980;
    expect(d).toBeGreaterThan(0);
    expect(r.at("c").x).toBe(1004 + d);
    expect(r.at("f").x + r.at("f").w).toBeLessThanOrEqual(r.at("g").x);
  });
  it("réduire ne déplace personne", () => { expect([...after([card("a", 0, 0), card("b", 440, 0)], "a", "x", 0.7).changes.keys()]).toEqual(["a"]); });
});

describe("F2.6 — quelle carte", () => {
  const cards = [card("old", 0, 0, { at: "2026-12-15T08:00:00Z" }), card("mid", 500, 0, { at: "2026-12-15T09:00:00Z" }), card("new", 1000, 0, { at: "2026-12-15T10:00:00Z" })];
  const base: Aim = { cards, selected: ["old", "mid"], hovered: { id: "mid", at: 99_000 }, last: { ids: ["old"], at: 60_000 }, center: { x: 100, y: 100 }, now: 100_000 };
  it("dans l'ordre : sélection, souris (5 s), dernière commande (60 s), dernière posée, centre", () => {
    expect(aimAt(base)).toEqual(["old", "mid"]);
    expect(aimAt({ ...base, selected: [] })).toEqual(["mid"]);
    expect(aimAt({ ...base, selected: [], hovered: { id: "mid", at: 94_000 } })).toEqual(["old"]);
    expect(aimAt({ ...base, selected: [], hovered: null, last: { ids: ["old"], at: 30_000 } })).toEqual(["new"]);
    const undated = cards.map((c) => ({ ...c, at: "" }) as MoCard);
    expect(aimAt({ ...base, cards: undated, selected: [], hovered: null, last: null })).toEqual(["old"]);
  });
  it("fermer s'arrête avant de deviner, sauf si une seule carte porte le nom", () => {
    const none = { ...base, selected: [], hovered: null, last: null };
    expect(aimAt(none, { strict: true })).toEqual([]);
    expect(aimAt(none, { strict: true, among: ["mid"] })).toEqual(["mid"]);
    expect(aimAt(none, { strict: true, among: ["mid", "old"] })).toEqual([]);
  });
  it("un cadre n'est visé que nommé ou sélectionné ; une carte d'un cadre replié ne l'est pas", () => {
    const withFrame = [frame("f", 0, 0), card("in", 24, 68, { frame: "f", at: "2026-12-15T12:00:00Z" }), ...cards];
    const none = { ...base, selected: [], hovered: null, last: null };
    expect(aimAt({ ...none, cards: [frame("f", 0, 0)] })).toEqual([]);
    expect(aimAt({ ...none, cards: withFrame })).toEqual(["in"]);
    expect(aimAt({ ...none, cards: withFrame.map((c) => (c.id === "f" ? { ...c, minimized: true } as MoCard : c)) })).toEqual(["new"]);
  });
});

describe("F2.7 — annuler", () => {
  it("rend position, taille, cadre et voisines poussées en une fois", () => {
    const start = [frame("f", 0, 0), card("a", 24, 68, { frame: "f" }), card("b", 464, 68, { frame: "f" }), card("free", 980, 0)];
    const b = fakeBoard(structuredClone(start));
    b.api.resize(["a"], "both", { factor: 2 });
    expect(b.card("free").x).toBeGreaterThan(980);
    expect(b.api.undo()).toBe("done");
    expect(b.cards().map(rectOf)).toEqual(start.map(rectOf));
    b.api.move(["a"], 2000, 0);
    expect(b.card("a").frame).toBeUndefined();
    b.api.undo();
    expect(b.card("a")).toMatchObject({ x: 24, y: 68, frame: "f" });
  });
  it("ranger s'annule, vue comprise", () => {
    const b = fakeBoard([card("a", 900, 900), card("b", 10, 10)]);
    const v = b.api.view();
    b.api.arrange("column");
    expect(b.card("b").x).toBe(b.card("a").x);
    b.api.undo();
    expect(b.card("a")).toMatchObject({ x: 900, y: 900 });
    expect(b.api.view()).toEqual(v);
  });
  it(`garde ${UNDO_MAX} étapes ; des flèches répétées n'en font qu'une`, () => {
    const b = fakeBoard([card("a", 0, 0)]);
    for (let i = 0; i < 30; i++) b.api.move(["a"], 1, 0);
    expect(b.api.undo()).toBe("done");
    expect(b.card("a").x).toBe(0);
    for (let i = 0; i < 30; i++) b.api.move(["a"], 100, 0);
    let n = 0; while (b.api.undo()) n++;
    expect(n).toBe(UNDO_MAX);
  });
  it("une carte déjà rendue par son propre « Annuler » ne compte plus : c'est l'étape d'avant", () => {
    const b = fakeBoard([card("a", 0, 0), card("z", 0, 600)]);
    b.api.resize(["a"], "x", { factor: 2 });
    b.api.close(["z"]);
    b.host.restore(["z"]);
    expect(b.api.undo()).toBe("done");
    expect(b.card("a").w).toBe(400);
  });
  it("une vue reprise à la souris n'est pas ramenée par l'annulation d'une carte", () => {
    const b = fakeBoard([card("a", 900, 0)]);
    b.api.resize(["a"], "x", { factor: 2 });
    b.host.setView({ x: 5, y: 5, k: 1 }, "settle");
    b.api.undo();
    expect(b.api.view()).toEqual({ x: 5, y: 5, k: 1 });
  });
});

describe("F2.3 — tenir une carte (souris, mains) par la même API", () => {
  it("n'écrit que dans le DOM jusqu'au relâchement, qui enregistre une fois", () => {
    const b = fakeBoard([frame("f", 0, 0), card("a", 24, 68, { frame: "f" })]);
    const g = b.api.grab("f")!;
    for (let i = 0; i < 10; i++) g.move(30, 0);
    expect(b.log.places).toBe(0);
    expect(b.drawn.get("a")).toMatchObject({ x: 324 });
    expect(g.drop()).toBe(true);
    expect(b.log.places).toBe(1);
    expect(b.card("f").x).toBe(300); expect(b.card("a").x).toBe(324);
    b.api.undo();
    expect(b.card("a").x).toBe(24);
  });
  it("étirer un bord suit la même grille et les mêmes bornes ; lâcher sans bouger n'enregistre rien", () => {
    const b = fakeBoard([card("a", 0, 0)]);
    const g = b.api.grab("a")!;
    g.stretch("e", 133, 50); expect(g.stretch("e", 5000, 0)).toEqual({ x: 0, y: 0, w: MAX_SIZE.w, h: 300 });
    g.cancel();
    expect(b.drawn.get("a")).toEqual({ x: 0, y: 0, w: 400, h: 300 });
    expect(b.api.grab("a")!.drop()).toBe(false);
    expect(b.log.places).toBe(0);
  });
  it("une vue continue ne valide qu'à la fin, en une étape", () => {
    const b = fakeBoard([card("a", 0, 0)]);
    for (let i = 0; i < 5; i++) b.api.panBy(10, 0, true);
    b.api.zoomTo(1.5, { at: { x: 0, y: 0 }, live: true });
    expect(b.log).toMatchObject({ live: 6, settle: 0, glide: 0 });
    b.api.settle(); b.api.settle();
    expect(b.log.settle).toBe(1);
    b.api.undo();
    expect(b.api.view()).toEqual({ x: 0, y: 0, k: 1 });
  });
  it("vise la carte du dessus, le cadre par son en-tête seulement", () => {
    const b = fakeBoard([frame("f", 0, 0), card("a", 100, 100, { z: 1 }), card("b", 200, 200, { z: 2 })]);
    expect(b.api.cardAt(250, 250)).toBe("b");
    expect(b.api.cardAt(50, 20)).toBe("f");
    expect(b.api.cardAt(50, 200)).toBeNull();
    expect(b.api.cardAt(90, 200, 24)).toBe("a");
  });
});

describe("la vue", () => {
  it("F2.9 — un menu qui s'ouvre ne déplace aucune carte à l'écran", () => {
    const v = { x: 100, y: 50, k: 0.7 };
    const onScreen = (view: typeof v, left: number, wx: number) => left + view.x + wx * view.k;
    const closed = compensatedView(v, 272, 0);
    expect(onScreen(closed, 0, 333)).toBe(onScreen(v, 272, 333));
    expect(compensatedView(closed, 0, 272)).toEqual(v);
  });
  it("les vues gardées pour « Annuler » suivent le bord du tableau", () => {
    const b = fakeBoard([card("a", 0, 0)]);
    b.api.zoomBy(2);
    b.api.shifted(272);
    b.api.undo();
    expect(b.api.view()).toEqual({ x: 272, y: 0, k: 1 });
  });
  it("ne bouge que si la carte déborde", () => {
    const v = { x: 0, y: 0, k: 1 }, size = { w: 1200, h: 900 };
    expect(viewShowing(v, size, { x: 100, y: 100, w: 300, h: 300 })).toBe(v);
    const moved = viewShowing(v, size, { x: 1000, y: 100, w: 400, h: 300 });
    expect(moved.k).toBe(1);
    const z = visibleRect(moved, size);
    expect(1400).toBeLessThanOrEqual(z.x + z.w + 0.01);
  });
  it("cale l'ensemble sur la largeur", () => {
    const v = viewAcross([{ x: 0, y: 0, w: 2304, h: 5000 }], { w: 1200, h: 900 }, "x")!;
    expect(v).toMatchObject({ k: 0.5, x: 24, y: 60 });
    expect(viewAcross([{ x: 0, y: 0, w: 10, h: 10 }], { w: 1200, h: 900 }, "x")!.k).toBe(MAX_K);
  });
});

describe("F2.11 — les touches", () => {
  it("M, C, Maj+M, Maj+F, et celles d'avant inchangées", () => {
    expect(boardKey({ key: "m" })).toBe("rails"); expect(boardKey({ key: "M", shift: true })).toBe("hands");
    expect(boardKey({ key: "F", shift: true })).toBe("fullscreen"); expect(boardKey({ key: "f" })).toBe("fit_fresh");
    expect(boardKey({ key: "c" })).toBe("conversation");
    expect([..."rhv"].map((key) => boardKey({ key }))).toEqual(["arrange", "arrange_row", "arrange_column"]);
    // Verr. Maj : la lettre est grande, la touche Maj n'est pas tenue.
    expect(boardKey({ key: "F" })).toBe("fit_fresh"); expect(boardKey({ key: "M" })).toBe("rails");
    // G, X, P, S restent aux cartes ; ⌘M, ⌘C au navigateur.
    expect([..."gxps"].map((key) => boardKey({ key }))).toEqual([null, null, null, null]);
    expect(boardKey({ key: "m", meta: true })).toBeNull(); expect(boardKey({ key: "c", meta: true })).toBeNull();
  });
  it("rien dans un champ, une liste ou une cellule", () => {
    for (const key of ["m", "M", "c", "F", "f", "r", "Delete", "Escape"]) expect(boardKey({ key, shift: true, typing: true })).toBeNull();
    expect(isTypingIn({ tagName: "TEXTAREA" })).toBe(true); expect(isTypingIn({ tagName: "SELECT" })).toBe(true);
    expect(isTypingIn({ tagName: "DIV", isContentEditable: true })).toBe(true); expect(isTypingIn({ tagName: "BUTTON" })).toBe(false);
  });
});

describe("F2.10 — plein écran", () => {
  const setup = (o: { grants?: boolean; supported?: boolean } = {}) => {
    const p = { native: false, now: 0, grants: o.grants ?? true, states: [] as BigBoardState[], exits: 0 };
    const b = new BigBoard({ supported: () => o.supported ?? true, request: async () => { if (!p.grants) throw new TypeError("Permissions check failed"); p.native = true; b.changed(); }, exit: async () => { p.exits++; p.native = false; b.changed(); }, native: () => p.native, onState: (s) => p.states.push(s), now: () => p.now });
    const settle = () => new Promise((r) => setTimeout(r, 0));
    return { b, p, settle };
  };
  it("accordé : tout l'écran, et la sortie rend l'interface", async () => {
    const { b, p, settle } = setup();
    b.enter(); expect(b.state).toEqual({ big: true, offer: false });
    await settle(); expect(p.native).toBe(true);
    b.leave(); await settle();
    expect(b.state.big).toBe(false); expect(p.exits).toBe(1);
  });
  it("refusé (voix, mains) : la fenêtre quand même, et « Tout l'écran » à cliquer", async () => {
    const { b, p, settle } = setup({ grants: false });
    b.enter(); await settle();
    expect(b.state).toEqual({ big: true, offer: true });
    p.grants = true; b.fill(); await settle();
    expect(b.state).toEqual({ big: true, offer: false }); expect(p.native).toBe(true);
  });
  it("Échap du navigateur ramène l'interface, et le même appui ne coupe pas la conversation", async () => {
    const { b, p, settle } = setup();
    b.enter(); await settle();
    p.native = false; p.now = 10_000; b.changed();
    expect(b.state.big).toBe(false); expect(b.justLeft()).toBe(true);
    p.now += 1_000; expect(b.justLeft()).toBe(false);
  });
  it("quitté pendant que le navigateur y allait : rien ne reste en plein écran", async () => {
    const { b, p, settle } = setup();
    b.enter(); b.leave(); await settle();
    expect(b.state.big).toBe(false); expect(p.native).toBe(false);
  });
  it("navigateur sans plein écran : la fenêtre, sans rien proposer ; une vidéo en plein écran ne cache pas les menus", async () => {
    const { b, settle } = setup({ supported: false });
    b.enter(); await settle(); expect(b.state).toEqual({ big: true, offer: false });
    const v = setup(); v.p.native = true; v.b.changed(); v.p.native = false; v.b.changed();
    expect(v.p.states).toEqual([]);
  });
});
