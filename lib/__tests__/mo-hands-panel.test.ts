/**
 * The real components without a browser. Server rendering never runs effects:
 * here `useEffect` is recorded during the render, then run in the order of the
 * page, on a window that hears keys like a real one (capture first, in order of
 * registration, then bubble). `mount` runs one hook alone, state included.
 */

import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Board } from "@/components/mo/board";
import { MoCardView, type MoCardViewProps } from "@/components/mo/card";
import { keepReader, type HandReader } from "@/components/mo/hands/engine";
import { HandsPanel } from "@/components/mo/hands/panel";
import { useHands, type UseHands } from "@/components/mo/hands/use-hands";
import { HANDS_ERRORS, HANDS_STATUS } from "@/lib/mo/hands";
import type { MoCard } from "@/lib/mo/model";
import { fakeBoard } from "./mo-board-fake";

type Effect = () => void | (() => void);
const react = vi.hoisted(() => ({ effects: null as Effect[] | null, alone: null as null | { state: (init: unknown) => unknown; ref: (init: unknown) => unknown; effect: (fn: () => void | (() => void), deps?: unknown[]) => void } }));
vi.mock("react", async (original) => {
  const real = await original<typeof import("react")>();
  return {
    ...real,
    useState: (init: unknown) => (react.alone ? react.alone.state(init) : real.useState(init)),
    useRef: (init: unknown) => (react.alone ? react.alone.ref(init) : real.useRef(init)),
    useMemo: (fn: () => unknown, deps: unknown[]) => (react.alone ? fn() : real.useMemo(fn, deps)),
    useCallback: (fn: () => unknown, deps: unknown[]) => (react.alone ? fn : real.useCallback(fn, deps)),
    useLayoutEffect: (fn: Effect, deps?: unknown[]) => (react.alone ? react.alone.effect(fn, deps) : undefined),
    useEffect: (fn: Effect, deps?: unknown[]) => { if (react.alone) react.alone.effect(fn, deps); else react.effects?.push(fn); },
  };
});

const browser = vi.hoisted(() => ({ supported: true }));
vi.mock("@/components/mo/hands/engine", async (original) => ({
  ...(await original<typeof import("@/components/mo/hands/engine")>()),
  handsSupported: () => browser.supported, handReader: async () => ({ read: () => [], close: () => undefined }), dropHandReader: () => undefined,
}));

class Page {
  heard: Array<{ type: string; fn: (e: unknown) => void; capture: boolean }> = [];
  addEventListener(type: string, fn: (e: unknown) => void, how?: boolean | { capture?: boolean }) { this.heard.push({ type, fn, capture: typeof how === "object" ? !!how.capture : !!how }); }
  removeEventListener(type: string, fn: (e: unknown) => void, how?: boolean | { capture?: boolean }) { const capture = typeof how === "object" ? !!how.capture : !!how; this.heard = this.heard.filter((h) => !(h.type === type && h.fn === fn && h.capture === capture)); }
  setInterval() { return 0; } clearInterval() { /* quiet */ } setTimeout() { return 0; } clearTimeout() { /* quiet */ }
  /** The focus is inside the page: capture on the window, then bubble unless stopped on the way. */
  send(type: string, more: object) {
    let stopped = false, now = false;
    const e = { type, defaultPrevented: false, ...more, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { stopped = true; }, stopImmediatePropagation() { stopped = now = true; } };
    for (const capture of [true, false]) { for (const h of [...this.heard]) if (!now && h.type === type && h.capture === capture) h.fn(e); if (stopped) break; }
    return e;
  }
  press(key: string) { return this.send("keydown", { key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }); }
}

let page: Page, frames: Array<(t: number) => void>;
beforeEach(() => {
  page = new Page(); frames = []; browser.supported = true;
  vi.stubGlobal("window", page);
  vi.stubGlobal("requestAnimationFrame", (fn: (t: number) => void) => frames.push(fn)); vi.stubGlobal("cancelAnimationFrame", () => { frames = []; });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined });
});
const shown: Array<() => void> = [];
afterEach(() => { for (const close of shown.splice(0)) close(); react.effects = null; react.alone = null; vi.unstubAllGlobals(); });

