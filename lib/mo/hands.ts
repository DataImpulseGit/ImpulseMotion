/**
 * The hands on Mo's board (spec v3 F3): what the camera saw (21 points a hand,
 * read by components/mo/hands/engine.ts) becomes one of five things done to the
 * board. Pure: no browser, no clock, no React — the whole behaviour is tested
 * on synthetic points (lib/__tests__/mo-hands.test.ts).
 *
 * Two rules hold it together. A hand can only reach the functions listed in
 * HANDS_REACH: select, move, stretch, pan, zoom — never close, publish or
 * click. And nothing moves without a pinch, nor before an open palm has asked
 * for the hand; the mouse and the keyboard take it back at once (`input`).
 *
 * No threshold here was tried in front of a real webcam yet: they are all in
 * HAND_DEFAULTS, to be tuned in one place.
 */

import type { BoardApi, Grab, Size } from "@/lib/mo/board-api";
import type { HandleDir } from "@/lib/mo/geometry";

export const HAND_DEFAULTS = {
  /** Pinch: thumb–index gap over the size of the hand. Closes under, opens over, each held a moment. */
  closeAt: 0.28, openAt: 0.45, closeMs: 50, openMs: 80,
  /** The index tip nearer than this (× wrist–knuckle) is folded: a fist, not a pinch. */
  fistAt: 1.2,
  /**
   * The zoom of one hand: the thumb up zooms in, down zooms out, for as long as it is shown. Nothing to move, nothing to time.
   * `thumbOut`: how far (hand sizes) the tip of the thumb goes past every finger. Doublings a second: slow at first, then faster.
   */
  gripAt: 1.4, thumbOut: 0.18, thumbMs: 170, thumbOffMs: 140, thumbSlow: 0.35, thumbFast: 1.1, thumbRampMs: 1200, gripPalmMs: 1500,
  /** The card aimed at is the one under the cursor this long before the fingers met. */
  aimBackMs: 80,
  /**
   * Palm: the four fingers straight, the thumb apart, still for a moment. Looser than the 1.6 / 0.7 first drawn: on
   * photos, the model reads 1.63–1.94 for flat hands and 1.43–1.67 for an open hand held naturally.
   */
  straightAt: 1.45, palmOpenAt: 0.6, palmMs: 800, palmDrift: 0.15, palmLeaveMs: 150,
  /** Two pinches closer than this in time = zoom; later, the second one stretches the card held by the first. */
  togetherMs: 300,
  /** A pinch shorter and stiller than this only selects. */
  tapMs: 300, slopPx: 12,
  /** The stretched axis is decided on this much of the second hand's travel, then locked. */
  axisPx: 24, stretchGain: 1.5,
  /** Hand lost while it holds: kept this long, then the card is laid where it is. */
  lostMs: 350, lostJumpMs: 100,
  /** After a release, no new seizure for a moment. */
  restMs: 150,
  /** Hands down longer than this: the palm is asked again; much longer: the camera goes off. */
  awayMs: 10_000, idleMs: 5 * 60_000,
  /** After the mouse or a key, quiet needed before a palm counts. */
  quietMs: 1500,
  /** Screen px around a card that still aim at it. */
  nearPx: 24,
  zoomDead: 0.08,
  /** A second hand must be about the size of the first: not the person behind. */
  sizeMin: 0.6, sizeMax: 1.6,
  /** The zone that covers the whole board, in hand sizes. */
  zone: 3,
  /** One Euro filter, on screen px. */
  minCutoff: 1.2, zoomCutoff: 1, beta: 0.007, dCutoff: 1, restPx: 3,
  /** Size of the hand over the height of the picture. */
  tooFar: 0.09, tooNear: 0.35, edge: 0.04,
  /** In the dark, a hand must have been seen this long before it may hold something. */
  steadyMs: 500,
  /** Light (0–255), and how long it must last before it is said. */
  darkUnder: 45, backlitOver: 2, lightMs: 3000,
  /** Reads per second, and the mean cost of one (over 60) past which the machine is slow. */
  fps: 30, slowFps: 15, slowMs: 45, slowOver: 60,
  /** Mouse travel that takes the hand back. */
  mousePx: 6, mouseMs: 200,
} as const;
const D = HAND_DEFAULTS;

// ── What a hand may reach ────────────────────────────────────────────────────

/** The closed list. `close`, `resize`, `arrange`, `setFullscreen`… are not in it, so no gesture can ever get there. */
export const HANDS_REACH = ["cards", "view", "toWorld", "cardAt", "aim", "select", "grab", "panBy", "zoomTo", "settle"] as const satisfies readonly (keyof BoardApi)[];
export type HandsBoard = Pick<BoardApi, (typeof HANDS_REACH)[number]>;
/** The board as the hands see it: an object that holds nothing else. */
export const handsBoard = (api: BoardApi): HandsBoard => Object.fromEntries(HANDS_REACH.map((k) => [k, api[k]])) as unknown as HandsBoard;

