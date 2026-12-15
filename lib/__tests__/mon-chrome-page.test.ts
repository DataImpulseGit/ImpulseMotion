import { describe, expect, it } from "vitest";
import vm from "node:vm";
import { installPage } from "../../extension/page.mjs";

/** The page script alone, in a bare world: only what it needs to hear the person. */
function page() {
  const heard: Array<Record<string, unknown>> = []; const on = new Map<string, Array<(e: object) => void>>(); let tick = () => undefined as void; let now = 1_000;
  const world = vm.createContext({
    bind: (s: string) => heard.push(JSON.parse(s)), addEventListener: (t: string, fn: (e: object) => void) => on.set(t, [...(on.get(t) ?? []), fn]), setInterval: (fn: () => void) => { tick = fn; },
    Date: { now: () => now }, document: { title: "t", body: null, addEventListener: () => undefined }, innerWidth: 10, innerHeight: 10, devicePixelRatio: 1,
  });
  const run = (code: string) => vm.runInContext(code, world);
  run(`(${installPage.toString()})(${JSON.stringify({ secret: "x", keys: ["Enter"], binding: "bind" })})`);
  const play = (type: string, e: object = {}) => { for (const fn of on.get(type) ?? []) fn({ isTrusted: true, composedPath: () => [], clientX: 4, clientY: 5, key: "a", ...e }); };
  return { heard, run, play, world, later: (ms: number) => { now += ms; tick(); } };
}

describe("Mon Chrome — la page écoute la personne dès son installation", () => {
  it("s'annonce, garde ce qui arrive avant la réponse, puis le dit", () => {
    const p = page();
    expect(p.heard).toEqual([{ k: "h" }]);
    p.play("pointerdown"); p.play("keydown");
    expect(p.heard.length).toBe(1); // not told yet whether the page is on the list: nothing leaves
    expect(p.run("__mo.listen(true)")).toBe(true);
    expect(p.heard.slice(1)).toEqual([{ k: "p", x: 4, y: 5 }, { k: "k", key: "" }]);
    p.play("pointerdown");
    expect(p.heard.length).toBe(4);
    p.run("__mo.listen(true)"); expect(p.heard.length).toBe(4); // said once
  });
  it("page hors liste : rien ne part, ni avant ni après la réponse", () => {
    const p = page();
    p.play("pointerdown"); p.play("keydown", { key: "Enter" });
    expect(p.run("__mo.listen(false)")).toBe(false);
    p.play("pointerdown"); p.play("paste");
    p.run("__mo.listen(true)"); // later on the list, in the same document
    expect(p.heard).toEqual([{ k: "h" }]);
  });
  it("un clic joué par la page elle-même ne compte pas", () => {
    const p = page(); p.run("__mo.listen(true)");
    p.play("pointerdown", { isTrusted: false });
    expect(p.heard.length).toBe(1);
  });
  it("sans nouvelles depuis 7 s : se tait, mais un clic fait juste avant le retour n'est pas perdu", () => {
    const p = page(); p.run("__mo.listen(true)");
    p.later(8_000); p.play("pointerdown");
    expect(p.heard.length).toBe(1);
    p.run("__mo.listen(true)");
    expect(p.heard.length).toBe(2);
  });
  it("liste : l'option est choisie seulement si elle porte encore le texte jugé", () => {
    const p = page(); const options = ["Max clics", "Max conversions", "Publier"].map((text) => ({ text, disabled: false }));
    const select = { tagName: "SELECT", options, selectedIndex: 0, shadowRoot: null, isConnected: true, dispatchEvent: () => true };
    (p.world.document as Record<string, unknown>).activeElement = select; p.world.Event = class {};
    expect(p.run('__mo.setOption(2, "Max conversions", null)')).toBe(false); expect(p.run('__mo.setOption(9, "Max conversions", null)')).toBe(false); expect(p.run('__mo.setOption(1, "Max conversions", 77)')).toBe(false);
    expect(select.selectedIndex).toBe(0);
    expect(p.run('__mo.setOption(1, "Max conversions", null)')).toBe(true); expect(select.selectedIndex).toBe(1);
  });
  it("partage arrêté : plus rien n'est gardé", () => {
    const p = page(); p.run("__mo.listen(true)"); p.run("__mo.stop()"); p.play("pointerdown"); p.run("__mo.listen(true)");
    expect(p.heard.length).toBe(1);
  });
});
