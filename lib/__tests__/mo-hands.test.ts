import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import { HAND_DEFAULTS as D, HANDS_REACH, HandsEngine, LightWatch, MouseTravel, OneEuro, Pace, Pinch, cameraError, handsBoard, lightOf, readHand, type HandsDone } from "@/lib/mo/hands";
import { parseHandsOrder } from "@/lib/mo/hands-orders";
import { HandsTutorial, TARGET } from "@/lib/mo/hands-tutorial";
import { parseBoardCommands } from "@/lib/mo/commands";
import { parseVoiceOrder } from "@/lib/mo/conversation";
import type { BoardApi } from "@/lib/mo/board-api";
import type { MoCard } from "@/lib/mo/model";
import { fakeBoard } from "./mo-board-fake";
import { ASPECT, Player, hand, type Pose } from "./mo-hands-fake";

const card = (id: string, x: number, y: number, over: Partial<MoCard> = {}): MoCard => ({ id, type: "note", title: id, at: "2026-12-15T09:00:00Z", turn: 0, x, y, w: 400, h: 300, ...over }) as unknown as MoCard;
const MID = { x: ASPECT / 2, y: 0.5 };
/** Picture heights per board px: the zone is three hands wide for 1200 px. */
const U = (3 * 0.2) / 1200;

/** Board 1200 × 900, one card under the middle, hands already leading. */
function scene(cards = [card("a", 400, 300), card("b", 900, 600, { w: 280, h: 160 })]) {
  const b = fakeBoard(cards);
  const done: HandsDone[] = [], fronts: string[] = []; let idle = 0;
  const e = new HandsEngine(handsBoard(b.api), { size: () => ({ w: 1200, h: 900 }), front: (id) => fronts.push(id), done: (k) => done.push(k), idle: () => { idle++; } });
  const p = new Player(e);
  return { b, e, p, done, fronts, idle: () => idle };
}
const ready = (cards?: MoCard[]) => { const s = scene(cards); s.p.palm(); return s; };
const pinch = (at: { x: number; y: number }, o: Partial<Pose> = {}): Pose => ({ ...at, gap: 0.15, ...o });
const fist = (at: { x: number; y: number }, o: Partial<Pose> = {}): Pose => ({ ...at, pose: "fist", gap: 0.1, ...o });
/** A place of the board → where the hand must be. The palm sits a little off the fingers: the zone is read from the engine. */
const on = (p: Player, x: number, y: number) => { const z = p.last.zone!; return { x: z.x + (x / 1200) * z.w, y: z.y + (y / 900) * z.h }; };

describe("lire une main", () => {
  it("paume, pointage, poing", () => {
    expect(readHand(hand({ ...MID, pose: "palm" }), ASPECT)).toMatchObject({ palm: true, fist: false });
    expect(readHand(hand({ ...MID }), ASPECT)).toMatchObject({ palm: false, fist: false });
    expect(readHand(hand({ ...MID, pose: "fist", gap: 0.1 }), ASPECT)).toMatchObject({ palm: false, fist: true });
  });
  it("le dos de la main n'est pas une paume, des deux côtés", () => {
    for (const side of ["Left", "Right"] as const) {
      expect(readHand(hand({ ...MID, pose: "palm", side }), ASPECT)!.palm).toBe(true);
      expect(readHand(hand({ ...MID, pose: "palm", side, back: true }), ASPECT)!.palm).toBe(false);
    }
  });
  it("image en miroir, curseur entre le pouce et l'index, écart rapporté à la main", () => {
    const r = readHand(hand({ x: 0.3, y: 0.4, gap: 0.5, size: 0.1 }), ASPECT)!;
    expect(r.at.x).toBeCloseTo(0.3); expect(r.at.y).toBeCloseTo(0.4); expect(r.gap).toBeCloseTo(0.5); expect(r.size).toBeCloseTo(0.1);
    expect(readHand({ image: [], world: [], side: null }, ASPECT)).toBeNull();
  });
});

