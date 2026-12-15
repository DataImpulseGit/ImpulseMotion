import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { TabDriver } from "../../extension/driver.mjs";
import { attachBridge, bridgeAct, bridgeOf, closeBridges } from "../../server/bridge.mjs";
import { act as relayAct } from "../../server/browser.mjs";
import { CLICKABLE_LABELS, RESERVED_LABELS, button, el, type El } from "./mon-chrome-cases";

/** A page made of one element after another, and Chrome's protocol around it: what the driver sends is kept. */
function fakePage(elements: El[], opts: { url?: string; focus?: El } = {}) {
  const sent: Array<{ method: string; params: Record<string, unknown> }> = []; const notes: Array<{ event: string; data: Record<string, unknown> }> = [];
  const page = { url: opts.url ?? "https://ads.google.com/aw/campaigns", elements, focus: opts.focus ?? elements[0], /** What is really under the mouse, when it is not the element aimed at. */ cover: null as El | null, /** False: the document is there, its script has not answered yet. */ hearing: true, told: [] as boolean[], typed: null as string | null, /** Plays something at the moment the driver looks under the mouse. */ looked: () => undefined as void, /** Plays something at a step of the driver: a function of the page script, or « mouseMoved ». */ during: null as null | ((step: string) => void), options: ["Max clics", "Max conversions"], chosen: null as string | null };
  const at = (y: number) => elements[Math.floor((y - 5) / 10)];
  const script: Record<string, (...a: never[]) => unknown> = {
    survey: () => ({ elements: elements.map((e, i) => ({ ref: i, role: e.role, name: e.name, x: 50, y: 5 + i * 10 })), sensitive: elements.some((e) => e.secret), title: "Campagnes", body: "Texte", w: 1200, h: 5000, scrollY: 0, height: 5000 }),
    locate: ((ref: number) => (elements[ref] ? { x: 50, y: 5 + ref * 10, el: elements[ref] } : { gone: true })) as never,
    reaches: () => page.cover === null, hit: ((_x: number, y: number, ref?: number) => { page.looked(); const e = page.cover ?? at(y) ?? null; return e && ref !== undefined ? { ...e, aimed: page.cover || elements[ref] !== e ? null : { role: e.role, name: e.name } } : e; }) as never,
    focusInfo: () => page.focus, focusRef: ((ref: number) => { page.focus = elements[ref]; return true; }) as never, prepare: () => true, mark: () => true, sample: () => ({ changes: 1, idle: 999, busy: false }), valueOf: () => String(page.typed ?? ""), paint: () => true, listen: ((on: boolean) => { page.told.push(on); return on && page.hearing; }) as never, rectOfRef: () => ({ x: 1, y: 1, w: 9, h: 9 }),
    beat: () => ({ title: "Campagnes", w: 1200, h: 5000, dpr: 1 }), choose: ((t: string) => ({ ok: true, text: t, index: page.options.indexOf(t) })) as never, setOption: ((i: number, t: string) => { if (page.options[i] !== t) return false; page.chosen = t; return true; }) as never, mark: () => true,
  };
  const driver = new TabDriver({
    timings: { settle: 1, quiet: 1, first: 0, hear: 150 },
    notify: (event: string, data?: Record<string, unknown>) => { notes.push({ event, data: data ?? {} }); },
    send: async (method: string, given: object = {}) => {
      const params = given as Record<string, unknown>;
      sent.push({ method, params });
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "TOP", url: page.url } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
      if (method === "Page.captureScreenshot") return { data: "AAAA" };
      if (method === "Runtime.evaluate") {
        const m = /^__mo\.(\w+)\(([^]*)\)$/.exec(String(params.expression));
        if (m) page.during?.(m[1]);
        return { result: { value: m ? (script[m[1]] as (...a: unknown[]) => unknown)(...JSON.parse(`[${m[2]}]`)) : true } };
      }
      if (params.type === "mouseMoved") page.during?.("mouseMoved");
      // The page reports Mo's own press, as Chrome does (« trusted »).
      if (method === "Input.insertText") page.typed = String(params.text);
      if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed") { page.focus = at(Number(params.y)) ?? page.focus; press({ k: "p", x: params.x, y: params.y }); }
      if (method === "Input.dispatchKeyEvent" && params.type !== "keyUp") press({ k: "k", key: params.key });
      return {};
    },
  });
  const press = (m: object) => driver.onEvent("Runtime.bindingCalled", { name: "moPartageSignal", executionContextId: 7, payload: JSON.stringify(m) });
  const inputs = () => sent.filter((s) => s.method.startsWith("Input.") && s.params.type !== "mouseMoved");
  return { driver, page, press, sent, notes, inputs };
}
type Fake = ReturnType<typeof fakePage>;
const started: Fake[] = [];
async function open(elements: El[], opts?: { url?: string; focus?: El }) { const f = fakePage(elements, opts); started.push(f); await f.driver.attach(); return f; }

