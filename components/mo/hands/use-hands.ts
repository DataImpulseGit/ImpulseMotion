"use client";

/**
 * « Mains » on Mo's page: plugs the camera (camera.ts), the model (engine.ts)
 * and the gestures (lib/mo/hands.ts) to the board. React only hears of what
 * changes slowly — on, off, the state written in the corner, an error. Each
 * picture goes by `watch` straight to what draws it (overlay.tsx, picture.tsx):
 * never a render per image.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { CAMERA_OFF, HandsCamera, type CameraPorts, type CameraState } from "@/components/mo/hands/camera";
import { dropHandReader, handReader, handsSupported } from "@/components/mo/hands/engine";
import type { BoardApi } from "@/lib/mo/board-api";
import { HAND_DEFAULTS, HANDS_ERRORS, HandsEngine, LightWatch, MouseTravel, handsBoard, lightOf, type HandsFrame, type HandsStatus, type LightTrouble } from "@/lib/mo/hands";
import { parseHandsOrder } from "@/lib/mo/hands-orders";
import { HandsTutorial } from "@/lib/mo/hands-tutorial";

/** Set once the person has read the welcome and turned the camera on: never before. */
const SEEN_KEY = "mo:mains-vu";
const seen = () => { try { return localStorage.getItem(SEEN_KEY) === "1"; } catch { return false; } };
const keepSeen = () => { try { localStorage.setItem(SEEN_KEY, "1"); } catch { /* this visit only */ } };
const LIGHT_W = 32, LIGHT_H = 24;

/** Where a picture was read: over the board, or in the tutorial. */
export type HandsPlace = "board" | "tutorial";
export type HandsWatcher = (f: HandsFrame, place: HandsPlace) => void;

export interface UseHands {
  camera: CameraState;
  /** The camera runs, or is being opened. */
  on: boolean;
  status: HandsStatus;
  trouble: LightTrouble;
  panel: "welcome" | "tutorial" | null;
  tutorial: HandsTutorial | null;
  /** The button and ⇧M. */
  toggle: () => void;
  /** Camera off, panel closed. */
  stop: () => void;
  /** « Activer la caméra », « Reprendre », « Réessayer ». */
  start: () => void;
  openTutorial: () => void;
  closePanel: () => void;
  /** « Active les mains » said or typed: what Mo answers, or null when it is about something else. */
  order: (text: string) => string | null;
  /** Each picture, outside React. */
  watch: (fn: HandsWatcher) => () => void;
  /** The small board of the tutorial, once on screen. */
  miniRef: RefObject<HTMLDivElement | null>;
}

interface Options {
  api: BoardApi;
  stageRef: RefObject<HTMLDivElement | null>;
  onFront: (id: string) => void;
  say: (text: string, undoable?: boolean) => void;
  /** A panel, a menu or the palette is over the board. */
  blocked: boolean;
}

const ports: CameraPorts = {
  supported: handsSupported,
  open: () => navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } }, audio: false }),
  async play(stream) {
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.srcObject = stream;
    await v.play();
    return v;
  },
  reader: handReader,
  broken: () => dropHandReader(true),
  next: (fn) => { const id = requestAnimationFrame(fn); return () => cancelAnimationFrame(id); },
  now: () => performance.now(),
  later: (fn, ms) => { const id = window.setTimeout(fn, ms); return () => window.clearTimeout(id); },
  leaving(fn) {
    const hidden = () => { if (document.hidden) fn(); };
    document.addEventListener("visibilitychange", hidden); window.addEventListener("pagehide", fn);
    return () => { document.removeEventListener("visibilitychange", hidden); window.removeEventListener("pagehide", fn); };
  },
};