describe("F3.1 — le pincement", () => {
  const run = (steps: Array<[number, number, boolean?]>) => { const p = new Pinch(); return steps.map(([t, gap, fist]) => p.step(t, { gap, fist: !!fist })); };
  it("ferme sous 0,28 pendant 50 ms, ouvre au-dessus de 0,45 pendant 80 ms", () => {
    expect(run([[0, 0.8], [33, 0.2], [66, 0.2], [99, 0.2]])).toEqual([null, null, null, "close"]);
    expect(run([[0, 0.8], [33, 0.2], [99, 0.2], [132, 0.6], [165, 0.6], [230, 0.6]])).toEqual([null, null, "close", null, null, "open"]);
  });
  it("entre les deux seuils, rien ne change", () => {
    expect(run([[0, 0.8], [33, 0.35], [200, 0.35]])).toEqual([null, null, null]);
    expect(run([[0, 0.8], [33, 0.2], [99, 0.2], [132, 0.4], [500, 0.44]]).at(-1)).toBeNull();
  });
  it("un tremblement d'une image n'ouvre ni ne ferme", () => {
    expect(run([[0, 0.8], [33, 0.2], [66, 0.5], [99, 0.2], [132, 0.5]]).every((x) => x === null)).toBe(true);
  });
  it("poing refusé ; une main qui arrive fermée doit d'abord s'ouvrir", () => {
    expect(run([[0, 0.8], [33, 0.1, true], [300, 0.1, true]])).toEqual([null, null, null]);
    expect(run([[0, 0.1], [300, 0.1]])).toEqual([null, null]);
  });
});

describe("la paume prend la main", () => {
  it("tenue 0,8 s : active ; avant, aucun geste ne touche au tableau", () => {
    const { b, p, e, done } = scene();
    p.show([{ ...MID }], 300); p.show([pinch(MID)], 300); p.glide(pinch(MID), { x: 0.3, y: 0.3 }, 500);
    expect(b.drawn.size).toBe(0); expect(done).toEqual([]);
    expect(p.show([{ ...MID, pose: "palm" }], 700).phase).toBe("waiting");
    expect(p.last.palm).toBeGreaterThan(0.6);
    p.show([{ ...MID, pose: "palm" }], 200);
    expect(e.phase).toBe("active");
  });
  it("une paume qui bouge ne compte pas", () => {
    const { p, e } = scene();
    p.glide({ ...MID, pose: "palm" }, { x: 0.2, y: 0.3 }, 1500);
    expect(e.phase).toBe("waiting");
  });
  it("gardée, elle ne s'éteint pas d'elle-même ; refaite, elle met en pause, puis reprend", () => {
    const { p, e } = scene();
    p.show([{ ...MID, pose: "palm" }], 3000); expect(e.phase).toBe("active");
    p.show([{ ...MID }], 300); p.show([{ ...MID, pose: "palm" }], 1000); expect(e.phase).toBe("paused"); expect(p.last.status).toBe("paused");
    p.show([{ ...MID }], 300); p.show([{ ...MID, pose: "palm" }], 1000); expect(e.phase).toBe("active");
  });
  it("mains baissées : reprise directe avant 10 s, paume redemandée après ; caméra rendue après 5 min", () => {
    const { p, e, idle } = ready();
    p.show([], 5000); expect(p.last.status).toBe("none"); p.show([{ ...MID }], 100); expect(e.phase).toBe("active");
    p.show([], 10_500); expect(e.phase).toBe("waiting");
    p.show([], 5 * 60_000); expect(idle()).toBe(1);
  });
});