export type HandsDone = "tap" | "move" | "stretch" | "pan" | "zoom";
export interface HandsHooks {
  size(): Size;
  /** The card comes over the others, as under the mouse. */
  front(id: string): void;
  /** A gesture ended and changed something. */
  done(kind: HandsDone): void;
  /** Nobody in front of the camera for a long time. */
  idle(): void;
}

// ── Reading one hand ─────────────────────────────────────────────────────────

export interface P3 { x: number; y: number; z: number }
interface P2 { x: number; y: number }
/** One hand of one picture, as the model gives it: `image` in 0–1 of the picture (not mirrored), `world` in metres. */
export interface RawHand { image: P3[]; world: P3[]; side: "Left" | "Right" | null }
/** The same, for the board: mirrored, in picture heights. */
export interface HandRead {
  /** Between the thumb and the index: the point that moves least when they join. */
  at: P2;
  /** Base of the middle finger: where the hand is. */
  center: P2;
  size: number;
  /** Thumb–index gap over the size of the hand. */
  gap: number;
  fist: boolean;
  /** The thumb alone, the fingers closed: 1 = up, -1 = down. */
  thumb: 1 | -1 | 0;
  /** Open, straight, turned to the camera. */
  palm: boolean;
  points: P2[];
}

const d3 = (a: P3, b: P3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const d2 = (a: P2, b: P2) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function readHand(raw: RawHand, aspect: number): HandRead | null {
  if (raw.image.length < 21) return null;
  const points = raw.image.map((p) => ({ x: (1 - p.x) * aspect, y: p.y }));
  const size = d2(points[0], points[9]);
  // The shape is read in space (it does not change when the hand turns); in the picture when the model gave no space.
  const w = raw.world.length >= 21 ? raw.world : raw.image.map((p) => ({ x: p.x * aspect, y: p.y, z: p.z * aspect }));
  const palmLength = d3(w[0], w[9]);
  if (!(size > 0.01) || !(palmLength > 0)) return null;
  const reach = (tip: number, base: number) => d3(w[tip], w[0]) / (d3(w[base], w[0]) || 1);
  const gap = d3(w[4], w[8]) / palmLength;
  const thumbOf = (): 1 | -1 | 0 => {
    if (![[8, 5], [12, 9], [16, 13], [20, 17]].every(([tip, base]) => reach(tip, base) < D.gripAt)) return 0;
    const tip = points[4], root = points[2], rise = root.y - tip.y;
    if (Math.abs(rise) < 1.2 * Math.abs(tip.x - root.x)) return 0;
    // Past everything else of the hand: a thumb lying on the fist is not raised.
    const ys = points.filter((_, i) => i === 0 || i > 4).map((p) => p.y), out = D.thumbOut * size;
    return rise > 0 && tip.y < Math.min(...ys) - out ? 1 : rise < 0 && tip.y > Math.max(...ys) + out ? -1 : 0;
  };
  // Which way the palm looks: the turn from the index to the little finger, seen from the wrist, read by side.
  const a = raw.image[5], b = raw.image[17], o = raw.image[0];
  const turn = (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const facing = raw.side === null || (raw.side === "Right" ? turn < 0 : turn > 0);
  return {
    at: { x: (points[4].x + points[8].x) / 2, y: (points[4].y + points[8].y) / 2 },
    center: points[9], size, gap, points,
    fist: reach(8, 5) < D.fistAt,
    thumb: thumbOf(),
    palm: facing && gap > D.palmOpenAt && [[8, 5], [12, 9], [16, 13], [20, 17]].every(([tip, base]) => reach(tip, base) > D.straightAt),
  };
}

// ── Small tools ──────────────────────────────────────────────────────────────

/** One Euro filter (Casiez et al.): still when the hand is still, quick when it is quick. */
export class OneEuro {
  private x: number | null = null; private dx = 0; private t = 0;
  constructor(private minCutoff: number = D.minCutoff) {}
  next(t: number, v: number): number {
    if (this.x === null) { this.x = v; this.t = t; return v; }
    const dt = Math.max(0.001, (t - this.t) / 1000);
    const alpha = (cut: number) => 1 / (1 + 1 / (2 * Math.PI * cut * dt));
    this.dx += alpha(D.dCutoff) * ((v - this.x) / dt - this.dx);
    this.x += alpha(this.minCutoff + D.beta * Math.abs(this.dx)) * (v - this.x);
    this.t = t;
    return this.x;
  }
  reset() { this.x = null; this.dx = 0; }
}

/** The fingers of one hand, with two thresholds so a trembling pinch neither drops nor blinks. */
export class Pinch {
  closed = false;
  /** When the fingers met (before the confirmation), and when they parted. */
  metAt = 0; partedAt = 0;
  /** Fingers seen apart since the last time: a hand that arrives already closed holds nothing. */
  private armed = false;
  private since: number | null = null;
  step(t: number, h: Pick<HandRead, "gap" | "fist">, allowed = true): "close" | "open" | null {
    if (this.closed) {
      if (h.gap <= D.openAt) { this.since = null; return null; }
      this.since ??= t;
      if (t - this.since < D.openMs) return null;
      this.partedAt = this.since; this.closed = false; this.armed = true; this.since = null;
      return "open";
    }
    if (h.gap > D.openAt) this.armed = true;
    if (!this.armed || !allowed || h.fist || h.gap >= D.closeAt) { this.since = null; return null; }
    this.since ??= t;
    if (t - this.since < D.closeMs) return null;
    this.metAt = this.since; this.closed = true; this.armed = false; this.since = null;
    return "close";
  }
  /** The fingers are parting: what the hand does meanwhile is the end of the gesture, not the gesture. */
  get opening() { return this.closed && this.since !== null; }
  /** What it held is gone: the fingers must part before the next pinch. */
  disarm() { this.closed = false; this.armed = false; this.since = null; }
}

/** Says when the mouse really travelled: a table that shakes does not count. */
export class MouseTravel {
  private last: P2 | null = null; private steps: Array<{ t: number; d: number }> = [];
  move(t: number, x: number, y: number): boolean {
    const d = this.last ? Math.hypot(x - this.last.x, y - this.last.y) : 0;
    this.last = { x, y };
    this.steps = [...this.steps.filter((s) => t - s.t < D.mouseMs), { t, d }];
    if (this.steps.reduce((sum, s) => sum + s.d, 0) < D.mousePx) return false;
    this.steps = [];
    return true;
  }
}

/** One read per new picture, 30 a second at most, 15 once the machine proved slow. */
export class Pace {
  slow = false;
  private last = -Infinity; private spentMs = 0; private count = -5;
  due(t: number): boolean {
    // A few ms of slack: the screen and the camera do not beat together.
    if (t - this.last < 1000 / (this.slow ? D.slowFps : D.fps) - 4) return false;
    this.last = t;
    return true;
  }
  /** True when the machine has just proved slow. The first reads, which warm the engine up, do not count. */
  spent(ms: number): boolean {
    if (++this.count <= 0) return false;
    this.spentMs += ms;
    if (this.count < D.slowOver) return false;
    const slow = this.spentMs / this.count > D.slowMs && !this.slow;
    this.count = 0; this.spentMs = 0;
    if (slow) this.slow = true;
    return slow;
  }
}

export type LightTrouble = "dark" | "backlit" | null;
/** Light of a tiny copy of the picture (RGBA): its mean, and the edges against the middle. */
export function lightOf(rgba: ArrayLike<number>, w: number, h: number): { mean: number; backlit: boolean } {
  let edge = 0, edges = 0, mid = 0, mids = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, l = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
    if (x > w / 4 && x < (w * 3) / 4 - 1 && y > h / 4) { mid += l; mids++; } else { edge += l; edges++; }
  }
  return { mean: (edge + mid) / Math.max(1, edges + mids), backlit: edge / Math.max(1, edges) >= D.backlitOver * Math.max(1, mid / Math.max(1, mids)) };
}
/** Said only once it lasts, and, against the light, only when no hand holds steady. */
export class LightWatch {
  private darkSince: number | null = null; private backSince: number | null = null;
  step(t: number, l: { mean: number; backlit: boolean }, steadyHand: boolean): LightTrouble {
    this.darkSince = l.mean < D.darkUnder ? this.darkSince ?? t : null;
    this.backSince = l.backlit && !steadyHand ? this.backSince ?? t : null;
    if (this.darkSince !== null && t - this.darkSince >= D.lightMs) return "dark";
    return this.backSince !== null && t - this.backSince >= D.lightMs ? "backlit" : null;
  }
}

// ── What the person reads ────────────────────────────────────────────────────

/** waiting: the palm is awaited · active: the hands lead · paused: by the palm · mouse: taken back. */
export type HandsPhase = "waiting" | "active" | "paused" | "mouse";
export type HandsStatus = "wait" | "active" | "held" | "pan" | "zoom" | "width" | "height" | "paused" | "mouse" | "none" | "edge" | "far" | "near";
export type HandsTone = "muted" | "pos" | "accent" | "warn";
export const HANDS_STATUS: Record<HandsStatus, { text: string; tone: HandsTone }> = {
  wait: { text: "Montre ta paume pour commencer", tone: "muted" },
  active: { text: "Mains actives", tone: "pos" },
  held: { text: "Carte saisie", tone: "accent" },
  pan: { text: "Déplacement du tableau", tone: "accent" },
  zoom: { text: "Zoom · garde le pouce", tone: "accent" },
  width: { text: "Largeur", tone: "accent" },
  height: { text: "Hauteur", tone: "accent" },
  paused: { text: "En pause · paume pour reprendre", tone: "warn" },
  mouse: { text: "Souris · montre ta paume pour reprendre", tone: "muted" },
  none: { text: "Je ne vois pas ta main", tone: "muted" },
  edge: { text: "Ta main sort du cadre", tone: "warn" },
  far: { text: "Rapproche-toi un peu", tone: "warn" },
  near: { text: "Recule un peu", tone: "warn" },
};
export const LIGHT_TEXT: Record<NonNullable<LightTrouble>, string> = {
  dark: "Il fait trop sombre. Allume une lumière devant toi.",
  backlit: "Trop de lumière derrière toi. Tourne-toi ou ferme le rideau.",
};

export type HandsErrorKind = "refused" | "missing" | "taken" | "model" | "unsupported" | "lost";
export const HANDS_ERRORS: Record<HandsErrorKind, { text: string; retry: boolean }> = {
  refused: { text: "La caméra est bloquée pour ce site. Clique l'icône à gauche de l'adresse, autorise la caméra, puis réessaie.", retry: true },
  missing: { text: "Aucune caméra trouvée. Branche-en une, puis réessaie.", retry: true },
  taken: { text: "La caméra est utilisée par une autre application (Meet, Zoom…). Ferme-la, puis réessaie.", retry: true },
  model: { text: "Les mains n'ont pas pu se charger. Vérifie ta connexion, puis réessaie.", retry: true },
  unsupported: { text: "Les mains ne marchent pas dans ce navigateur. Essaie avec Chrome.", retry: false },
  lost: { text: "La caméra s'est arrêtée. Vérifie qu'elle est branchée, puis réessaie.", retry: true },
};
export const SLOW_TEXT = "Ton ordinateur est un peu juste : les mains peuvent traîner.";
/** The name getUserMedia gives to a refusal → what it means for the person. */
export function cameraError(e: unknown): HandsErrorKind {
  const name = e && typeof e === "object" && "name" in e ? String((e as { name: unknown }).name) : "";
  return name === "NotAllowedError" || name === "SecurityError" ? "refused"
    : name === "NotFoundError" || name === "OverconstrainedError" ? "missing"
    : name === "NotReadableError" || name === "AbortError" ? "taken"
    : name === "TypeError" || name === "NotSupportedError" ? "unsupported" : "lost";
}

// ── The engine ───────────────────────────────────────────────────────────────

export interface HandCursor extends P2 {
  /** 0 = fingers joined, 1 = apart. */
  open: number;
  closed: boolean;
  /** From the thumb to the index, in radians. */
  angle: number;
  /** The hand that leads (false: the second one). */
  lead: boolean;
}
/** What one picture gave, for the drawing (written by ref, never through React). */
export interface HandsFrame {
  phase: HandsPhase;
  status: HandsStatus;
  hands: HandRead[];
  /** On the board, in px. Empty while the hands do not lead. */
  cursors: HandCursor[];
  /** Card under the cursor, and card held. */
  aimed: string | null;
  held: string | null;
  /** 0–1 while the palm is held, 0 otherwise. */
  palm: number;
  /** Under the cursor: « Largeur 640 », « Zoom 120 % »… */
  label: string | null;
  axis: "x" | "y" | null;
  /** The working zone in the picture (picture heights, mirrored). */
  zone: { x: number; y: number; w: number; h: number } | null;
  aspect: number;
}

class Track {
  pinch = new Pinch();
  /** Filtered, in board px; `cur` stays on the board. */
  free: P2 = { x: 0, y: 0 }; cur: P2 = { x: 0, y: 0 };
  prevFree: P2 = { x: 0, y: 0 }; prevCur: P2 = { x: 0, y: 0 };
  trail: Array<P2 & { t: number }> = [];
  palmSince: { t: number; at: P2 } | null = null;
  /** The thumb: shown since, gone since. */
  thumbSince: number | null = null; thumbGone: number | null = null;
  private fx = new OneEuro(); private fy = new OneEuro();
  private placed = false;
  constructor(public read: HandRead, readonly bornAt: number, public seenAt: number) {}
  point(t: number, raw: P2, size: Size, jumped: boolean) {
    if (jumped || !this.placed) { this.fx.reset(); this.fy.reset(); this.trail = []; }
    const f = { x: this.fx.next(t, raw.x), y: this.fy.next(t, raw.y) };
    this.prevFree = this.free; this.prevCur = this.cur;
    // A leash: the last few px of a hand at rest are its trembling.
    const d = d2(f, this.free);
    if (jumped || !this.placed) this.free = f;
    else if (d > D.restPx) this.free = { x: f.x - ((f.x - this.free.x) / d) * D.restPx, y: f.y - ((f.y - this.free.y) / d) * D.restPx };
    this.cur = { x: clamp(this.free.x, 0, size.w), y: clamp(this.free.y, 0, size.h) };
    // Back after a gap: what it holds does not jump to it.
    if (jumped || !this.placed) { this.prevFree = this.free; this.prevCur = this.cur; }
    this.placed = true;
    this.trail = [...this.trail.filter((p) => t - p.t < 400), { ...this.cur, t }];
  }
  /** Where the cursor was at that time. */
  was(t: number): P2 { return [...this.trail].reverse().find((p) => p.t <= t) ?? this.trail[0] ?? this.cur; }
  forget() { this.placed = false; this.pinch.disarm(); this.palmSince = null; this.thumbSince = null; }
}

type Gesture =
  | { kind: "press"; a: Track; card: string | null; from: P2 }
  | { kind: "hold"; a: Track; card: string; grab: Grab; selected: boolean; stretched: boolean }
  | { kind: "stretch"; a: Track; b: Track; hold: Extract<Gesture, { kind: "hold" }>; from: P2; axis: "x" | "y" | null; dir: HandleDir; folded: boolean; value: number }
  | { kind: "pan"; a: Track }
  /** One thumb: the zoom goes on while it is shown. */
  | { kind: "thumb"; a: Track; way: 1 | -1; since: number; last: number; at: P2 }
  | { kind: "zoom"; a: Track; b: Track; gap: number; k: number; at: P2; filter: OneEuro };

export class HandsEngine {
  phase: HandsPhase = "waiting";
  private tracks: Track[] = [];
  private lead: Track | null = null;
  private g: Gesture | null = null;
  private zone: HandsFrame["zone"] = null;
  private palmAfter = -Infinity;
  private palmFree = true; private notPalmSince: number | null = null;
  private restUntil = -Infinity; private lastInput = -Infinity;
  private handAt: number | null = null; private idleSaid = false;
  private blocked = false; private dark = false;

  constructor(private board: HandsBoard, private hooks: HandsHooks) {}

  /** The mouse, a key, the wheel: the person has the hand, now. What was held is laid where it is and saved, before the event goes on its way. */
  input(t: number) {
    this.lastInput = t;
    if (this.phase === "active") { this.release(); this.phase = "mouse"; }
  }
  /** A panel is open over the board: the hands do nothing there. */
  block(on: boolean) { if (on && !this.blocked) this.release(); this.blocked = on; }
  setDark(on: boolean) { this.dark = on; }
  /** Lays what is held. The hands must open before the next pinch. */
  release() {
    const g = this.g; this.g = null;
    if (g?.kind === "hold") this.lay(g);
    else if (g?.kind === "stretch") this.lay(g.hold);
    else if (g?.kind === "pan" || g?.kind === "zoom") { this.board.settle(); this.hooks.done(g.kind); }
    else if (g?.kind === "thumb") { this.board.settle(); this.hooks.done("zoom"); }
    for (const tr of this.tracks) tr.pinch.disarm();
  }
  /** The camera goes off. */
  reset() { this.release(); this.tracks = []; this.lead = null; this.zone = null; this.phase = "waiting"; this.handAt = null; this.idleSaid = false; this.palmFree = true; this.notPalmSince = null; }

  frame(t: number, raws: RawHand[], aspect: number): HandsFrame {
    const size = this.hooks.size();
    const reads = raws.map((r) => readHand(r, aspect)).filter((r): r is HandRead => !!r);
    const gaps = this.follow(t, reads);
    this.handAt ??= t;
    if (reads.length) { this.handAt = t; this.idleSaid = false; }
    const away = t - this.handAt;
    if (away > D.awayMs && this.phase === "active") { this.release(); this.phase = "waiting"; }
    if (away > D.idleMs && !this.idleSaid) { this.idleSaid = true; this.hooks.idle(); }

    const palm = this.watchPalm(t, aspect, size);
    let label: string | null = null;
    if (this.phase === "active" && !this.blocked && this.zone) {
      for (const tr of this.tracks) if (tr.seenAt === t) tr.point(t, this.toBoard(tr.read.at, size), size, (gaps.get(tr) ?? 0) > D.lostJumpMs);
      for (const tr of [...this.tracks]) {
        if (tr.seenAt !== t) continue;
        if (this.watchThumb(t, tr, size)) continue;
        const e = tr.pinch.step(t, tr.read, t >= this.restUntil && !(this.dark && t - tr.bornAt < D.steadyMs));
        if (e === "close") this.onClose(tr); else if (e === "open") this.onOpen(t, tr);
      }
      label = this.go(t, size);
    }
    return this.describe(t, reads, palm, label, aspect);
  }

  // ── Following the hands ──
  /** Same hand from one picture to the next by nearness; the second one only when it is the size of the first. Returns how long each was out of sight. */
  private follow(t: number, reads: HandRead[]): Map<Track, number> {
    const gaps = new Map<Track, number>();
    const left = [...reads];
    const pairs = this.tracks.flatMap((tr) => reads.map((r) => ({ tr, r, d: d2(tr.read.center, r.center) / tr.read.size }))).filter((p) => p.d < 1.5 + (t - p.tr.seenAt) / 200).sort((a, b) => a.d - b.d);
    for (const { tr, r } of pairs) {
      if (gaps.has(tr) || !left.includes(r)) continue;
      gaps.set(tr, t - tr.seenAt); left.splice(left.indexOf(r), 1);
      tr.read = r; tr.seenAt = t;
    }
    for (const tr of [...this.tracks]) if (t - tr.seenAt > D.lostMs) this.lose(t, tr);
    for (const r of left) {
      if (this.tracks.length >= 2) break;
      const ratio = this.lead ? r.size / this.lead.read.size : 1;
      if (this.phase === "active" && (ratio < D.sizeMin || ratio > D.sizeMax)) continue;
      const tr = new Track(r, t, t);
      this.tracks.push(tr);
      this.lead ??= tr;
    }
    return gaps;
  }
  private lose(t: number, tr: Track) {
    const g = this.g;
    if (g && (g.a === tr || ("b" in g && g.b === tr))) {
      if (g.kind === "stretch" && g.b === tr) this.g = g.hold;
      else { this.release(); this.restUntil = t + D.restMs; }
    }
    this.tracks = this.tracks.filter((x) => x !== tr);
    if (this.lead === tr) this.lead = this.tracks[0] ?? null;
  }

  // ── The palm: takes the hand, gives it back ──
  private watchPalm(t: number, aspect: number, size: Size): number {
    const seen = this.tracks.filter((tr) => tr.seenAt === t);
    // The pose must be left, for real, before it counts again.
    if (seen.some((tr) => tr.read.palm)) this.notPalmSince = null;
    else { this.notPalmSince ??= t; if (t - this.notPalmSince >= D.palmLeaveMs) this.palmFree = true; }
    if (t < this.palmAfter && seen.some((tr) => tr.read.palm)) this.palmFree = false;
    let best = 0;
    for (const tr of seen) {
      const may = tr.read.palm && this.palmFree && !this.blocked && !this.g && t - this.lastInput >= D.quietMs && (this.phase !== "active" || tr === this.lead);
      if (!may) { tr.palmSince = null; continue; }
      if (!tr.palmSince || d2(tr.palmSince.at, tr.read.center) > D.palmDrift * tr.read.size) tr.palmSince = { t, at: tr.read.center };
      const p = Math.min(1, (t - tr.palmSince.t) / D.palmMs);
      best = Math.max(best, p);
      if (p < 1) continue;
      this.palmFree = false;
      for (const x of this.tracks) x.forget();
      if (this.phase === "active") this.phase = "paused";
      else { this.phase = "active"; this.lead = tr; this.zone = zoneAround(tr.read, aspect, size); this.tracks = this.tracks.filter((x) => x === tr || (x.read.size / tr.read.size >= D.sizeMin && x.read.size / tr.read.size <= D.sizeMax)); }
      return 0;
    }
    return best;
  }
  /** The thumb shown, held, gone. True while this hand is busy with it: its fingers pinch nothing then. */
  private watchThumb(t: number, tr: Track, size: Size): boolean {
    const g = this.g, way = tr.read.thumb;
    if (g?.kind === "thumb" && g.a === tr) {
      if (way === g.way) { tr.thumbGone = null; return true; }
      tr.thumbGone ??= t;
      if (t - tr.thumbGone < D.thumbOffMs) return true;
      this.release(); tr.thumbGone = null; tr.thumbSince = null; this.restUntil = t + D.restMs;
      // The hand that opens then shows its palm: that is not « pause ».
      this.palmAfter = t + D.gripPalmMs;
      return true;
    }
    if (!way) { tr.thumbSince = null; return false; }
    // The fingers brush on their way: a pinch that has not moved anything yet gives way. A card held is not let go.
    if (g && !(g.kind === "press" && g.a === tr)) return false;
    tr.thumbSince ??= t;
    if (t - tr.thumbSince < D.thumbMs) return false;
    tr.pinch.disarm(); tr.thumbGone = null;
    const at = tr.was(tr.thumbSince - D.aimBackMs);
    this.g = { kind: "thumb", a: tr, way, since: t, last: t, at: { x: clamp(at.x, 0, size.w), y: clamp(at.y, 0, size.h) } };
    return true;
  }
  private toBoard(p: P2, size: Size): P2 { const z = this.zone!; return { x: ((p.x - z.x) / z.w) * size.w, y: ((p.y - z.y) / z.h) * size.h }; }

  // ── The fingers meet, the fingers part ──
  private onClose(tr: Track) {
    const g = this.g;
    if (!g) {
      const p = tr.was(tr.pinch.metAt - D.aimBackMs), w = this.board.toWorld(p.x, p.y);
      this.g = { kind: "press", a: tr, card: this.board.cardAt(w.x, w.y, D.nearPx), from: tr.cur };
      return;
    }
    if (g.a === tr || g.kind === "zoom" || g.kind === "thumb" || g.kind === "stretch") return;
    const together = tr.pinch.metAt - g.a.pinch.metAt < D.togetherMs;
    const hold = together ? null : g.kind === "hold" ? g : g.kind === "press" && g.card ? this.hold(g.a, g.card) : null;
    if (hold) {
      const card = this.board.cards().find((c) => c.id === hold.card);
      this.g = { kind: "stretch", a: g.a, b: tr, hold, from: tr.free, axis: null, dir: "e", folded: !!card?.minimized, value: 0 };
      return;
    }
    // Both together: a zoom, whatever was under them. The card that had begun to follow goes back.
    if (g.kind === "hold") g.grab.cancel();
    const at = { x: (g.a.cur.x + tr.cur.x) / 2, y: (g.a.cur.y + tr.cur.y) / 2 };
    this.g = { kind: "zoom", a: g.a, b: tr, gap: 0, k: this.board.view().k, at, filter: new OneEuro(D.zoomCutoff) };
  }
  private onOpen(t: number, tr: Track) {
    const g = this.g;
    if (!g || (g.a !== tr && !("b" in g && g.b === tr))) return;
    this.restUntil = t + D.restMs;
    if (g.kind === "stretch" && g.b === tr) { this.g = g.hold; return; }
    if (g.kind === "press") {
      this.g = null;
      if (g.card) { this.board.select([g.card]); this.hooks.front(g.card); this.hooks.done("tap"); }
      else if (tr.pinch.partedAt - tr.pinch.metAt < D.tapMs) { this.board.select([]); this.hooks.done("tap"); }
      return;
    }
    this.release();
  }
  private hold(a: Track, card: string): Extract<Gesture, { kind: "hold" }> | null {
    const grab = this.board.grab(card);
    return grab ? { kind: "hold", a, card, grab, selected: false, stretched: false } : null;
  }
  private lay(g: Extract<Gesture, { kind: "hold" }>) {
    // Closed meanwhile (by the voice, by Mo): nothing to lay.
    if (!this.board.cards().some((c) => c.id === g.card)) { g.grab.cancel(); return; }
    this.choose(g);
    if (g.grab.drop()) this.hooks.done(g.stretched ? "stretch" : "move");
  }
  private choose(g: Extract<Gesture, { kind: "hold" }>) { if (g.selected) return; g.selected = true; this.board.select([g.card]); this.hooks.front(g.card); }

  // ── One picture further ──
  private go(t: number, size: Size): string | null {
    const g = this.g;
    if (!g) return null;
    const k = this.board.view().k || 1;
    const leads = (tr: Track) => tr.seenAt === t && !tr.pinch.opening;
    const dx = leads(g.a) ? g.a.cur.x - g.a.prevCur.x : 0, dy = leads(g.a) ? g.a.cur.y - g.a.prevCur.y : 0;
    switch (g.kind) {
      case "press": {
        if (d2(g.a.cur, g.from) < D.slopPx) return null;
        const hold = g.card ? this.hold(g.a, g.card) : null;
        this.g = hold ?? { kind: "pan", a: g.a };
        return null;
      }
      case "hold":
        // The other hand may still make it a zoom (its pinch takes a moment to be sure): nothing is selected yet.
        if (t - g.a.pinch.metAt >= D.togetherMs + 2 * D.closeMs) this.choose(g);
        if (dx || dy) g.grab.move(dx / k, dy / k);
        return null;
      case "pan": if (dx || dy) this.board.panBy(dx, dy, true); return null;
      case "stretch": {
        this.choose(g.hold);
        if (g.folded) return "Déplie la carte pour l'étirer";
        const b = g.b;
        if (!leads(b)) return g.axis ? sizeLabel(g.axis, g.value) : null;
        if (!g.axis) {
          const ox = b.free.x - g.from.x, oy = b.free.y - g.from.y;
          if (Math.hypot(ox, oy) < D.axisPx) return null;
          g.axis = Math.abs(ox) >= Math.abs(oy) ? "x" : "y";
          g.dir = this.edgeFor(g.axis, g);
          g.hold.stretched = true;
        }
        const pull = { x: g.axis === "x" ? ((b.free.x - b.prevFree.x) * D.stretchGain) / k : 0, y: g.axis === "y" ? ((b.free.y - b.prevFree.y) * D.stretchGain) / k : 0 };
        const r = g.hold.grab.stretch(g.dir, pull.x, pull.y);
        g.value = g.axis === "x" ? r.w : r.h;
        return sizeLabel(g.axis, g.value);
      }
      case "thumb": {
        const dt = Math.min(100, t - g.last); g.last = t;
        if (g.a.seenAt === t && g.a.read.thumb === g.way) {
          const speed = D.thumbSlow + (D.thumbFast - D.thumbSlow) * Math.min(1, (t - g.since) / D.thumbRampMs);
          this.board.zoomTo(k * 2 ** ((g.way * speed * dt) / 1000), { at: g.at, live: true });
        }
        return `Zoom ${Math.round(this.board.view().k * 100)} %`;
      }
      case "zoom": {
        if (leads(g.a) && leads(g.b)) {
          // The real gap between the hands, in hand sizes: coming closer to the camera does not zoom. In screen px for the filter.
          const gap = g.filter.next(t, (d2(g.a.read.at, g.b.read.at) / ((g.a.read.size + g.b.read.size) / 2)) * (size.w / D.zone));
          if (!g.gap) g.gap = Math.max(1, gap);
          const r = gap / g.gap, beyond = r > 1 + D.zoomDead ? r / (1 + D.zoomDead) : r < 1 - D.zoomDead ? r / (1 - D.zoomDead) : 1;
          if (Math.abs(g.k * beyond - k) > 0.0005) this.board.zoomTo(g.k * beyond, { at: g.at, live: true });
        }
        return `Zoom ${Math.round(this.board.view().k * 100)} %`;
      }
    }
  }
  /** The edge on the side of the second hand. Downwards by default: the hands are often level, and « tirer vers le bas » must make the card taller. */
  private edgeFor(axis: "x" | "y", g: Extract<Gesture, { kind: "stretch" }>): HandleDir {
    if (axis === "x") return g.b.free.x < g.a.free.x ? "w" : "e";
    const top = this.board.cards().find((c) => c.id === g.hold.card)?.y ?? 0, v = this.board.view();
    return g.from.y < top * v.k + v.y ? "n" : "s";
  }

  // ── What is shown ──
  private describe(t: number, reads: HandRead[], palm: number, label: string | null, aspect: number): HandsFrame {
    const g = this.g, on = this.phase === "active" && !this.blocked;
    const held = g?.kind === "press" || g?.kind === "hold" ? g.card : g?.kind === "stretch" ? g.hold.card : null;
    let aimed: string | null = null;
    if (on && !g && this.lead && this.lead.seenAt === t) {
      const w = this.board.toWorld(this.lead.cur.x, this.lead.cur.y);
      aimed = this.board.cardAt(w.x, w.y, D.nearPx);
      if (aimed) this.board.aim(aimed);
    }
    return {
      phase: this.phase, status: this.status(t, reads, aspect), hands: reads, aimed, held, palm, label, aspect, zone: this.zone,
      axis: g?.kind === "stretch" ? g.axis : null,
      cursors: on ? this.tracks.map((tr) => ({ x: tr.cur.x, y: tr.cur.y, open: clamp((tr.read.gap - D.closeAt) / (1 - D.closeAt), 0, 1), closed: tr.pinch.closed || (g?.kind === "thumb" && g.a === tr), angle: Math.atan2(tr.read.points[8].y - tr.read.points[4].y, tr.read.points[8].x - tr.read.points[4].x), lead: tr === this.lead })) : [],
    };
  }
  private status(t: number, reads: HandRead[], aspect: number): HandsStatus {
    const g = this.g;
    if (g) {
      if (g.kind === "thumb") return "zoom";
      if (g.kind === "zoom" || g.kind === "pan") return g.kind;
      if (g.kind === "stretch" && g.axis) return g.axis === "x" ? "width" : "height";
      if (g.kind !== "press" || g.card) return "held";
    }
    if (this.phase === "paused" || this.phase === "mouse") return this.phase;
    const h = this.lead?.seenAt === t ? this.lead.read : reads[0];
    if (h) {
      if (h.size < D.tooFar) return "far";
      if (h.size > D.tooNear) return "near";
      if (this.phase === "active" && Math.min(h.at.x, h.at.y, aspect - h.at.x, 1 - h.at.y) < D.edge) return "edge";
    } else if (this.phase === "active" && this.handAt !== null && t - this.handAt > D.lostMs) return "none";
    return this.phase === "active" ? "active" : "wait";
  }
}

const sizeLabel = (axis: "x" | "y", v: number) => `${axis === "x" ? "Largeur" : "Hauteur"} ${Math.round(v)}`;

/** The board fits in three hands around the palm: elbow on the desk, small moves. Kept inside the picture when it fits there, so the hand does not leave it. */
function zoneAround(h: HandRead, aspect: number, size: Size): NonNullable<HandsFrame["zone"]> {
  const w = D.zone * h.size, hh = (w * Math.max(1, size.h)) / Math.max(1, size.w);
  const keep = (c: number, len: number, max: number) => (len >= max ? (max - len) / 2 : clamp(c - len / 2, 0, max - len));
  return { x: keep(h.at.x, w, aspect), y: keep(h.at.y, hh, 1), w, h: hh };
}