export function useHands(options: Options): UseHands {
  const [camera, setCamera] = useState<CameraState>(CAMERA_OFF);
  const [status, setStatus] = useState<HandsStatus>("wait");
  const [trouble, setTrouble] = useState<LightTrouble>(null);
  const [panel, setPanel] = useState<UseHands["panel"]>(null);
  const [tutorial, setTutorial] = useState<HandsTutorial | null>(null);
  const miniRef = useRef<HTMLDivElement>(null);

  const now = useRef({ options, tutorial });
  useLayoutEffect(() => { now.current = { options, tutorial }; });

  /** Built once: it reads the page through `now`, when a picture arrives and never while rendering. */
  // eslint-disable-next-line react-hooks/refs -- the refs are only read inside the functions handed over
  const [rig] = useState(() => {
    const watchers = new Set<HandsWatcher>();
    const boxSize = (el: HTMLElement | null) => ({ w: el?.clientWidth || 1, h: el?.clientHeight || 1 });
    let cam: HandsCamera | null = null;
    const idle = () => cam?.stop("cut");
    const engine = new HandsEngine(handsBoard(options.api), {
      size: () => boxSize(now.current.options.stageRef.current),
      front: (id) => now.current.options.onFront(id),
      done: (kind) => { if (kind === "move") now.current.options.say("Carte déplacée", true); else if (kind === "stretch") now.current.options.say("Carte étirée", true); },
      idle,
    });
    let light = new LightWatch(), lightAt = 0, ctx: CanvasRenderingContext2D | null = null;
    const measure = (t: number, video: HTMLVideoElement, hand: boolean) => {
      if (t - lightAt < 1000) return;
      lightAt = t;
      if (!ctx) { const c = document.createElement("canvas"); c.width = LIGHT_W; c.height = LIGHT_H; ctx = c.getContext("2d", { willReadFrequently: true }); }
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, LIGHT_W, LIGHT_H);
      const l = lightOf(ctx.getImageData(0, 0, LIGHT_W, LIGHT_H).data, LIGHT_W, LIGHT_H);
      engine.setDark(l.mean < HAND_DEFAULTS.darkUnder);
      setTrouble(light.step(t, l, hand));
    };
    // React only hears of a change of state, never of a picture.
    let told: HandsStatus = "wait";
    const tell = (s: HandsStatus) => { if (s !== told) { told = s; setStatus(s); } };
    cam = new HandsCamera(ports, {
      state: setCamera,
      picture: (t, hands, aspect, video) => {
        const tuto = now.current.tutorial;
        let f: HandsFrame;
        if (tuto) { tuto.tick(t); f = tuto.engine.frame(t, hands, aspect); tuto.frame(f); } else f = engine.frame(t, hands, aspect);
        for (const fn of watchers) fn(f, tuto ? "tutorial" : "board");
        tell(f.status);
        measure(t, video, hands.length > 0);
      },
      stopped: () => { engine.reset(); now.current.tutorial?.engine.reset(); engine.setDark(false); light = new LightWatch(); setTrouble(null); tell("wait"); },
    });
    return { engine, cam, idle, watchers };
  });

  const { blocked } = options;
  useEffect(() => { rig.engine.block(blocked || panel !== null); }, [rig, blocked, panel]);

  // The mouse, the wheel, a finger, a key: they win at once. Heard first, never stopped: the click goes on and does its work.
  const running = camera.phase === "on";
  useEffect(() => {
    if (!running) return;
    const travel = new MouseTravel();
    const took = () => { const t = performance.now(), tuto = now.current.tutorial; if (tuto) tuto.input(t); else rig.engine.input(t); };
    const moved = (e: PointerEvent) => { if (travel.move(performance.now(), e.screenX, e.screenY)) took(); };
    const how = { capture: true, passive: true } as const;
    const EVENTS = ["pointerdown", "wheel", "keydown", "touchstart"] as const;
    for (const name of EVENTS) window.addEventListener(name, took, how);
    window.addEventListener("pointermove", moved, how);
    return () => { for (const name of EVENTS) window.removeEventListener(name, took, how); window.removeEventListener("pointermove", moved, how); };
  }, [rig, running]);

  useEffect(() => () => { rig.cam.stop(); dropHandReader(); }, [rig]);

  const enterTutorial = useCallback(() => {
    setTutorial(new HandsTutorial(performance.now(), () => ({ w: miniRef.current?.clientWidth || 390, h: miniRef.current?.clientHeight || 280 }), rig.idle));
    setPanel("tutorial");
  }, [rig]);
  const start = useCallback(() => {
    const first = panel === "welcome";
    void rig.cam.start().then((ok) => { if (!ok || !first) return; keepSeen(); enterTutorial(); });
  }, [rig, panel, enterTutorial]);
  const closePanel = useCallback(() => {
    // « Pas maintenant » while the browser asks: nothing must come on afterwards.
    // Camera already off, and the panel says why: read once, the corner does not say it again.
    if (panel === "welcome" || !rig.cam.busy) rig.cam.stop();
    rig.engine.reset();
    setTutorial(null); setPanel(null);
  }, [rig, panel]);
  const stop = useCallback(() => { rig.cam.stop(); setTutorial(null); setPanel(null); }, [rig]);
  const toggle = useCallback(() => {
    if (panel || rig.cam.busy) { stop(); return; }
    if (!seen() && handsSupported()) { rig.cam.stop(); setPanel("welcome"); } else void rig.cam.start();
  }, [rig, panel, stop]);
  const openTutorial = useCallback(() => { if (rig.cam.state.phase === "on") enterTutorial(); else { rig.cam.stop(); if (handsSupported()) setPanel("welcome"); else void rig.cam.start(); } }, [rig, enterTutorial]);
  const order = useCallback((text: string) => {
    const o = parseHandsOrder(text);
    if (!o) return null;
    if (o === "off") { const was = panel || rig.cam.state.phase !== "off"; stop(); return was ? "Caméra éteinte." : "La caméra est déjà éteinte."; }
    if (!handsSupported()) { void rig.cam.start(); return HANDS_ERRORS.unsupported.text; }
    if (o === "tutorial") { openTutorial(); return "Voici le tuto."; }
    if (rig.cam.busy) return "Les mains sont déjà actives : montre ta paume.";
    const known = seen();
    if (panel !== "welcome") toggle();
    return known ? "J'allume la caméra." : "Clique sur « Activer la caméra ».";
  }, [rig, panel, stop, openTutorial, toggle]);
  const watch = useCallback((fn: HandsWatcher) => { rig.watchers.add(fn); return () => { rig.watchers.delete(fn); }; }, [rig]);

  return useMemo(() => ({ camera, on: camera.phase === "on" || camera.phase === "starting", status, trouble, panel, tutorial, toggle, stop, start, openTutorial, closePanel, order, watch, miniRef }),
    [camera, status, trouble, panel, tutorial, toggle, stop, start, openTutorial, closePanel, order, watch]);
}