describe("pincer : sélectionner, déplacer, déplacer la vue", () => {
  it("le curseur éclaire la carte visée, et la voix sait laquelle", () => {
    const { b, p } = ready();
    const f = p.show([{ ...on(p, 600, 450) }], 400);
    expect(f.aimed).toBe("a"); expect(f.cursors[0].x).toBeGreaterThan(400);
    expect(b.api.target()).toEqual(["a"]);
  });
  it("bref sur une carte : sélection ; bref sur le vide : plus rien de sélectionné", () => {
    const { b, p, done, fronts } = ready();
    const at = on(p, 600, 450);
    p.show([at], 300); p.show([pinch(at)], 150); p.show([at], 300);
    expect(b.api.selection()).toEqual(["a"]); expect(fronts).toEqual(["a"]); expect(done).toEqual(["tap"]); expect(b.log.places).toBe(0);
    const empty = on(p, 100, 100);
    p.glide(at, empty, 400); p.show([empty], 400); p.show([pinch(empty)], 150); p.show([empty], 300);
    expect(b.api.selection()).toEqual([]);
  });
  it("sur une carte : elle suit, rien n'est enregistré avant le relâchement, une seule annulation", () => {
    const { b, p, done } = ready();
    const from = on(p, 600, 450), to = { x: from.x - 200 * U, y: from.y };
    p.show([from], 400); p.show([pinch(from)], 200); p.glide(pinch(from), to, 600); p.show([pinch(to)], 600);
    expect(p.last.held).toBe("a"); expect(p.last.status).toBe("held");
    expect(b.log.places).toBe(0); expect(b.drawn.get("a")!.x).toBeLessThan(260);
    p.show([to], 300);
    expect(b.log.places).toBe(1); expect(b.card("a").x).toBeLessThanOrEqual(240); expect(b.card("a").x).toBeGreaterThanOrEqual(180); expect(done).toEqual(["move"]);
    b.api.undo(); expect(b.card("a")).toMatchObject({ x: 400, y: 300 });
  });
  it("sur le vide : la vue se déplace, enregistrée au relâchement", () => {
    const { b, p, done } = ready();
    const from = on(p, 100, 100), to = { x: from.x + 150 * U, y: from.y };
    p.show([from], 400); p.show([pinch(from)], 200); p.glide(pinch(from), to, 500); p.show([pinch(to)], 500);
    expect(p.last.status).toBe("pan"); expect(b.log.settle).toBe(0); expect(b.host.view().x).toBeGreaterThan(100);
    p.show([to], 300);
    expect(b.log.settle).toBe(1); expect(done).toEqual(["pan"]); expect(b.log.places).toBe(0);
  });
  it("la cible est celle d'avant la fermeture des doigts", () => {
    const { p, b } = ready();
    const edge = on(p, 780, 450), off = on(p, 850, 450);
    p.show([edge], 500); p.glide(pinch(edge), off, 100); p.show([pinch(off)], 100);
    expect(p.last.held).toBe("a"); void b;
  });
  it("la main qui recule en ouvrant les doigts n'emmène plus la carte", () => {
    const { b, p } = ready();
    const at = on(p, 600, 450), to = { x: at.x - 0.08, y: at.y };
    p.show([at], 300); p.show([pinch(at)], 100); p.glide(pinch(at), to, 300); p.show([pinch(to)], 400);
    const x = b.drawn.get("a")!.x;
    p.show([{ ...at, gap: 0.6 }], 200);
    expect(b.log.places).toBe(1); expect(b.card("a").x).toBe(x);
  });
  it("une carte fermée pendant qu'on la tient n'est pas remise", () => {
    const { b, p } = ready();
    const at = on(p, 600, 450);
    p.show([at], 300); p.show([pinch(at)], 100); p.glide(pinch(at), { x: at.x + 0.05, y: at.y }, 300);
    b.api.close(["a"]); p.show([at], 300);
    expect(b.cards().map((c) => c.id)).toEqual(["b"]); expect(b.log.places).toBe(0);
  });
});

describe("zoom d'une seule main : le poing", () => {
  it("levé, il zoome ; baissé, il dézoome ; l'endroit visé reste sous la main, aucune carte ne bouge", () => {
    const { b, p, done } = ready(); const at = on(p, 600, 450), before = b.host.view();
    p.show([at], 300); p.show([fist(at)], 300); expect(p.last.status).toBe("zoom");
    p.glide(fist(at), { x: at.x, y: at.y - 0.2 }, 600); p.show([fist({ x: at.x, y: at.y - 0.2 })], 400);
    const up = b.host.view(); expect(up.k / before.k).toBeGreaterThan(1.5); expect(up.k / before.k).toBeLessThan(2.1);
    expect(p.last.label).toMatch(/^Zoom \d+ %$/);
    p.show([{ x: at.x, y: at.y - 0.2 }], 300); expect(done).toEqual(["zoom"]); expect(b.log.places).toBe(0);
    const low = { x: at.x, y: at.y - 0.2 }; p.show([fist(low)], 300); p.glide(fist(low), { x: at.x, y: at.y + 0.2 }, 800); p.show([fist({ x: at.x, y: at.y + 0.2 })], 400);
    expect(b.host.view().k).toBeLessThan(before.k);
  });
  it("un poing qui tremble, ou une main qui arrive fermée, ne zoome pas", () => {
    const { b, p } = ready(); const at = on(p, 600, 450), k = b.host.view().k;
    p.show([at], 200); p.show([fist(at)], 300); p.glide(fist(at), { x: at.x, y: at.y - 0.02 }, 200); p.show([at], 300); expect(b.host.view().k).toBe(k);
    p.show([], 600); p.show([fist(at)], 300); p.glide(fist(at), { x: at.x, y: at.y - 0.2 }, 400); expect(b.host.view().k).toBe(k);
  });
  it("la main qui se rouvre, paume face à la caméra, ne met pas en pause", () => {
    const { e, p } = ready(); const at = on(p, 600, 450);
    p.show([at], 200); p.show([fist(at)], 500); p.show([{ ...at, pose: "palm" }], 3000); expect(e.phase).toBe("active");
    p.show([at], 300); p.show([{ ...at, pose: "palm" }], 1000); expect(e.phase).toBe("paused");
  });
  it("une carte tenue n'est pas lâchée pour un zoom", () => {
    const { b, p } = ready(); const at = on(p, 600, 450), k = b.host.view().k;
    p.show([at], 300); p.show([pinch(at)], 150); p.glide(pinch(at), { x: at.x + 0.1, y: at.y }, 400); p.glide(fist({ x: at.x + 0.1, y: at.y }), { x: at.x + 0.1, y: at.y - 0.1 }, 500);
    expect(b.host.view().k).toBe(k);
  });
});