/** Renders, then runs the effects, as when it appears on the page; returns how to take it away. */
function show(el: ReactElement) {
  vi.stubGlobal("window", undefined); react.effects = [];
  renderToStaticMarkup(el);
  const effects = react.effects; react.effects = null;
  vi.stubGlobal("window", page); vi.stubGlobal("document", { activeElement: null, hidden: false, addEventListener: () => undefined, removeEventListener: () => undefined });
  const undo = effects.map((fn) => fn());
  const close = () => { for (const fn of undo.splice(0)) fn?.(); };
  shown.push(close);
  return close;
}

describe("F3.9 — accueil et tuto ouverts : aucune touche n'atteint une carte", () => {
  const done: string[] = [];
  beforeEach(() => { done.length = 0; });
  const none = () => undefined;
  const props = (card: object): MoCardViewProps => ({
    card: { id: "a", title: "Carte", at: "2026-12-15T09:00:00Z", turn: 0, x: 0, y: 0, w: 400, h: 300, ...card } as unknown as MoCard,
    fresh: false, selected: true, refTitle: null, getK: () => 1, onMove: () => ({ x: 0, y: 0 }), onMoveEnd: none, onResizeStart: none, onResize: none, onResizeEnd: none, onFront: none, onSelect: none, onToggle: none, onClose: none, onFocusRef: none, onHoverRef: none,
    onItemAction: (_id: string, _i: number, a: string) => { done.push(a); }, onCardAction: (_id: string, a: string) => { done.push(a); },
  }) as unknown as MoCardViewProps;
  const table = () => show(createElement(MoCardView, props({ type: "table", columns: ["Campagne"], rows: [["A"]] })));
  const creative = () => show(createElement(MoCardView, props({ type: "creatives", items: [{ name: "Créa", assetId: "as1", metrics: {} }] })));
  const panel = (which: "welcome" | "tutorial") => show(createElement(HandsPanel, { hands: { panel: which, tutorial: null, camera: { phase: "off", error: null, slow: false, stream: null } } as unknown as UseHands }));

  for (const which of ["welcome", "tutorial"] as const) it(`carte sélectionnée avant l'ouverture (${which}) : S, G, X et P ne font rien, puis remarchent`, () => {
    table(); creative();
    page.addEventListener("keydown", (e) => { done.push(`tableau:${(e as { key: string }).key}`); });
    const close = panel(which);
    for (const k of ["s", "S", "g", "x", "p", "r", "Delete"]) expect([k, page.press(k).defaultPrevented]).toEqual([k, false]);
    expect(done).toEqual([]);
    // Escape still goes to the page, Enter and Space still press the focused button.
    page.press("Escape"); expect(done).toEqual(["tableau:Escape"]);
    for (const k of ["Enter", " "]) expect(page.press(k).defaultPrevented).toBe(false);
    done.length = 0; close();
    for (const k of ["s", "g", "x", "p"]) page.press(k);
    // Both cards have rows to export: S twice.
    expect(done).toEqual(["sheet", "sheet", "keep", "cut", "publish"]);
  });
  it("une carte arrivée pendant le tuto ne les entend pas non plus", () => {
    panel("tutorial"); table(); creative();
    for (const k of ["s", "g", "x", "p"]) page.press(k);
    expect(done).toEqual([]);
  });
  it("⌘V d'une image ne pose rien sur le vrai tableau", () => {
    show(createElement(Board, { onZoom: () => true, onPasteFiles: () => { done.push("paste"); } } as unknown as ComponentProps<typeof Board>));
    const paste = () => page.send("paste", { clipboardData: { files: [{}] } });
    const close = panel("tutorial"); paste(); expect(done).toEqual([]);
    close(); paste(); expect(done).toEqual(["paste"]);
  });
});

/** One hook, run until its state is still. */
function mount<T>(hook: () => T) {
  const cells: unknown[] = [], deps: Array<unknown[] | undefined> = [], undo: Array<void | (() => void)> = [], set: unknown[] = [];
  let out!: T, dirty = false;
  const render = () => {
    do {
      dirty = false; let i = 0; const todo: Array<() => void> = [];
      react.alone = {
        state(init) { const n = i++; if (!(n in cells)) cells[n] = typeof init === "function" ? init() : init; return [cells[n], (v: unknown) => { set.push(v); if (!Object.is(v, cells[n])) { cells[n] = v; dirty = true; } }]; },
        ref(init) { const n = i++; return (cells[n] ??= { current: init }); },
        effect(fn, d) { const n = i++; if (d && deps[n] && d.every((x, k) => Object.is(x, deps[n]![k]))) return; deps[n] = d; todo.push(() => { undo[n]?.(); undo[n] = fn(); }); },
      };
      out = hook(); react.alone = null; for (const fn of todo) fn();
    } while (dirty);
  };
  render();
  return { get now() { if (dirty) render(); return out; }, set };
}

