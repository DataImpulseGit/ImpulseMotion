import type { HandsEngine, HandsFrame, RawHand } from "@/lib/mo/hands";

/** A drawn hand, in hand sizes from the wrist, as the camera sees it (right hand, palm to the camera). */
const BASE: Record<number, [number, number]> = { 0: [0, 0], 1: [0.25, -0.2], 2: [0.45, -0.4], 3: [0.6, -0.6], 5: [0.25, -0.95], 9: [0, -1], 13: [-0.2, -0.93], 17: [-0.4, -0.82] };
const FINGERS = [[5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
export const ASPECT = 4 / 3;
export interface Pose { /** Where the cursor of this hand is (picture heights, mirrored). */ x: number; y: number; size?: number; gap?: number; pose?: "point" | "palm" | "fist" | "up" | "down"; side?: "Left" | "Right"; back?: boolean }

export function hand({ x, y, size = 0.2, gap = 0.8, pose = "point", side = "Right", back = false }: Pose): RawHand {
  const p: Array<[number, number]> = Array.from({ length: 21 }, () => [0, 0]);
  for (const [i, v] of Object.entries(BASE)) p[Number(i)] = v;
  const long = pose === "palm" ? 1.85 : pose === "fist" ? 0.8 : 1.3;
  for (const f of FINGERS) for (let i = 1; i < 4; i++) { const k = 1 + ((long - 1) * i) / 3; p[f[i]] = [p[f[0]][0] * k, p[f[0]][1] * k]; }
  if (pose === "palm") p[4] = [0.95, -0.7];
  else if (pose === "fist") p[4] = [p[8][0] + gap, p[8][1]];
  else { p[4] = [0.55 - gap / 2, -1.25]; p[8] = [0.55 + gap / 2, -1.25]; }
  if (pose === "up" || pose === "down") {
    // The fist on its side, the knuckles piled up, the thumb out.
    for (const [f, y] of [[FINGERS[0], -0.3], [FINGERS[1], -0.1], [FINGERS[2], 0.1], [FINGERS[3], 0.3]] as const) { p[f[0]] = [0.95, y]; p[f[1]] = [1.2, y]; p[f[2]] = [1.05, y]; p[f[3]] = [0.85, y]; }
    p[1] = [0.25, -0.15]; p[2] = [0.5, -0.35]; p[3] = [0.6, -0.65]; p[4] = [0.65, -0.95];
    if (pose === "down") for (const q of p) q[1] = -q[1];
  }
  const turn = (side === "Left") !== back ? -1 : 1;
  const q = p.map(([a, b]) => [a * turn, b]);
  const mx = (q[4][0] + q[8][0]) / 2, my = (q[4][1] + q[8][1]) / 2;
  return {
    side,
    image: q.map(([a, b]) => ({ x: (ASPECT - x + (a - mx) * size) / ASPECT, y: y + (b - my) * size, z: 0 })),
    world: q.map(([a, b]) => ({ x: a * 0.095, y: b * 0.095, z: 0 })),
  };
}

/** Plays pictures at 30 a second. */
export class Player {
  t = 10_000; last!: HandsFrame;
  constructor(private engine: HandsEngine, private each?: (f: HandsFrame, t: number) => void) {}
  show(poses: Pose[], ms = 33) { for (let left = ms; left > 0; left -= 33) { this.t += 33; this.last = this.engine.frame(this.t, poses.map(hand), ASPECT); this.each?.(this.last, this.t); } return this.last; }
  /** A straight line from one place to another. */
  glide(from: Pose, to: { x: number; y: number }, ms: number, with_: (k: number) => Pose[] = () => []) {
    const n = Math.round(ms / 33);
    for (let i = 1; i <= n; i++) this.show([{ ...from, x: from.x + ((to.x - from.x) * i) / n, y: from.y + ((to.y - from.y) * i) / n }, ...with_(i / n)]);
    return this.last;
  }
  palm(at = { x: ASPECT / 2, y: 0.5 }) { this.show([{ ...at, pose: "palm" }], 1000); return this.show([{ ...at }], 300); }
}