describe("F3.1 — deux mains : 300 ms séparent le zoom de l'étirement", () => {
  const second = (p: Player, x = 1300, y = 450) => on(p, x, y);
  it("ensemble, même sur une carte : zoom autour du milieu, la carte ne bouge pas", () => {
    const { b, p, done } = ready();
    const a = on(p, 600, 450), c = second(p, 1000);
    p.show([a, c], 400); p.show([pinch(a)].concat(c), 66); p.show([pinch(a), pinch(c)], 200);
    p.glide(pinch(a), { x: a.x - 0.15, y: a.y }, 600, (k) => [pinch({ x: c.x + 0.15 * k, y: c.y })]);
    p.show([pinch({ x: a.x - 0.15, y: a.y }), pinch({ x: c.x + 0.15, y: c.y })], 600);
    expect(p.last.status).toBe("zoom"); expect(p.last.label).toMatch(/^Zoom \d+ %$/); expect(b.host.view().k).toBeGreaterThan(1.5);
    p.show([{ x: a.x - 0.15, y: a.y }, { x: c.x + 0.15, y: c.y }], 300);
    expect(done).toEqual(["zoom"]); expect(b.card("a")).toMatchObject({ x: 400, y: 300, w: 400, h: 300 }); expect(b.log.places).toBe(0);
    b.api.undo(); expect(b.host.view().k).toBe(1);
  });
  it("mains qui tremblent de moins de 8 % : pas de zoom", () => {
    const { b, p } = ready();
    const a = on(p, 300, 450), c = second(p, 1000);
    p.show([a, c], 300); p.show([pinch(a), pinch(c)], 200); p.glide(pinch(a), { x: a.x - 0.02, y: a.y }, 300, () => [pinch(c)]);
    expect(b.host.view().k).toBe(1);
  });
  it("s'approcher de la caméra ne zoome pas", () => {
    const { b, p } = ready();
    const pair = (s: number) => [pinch({ x: MID.x - s, y: 0.5 }, { size: s }), pinch({ x: MID.x + s, y: 0.5 }, { size: s })];
    p.show(pair(0.2).map((h) => ({ ...h, gap: 0.8 })), 300); p.show(pair(0.2), 200);
    for (let s = 0.2; s < 0.3; s += 0.005) p.show(pair(s));
    expect(b.host.view().k).toBeCloseTo(1, 1);
  });
  const stretch = (dx: number, dy: number, cards?: MoCard[]) => {
    const s = ready(cards), { p } = s;
    const a = on(p, 600, 450), c = second(p, 1000);
    p.show([a, c], 400); p.show([pinch(a)].concat(c), 500); p.show([pinch(a), pinch(c)], 200);
    const to = { x: c.x + dx * U, y: c.y + dy * U };
    p.glide(pinch(c), to, 600, () => [pinch(a)]); p.show([pinch(a), pinch(to)], 600);
    return { ...s, a, c: to };
  };
  it("plus tard, la première tenant une carte : largeur seule, axe verrouillé", () => {
    const { b, p, done, a, c } = stretch(160, 20);
    expect(p.last.status).toBe("width"); expect(p.last.axis).toBe("x"); expect(p.last.label).toMatch(/^Largeur \d+$/);
    // Locked: going down now changes nothing but the width.
    p.glide(pinch(c), { x: c.x, y: c.y + 0.1 }, 400, () => [pinch(a)]);
    p.show([a, c], 300);
    expect(b.card("a")).toMatchObject({ x: 400, y: 300, h: 300 }); expect(b.card("a").w).toBeGreaterThanOrEqual(560); expect(b.card("a").w).toBeLessThanOrEqual(660); expect(done).toEqual(["stretch"]);
    b.api.undo(); expect(b.card("a").w).toBe(400);
  });
  it("vers le bas : hauteur seule, plus haute", () => {
    const { b, p, a, c } = stretch(10, 160);
    expect(p.last.status).toBe("height"); p.show([a, c], 300);
    expect(b.card("a")).toMatchObject({ x: 400, y: 300, w: 400 }); expect(b.card("a").h).toBeGreaterThan(400);
  });
  it("l'axe attend 24 px", () => { const { p } = stretch(14, 0); expect(p.last.axis).toBeNull(); expect(p.last.status).toBe("held"); });
  it("carte repliée : elle le dit, et ne change pas", () => {
    const { b, p, a, c } = stretch(160, 0, [card("a", 400, 430, { minimized: true })]);
    expect(p.last.label).toBe("Déplie la carte pour l'étirer"); p.show([a, c], 300); expect(b.card("a").w).toBe(400);
  });
  it("après l'étirement, la première main tient encore la carte", () => {
    const { b, p, a, c } = stretch(160, 0);
    p.show([pinch(a), c], 300); expect(p.last.held).toBe("a"); expect(b.log.places).toBe(0);
  });
  it("une main bien plus petite, celle de derrière, n'est pas prise", () => {
    const { p } = ready();
    const a = on(p, 600, 450);
    expect(p.show([a, { ...on(p, 1100, 450), size: 0.08 }], 300).cursors).toHaveLength(1);
  });
});

