/**
 * The tutorial of the hands (spec v3 F3): five steps, each one passed by doing
 * the gesture, on a small board of its own. That board is a real one
 * (lib/mo/board-api.ts) held in memory, read by a real engine (lib/mo/hands.ts):
 * what is learnt here is exactly what happens on the true board, and nothing
 * done here can reach it. Pure: the panel (components/mo/hands/panel.tsx) draws it.
 */

import { createBoardApi, patched, type View } from "@/lib/mo/board-api";
import type { Rect } from "@/lib/mo/geometry";
import { HandsEngine, handsBoard, type HandsDone, type HandsFrame } from "@/lib/mo/hands";
import type { MoCard } from "@/lib/mo/model";

export const TUTORIAL_STEPS = [
  { id: "palm", title: "Montre ta paume", text: "Main ouverte vers la caméra, sans bouger." },
  { id: "move", title: "Pince et déplace", text: "Vise la carte, joins le pouce et l'index, pose-la dans le cadre." },
  { id: "zoom", title: "Zoome avec le poing", text: "Ferme le poing et lève-le pour zoomer. Baisse-le pour dézoomer. Ouvre la main pour finir." },
  { id: "stretch", title: "Étire la carte", text: "Tiens la carte d'une main. De l'autre, pince et tire sur le côté. Recommence vers le bas." },
  { id: "mouse", title: "Reprends la souris", text: "Bouge ta souris ou appuie sur une touche : tu as la main tout de suite." },
] as const;
export type TutorialStep = (typeof TUTORIAL_STEPS)[number]["id"];

/** After a success, before a help, before « Passer » becomes the main button. */
export const NEXT_MS = 700, HINT_MS = 12_000, LATE_MS = 25_000;
const ZOOMED = 1.3, STRETCHED = 1.25;

const CARD = { x: 60, y: 80, w: 280, h: 160 };
/** Where the card goes at step 2 (world). */
export const TARGET: Rect = { x: 380, y: 260, w: 340, h: 220 };
/** The piece of world the small board shows. */
const WORLD = { w: 780, h: 560 };

export class HandsTutorial {
  readonly engine: HandsEngine;
  /** Which step (5 = finished), and whether it has just been passed. */
  step = 0; passed = false;
  /** Step 4: the two halves. */
  wide = false; tall = false;
  private since: number; private passedAt = 0; private now: number;
  private cards: MoCard[] = [start()];
  private live: Rect = CARD;
  private shown: View = { x: 0, y: 0, k: 0 };
  private last: HandsFrame | null = null;

  constructor(now: number, private size: () => { w: number; h: number }, idle: () => void = () => undefined) {
    this.since = this.now = now;
    const api = createBoardApi({
      cards: () => this.cards,
      place: (changes) => { this.cards = this.cards.map((c) => { const p = changes.get(c.id); return p ? patched(c, p) : c; }); this.live = rectOf(this.cards[0]); },
      draw: (rects) => { this.live = rects.get("essai") ?? this.live; },
      remove: () => undefined, restore: () => false,
      selection: () => [], select: () => undefined,
      view: () => this.view(), setView: (v) => { this.shown = v; },
      size, rails: () => ({ left: false, right: false }), setRails: () => undefined, big: () => false, setBig: () => undefined,
      now: () => this.now,
    });
    this.engine = new HandsEngine(handsBoard(api), { size, front: () => undefined, done: (kind) => this.did(kind), idle });
  }

  /** The card as it is now, gesture included. */
  get card(): Rect { return this.live; }
  view(): View { if (!this.shown.k) this.shown = this.home(); return this.shown; }
  get finished() { return this.step >= TUTORIAL_STEPS.length; }
  get current(): TutorialStep | null { return TUTORIAL_STEPS[this.step]?.id ?? null; }

  /** One picture. The clock of the steps runs here and in `tick`. */
  frame(f: HandsFrame) { this.last = f; this.check(); }
  tick(t: number) {
    this.now = t;
    if (this.passed && t - this.passedAt >= NEXT_MS) this.next();
    else this.check();
  }
  /** A real move of the mouse or a real key: what step 5 waits for, and nothing else here. */
  input(t: number) { this.now = t; if (this.current === "mouse" && !this.passed) this.pass(); }
  skip(t: number) { this.now = t; if (!this.finished) this.next(); }

  late(t: number) { return !this.passed && !this.finished && t - this.since >= LATE_MS; }
  /** What helps, from what the camera sees. */
  hint(t: number): string | null {
    if (this.passed || this.finished || t - this.since < HINT_MS) return null;
    const f = this.last, hands = f?.hands.length ?? 0;
    if (this.current === "mouse") return "Bouge ta souris de quelques centimètres, ou appuie sur Maj.";
    if (!hands) return "Je ne vois pas ta main : lève-la devant la caméra.";
    if (f?.status === "far") return "Rapproche-toi un peu.";
    if (f?.status === "near") return "Recule un peu.";
    if (this.current === "palm") return "Tourne ta paume vers la caméra, les doigts bien tendus, et ne bouge plus.";
    if (f?.phase !== "active") return "Montre d'abord ta paume, main ouverte, sans bouger.";
    if (this.current === "move") return f.held ? "Garde les doigts joints jusqu'au cadre, puis ouvre-les." : "Joins vraiment le pouce et l'index.";
    if (this.current === "zoom") return f.status === "zoom" ? "Garde le poing fermé et lève-le d'une main de haut." : "Ouvre la main, puis ferme tous les doigts, poing face à la caméra.";
    if (hands < 2) return "Tes deux mains doivent être visibles.";
    return "Pince d'abord la carte, puis l'autre main un instant après.";
  }

  private home(): View { const s = this.size(), k = Math.max(0.2, Math.min(s.w / WORLD.w, s.h / WORLD.h)); return { k, x: (s.w - WORLD.w * k) / 2, y: (s.h - WORLD.h * k) / 2 }; }
  private did(kind: HandsDone) {
    if (this.current !== "move" || this.passed || kind !== "move") return;
    const c = this.cards[0], x = c.x + c.w / 2, y = c.y + rectOf(c).h / 2;
    if (x > TARGET.x && x < TARGET.x + TARGET.w && y > TARGET.y && y < TARGET.y + TARGET.h) this.pass();
  }
  private check() {
    if (this.passed) return;
    if (this.current === "palm" && this.engine.phase === "active") this.pass();
    else if (this.current === "zoom" && this.view().k >= this.home().k * ZOOMED) this.pass();
    else if (this.current === "stretch") {
      this.wide ||= this.live.w >= CARD.w * STRETCHED; this.tall ||= this.live.h >= CARD.h * STRETCHED;
      if (this.wide && this.tall) this.pass();
    }
  }
  private pass() { this.passed = true; this.passedAt = this.now; }
  private next() {
    this.step++; this.passed = false; this.since = this.now;
    // Each step starts from the same small board.
    this.engine.release();
    if (this.current !== "move") { this.cards = [start()]; this.live = CARD; this.shown = this.home(); }
  }
}

const start = (): MoCard => ({ id: "essai", type: "note", title: "Carte d'essai", text: "", turn: 0, at: "", ...CARD }) as unknown as MoCard;
const rectOf = (c: MoCard): Rect => ({ x: c.x, y: c.y, w: c.w, h: c.h ?? CARD.h });
