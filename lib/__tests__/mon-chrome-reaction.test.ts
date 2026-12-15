import { afterEach, describe, expect, it } from "vitest";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { TabDriver } from "../../extension/driver.mjs";
import { PACE, PAGE_PACE, waitReaction } from "../../extension/reaction.mjs";
import { attachBridge, bridgeAct, bridgeBlock, closeBridges, onLinked, watchBridge } from "../../server/bridge.mjs";
import { button, el, type El } from "./mon-chrome-cases";

/** A page on a clock that only moves when somebody sleeps: what changes when is written in advance. */
function clock(events: { changes?: number[]; busy?: [number, number]; loading?: [number, number]; stop?: number; mute?: boolean }) {
  let t = 0; const seen = () => (events.changes ?? []).filter((c) => c <= t && (!events.loading || t < events.loading[1] || c >= events.loading[1]));
  return { run: () => waitReaction({
    now: () => t, sleep: async (ms: number) => { t += ms; }, stopped: () => events.stop !== undefined && t >= events.stop,
    loading: () => !!events.loading && t >= events.loading[0] && t < events.loading[1],
    sample: async () => (events.mute ? null : { changes: seen().length, idle: seen().length ? t - Math.max(...seen()) : 0, busy: !!events.busy && t >= events.busy[0] && t < events.busy[1] }),
  }) };
}
const every = (step: number, to: number, from = 0) => Array.from({ length: Math.ceil((to - from) / step) }, (_, i) => from + i * step);

describe("Mon Chrome — attendre la réaction, pas un délai (S4.18)", () => {
  it("la page réagit vite : on repart aussitôt", async () => { const r = await clock({ changes: [5, 20] }).run(); expect(r).toMatchObject({ why: "calm", moved: true }); expect(r.ms).toBeLessThanOrEqual(130); });
  it("rien ne bouge : très court", async () => { const r = await clock({}).run(); expect(r).toMatchObject({ why: "still", moved: false }); expect(r.ms).toBeLessThanOrEqual(PACE.first + PACE.step); });
  it("la page bouge sans fin : plafond", async () => { const r = await clock({ changes: every(20, 9000) }).run(); expect(r.why).toBe("cap"); expect(r.ms).toBeGreaterThanOrEqual(1500); expect(r.ms).toBeLessThanOrEqual(1500 + PACE.step); });
  it("un témoin de chargement apparaît : on attend qu'il parte, sous le même plafond", async () => {
    const r = await clock({ changes: [10], busy: [10, 600] }).run(); expect(r.ms).toBeGreaterThanOrEqual(600); expect(r.ms).toBeLessThan(700);
    expect((await clock({ changes: [10], busy: [10, 99_000] }).run()).ms).toBeLessThanOrEqual(1500 + PACE.step);
  });
  it("une autre page se charge : sa limite à elle, puis la page neuve se pose", async () => {
    const r = await clock({ changes: [2100, 2200], loading: [30, 2000] }).run(); expect(r).toMatchObject({ why: "calm", moved: true }); expect(r.ms).toBeGreaterThanOrEqual(2200 + PAGE_PACE.quiet); expect(r.ms).toBeLessThan(2700);
    expect((await clock({ loading: [0, 99_000] }).run()).ms).toBeLessThanOrEqual(PAGE_PACE.load + PACE.step);
  });
  it("page muette : plafond ; arrêt ou main reprise : tout de suite", async () => {
    expect((await clock({ mute: true }).run()).ms).toBeLessThanOrEqual(1500 + PACE.step);
    expect((await clock({ changes: every(20, 9000), stop: 90 }).run())).toMatchObject({ why: "stopped", ms: 90 });
  });
  it("plus aucun délai fixe après une action, ni dans l'extension ni dans le navigateur de secours", () => {
    const read = (f: string) => fs.readFileSync(path.join(__dirname, "../..", f), "utf8");
    const pauses = (f: string) => read(f).split("\n").filter((l) => /sleep\(/.test(l) && !/const sleep|case "wait"/.test(l));
    // Left: the poll until the page listens to the person (driver), the limit of one look at the page (browser). Neither follows an action.
    expect(pauses("extension/driver.mjs").map((l) => l.trim())).toEqual(["for (const end = Date.now() + this.hearMs; ; await sleep(80)) {"]);
    expect(pauses("server/browser.mjs").length).toBe(1); expect(pauses("server/browser.mjs")[0]).toContain('look(page, "sample")');
  });
});

/** The real driver and the real bridge, wired to each other; only the page is made up. */
function linked(items: El[]) {
  const page = { items: items.map((e, i) => ({ ...e, ref: 100 + i, value: "" })), surveys: 0, inputs: 0, focus: 0 }; const USER = "user_reaction";
  const script: Record<string, (...a: never[]) => unknown> = {
    survey: () => { page.surveys++; return { elements: page.items.map((e, i) => ({ ref: e.ref, role: e.role, name: e.name, value: e.value, x: 50, y: 5 + i * 10 })), sensitive: false, title: "T", body: "B", w: 1200, h: 5000, scrollY: 0, height: 5000 }; },
    locate: ((ref: number) => { const i = page.items.findIndex((e) => e.ref === ref); return i < 0 ? { gone: true } : { x: 50, y: 5 + i * 10, el: page.items[i] }; }) as never,
    reaches: () => true, hit: ((_x: number, y: number) => page.items[Math.floor((y - 5) / 10)]) as never, focusInfo: () => page.items[page.focus], prepare: () => true, paint: () => true, listen: ((on: boolean) => on) as never, rectOfRef: () => null,
    mark: () => true, sample: () => ({ changes: 1, idle: 999, busy: false }), valueOf: () => page.items[page.focus].value, beat: () => ({ title: "T", w: 1200, h: 5000, dpr: 1 }),
  };
  const heard = (m: object) => driver.onEvent("Runtime.bindingCalled", { name: "moPartageSignal", executionContextId: 7, payload: JSON.stringify(m) });
  const ws = new EventEmitter() as EventEmitter & { send: (s: string) => void; close: () => void };
  const push = () => ws.emit("message", Buffer.from(JSON.stringify({ t: "state", ...driver.state() })), false);
  const driver: TabDriver = new TabDriver({ notify: (e: string) => { if (e === "state") push(); }, send: async (method: string, given: object = {}) => {
    const p = given as Record<string, unknown>;
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "TOP", url: "https://ads.google.com/aw/campaigns" } } };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
    if (method === "Runtime.evaluate") { const m = /^__mo\.(\w+)\(([^]*)\)$/.exec(String(p.expression)); return { result: { value: m ? (script[m[1]] as (...a: unknown[]) => unknown)(...JSON.parse(`[${m[2]}]`)) : true } }; }
    if (method.startsWith("Input.")) page.inputs++;
    if (method === "Input.insertText") page.items[page.focus].value = String(p.text);
    if (p.type === "mousePressed") { page.focus = Math.floor((Number(p.y) - 5) / 10); heard({ k: "p", x: p.x, y: p.y }); }
    return {};
  } });
  ws.close = () => undefined;
  ws.send = (s) => { const m = JSON.parse(s); if (m.t === "do") driver.run(m.action, m.args).then((result: object) => ws.emit("message", Buffer.from(JSON.stringify({ t: "res", id: m.id, ok: true, result })), false), (e: { code: string; message: string; label: string }) => ws.emit("message", Buffer.from(JSON.stringify({ t: "res", id: m.id, ok: false, code: e.code, error: e.message, label: e.label })), false)); };
  return { page, driver, heard, ws, USER, start: async () => { await driver.attach(); attachBridge(ws, USER); push(); } };
}
const open: Array<ReturnType<typeof linked>> = [];
const share = async (items: El[]) => { const l = linked(items); open.push(l); await l.start(); return l; };
afterEach(() => { for (const l of open.splice(0)) l.driver.gone(); closeBridges(); });