describe("F3.1 — main perdue", () => {
  const holding = () => { const s = ready(); const at = on(s.p, 600, 450); s.p.show([at], 300); s.p.show([pinch(at)], 100); s.p.glide(pinch(at), { x: at.x - 0.05, y: at.y }, 400); return { ...s, at: { x: at.x - 0.05, y: at.y } }; };
  it("moins de 350 ms : la carte est gardée, et ne saute pas au retour", () => {
    const { b, p, at } = holding();
    p.show([pinch(at)], 500); const x = b.drawn.get("a")!.x;
    p.show([], 250); expect(p.last.held).toBe("a"); expect(b.log.places).toBe(0);
    p.show([pinch({ x: at.x + 0.08, y: at.y })], 100);
    expect(p.last.held).toBe("a"); expect(b.drawn.get("a")!.x).toBe(x);
  });
  it("au-delà : posée là où elle est ; au retour, il faut rouvrir les doigts", () => {
    const { b, p, at, done } = holding();
    p.show([], 450); expect(b.log.places).toBe(1); expect(done).toEqual(["move"]); expect(p.last.held).toBeNull();
    p.show([pinch(at)], 500); expect(p.last.held).toBeNull();
    p.show([at], 200); p.show([pinch(at)], 200); expect(p.last.held).toBe("a");
  });
});

describe("F3.7 — la souris et le clavier gagnent toujours", () => {
  it("la carte tenue est posée et enregistrée, la paume est redemandée après 1,5 s de calme", () => {
    const { b, p, e, done } = ready();
    const at = on(p, 600, 450);
    p.show([at], 300); p.show([pinch(at)], 100); p.glide(pinch(at), { x: at.x - 0.08, y: at.y }, 400);
    expect(b.log.places).toBe(0);
    e.input(p.t);
    expect(b.log.places).toBe(1); expect(done).toEqual(["move"]); expect(e.phase).toBe("mouse"); expect(b.card("a").x).toBeLessThan(400);
    const x = b.card("a").x;
    p.show([pinch(at)], 400); p.show([at], 300); p.show([pinch(at)], 300); p.glide(pinch(at), { x: 0.3, y: 0.3 }, 300);
    expect(b.card("a").x).toBe(x); expect(p.last.status).toBe("mouse"); expect(p.last.cursors).toEqual([]);
    e.input(p.t); p.show([{ ...MID }], 100); p.show([{ ...MID, pose: "palm" }], 1200); expect(e.phase).toBe("mouse");
    p.show([{ ...MID, pose: "palm" }], 1500); expect(e.phase).toBe("active");
  });
  it("6 px de souris en 200 ms, pas une table qui vibre", () => {
    const m = new MouseTravel();
    expect([m.move(0, 100, 100), m.move(10, 103, 100), m.move(20, 107, 100)]).toEqual([false, false, true]);
    const shaky = new MouseTravel(); let taken = false;
    for (let t = 0; t < 5000; t += 100) taken ||= shaky.move(t, 100 + (t % 200 ? 1 : 0), 100);
    expect(taken).toBe(false);
  });
  it("panneau ouvert : ce qui est tenu est posé, plus rien ne bouge", () => {
    const { b, p, e } = ready();
    const at = on(p, 600, 450);
    p.show([at], 300); p.show([pinch(at)], 100); p.glide(pinch(at), { x: at.x - 0.08, y: at.y }, 300);
    e.block(true); expect(b.log.places).toBe(1); const x = b.card("a").x;
    p.show([at], 300); p.show([pinch(at)], 200); p.glide(pinch(at), { x: at.x - 0.2, y: at.y }, 300);
    expect(b.card("a").x).toBe(x); expect(b.log.places).toBe(1); expect(p.last.cursors).toEqual([]);
  });
});

