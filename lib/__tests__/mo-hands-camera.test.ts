import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HandsCamera, LOAD_MS, type CameraPorts, type CameraState } from "@/components/mo/hands/camera";
import { ENGINE_FILES, type HandReader } from "@/components/mo/hands/engine";

/** A browser in memory: a camera whose light can be read, a screen that beats when asked. */
function browser(o: Partial<CameraPorts> = {}) {
  const track = Object.assign(new EventTarget(), { live: true, stop() { this.live = false; } });
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const video = { readyState: 4, videoWidth: 640, videoHeight: 480, currentTime: 0, srcObject: stream as unknown, pause() { /* quiet */ } };
  const b = { opened: 0, reads: 0, pictures: 0, laid: 0, broken: 0, states: [] as CameraState[], leave: null as (() => void) | null, look: null as ((t: number) => void) | null, timer: null as (() => void) | null, t: 0 };
  const reader: HandReader = { read: () => { b.reads++; return []; }, close: () => undefined };
  const ports: CameraPorts = {
    supported: () => true, open: async () => { b.opened++; return stream; }, play: async () => video as unknown as HTMLVideoElement, reader: async () => reader, broken: () => { b.broken++; },
    next: (fn) => { b.look = fn; return () => { if (b.look === fn) b.look = null; }; }, now: () => b.t,
    later: (fn, ms) => { expect(ms).toBe(LOAD_MS); b.timer = fn; return () => { b.timer = null; }; },
    leaving: (fn) => { b.leave = fn; return () => { b.leave = null; }; }, ...o,
  };
  const cam = new HandsCamera(ports, { state: (s) => b.states.push(s), picture: () => { b.pictures++; }, stopped: () => { b.laid++; } });
  const beat = (ms = 33, fresh = true) => { b.t += ms; if (fresh) video.currentTime += ms / 1000; b.look?.(b.t); };
  return { b, cam, track, video, stream, beat };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("F3.6 — la caméra s'éteint vraiment", () => {
  it("allumée à la demande, une lecture par nouvelle image", async () => {
    const { b, cam, beat } = browser();
    expect(b.opened).toBe(0);
    expect(await cam.start()).toBe(true); expect(cam.state.phase).toBe("on");
    beat(); beat(); expect(b.reads).toBe(2);
    beat(10); expect(b.reads).toBe(2);
    beat(40); beat(40, false); expect(b.reads).toBe(3);
    expect(await cam.start()).toBe(true); expect(b.opened).toBe(1);
  });
  it("éteindre : carte posée, piste arrêtée, boucle annulée, vidéo vidée", async () => {
    const { b, cam, track, video, beat } = browser();
    await cam.start(); beat(); cam.stop();
    expect(track.live).toBe(false); expect(b.look).toBeNull(); expect(b.leave).toBeNull(); expect(video.srcObject).toBeNull(); expect(b.laid).toBe(1); expect(cam.state).toMatchObject({ phase: "off", stream: null });
    beat(); expect(b.reads).toBe(1);
  });
  it("onglet masqué ou page quittée : éteinte, et pas rallumée toute seule", async () => {
    const { b, cam, track } = browser();
    await cam.start(); b.leave!();
    expect(track.live).toBe(false); expect(cam.state.phase).toBe("cut");
    await flush(); expect(b.opened).toBe(1);
    cam.stop(); expect(cam.state.phase).toBe("off");
  });
  it("accordée après avoir éteint : coupée aussitôt", async () => {
    let grant: (s: MediaStream) => void = () => undefined;
    const x = browser({ open: () => new Promise((r) => { grant = r; }) });
    const started = x.cam.start(); x.cam.stop(); grant(x.stream);
    expect(await started).toBe(false); expect(x.track.live).toBe(false); expect(x.cam.state.phase).toBe("off"); expect(x.b.look).toBeNull();
  });
  it("moteur en panne ou trop long : la caméra s'éteint aussi", async () => {
    const dead = browser({ reader: () => Promise.reject(new Error("404")) });
    expect(await dead.cam.start()).toBe(false); expect(dead.cam.state).toMatchObject({ phase: "error", error: "model" }); await flush(); expect(dead.track.live).toBe(false);
    const slow = browser({ reader: () => new Promise(() => undefined) });
    const s = slow.cam.start(); await flush(); slow.b.timer!(); expect(await s).toBe(false); expect(slow.cam.state.error).toBe("model"); expect(slow.track.live).toBe(false);
  });
  it("lecture qui casse, caméra débranchée, refus", async () => {
    const x = browser({ reader: async () => ({ read: () => { throw new Error("gpu"); }, close: () => undefined }) });
    await x.cam.start(); x.beat(); expect(x.b.broken).toBe(1); expect(x.cam.state.error).toBe("model"); expect(x.track.live).toBe(false); expect(x.b.look).toBeNull();
    const y = browser(); await y.cam.start(); y.track.dispatchEvent(new Event("ended")); expect(y.cam.state.error).toBe("lost"); expect(y.b.look).toBeNull();
    const z = browser({ open: () => Promise.reject(Object.assign(new Error("no"), { name: "NotAllowedError" })) }); await z.cam.start(); expect(z.cam.state).toMatchObject({ phase: "error", error: "refused" });
    const old = browser({ supported: () => false }); await old.cam.start(); expect(old.cam.state.error).toBe("unsupported"); expect(old.b.opened).toBe(0);
  });
  it("une erreur se réessaie", async () => {
    let n = 0; const x = browser(); const y = browser({ open: () => (n++ ? Promise.resolve(x.stream) : Promise.reject(Object.assign(new Error("busy"), { name: "NotReadableError" }))) });
    await y.cam.start(); expect(y.cam.state.error).toBe("taken"); expect(await y.cam.start()).toBe(true); expect(y.cam.state).toMatchObject({ phase: "on", error: null });
  });
});

describe("garde-fous lus dans le code", () => {
  const root = path.resolve(__dirname, "../..");
  const dir = path.join(root, "components/mo/hands");
  const strip = (s: string) => s.replace(/\/\*[^]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "");
  const files = [...readdirSync(dir).map((f) => path.join(dir, f)), ...["hands.ts", "hands-tutorial.ts", "hands-orders.ts"].map((f) => path.join(root, "lib/mo", f))].map((f) => ({ f: path.basename(f), code: strip(readFileSync(f, "utf8")) }));
  it("F3.2 — aucun évènement simulé, aucun clic", () => { for (const { f, code } of files) expect([f, code.match(/dispatchEvent|\.click\(|new (?:Mouse|Pointer|Keyboard|Touch)Event/)?.[0]]).toEqual([f, undefined]); });
  it("F3.5 — aucune image envoyée, copiée ni enregistrée", () => { for (const { f, code } of files) expect([f, code.match(/\bfetch\b|toDataURL|toBlob|MediaRecorder|captureStream|ImageCapture|sendBeacon|WebSocket|XMLHttpRequest|RTCPeer|indexedDB|createObjectURL/)?.[0]]).toEqual([f, undefined]); });
  it("vidéo seule : le son n'est jamais demandé", () => { const asks = files.flatMap(({ code }) => code.match(/getUserMedia\([^]*?\}\)/g) ?? []); expect(asks).toHaveLength(1); expect(asks[0]).toContain("audio: false"); });
  it("F3.4 — MediaPipe n'est importé nulle part, sauf à son adresse, dans une fonction", () => {
    for (const { f, code } of files) { expect([f, code.match(/from\s+["'][^"']*mediapipe[^"']*["']/)?.[0]]).toEqual([f, undefined]); if (f !== "engine.ts") expect([f, /import\(/.test(code)]).toEqual([f, false]); }
    expect(readFileSync(path.join(root, "package.json"), "utf8")).not.toMatch(/mediapipe/);
  });
  it("F3.10 — les fichiers demandés existent, avec la licence", () => {
    for (const url of Object.values(ENGINE_FILES)) expect([url, existsSync(path.join(root, "public", url))]).toEqual([url, true]);
    const home = path.join(root, "public/vendor/mediapipe");
    for (const f of ["LICENSE", "NOTICE"]) expect(statSync(path.join(home, f)).size).toBeGreaterThan(5000);
    expect(readFileSync(path.join(root, "public", ENGINE_FILES.library), "utf8")).not.toMatch(/sourceMappingURL/);
  });
});
