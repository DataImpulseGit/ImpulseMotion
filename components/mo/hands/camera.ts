/**
 * The camera of the hands: one object that turns it on, reads it and, above
 * all, turns it off. Every way out goes through `stop()` — the button, Escape,
 * the voice, the tab hidden, the page left, the cable pulled — and `stop()`
 * ends every track: the light of the camera goes out. It never comes back on
 * by itself. The pictures are read in place and dropped: nothing here keeps
 * one, nor sends one. The browser is behind `CameraPorts`, so this is tested
 * (lib/__tests__/mo-hands-camera.test.ts).
 */

import { cameraError, Pace, type HandsErrorKind, type RawHand } from "@/lib/mo/hands";
import type { HandReader } from "@/components/mo/hands/engine";

/** The engine is 23 MB the first time. Past this, the person is told; the download goes on and the next try picks it up. */
export const LOAD_MS = 45_000;

export interface CameraPorts {
  supported(): boolean;
  /** Asks for the camera: pictures only, never the sound. */
  open(): Promise<MediaStream>;
  /** Plays the stream in a video that is not on the page. */
  play(stream: MediaStream): Promise<HTMLVideoElement>;
  reader(): Promise<HandReader>;
  /** The engine threw while reading: it must be opened again. */
  broken(): void;
  /** Next image of the screen; returns how to give it up. */
  next(fn: (t: number) => void): () => void;
  now(): number;
  later(fn: () => void, ms: number): () => void;
  /** Calls when the tab is hidden or the page is left; returns how to stop listening. */
  leaving(fn: () => void): () => void;
}

/** off: never on, or turned off by the person · cut: turned off by the tab or by the time, « Reprendre » brings it back. */
export type CameraPhase = "off" | "starting" | "on" | "cut" | "error";
export interface CameraState { phase: CameraPhase; error: HandsErrorKind | null; slow: boolean; stream: MediaStream | null }
export const CAMERA_OFF: CameraState = { phase: "off", error: null, slow: false, stream: null };

export interface CameraEvents {
  state(s: CameraState): void;
  picture(t: number, hands: RawHand[], aspect: number, video: HTMLVideoElement): void;
  /** Before the tracks end: what is held is laid. */
  stopped(): void;
}

const end = (stream: MediaStream | null) => stream?.getTracks().forEach((track) => track.stop());

export class HandsCamera {
  state: CameraState = CAMERA_OFF;
  /** Each start has its number: what arrives for an older one is thrown away. */
  private run = 0;
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private undo: Array<() => void> = [];
  private dropNext: () => void = () => undefined;

  constructor(private ports: CameraPorts, private on: CameraEvents) {}

  get busy() { return this.state.phase === "starting" || this.state.phase === "on"; }

  /** True once the camera runs. Only a click or an order of the person calls this. */
  async start(): Promise<boolean> {
    if (this.busy) return this.state.phase === "on";
    if (!this.ports.supported()) { this.set({ ...CAMERA_OFF, phase: "error", error: "unsupported" }); return false; }
    const run = ++this.run;
    this.set({ ...CAMERA_OFF, phase: "starting" });
    this.undo.push(this.ports.leaving(() => this.stop("cut")));
    const camera = this.ports.open().then(async (stream) => {
      // Accepted after « éteindre », or after the tab was left: off at once.
      if (run !== this.run) { end(stream); return null; }
      this.stream = stream;
      this.set({ ...this.state, stream });
      for (const track of stream.getTracks()) {
        const lost = () => { if (run === this.run) this.fail("lost"); };
        track.addEventListener("ended", lost);
        this.undo.push(() => track.removeEventListener("ended", lost));
      }
      return this.ports.play(stream);
    });
    const reader = new Promise<HandReader>((resolve, reject) => {
      this.undo.push(this.ports.later(() => reject(new Error("too long")), LOAD_MS));
      this.ports.reader().then(resolve, reject);
    });
    // The one that fails first says why.
    const [video, read] = await Promise.all([
      camera.catch((e: unknown) => { if (run === this.run) this.fail(cameraError(e)); return null; }),
      reader.catch(() => { if (run === this.run) this.fail("model"); return null; }),
    ]);
    if (run !== this.run || !video || !read) return false;
    this.video = video;
    this.set({ ...this.state, phase: "on" });
    this.loop(run, video, read);
    return true;
  }

  /** The camera goes off, now. `cut` = not the person's choice: the page offers « Reprendre ». */
  stop(how: "off" | "cut" = "off") {
    if (!this.busy) { if (how === "off" && this.state.phase !== "off") this.set(CAMERA_OFF); return; }
    this.shut({ ...CAMERA_OFF, phase: how });
  }
  private fail(error: HandsErrorKind) { this.shut({ ...CAMERA_OFF, phase: "error", error }); }
  private shut(next: CameraState) {
    this.run++;
    this.dropNext(); this.dropNext = () => undefined;
    for (const fn of this.undo.splice(0)) fn();
    try { this.on.stopped(); } finally {
      end(this.stream); this.stream = null;
      if (this.video) { this.video.pause(); this.video.srcObject = null; this.video = null; }
      this.set(next);
    }
  }
  private set(s: CameraState) { this.state = s; this.on.state(s); }

  private loop(run: number, video: HTMLVideoElement, reader: HandReader) {
    const pace = new Pace();
    let seen = -1;
    const look = (t: number) => {
      if (run !== this.run) return;
      this.dropNext = this.ports.next(look);
      // One read per new picture of the camera, never two of the same.
      if (video.readyState < 2 || !video.videoWidth || video.currentTime === seen || !pace.due(t)) return;
      seen = video.currentTime;
      let hands: RawHand[];
      const from = this.ports.now();
      try { hands = reader.read(video, t); } catch { this.ports.broken(); this.fail("model"); return; }
      if (pace.spent(this.ports.now() - from)) this.set({ ...this.state, slow: true });
      this.on.picture(t, hands, video.videoWidth / video.videoHeight, video);
    };
    this.dropNext = this.ports.next(look);
  }
}