describe("F3.2 — liste fermée des effets", () => {
  it("la main n'a que ces fonctions : ni fermer, ni ranger, ni écrire ailleurs", () => {
    const { b } = scene();
    expect([...HANDS_REACH]).toEqual(["cards", "view", "toWorld", "cardAt", "aim", "select", "grab", "panBy", "zoomTo", "settle"]);
    expect(Object.keys(handsBoard(b.api)).sort()).toEqual([...HANDS_REACH].sort());
  });
  it("même sur un jeu de gestes au hasard, rien d'autre n'est appelé", () => {
    const b = fakeBoard([card("a", 400, 300), card("b", 900, 600), card("c", 100, 100)]);
    const called = new Set<string>();
    const spy = new Proxy(b.api, { get: (o, k) => { const v = Reflect.get(o, k); return typeof v === "function" ? (...a: unknown[]) => { called.add(String(k)); return (v as (...x: unknown[]) => unknown)(...a); } : v; } }) as BoardApi;
    const e = new HandsEngine(handsBoard(spy), { size: () => ({ w: 1200, h: 900 }), front: () => undefined, done: () => undefined, idle: () => undefined });
    const p = new Player(e); p.palm();
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 600; i++) {
      const one = (): Pose => ({ x: rnd() * ASPECT, y: rnd(), gap: rnd() < 0.6 ? 0.1 : 0.8, pose: rnd() < 0.05 ? "palm" : "point" });
      const from = one(), two = rnd() < 0.5 ? [one()] : [];
      p.glide(from, { x: rnd() * ASPECT, y: rnd() }, 200, () => two);
      if (e.phase !== "active") p.palm();
    }
    e.reset();
    expect([...called].filter((k) => !(HANDS_REACH as readonly string[]).includes(k))).toEqual([]);
    expect(called.has("grab") && called.has("panBy") && called.has("zoomTo")).toBe(true);
    expect(b.cards()).toHaveLength(3);
  });
});