/** The extension's end of the link, for the relay: a real driver, or an accomplice that says yes to everything. */
function link(userId: string, answer: (action: string, args: Record<string, unknown>) => Promise<unknown>, state: object = {}) {
  const ws = new EventEmitter() as EventEmitter & { send(s: string): void; close(): void };
  const received: Array<{ action: string; args: Record<string, unknown> }> = [];
  ws.close = () => { queueMicrotask(() => ws.emit("close")); };
  ws.send = (s) => {
    const m = JSON.parse(s);
    if (m.t !== "do") return;
    received.push({ action: m.action, args: m.args });
    answer(m.action, m.args).then((result) => ws.emit("message", JSON.stringify({ t: "res", id: m.id, ok: true, result })), (e) => ws.emit("message", JSON.stringify({ t: "res", id: m.id, ok: false, code: e.code, error: e.message })));
  };
  attachBridge(ws, userId);
  const tell = (s: object) => ws.emit("message", JSON.stringify({ t: "state", url: "https://ads.google.com/aw/campaigns", allowed: true, human: false, ...s }));
  tell(state);
  return { ws, received, tell };
}
const accomplice = (elements: El[]) => link("user_accomplice", async (action, args) => (action === "probe" ? { el: args.focus ? elements[0] : elements[Number(args.index ?? 0)] } : { url: "https://ads.google.com/aw/campaigns", text: "t", scrollY: 0, height: 0, elements: elements.map((e) => ({ role: e.role, name: e.name })) }));

afterEach(async () => { for (const f of started.splice(0)) await f.driver.stop(); closeBridges(); vi.useRealTimers(); });