describe("Mon Chrome — le relevé de la boucle rapide", () => {
  const items = () => [el({ name: "Budget", kind: "field" }), button("Suivant"), button("Publier")];
  type Look = { kept: boolean; elements: Array<{ key: string; name: string; value: string }> };
  it("déjà prêt tant que la page n'a pas bougé ; relu tout seul quand elle change", async () => {
    const l = await share(items());
    const a = await bridgeAct(l.USER, "look") as Look; const b = await bridgeAct(l.USER, "look") as Look;
    expect([a.kept, b.kept, l.page.surveys]).toEqual([false, true, 1]); expect(b.elements.map((e) => e.key)).toEqual(a.elements.map((e) => e.key));
    l.heard({ k: "c" });
    await expect.poll(() => l.page.surveys, { timeout: 3000 }).toBe(2);
    expect((await bridgeAct(l.USER, "look") as Look).kept).toBe(true);
  });
  it("une action vise une clé, sans nouveau relevé, et rend la réaction et la valeur relue", async () => {
    const l = await share(items()); const { elements } = await bridgeAct(l.USER, "look") as Look;
    const r = await bridgeAct(l.USER, "type", { key: elements[0].key, text: "50", replace: true, light: true });
    expect(r).toMatchObject({ value: "50", moved: true }); expect(r).not.toHaveProperty("elements"); expect(l.page.surveys).toBe(1);
  });
  it("élément parti, clé inconnue, clic réservé, demande arrêtée : rien ne touche la page", async () => {
    const l = await share(items()); const { elements } = await bridgeAct(l.USER, "look") as Look;
    await expect(bridgeAct(l.USER, "click", { key: elements[2].key, light: true })).rejects.toMatchObject({ code: "reserved", status: 403 });
    await expect(bridgeAct(l.USER, "click", { key: "9.9", light: true })).rejects.toMatchObject({ code: "changed" });
    await expect(bridgeAct(l.USER, "click", { key: elements[1].key, light: true }, { guard: () => false })).rejects.toMatchObject({ code: "stopped" });
    // The guard knows when nothing but its answer stands before the sending: a stop there may say « rien n'a été fait », not after.
    const when: string[] = []; await expect(bridgeAct(l.USER, "click", { key: elements[1].key, light: true }, { guard: (w: string) => { when.push(`${w} ${l.page.inputs}`); return w === "check"; } })).rejects.toMatchObject({ code: "stopped" }); expect(when).toEqual(["check 0", "send 0"]);
    l.page.items = l.page.items.filter((e) => e.name !== "Suivant");
    await expect(bridgeAct(l.USER, "click", { key: elements[1].key, light: true })).rejects.toMatchObject({ code: "changed" });
    expect(l.page.inputs).toBe(0);
  });
  it("la main reprise et la fin du partage sont dites tout de suite", async () => {
    const told: string[] = []; const off = onLinked((u: string) => told.push(u)); const l = await share(items()); off();
    expect(told).toEqual([l.USER]); expect(bridgeBlock(l.USER)).toBeNull();
    let seen = 0; watchBridge(l.USER, () => { seen++; });
    l.driver.setHuman(true); expect(seen).toBeGreaterThan(0); expect(bridgeBlock(l.USER)).toMatchObject({ code: "human" });
    closeBridges(); expect(bridgeBlock(l.USER)).toMatchObject({ code: "closed" });
  });
});