describe("lissage, cadence, lumière, erreurs", () => {
  it("une main au repos ne fait pas trembler le curseur, une main rapide ne traîne pas", () => {
    const f = new OneEuro(); let out = 0;
    for (let i = 0; i < 60; i++) out = f.next(i * 33, 500 + (i % 2 ? 4 : -4));
    expect(Math.abs(out - 500)).toBeLessThan(2);
    const q = new OneEuro(); for (let i = 0; i < 30; i++) out = q.next(i * 33, i * 40);
    expect(29 * 40 - out).toBeLessThan(90);
  });
  it("30 lectures par seconde au plus, 15 quand la machine est lente", () => {
    const p = new Pace(); let n = 0;
    for (let t = 0; t < 1000; t += 1000 / 60) if (p.due(t)) n++;
    expect(n).toBeLessThanOrEqual(31); expect(n).toBeGreaterThanOrEqual(29);
    const said = Array.from({ length: 200 }, () => p.spent(60)).filter(Boolean); expect(said).toHaveLength(1); expect(p.slow).toBe(true);
    n = 0; for (let t = 2000; t < 3000; t += 1000 / 60) if (p.due(t)) n++;
    expect(n).toBeLessThanOrEqual(16);
    const quick = new Pace(); quick.spent(2000); for (let i = 0; i < 200; i++) quick.spent(15); expect(quick.slow).toBe(false);
  });
  it("sombre ou à contre-jour seulement si cela dure", () => {
    const px = (f: (x: number, y: number) => number) => Array.from({ length: 32 * 24 * 4 }, (_, i) => f(Math.floor(i / 4) % 32, Math.floor(i / 4 / 32)));
    expect(lightOf(px(() => 20), 32, 24)).toMatchObject({ backlit: false }); expect(lightOf(px(() => 20), 32, 24).mean).toBeCloseTo(20);
    const back = lightOf(px((x, y) => (x > 8 && x < 23 && y > 6 ? 60 : 220)), 32, 24); expect(back.backlit).toBe(true);
    const w = new LightWatch(); const dark = { mean: 20, backlit: false };
    expect([w.step(0, dark, false), w.step(2000, dark, false), w.step(3000, dark, false), w.step(4000, { mean: 90, backlit: false }, false)]).toEqual([null, null, "dark", null]);
    expect([w.step(5000, back, true), w.step(9000, back, true), w.step(10_000, back, false), w.step(13_000, back, false)]).toEqual([null, null, null, "backlit"]);
  });
  it("chaque refus du navigateur a son texte", () => {
    const named = (name: string) => cameraError(Object.assign(new Error("x"), { name }));
    expect([named("NotAllowedError"), named("NotFoundError"), named("NotReadableError"), named("Weird"), cameraError(null)]).toEqual(["refused", "missing", "taken", "lost", "lost"]);
  });
  it("rien n'est attendu plus de 350 ms, 800 ms, 24 px : les seuils de la spec", () => {
    expect(D).toMatchObject({ closeAt: 0.28, openAt: 0.45, palmMs: 800, togetherMs: 300, axisPx: 24, lostMs: 350, aimBackMs: 80, mousePx: 6, mouseMs: 200, fps: 30, slowFps: 15 });
  });
});

describe("ordres dits ou tapés", () => {
  it("allumer, éteindre, revoir le tuto", () => {
    for (const s of ["active les mains", "Mo, active les mains s'il te plaît", "Activer les mains.", "allume la caméra", "mets le mode mains", "pilote avec les mains", "je veux piloter avec mes mains", "active le contrôle avec les mains", "réactive les gestes"]) expect([s, parseHandsOrder(s)]).toEqual([s, "on"]);
    for (const s of ["coupe les mains", "éteins la caméra", "Mo, éteins la caméra", "désactive les mains", "arrête les mains", "arrête le contrôle avec les mains", "ferme la webcam", "repasse à la souris", "coupe les gestes"]) expect([s, parseHandsOrder(s)]).toEqual([s, "off"]);
    for (const s of ["refais le tuto", "refais le tuto des mains", "remontre-moi le tutoriel", "relance le tuto des gestes"]) expect([s, parseHandsOrder(s)]).toEqual([s, "tutorial"]);
  });
  it("le reste continue son chemin", () => {
    for (const s of ["", "active la campagne demain", "montre les créas avec des mains", "coupe la campagne", "éteins la campagne caméra", "la caméra du client est coupée", "arrête", "active les alertes", "allume", "lance la campagne", "montre le tuto du client LPEV", "je prends la main", "je te rends la main", "coupe le micro", "ferme la carte"]) expect([s, parseHandsOrder(s)]).toEqual([s, null]);
  });
  it("aucun autre ordre ne les prend avant", () => {
    for (const s of ["active les mains", "éteins la caméra", "arrête les mains", "coupe les mains", "refais le tuto"]) { expect([s, parseVoiceOrder(s)]).toEqual([s, null]); expect([s, parseBoardCommands(s, { cards: [], clients: [] })]).toEqual([s, null]); }
  });
});