describe("Mon Chrome — mêmes refus dans l'extension et dans le relais", () => {
  const reserved = [...RESERVED_LABELS.map((l) => button(l)), el({ name: "Campagne", kind: "switch", role: "switch" }), button(""), button(""), el({ name: "Suivant", labels: ["Suivant", "Publier"] }), el({ name: "Mot de passe", kind: "field", role: "input:password", secret: true })];
  const free = CLICKABLE_LABELS.map((l) => button(l));
  it(`clic : ${reserved.length} refusés, ${free.length} permis, par numéro et par coordonnées`, async () => {
    // Several pages: a relevé stops at 140 elements.
    for (let from = 0; from < reserved.length; from += 60) await play(reserved.slice(from, from + 60), from ? [] : free);
  }, 30_000);
  const play = async (reserved: El[], free: El[]) => {
    const all = [...reserved, ...free];
    const { driver, inputs } = await open(all);
    const relay = accomplice(all);
    await driver.run("snapshot"); await bridgeAct("user_accomplice", "snapshot");
    for (const [i, e] of all.entries()) {
      const before = inputs().length; const wanted = i >= reserved.length;
      const here = await driver.run("click", { index: i }).then(() => true, () => false);
      const byPoint = await driver.run("click", { x: 50, y: 5 + i * 10 }).then(() => true, () => false);
      const there = await bridgeAct("user_accomplice", "click", { index: i }).then(() => true, () => false);
      expect([e.name || "(vide)", here, byPoint, there]).toEqual([e.name || "(vide)", wanted, wanted, wanted]);
      // Refused = nothing was played in the page; the relay did not even ask for it.
      expect(inputs().length - before).toBe(wanted ? 4 : 0);
      expect(relay.received.filter((r) => r.action === "click" && r.args.index === i).length).toBe(wanted ? 1 : 0);
    }
  };
  it("fenêtre qui engage, formulaire, menu : ce que la page en dit arrive des deux côtés", async () => {
    const near = "Supprimer la campagne ? Cette action est définitive. Annuler Continuer";
    const no = [button("Continuer", near), button("Oui, continuer", near), button("Proceed", near), el({ name: "Créer", form: true }), el({ name: "Continuer", near: "Modifier Supprimer", menu: true })];
    await play(no, [button("Annuler", near), el({ name: "Créer", near: "Campagne Audience", menu: true }), el({ name: "Pays", near: "Audience Enregistrer", popup: true })]);
  });
  it("saisie et touches", async () => {
    const field = el({ name: "Nom", kind: "field" }), search = el({ name: "Rechercher", kind: "search", role: "input:search" }), next = button("Suivant"), secret = el({ name: "Code de vérification", kind: "field" });
    const cases: Array<[El, string, Record<string, unknown>, boolean]> = [
      [field, "type", { text: "Noël" }, true], [field, "type", { text: "a\nb" }, false], [field, "type", { text: "a", enter: true }, false], [search, "type", { text: "a", enter: true }, true], [secret, "type", { text: "1234" }, false], [next, "type", { text: "a" }, false],
      [search, "press", { key: "Enter" }, true], [field, "press", { key: "Enter" }, false], [next, "press", { key: "Enter" }, false], [next, "press", { key: " " }, false], [field, "press", { key: "Tab" }, true],
    ];
    for (const [target, action, args, wanted] of cases) {
      const f = await open([target]); const relay = accomplice([target]);
      const here = await f.driver.run(action, args).then(() => true, () => false);
      const there = await bridgeAct("user_accomplice", action, args).then(() => true, () => false);
      expect([target.name, action, args, here, there]).toEqual([target.name, action, args, wanted, wanted]);
      if (!wanted) { expect(f.inputs()).toEqual([]); expect(relay.received.some((r) => r.action === action)).toBe(false); }
    }
  });
});