describe("useHands, seul", () => {
  const video = { readyState: 4, videoWidth: 640, videoHeight: 480, currentTime: 0, srcObject: null as unknown, play: async () => undefined, pause: () => undefined };
  let leave: () => void;
  const hook = () => {
    const doc = { hidden: false, addEventListener: (_: string, fn: () => void) => { leave = () => { doc.hidden = true; fn(); doc.hidden = false; }; }, removeEventListener: () => undefined, createElement: (tag: string) => (tag === "video" ? video : { getContext: () => null }) };
    vi.stubGlobal("document", doc);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [Object.assign(new EventTarget(), { stop: () => undefined })] }) } });
    const options = { api: fakeBoard([]).api, stageRef: { current: null }, onFront: () => undefined, say: () => undefined, blocked: false };
    return mount(() => useHands(options));
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("F3.8 — l'état n'est donné à React que quand il change, pas à chaque image", async () => {
    const h = hook(); h.now.start(); await flush(); expect(h.now.camera.phase).toBe("on");
    let seen = 0; h.now.watch(() => { seen++; }); h.set.length = 0;
    for (let t = 1000; t < 3000; t += 40) { video.currentTime += 0.04; for (const fn of frames.splice(0)) fn(t); }
    expect(seen).toBeGreaterThan(40);
    expect(h.set.filter((v) => typeof v === "string" && v in HANDS_STATUS)).toEqual([]);
  });
  it("navigateur incompatible : Mo dit la même chose que l'écran", () => {
    browser.supported = false;
    for (const order of ["active les mains", "refais le tuto"]) { const h = hook(); expect(h.now.order(order)).toBe(HANDS_ERRORS.unsupported.text); expect(h.now.camera.error).toBe("unsupported"); expect(h.now.panel).toBeNull(); }
  });
  it("caméra coupée pendant le tuto : « Continuer à la souris » se dit une fois", async () => {
    const h = hook(); h.now.toggle(); expect(h.now.panel).toBe("welcome");
    h.now.start(); await flush(); await flush(); expect(h.now.panel).toBe("tutorial");
    leave(); expect(h.now.camera.phase).toBe("cut"); expect(h.now.panel).toBe("tutorial");
    h.now.closePanel(); expect(h.now.panel).toBeNull(); expect(h.now.camera.phase).toBe("off");
  });
  it("quitter le tuto caméra allumée la laisse allumée", async () => {
    const h = hook(); h.now.toggle(); void h.now.panel; h.now.start(); await flush(); await flush(); expect(h.now.panel).toBe("tutorial");
    h.now.closePanel(); expect(h.now.panel).toBeNull(); expect(h.now.camera.phase).toBe("on");
  });
});

describe("le moteur et la carte graphique", () => {
  const reader: HandReader = { read: () => [], close: () => undefined };
  it("un téléchargement raté n'écarte pas la carte graphique", async () => {
    let online = false; const tried: string[] = [];
    const k = keepReader(async (d) => { tried.push(d); if (!online) throw new Error("network"); return reader; });
    await expect(k.get()).rejects.toThrow("network");
    online = true; await k.get(); expect(tried).toEqual(["GPU", "CPU", "GPU"]);
  });
  it("une carte graphique qui ne peut pas, ou qui casse, n'est plus essayée", async () => {
    const tried: string[] = [];
    const k = keepReader(async (d) => { tried.push(d); if (d === "GPU") throw new Error("no webgl"); return reader; });
    await k.get(); k.drop(); await k.get(); expect(tried).toEqual(["GPU", "CPU", "CPU"]);
    const ok: string[] = []; const b = keepReader(async (d) => { ok.push(d); return reader; });
    await b.get(); b.drop(true); await b.get(); expect(ok).toEqual(["GPU", "CPU"]);
  });
});