describe("F3.9 — le tutoriel", () => {
  const SIZE = { w: 390, h: 280 };
  const play = () => { const t = new HandsTutorial(10_000, () => SIZE); const p = new Player(t.engine, (f, at) => { t.tick(at); t.frame(f); }); return { t, p }; };
  const place = (t: HandsTutorial, p: Player, wx: number, wy: number) => { const v = t.view(), z = p.last.zone!; return { x: z.x + ((wx * v.k + v.x) / SIZE.w) * z.w, y: z.y + ((wy * v.k + v.y) / SIZE.h) * z.h }; };
  it("cinq étapes, chacune passée par le vrai geste", () => {
    const { t, p } = play();
    expect(t.current).toBe("palm"); p.show([{ ...MID, pose: "palm" }], 900); expect(t.passed).toBe(true);
    p.show([{ ...MID }], 800); expect(t.current).toBe("move");
    const c = t.card, from = place(t, p, c.x + c.w / 2, c.y + c.h / 2), to = place(t, p, TARGET.x + TARGET.w / 2, TARGET.y + TARGET.h / 2);
    p.show([from], 400); p.show([pinch(from)], 150); p.glide(pinch(from), to, 500); p.show([pinch(to)], 500); expect(t.passed).toBe(false);
    p.show([to], 200); expect(t.passed).toBe(true); p.show([to], 800); expect(t.current).toBe("zoom");
    const l = { x: 0.5, y: 0.5 }, r = { x: 0.9, y: 0.5 };
    p.show([l], 300); p.show([fist(l)], 300); p.glide(fist(l), { x: 0.5, y: 0.35 }, 500); p.show([fist({ x: 0.5, y: 0.35 })], 300);
    expect(t.passed).toBe(true); p.show([l, r], 900); expect(t.current).toBe("stretch"); expect(t.card).toMatchObject({ x: 60, y: 80, w: 280, h: 160 });
    const h = place(t, p, 200, 160), q = { x: h.x + 0.3, y: h.y };
    p.show([h, q], 400); p.show([pinch(h), q], 500); p.show([pinch(h), pinch(q)], 150); p.glide(pinch(q), { x: q.x + 0.1, y: q.y }, 500, () => [pinch(h)]); expect(t.wide).toBe(true); expect(t.passed).toBe(false);
    p.show([pinch(h), q], 400); p.show([pinch(h), pinch(q)], 150); p.glide(pinch(q), { x: q.x, y: q.y + 0.12 }, 500, () => [pinch(h)]); p.show([pinch(h), pinch({ x: q.x, y: q.y + 0.12 })], 300); expect(t.tall).toBe(true); expect(t.passed).toBe(true);
    p.show([h, q], 900); expect(t.current).toBe("mouse");
    t.input(p.t); expect(t.passed).toBe(true); p.show([], 800); expect(t.finished).toBe(true);
  });
  it("la souris ne valide que la dernière étape ; chaque étape peut se passer", () => {
    const { t } = play();
    t.input(10_100); expect(t.passed).toBe(false);
    for (const id of ["palm", "move", "zoom", "stretch", "mouse"]) { expect(t.current).toBe(id); t.skip(10_200); }
    expect(t.finished).toBe(true); t.skip(10_300); expect(t.step).toBe(5);
  });
  it("aide après 12 s selon ce que voit la caméra, « Passer » en avant après 25 s", () => {
    const { t, p } = play();
    p.show([], 11_000); expect(t.hint(p.t)).toBeNull(); p.show([], 1500); expect(t.hint(p.t)).toMatch(/Je ne vois pas ta main/); expect(t.late(p.t)).toBe(false);
    p.show([{ ...MID }], 13_000); expect(t.hint(p.t)).toMatch(/paume/); expect(t.late(p.t)).toBe(true);
  });
  it("hors du cadre, la carte déplacée ne valide pas", () => {
    const { t, p } = play(); t.skip(10_000); p.palm();
    const from = place(t, p, 200, 160), to = place(t, p, 330, 160);
    p.show([from], 300); p.show([pinch(from)], 150); p.glide(pinch(from), to, 300); p.show([to], 300);
    expect(t.current).toBe("move"); expect(t.passed).toBe(false); expect(t.card.x).toBeGreaterThan(60);
  });
});

describe("F3.3 — les en-têtes du site", () => {
  it("caméra pour notre origine seulement, le reste inchangé, rien vers Google", async () => {
    const all = (await nextConfig.headers!()).flatMap((r) => r.headers.map((h) => ({ source: r.source, ...h })));
    const policy = all.filter((h) => h.key === "Permissions-Policy");
    expect(policy).toEqual([{ source: "/(.*)", key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=(), payment=(), usb=()" }]);
    const csp = all.filter((h) => h.key === "Content-Security-Policy"); expect(csp).toHaveLength(1);
    expect(csp[0].value.split("; ").find((d) => d.startsWith("connect-src"))).toBe("connect-src 'self' https://graph.facebook.com");
    expect(csp[0].value.split("; ").find((d) => d.startsWith("script-src"))).toBe("script-src 'self' 'unsafe-eval' 'unsafe-inline'");
    expect(csp[0].value.replace("https://fonts.googleapis.com", "")).not.toMatch(/google/);
  });
});