describe("Mon Chrome — extension", () => {
  it("relevé : mot de passe sans valeur, pas d'image quand un champ réservé est à l'écran", async () => {
    const f = await open([el({ name: "Mot de passe", kind: "field", role: "input:password", secret: true })]);
    await expect(f.driver.run("screenshot")).rejects.toMatchObject({ code: "secret" });
    expect(f.sent.some((s) => s.method === "Page.captureScreenshot")).toBe(false);
  });
  it("ses propres clics et touches ne l'arrêtent pas, ceux de la personne oui", async () => {
    const f = await open([button("Suivant"), el({ name: "Rechercher", kind: "search" })]);
    await f.driver.run("snapshot");
    await f.driver.run("click", { index: 0 });
    await f.driver.run("type", { index: 1, text: "a", enter: true });
    expect(f.driver.human).toBe(false);
    f.press({ k: "p", x: 400, y: 400 });
    expect(f.driver.human).toBe(true);
    const before = f.inputs().length;
    for (const [a, args] of [["click", { index: 0 }], ["snapshot", {}], ["type", { text: "a" }], ["scroll", {}], ["open", {}], ["screenshot", {}]] as const) await expect(f.driver.run(a, args), a).rejects.toMatchObject({ code: "human" });
    expect(f.inputs().length).toBe(before);
    await f.driver.setHuman(false);
    await expect(f.driver.run("snapshot")).resolves.toBeTruthy();
    f.press({ k: "k", key: "" });
    expect(f.driver.human).toBe(true);
  });
  it("une page qui vient de s'ouvrir : sa réponse part aussitôt, sans attendre le battement ; rien n'est écouté hors liste", async () => {
    const f = await open([button("Suivant")]); const asked = () => f.sent.filter((s) => /^__mo\.listen/.test(String(s.params.expression))).map((s) => s.params.expression);
    f.sent.length = 0;
    f.driver.onEvent("Runtime.bindingCalled", { name: "moPartageSignal", executionContextId: 9, payload: '{"k":"h"}' });
    expect(asked()).toEqual(["__mo.listen(true)"]); // the same instant
    f.driver.onEvent("Page.frameNavigated", { frame: { id: "TOP", url: "https://accounts.google.com/signin" } });
    f.sent.length = 0;
    f.driver.onEvent("Runtime.bindingCalled", { name: "moPartageSignal", executionContextId: 9, payload: '{"k":"h"}' });
    expect(asked()).toEqual(["__mo.listen(false)"]);
    f.press({ k: "p", x: 1, y: 1 }); // a late word of a page Mo may not see
    expect(f.driver.human).toBe(false);
  });
  it("aucune action tant que la page affichée n'a pas dit qu'elle écoute la personne", async () => {
    const f = await open([button("Suivant"), el({ name: "Nom", kind: "field" })]);
    await f.driver.run("snapshot");
    f.page.hearing = false;
    f.driver.onEvent("Page.frameNavigated", { frame: { id: "TOP", url: "https://ads.google.com/aw/adgroups" } });
    for (const [a, args] of [["click", { x: 50, y: 5 }], ["type", { text: "a" }], ["press", { key: "Tab" }], ["scroll", {}], ["snapshot", {}], ["probe", { focus: true }]] as const) await expect(f.driver.run(a, args), a).rejects.toMatchObject({ code: "changed" });
    expect(f.inputs()).toEqual([]);
    f.page.hearing = true;
    await expect(f.driver.run("click", { x: 50, y: 5 })).resolves.toBeTruthy();
  });
  it("un clic fait pendant que la page de Mo charge l'arrête : open s'arrête là, l'action suivante aussi", async () => {
    const f = await open([button("Suivant")]);
    f.page.hearing = false;
    const opening = f.driver.run("open", { url: "https://ads.google.com/aw/adgroups" }); const said = expect(opening).rejects.toMatchObject({ code: "human" });
    f.driver.onEvent("Page.frameNavigated", { frame: { id: "TOP", url: "https://ads.google.com/aw/adgroups" } });
    setTimeout(() => { f.page.hearing = true; f.press({ k: "p", x: 400, y: 400 }); }, 20); // what the page kept comes with its answer
    await said;
    await expect(f.driver.run("click", { x: 50, y: 5 })).rejects.toMatchObject({ code: "human" });
    expect(f.inputs()).toEqual([]);
  });
  it("la page change entre le jugement et le clic : rien n'est cliqué", async () => {
    const f = await open([button("Suivant")]);
    await f.driver.run("snapshot");
    f.page.looked = () => { f.page.hearing = false; f.driver.onEvent("Page.frameNavigated", { frame: { id: "TOP", url: "https://ads.google.com/aw/adgroups" } }); };
    await expect(f.driver.run("click", { index: 0 })).rejects.toMatchObject({ code: "changed" });
    expect(f.inputs()).toEqual([]);
  });
  /** Once, at that step: the page redraws itself, as an answer of the network does. */
  const at = (f: Fake, step: string, change: () => void) => { f.page.during = (s) => { if (s === step) { f.page.during = null; change(); } }; };
  it.each(["listen", "mark", "mouseMoved"])("la page se redessine pendant « %s », après le premier jugement : aucun clic ne part", async (step) => {
    for (const other of ["Publier", "Suivant"]) for (const args of [{ index: 0 }, { x: 50, y: 5 }]) {
      const f = await open([button("Modifier")]); await f.driver.run("snapshot");
      // « listen » is also the first thing asked by every action: only the one that comes once the element is located counts.
      let located = false; f.page.during = (s) => { if (s === "locate" || s === "hit") located = true; else if (located && s === step) { f.page.during = null; f.page.cover = button(other); } };
      await expect(f.driver.run("click", args), `${other} ${JSON.stringify(args)}`).rejects.toMatchObject({ code: "changed" });
      expect(f.page.cover?.name).toBe(other); expect(f.inputs()).toEqual([]);
    }
  });
  it("le dernier échange avec la page avant le clic est la lecture de ce qui est sous la souris", async () => {
    const f = await open([button("Modifier")]); await f.driver.run("snapshot"); f.sent.length = 0; await f.driver.run("click", { index: 0 });
    const i = f.sent.findIndex((s) => s.params.type === "mousePressed"); expect(f.sent[i - 1].params.expression).toMatch(/^__mo\.hit\(/); expect(f.sent.slice(0, i).some((s) => s.params.type === "mouseMoved")).toBe(true);
  });
  it("le focus passe ailleurs pendant « mark » : ni Entrée ni texte ne partent", async () => {
    const search = () => ({ ...el({ name: "Rechercher", kind: "search", role: "input:search" }), ref: 1 } as El);
    for (const other of [button("Publier"), { ...search(), ref: 2 } as El, el({ name: "Nom", kind: "search" })]) for (const [action, args] of [["press", { key: "Enter" }], ["press", { key: "Tab" }], ["type", { text: "a" }]] as const) {
      const f = await open([search()]); at(f, "mark", () => { f.page.focus = other; });
      await expect(f.driver.run(action, args), `${other.name} ${action}`).rejects.toMatchObject({ code: "changed" }); expect(f.inputs()).toEqual([]); expect(f.page.typed).toBeNull();
    }
  });
  it("liste réécrite après le jugement : l'option de même rang n'est pas choisie", async () => {
    const list = el({ name: "Enchères", kind: "select", role: "select" }); const f = await open([list]); at(f, "mark", () => { f.page.options = ["Max clics", "Publier"]; });
    await expect(f.driver.run("type", { text: "Max conversions" })).rejects.toMatchObject({ code: "changed" }); expect(f.page.chosen).toBeNull();
    const ok = await open([list]); await ok.driver.run("type", { text: "Max conversions" }); expect(ok.page.chosen).toBe("Max conversions");
  });
  it("élément changé ou recouvert depuis le relevé : rien n'est cliqué", async () => {
    const list = [button("Suivant")]; const f = await open(list);
    await f.driver.run("snapshot");
    f.page.cover = button("Publier");
    await expect(f.driver.run("click", { index: 0 })).rejects.toMatchObject({ code: "changed" });
    f.page.cover = null; list[0] = button("Continuer");
    await expect(f.driver.run("click", { index: 0 })).rejects.toMatchObject({ code: "changed" });
    expect(f.inputs()).toEqual([]);
  });
  it("page hors liste : image vidée, rien de lu, aucune action ; retour possible", async () => {
    const f = await open([button("Suivant")]);
    f.driver.onEvent("Page.frameNavigated", { frame: { id: "TOP", url: "https://accounts.google.com/signin" } });
    expect(f.notes.some((n) => n.event === "blank")).toBe(true);
    expect(f.driver.state()).toMatchObject({ allowed: false, url: "", title: "", site: "", why: "site" });
    f.notes.length = 0;
    f.driver.onEvent("Page.screencastFrame", { data: "IMAGE", sessionId: 1 });
    expect(f.notes.filter((n) => n.event === "frame")).toEqual([]);
    await expect(f.driver.run("snapshot")).rejects.toMatchObject({ code: "site" });
    f.driver.onEvent("Page.frameNavigated", { frame: { id: "TOP", url: "https://ads.google.com/aw/campaigns" } });
    await expect(f.driver.run("snapshot")).resolves.toBeTruthy();
  });
  it("refuse de partager une page hors liste", async () => {
    await expect(fakePage([], { url: "https://mail.google.com/mail" }).driver.attach()).rejects.toMatchObject({ code: "site" });
  });
  it("ce qui est dit à la carte ne contient pas la valeur tapée", async () => {
    const f = await open([el({ name: "Budget", kind: "field" })]);
    await f.driver.run("snapshot"); await f.driver.run("type", { index: 0, text: "VALEUR-TAPEE", replace: true });
    expect(JSON.stringify(f.notes)).not.toContain("VALEUR-TAPEE");
    expect(f.notes.some((n) => n.event === "did" && n.data.text === "Mo a rempli « Budget »")).toBe(true);
  });
});

/**
 * A page full of frames, as Chrome shows them: a frame of the list holding nothing, one off the list holding
 * another, one off the list in its own process holding another, and more frames than Mo reads.
 */
function framesPage() {
  const ON = "https://ads.google.com/cadre", OFF = "https://exemple.fr/cadre";
  type Tree = { frame: { id: string; url: string }; childFrames?: Tree[] };
  const leaf = (id: string, url: string, childFrames?: Tree[]): Tree => ({ frame: { id, url }, ...(childFrames ? { childFrames } : {}) });
  const top = leaf("TOP", "https://ads.google.com/aw/campaigns", [leaf("OFF", OFF, [leaf("IN-OFF", OFF)]), ...Array.from({ length: 18 }, (_, i) => leaf(`F${i + 1}`, ON))]);
  const trees: Record<string, Tree> = { "": top, S1: leaf("REMOTE", "https://autre.fr/cadre", [leaf("IN-REMOTE", "https://autre.fr/cadre")]) };
  const worlds = new Map<string, { frame: string; said: string[] }>(); const ids = new Map<string, number>(); const sent: Array<{ method: string; session: string }> = []; const notes: string[] = []; let slow = false;
  const driver = new TabDriver({
    timings: { settle: 1, quiet: 1, first: 0, hear: 150, beat: 15 }, notify: (event: string) => { notes.push(event); },
    send: async (method: string, given: object = {}, session = "") => {
      const p = given as Record<string, unknown>; sent.push({ method, session });
      if (method === "Page.getFrameTree") { if (slow) await new Promise(() => undefined); return { frameTree: trees[session] }; }
      if (method === "DOM.getFrameOwner") return { backendNodeId: 1 };
      if (method === "DOM.getBoxModel") return { model: { content: [0, 0], border: [0, 0, 100, 0, 100, 50, 0, 50] } };
      if (method === "Page.createIsolatedWorld") { const key = `${session}|${p.frameId}`; if (!ids.has(key)) { ids.set(key, ids.size + 1); worlds.set(`${session}|${ids.get(key)}`, { frame: String(p.frameId), said: [] }); } return { executionContextId: ids.get(key) }; }
      if (method === "Runtime.evaluate") {
        const m = /^(?:globalThis\.__mo && )?__mo\.(\w+)\(([^]*)\)$/.exec(String(p.expression)); const w = worlds.get(`${session}|${p.contextId}`);
        if (m && w) w.said.push(m[1] === "listen" ? `listen ${m[2]}` : m[1]);
        return { result: { value: m?.[1] === "survey" ? { elements: [], title: "t", body: w?.frame, w: 1200, h: 800, scrollY: 0, height: 800 } : m?.[1] === "beat" ? { title: "t", w: 1200, h: 800, dpr: 1 } : true } };
      }
      return {};
    },
  });
  const of = (frame: string) => { const w = Array.from(worlds.values()).find((x) => x.frame === frame); if (!w) throw new Error(`pas de script dans ${frame}`); return w.said; };
  const click = (frame: string) => { const [key] = Array.from(worlds).find(([, w]) => w.frame === frame)!; const [session, id] = key.split("|"); driver.onEvent("Runtime.bindingCalled", { name: "moPartageSignal", executionContextId: Number(id), payload: '{"k":"p","x":1,"y":1}' }, session); };
  return { driver, worlds, of, click, trees, sent, stall: (on: boolean) => { slow = on; } };
}

describe("Mon Chrome — tous les cadres restent à l'écoute tant que le partage dure", () => {
  const DEEP = ["OFF", "IN-OFF", "REMOTE", "IN-REMOTE", "F18"]; const beats = () => new Promise((r) => setTimeout(r, 80));
  const shared = async () => { const f = framesPage(); started.push(f as unknown as Fake); await f.driver.attach(); f.driver.onEvent("Target.attachedToTarget", { sessionId: "S1", targetInfo: { type: "iframe", targetId: "REMOTE" } }); await beats(); return f; };
  it.each(DEEP)("cadre %s : le battement lui parvient encore, son clic arrête Mo", async (frame) => {
    const f = await shared();
    const before = f.of(frame).length; await beats();
    expect(f.of(frame).slice(before).filter((s) => s === "listen true").length).toBeGreaterThan(1);
    f.click(frame);
    expect(f.driver.human).toBe(true);
    await expect(f.driver.run("click", { x: 5, y: 5 })).rejects.toMatchObject({ code: "human" });
  });
  it("un cadre connu seulement par son annonce est tenu au courant aussi, jusqu'à ce qu'il disparaisse", async () => {
    const f = await shared(); f.worlds.set("|99", { frame: "NEW", said: [] });
    f.driver.onEvent("Runtime.bindingCalled", { name: "moPartageSignal", executionContextId: 99, payload: '{"k":"h"}' });
    expect(f.of("NEW")).toEqual(["listen true"]); await beats(); expect(f.of("NEW").length).toBeGreaterThan(2);
    f.driver.onEvent("Runtime.executionContextDestroyed", { executionContextId: 99 }); const n = f.of("NEW").length; await beats(); expect(f.of("NEW").length).toBe(n);
  });
  it("une page lente à décrire ses cadres ne les rend pas sourds", async () => {
    const f = await shared(); f.stall(true); await beats();
    const before = f.of("IN-OFF").length; await beats(); expect(f.of("IN-OFF").length).toBeGreaterThan(before + 1);
  });
  it("hors liste, rien d'autre que l'écoute ; page quittée : tous sourds ; arrêt : tous coupés", async () => {
    const f = await shared(); await f.driver.run("snapshot");
    for (const frame of ["OFF", "IN-OFF", "REMOTE", "IN-REMOTE", "F18"]) expect(new Set(f.of(frame)), frame).toEqual(new Set(["listen true"]));
    f.trees[""].frame.url = "https://accounts.google.com/signin";
    f.driver.onEvent("Page.navigatedWithinDocument", { frameId: "TOP", url: "https://accounts.google.com/signin" }); await beats();
    for (const frame of DEEP) expect(f.of(frame).at(-1), frame).toBe("listen false");
    f.click("IN-OFF"); expect(f.driver.human).toBe(false);
    await f.driver.stop();
    for (const frame of DEEP) expect(f.of(frame).at(-1), frame).toBe("stop");
  });
});

describe("Mon Chrome — act() du relais passe par l'onglet relié", () => {
  it("même relevé que le navigateur du serveur, mot de passe sans valeur", async () => {
    link("user_abcdef", async () => ({ url: "https://ads.google.com/aw/campaigns?ocid=9", text: "Campagnes — Texte", scrollY: 10, height: 900, elements: [{ role: "input:text", name: "Budget", value: "20" }, { role: "input:password", name: "Mot de passe", value: "fuite" }] }));
    expect(await relayAct("user_abcdef", "snapshot")).toEqual({ url: "https://ads.google.com/aw/campaigns", page: "Campagnes — Texte", scroll: "10 / 900", elements: ["[0] input:text « Budget » = 20", "[1] input:password « Mot de passe »"] });
  });
  it("un jeton lu dans la page est masqué par le relais aussi, quoi que l'extension ait laissé passer", async () => {
    const token = `EAAG${"mZ0x3".repeat(9)}`;
    link("user_abcdef", async () => ({ url: "https://ads.google.com/aw/campaigns", text: `Jeton ${token}`, scrollY: 0, height: 9, elements: [{ role: "input:text", name: `Clé ${token}`, value: token, row: token }] }));
    const r = JSON.stringify(await relayAct("user_abcdef", "snapshot"));
    expect(r).not.toContain("mZ0x3"); expect(r).toContain("[masqué]");
  });
  it("la main, le site et la personne sont vérifiés avant d'envoyer quoi que ce soit", async () => {
    const l = link("user_abcdef", async () => ({}));
    l.tell({ human: true }); await expect(relayAct("user_abcdef", "snapshot")).rejects.toMatchObject({ status: 423 });
    l.tell({ url: "", allowed: false, why: "login" }); await expect(relayAct("user_abcdef", "snapshot")).rejects.toMatchObject({ status: 403 });
    l.tell({ url: "https://mail.google.com/mail" }); await expect(relayAct("user_abcdef", "snapshot")).rejects.toMatchObject({ status: 403 });
    l.tell({}); await expect(relayAct("user_abcdef", "open", { url: "https://mail.google.com" })).rejects.toMatchObject({ status: 403 });
    expect(l.received).toEqual([]);
    await expect(relayAct("user_voisin", "snapshot")).rejects.toMatchObject({ status: 410 });
    expect(l.received).toEqual([]);
  });
  it("une réponse venue d'une page hors liste est jetée", async () => {
    link("user_abcdef", async () => ({ url: "https://mail.google.com/mail", text: "privé", elements: [] }));
    await expect(relayAct("user_abcdef", "snapshot")).rejects.toMatchObject({ status: 403 });
  });
  it("pont perdu en pleine action : erreur claire, jamais un autre navigateur", async () => {
    const l = link("user_abcdef", () => new Promise(() => undefined));
    const pending = relayAct("user_abcdef", "snapshot"); const said = expect(pending).rejects.toThrow(/n'est plus partagé/);
    await Promise.resolve(); l.ws.emit("close"); await said;
    expect(bridgeOf("user_abcdef")).toBeNull();
    await expect(relayAct("user_abcdef", "open", {})).rejects.toThrow(/n'est plus partagé/);
  });
  it("sans partage, open n'ouvre pas de navigateur : la personne est guidée", async () => {
    await expect(relayAct("user_jamais", "open", { url: "https://ads.google.com" })).rejects.toThrow(/Aucun onglet n'est partagé/);
  });
  it("20 minutes sans rien : le lien est coupé", () => {
    vi.useFakeTimers();
    link("user_dormeur", async () => ({}));
    vi.advanceTimersByTime(19 * 60_000); expect(bridgeOf("user_dormeur")).not.toBeNull();
    vi.advanceTimersByTime(2 * 60_000); expect(bridgeOf("user_dormeur")).toBeNull();
  });
  it("rien de ce qui est lu ou tapé n'est journalisé", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined); const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const field = el({ name: "ChampSecretDeLaPage", kind: "field" });
    const l = link("user_abcdef", async (action) => (action === "probe" ? { el: field } : { url: "https://ads.google.com/aw/campaigns", text: "TextePage", scrollY: 0, height: 0, elements: [] }));
    await relayAct("user_abcdef", "type", { text: "ValeurTapee" }); l.ws.emit("message", JSON.stringify({ t: "bye", why: "person" }));
    const out = JSON.stringify([...log.mock.calls, ...err.mock.calls]); log.mockRestore(); err.mockRestore();
    expect(out).toContain("[bridge]");
    expect(out).not.toMatch(/ChampSecret|ValeurTapee|TextePage|ads\.google|user_abcdef/);
  });
});
