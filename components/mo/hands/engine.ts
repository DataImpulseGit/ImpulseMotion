/**
 * The hand model in the browser (MediaPipe Hand Landmarker, hosted by us in
 * public/vendor/mediapipe). Nothing is downloaded before the person turns the
 * hands on: the library is not a dependency of the bundle, it is imported by
 * its address at that moment. It runs here, on this computer; the pictures go
 * nowhere. What it tries to send to Google (usage measures) is stopped by the
 * connect-src of next.config.ts.
 */

import type { P3, RawHand } from "@/lib/mo/hands";

const HOME = "/vendor/mediapipe";
export const ENGINE_FILES = { library: `${HOME}/vision_bundle.mjs`, loader: `${HOME}/wasm/vision_wasm_internal.js`, wasm: `${HOME}/wasm/vision_wasm_internal.wasm`, model: `${HOME}/hand_landmarker.task` } as const;

export interface HandReader {
  /** The hands of this picture; `t` always grows. */
  read(video: HTMLVideoElement, t: number): RawHand[];
  close(): void;
}

interface Landmarker {
  detectForVideo(video: HTMLVideoElement, t: number): { landmarks: P3[][]; worldLandmarks: P3[][]; handedness: Array<Array<{ categoryName: string }>> };
  close(): void;
}
interface Library { HandLandmarker: { createFromOptions(files: { wasmLoaderPath: string; wasmBinaryPath: string }, options: object): Promise<Landmarker> } }

/** The smallest module that uses a SIMD instruction: only the SIMD build of the engine is hosted. */
const SIMD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
export function handsSupported(): boolean {
  try { return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof WebAssembly === "object" && WebAssembly.validate(SIMD); } catch { return false; }
}

async function open(delegate: "GPU" | "CPU"): Promise<HandReader> {
  const { HandLandmarker } = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ ENGINE_FILES.library)) as Library;
  const marker = await HandLandmarker.createFromOptions({ wasmLoaderPath: ENGINE_FILES.loader, wasmBinaryPath: ENGINE_FILES.wasm }, {
    baseOptions: { modelAssetPath: ENGINE_FILES.model, delegate },
    runningMode: "VIDEO", numHands: 2, minHandDetectionConfidence: 0.6, minHandPresenceConfidence: 0.6, minTrackingConfidence: 0.6,
  });
  return {
    read(video, t) {
      const r = marker.detectForVideo(video, t);
      return r.landmarks.map((image, i) => {
        const side = r.handedness[i]?.[0]?.categoryName;
        return { image, world: r.worldLandmarks[i] ?? [], side: side === "Left" || side === "Right" ? side : null };
      });
    },
    close: () => marker.close(),
  };
}

/** Keeps one engine, and remembers whether the graphics card can run it. */
export function keepReader(openOn: (delegate: "GPU" | "CPU") => Promise<HandReader>) {
  let ready: Promise<HandReader> | null = null;
  let noGpu = false;
  // Without the card it opens: the card was at fault. If that fails too, it was the download, and the card is tried again next time.
  const withoutGpu = async () => { const reader = await openOn("CPU"); noGpu = true; return reader; };
  return {
    get(): Promise<HandReader> {
      if (!ready) {
        const mine = noGpu ? openOn("CPU") : openOn("GPU").catch(withoutGpu);
        ready = mine;
        mine.catch(() => { if (ready === mine) ready = null; });
      }
      return ready;
    },
    drop(broken = false) {
      const was = ready; ready = null;
      if (broken) noGpu = true;
      void was?.then((r) => r.close()).catch(() => undefined);
    },
  };
}
const kept = keepReader(open);
/** One engine for the page, kept from one use to the next. A load that is slow goes on: asking again waits for the same one; a load that failed starts over. */
export const handReader = kept.get;
/** Frees it: the page is left, or it broke (then without the graphics card the next time). */
export const dropHandReader = kept.drop;
