/**
 * The shared tab, driven through Chrome's debugging protocol: the relevé, the
 * checks next to the real element, the clicks and the text, the live picture.
 * No chrome.* here (background.mjs gives `send` and receives `notify`), so the
 * rules below are tested without a browser.
 *
 *   attach(), stop()                  one tab, from the person's click to the end of the sharing
 *   onEvent(method, params, session)  what Chrome reports
 *   run(action, args, id)             one action of Mo: probe | open | snapshot | look | click | type | press | scroll | wait | screenshot
 *   cancel(id)                        that action is no longer wanted: if nothing of it was played yet, nothing will be
 *   allow(id, ms), revoke()           the person asked for a campaign to be created: one click, in this tab, for a short time
 *   setHuman(bool)                    the person takes, or gives back, the hand
 *
 * Before ANY input: the page is on the list, the person does not hold the hand,
 * and the element really under the point — through shadow roots and frames — has
 * just been described and judged (rules.mjs). What cannot be read is refused.
 * That judgement is the LAST thing asked to the page before the input: everything else (its frames, its counters,
 * the mouse over the element) is done before, since the page can redraw itself during any of these exchanges.
 * Once an input HAS left (sent()), no error may say that nothing was done: it is « played », whatever came after.
 * And the page now displayed has answered that it listens to the person: until it
 * has, Mo waits, so a click during a loading is never missed (hear(), ready()).
 * For the fast loop (server/pilot-loop.mjs): « look » is the relevé with the lasting number of each element, kept
 * up to date here while the page changes and given at once when nothing moved; `light: true` spares the relevé after
 * an action and says instead how the page reacted. The checks are the same ones.
 *
 * Reading and acting stop at FRAMES_MAX frames of the list; listening to the
 * person does not: every frame of the tab is told, whatever holds it (plant(), tell()).
 */
import { CREATE_MS, ELEMENTS_MAX, KEYS, Ledger, SECRET_SOURCE, SITE_REFUSAL, frameAllowed, judgeClick, judgeKey, judgeType, maskTokens, openAddress, plainUrl, sameElement, siteVerdict } from "./rules.mjs";
import { installPage } from "./page.mjs";
import { PACE, PAGE_PACE, waitReaction } from "./reaction.mjs";

export class GuardError extends Error { constructor(code, message, label = "") { super(message); this.code = code; this.label = label; } }
const WORLD = "mo-partage"; const BINDING = "moPartageSignal";
const SOURCE = `(${installPage.toString()})(${JSON.stringify({ secret: SECRET_SOURCE, keys: KEYS, binding: BINDING })}, ${maskTokens.toString()})`;
const FRAMES_MAX = 14; const BEAT_MS = 2000; const HEAR_MS = 8000; const HIDDEN_SHOT_MS = 1500;
const SHOT_MAX_WIDTH = 1280;
/** The relevé is kept up to date this long after the last request, and not more often than this: a tab nobody asks about costs nothing. */
const KEEP_MS = 60_000; const KEEP_EVERY_MS = 900; const KEEP_QUIET_MS = 250;
const KEYCODES = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, PageUp: 33, PageDown: 34, Home: 36, End: 35 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms, message) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new GuardError("timeout", message)), ms); })]).finally(() => clearTimeout(t)); };
const num = (v, min, max) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : null);
const MOVED = "La page vient de changer : rien n'a été fait. Reprends un relevé.";
const SLOW = "L'onglet ne répond pas (il est peut-être caché). Demande à la personne de l'afficher, par exemple avec « Côte à côte » dans la carte.";
const PLAYED = "Le geste est parti dans l'onglet, mais la page n'a pas fini de répondre : il est peut-être fait. Reprends un relevé avant de recommencer.";
/** After an input, these say more than « played » and none of them says that nothing was done. */
const SAYS_MORE = new Set(["human", "closed", "site", "timeout"]);
const TAKEN = "La personne a la main dans son onglet : dis-le-lui en une phrase et arrête-toi. Tu reprendras quand elle dira « Mo, continue » ou cliquera « Rendre la main à Mo ».";

const sameFrame = (a, b) => a.session === b.session && a.id === b.id;

export class TabDriver {
  /**
   * @param {{ send: (method: string, params?: object, sessionId?: string) => Promise<any>, notify: (event: string, data?: any) => void, shrink?: (base64: string, maxWidth: number) => Promise<{ data: string, width: number }>, timings?: { settle?: number, quiet?: number, first?: number, hear?: number, beat?: number } }} deps
   */
  constructor({ send, notify, shrink, timings = {} }) {
    this.raw = send; this.notify = notify; this.shrink = shrink ?? (async (data) => ({ data, width: 0 }));
    this.pace = { cap: timings.settle ?? PACE.cap, quiet: timings.quiet ?? PACE.quiet, first: timings.first ?? PACE.first }; this.pagePace = timings.settle === undefined ? PAGE_PACE : this.pace; this.hearMs = timings.hear ?? HEAR_MS; this.beatMs = timings.beat ?? BEAT_MS;
    this.url = ""; this.title = ""; this.human = false; this.closed = false; this.dialog = false; this.hidden = false; this.loading = false; this.unseen = { tab: false, cast: false };
    this.working = ""; this.yours = null; this.elements = []; this.shot = null; this.view = { w: 1280, h: 800 };
    this.sessions = new Map([["", { parent: null, frameId: null }]]); this.contexts = new Map();
    /** Every place of the tab where the page script runs, known by its frame or only by its « I am here ». */
    this.ears = new Map(); this.planting = false; this.replant = false;
    this.ledger = new Ledger(); this.chain = Promise.resolve(); this.beatTimer = null;
    /** Counts the pages of the tab; `heard` is the last one that said it listens to the person. */
    /** The relevé ready to be given (look), and until when it is worth keeping. `places` numbers the documents of the tab. */
    this.kept = null; this.keepUntil = 0; this.keepTimer = null; this.places = new Map(); this.lastKeep = 0;
    /** The action being played, those waiting, and whether an input of it has left. `done`: what the card will say once it has. */
    this.job = null; this.jobs = new Set(); this.left = false; this.done = "";
    /** The right to create a campaign: { id, until }, or null. */
    this.right = null;
    this.epoch = 1; this.heard = 0; this.hiddenTimer = null; this.casting = false;
  }
  send(method, params = {}, session = "") { return within(Promise.resolve(this.raw(method, params, session || undefined)), 12_000, SLOW); }

  // ── Life ────────────────────────────────────────────────────────────────────────────────────────────
  async attach() {
    const { frameTree } = await this.send("Page.getFrameTree");
    this.url = this.address(frameTree.frame);
    const site = siteVerdict(this.url);
    if (!site.ok) throw new GuardError("site", SITE_REFUSAL[site.why]);
    await this.setup("");
    await this.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => undefined);
    await this.beat();
    await within(this.plant(), 3000, "").catch(() => undefined);
    // The word that keeps the frames listening leaves first and waits for nobody: a slow page must not make them deaf.
    this.beatTimer = setInterval(() => { void this.tell(); void this.plant(); void this.beat(); }, this.beatMs);
    await this.cast();
  }
  async setup(session) {
    for (const domain of ["Page", "Runtime", "DOM"]) await this.send(`${domain}.enable`, {}, session);
    await this.send("Runtime.addBinding", { name: BINDING, executionContextName: WORLD }, session);
    await this.send("Page.addScriptToEvaluateOnNewDocument", { source: SOURCE, worldName: WORLD }, session);
    await this.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "iframe" }] }, session).catch(() => undefined);
  }
  /** The tab is already out of reach (closed, or cut from Chrome's banner): the page script notices by itself. */
  gone() { this.closed = true; clearInterval(this.beatTimer); clearTimeout(this.hiddenTimer); clearTimeout(this.keepTimer); this.kept = null; this.right = null; this.ledger.clear(); }
  async stop() {
    if (this.closed) return;
    this.gone();
    // The frame and the pill leave the page first: their absence is what tells the person it is over.
    await within((async () => {
      await Promise.all(Array.from(this.ears.values(), (ear) => this.raw("Runtime.evaluate", { expression: "globalThis.__mo && __mo.stop()", contextId: ear.id, returnByValue: true }, ear.session || undefined).catch(() => undefined)));
      await this.raw("Page.stopScreencast", {}, undefined).catch(() => undefined);
    })(), 1500, "").catch(() => undefined);
    this.contexts.clear(); this.ears.clear(); this.elements = [];
  }
  address(frame) { return `${frame.url}${frame.urlFragment || ""}`; }
  get allowed() { return siteVerdict(this.url).ok; }
  state() {
    const site = siteVerdict(this.url);
    return { url: site.ok ? plainUrl(this.url) : "", allowed: site.ok, site: site.ok ? site.name : "", why: site.ok ? "" : site.why, title: site.ok ? this.title : "", human: this.human, hidden: this.hidden, working: this.working, yours: this.yours?.label ?? null };
  }
  changed() { this.notify("state", this.state()); }

  /** The frame, the pill, the title; and the sign of life that keeps them on the page. */
  async beat() {
    if (this.closed) return;
    if (this.beating) { this.again = true; return; } // the page moved meanwhile: once more, at once
    this.beating = true;
    try {
      const frames = await this.frames();
      // Also in the frames Mo may not read: the person's click there stops Mo too (only « a click happened » comes back).
      await this.listen(frames);
      await this.paintTop(frames[0]);
      const b = await this.call(frames[0], "beat").catch(() => null);
      if (b) { this.view = { w: b.w, h: b.h, dpr: b.dpr }; const title = this.allowed ? b.title : ""; if (title !== this.title) { this.title = title; this.changed(); } }
    } catch { /* the page is changing: next beat */ } finally { this.beating = false; }
    if (this.again) { this.again = false; await this.beat(); }
  }
  hearFrom(session, id) { const key = `${session}|${id}`; let ear = this.ears.get(key); if (!ear) { ear = { session, id, asked: null }; this.ears.set(key, ear); } return ear; }
  /** One script told whether the page is on the list. Not twice the same thing while it has not answered. */
  async tellOne(ear, on = this.allowed) {
    if (ear.asked === on) return;
    ear.asked = on;
    await Promise.resolve(this.raw("Runtime.evaluate", { expression: `__mo.listen(${on})`, contextId: ear.id, returnByValue: true }, ear.session || undefined)).catch(() => undefined);
    if (ear.asked === on) ear.asked = null;
  }
  /** Every script of the tab, also in a frame Mo may not read, inside one, or past FRAMES_MAX: without this word they go deaf after 7 s. */
  async tell() { if (!this.closed) await Promise.all(Array.from(this.ears.values(), (ear) => this.tellOne(ear))); }
  /**
   * The script in every frame that has none yet: those already there when the
   * sharing began (later ones get it from Chrome as they open). It only listens
   * there: « something was clicked », never a text. Nothing is put in a page off the list.
   */
  async plant() {
    if (this.planting) { this.replant = true; return; }
    this.planting = true;
    try {
      do {
        this.replant = false;
        await Promise.all(Array.from(this.sessions.keys(), async (session) => {
          const { frameTree } = await this.send("Page.getFrameTree", {}, session);
          const ids = []; const walk = (tree) => { ids.push(tree.frame.id); for (const c of tree.childFrames ?? []) walk(c); }; walk(frameTree);
          // Held by another session: the script goes there, not here.
          const away = new Set(Array.from(this.sessions.values()).filter((s) => s.parent === session).map((s) => s.frameId));
          await Promise.all(ids.map((id) => (away.has(id) || this.contexts.has(`${session}|${id}`) || this.closed || !this.allowed ? null : this.context(session, id).catch(() => undefined))));
        }).map((p) => p.catch(() => undefined)));
      } while (this.replant && !this.closed);
    } finally { this.planting = false; }
  }
  /** Tells every frame Mo may use whether the person is listened to there. → the top page said yes. */
  async listen(frames) {
    const epoch = this.epoch; const on = this.allowed;
    // Off the list, every script already in the tab is silenced, in the frames as well.
    if (!on) { await this.tell(); return false; }
    // A frame that does not answer delays nobody: it is asked again at the next beat, and before anything lands in it.
    const said = await Promise.all(frames.map((f) => (f.parent ? within(this.call(f, "listen", true), 1500, SLOW) : this.call(f, "listen", true)).catch(() => null)));
    if (epoch !== this.epoch || !this.allowed || said[0] !== true) return false;
    this.heard = epoch;
    return true;
  }
  /** Waits until the page now displayed listens to the person. What they did while it loaded has then arrived too. */
  async hear() {
    for (const end = Date.now() + this.hearMs; ; await sleep(80)) {
      if (this.closed || this.human || this.dialog || !this.allowed || this.job?.stopped) return; // ready() says why
      if (await this.frames().then((f) => this.listen(f), () => false)) return;
      if (Date.now() > end) throw new GuardError("changed", "La page est encore en train de charger : rien n'a été fait. Attends, puis reprends un relevé.");
    }
  }
  /**
   * The frame that is about to receive a click or a text: it must listen as well.
   * → to call at the very last moment, without waiting: ready(), and still the document that answered.
   */
  async sure(frame) {
    if ((await this.call(frame, "listen", true).catch(() => false)) !== true) throw new GuardError("changed", MOVED);
    const key = `${frame.session}|${frame.id}`; const heard = this.contexts.get(key);
    return () => { this.ready(); if (this.contexts.get(key) !== heard) throw new GuardError("changed", MOVED); };
  }
  async paintTop(top) {
    if (this.closed) return;
    // Away from the list, nothing listens in the page: only the pill says that Mo does not see it.
    const s = this.state();
    if (!s.allowed) { await this.call(top, "paint", { text: "Mo ne voit pas cette page.", human: this.human }).catch(() => undefined); return; }
    const text = s.human ? "Tu as la main. Mo attend." : this.yours ? "C'est prêt. Vérifie, puis clique toi-même." : s.working ? s.working : "Mo voit cet onglet.";
    await this.call(top, "paint", { text, human: s.human, working: !!s.working, yours: !!this.yours, ...(this.yours?.mark ? { mark: this.yours.mark } : {}) }).catch(() => undefined);
    if (this.yours) this.yours.mark = null;
  }
  async setHuman(human) {
    if (this.closed || this.human === human) return;
    this.human = human; this.kept = null;
    this.ledger.clear();
    if (!human) { this.yours = null; this.elements = []; }
    this.changed();
    const [top] = await this.frames().catch(() => []);
    if (top) await this.paintTop(top);
  }

  // ── The live picture ────────────────────────────────────────────────────────────────────────────────
  async cast() {
    if (this.closed || !this.allowed || this.casting) return;
    this.casting = true;
    await this.send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: 1400, maxHeight: 1000, everyNthFrame: 1 }).catch(() => { this.casting = false; });
  }
  async blank() {
    this.casting = false; clearTimeout(this.hiddenTimer);
    this.notify("blank", { why: siteVerdict(this.url).why || "" });
    await this.send("Page.stopScreencast").catch(() => undefined);
  }
  /** Hidden for one reason or another: another tab in front (background.mjs looks), a window covered or minimised (Chrome says). */
  setHidden(tab) {
    if (tab !== undefined) this.unseen = { ...this.unseen, tab };
    const hidden = this.unseen.tab === true || this.unseen.cast === true;
    if (this.closed || this.hidden === hidden) return;
    this.hidden = hidden; this.changed(); this.hiddenShots();
  }
  /** Chrome stops painting a tab nobody sees: a still every now and then, and the card says so. */
  hiddenShots() {
    clearTimeout(this.hiddenTimer);
    if (!this.hidden || this.closed || !this.allowed) return;
    this.hiddenTimer = setTimeout(async () => {
      const url = this.url;
      const shot = await this.send("Page.captureScreenshot", { format: "jpeg", quality: 50, optimizeForSpeed: true }).catch(() => null);
      if (shot?.data && this.hidden && !this.closed && this.allowed && url === this.url) this.notify("frame", { data: shot.data });
      this.hiddenShots();
    }, HIDDEN_SHOT_MS);
  }

  // ── What Chrome reports ─────────────────────────────────────────────────────────────────────────────
  onEvent(method, p, session = "") {
    if (this.closed) return;
    switch (method) {
      case "Page.screencastFrame":
        if (this.allowed && this.casting) this.notify("frame", { data: p.data, ack: () => void this.raw("Page.screencastFrameAck", { sessionId: p.sessionId }, undefined).catch(() => undefined) });
        else void this.raw("Page.screencastFrameAck", { sessionId: p.sessionId }, undefined).catch(() => undefined);
        return;
      case "Page.screencastVisibilityChanged": this.unseen = { ...this.unseen, cast: !p.visible }; this.setHidden(); return;
      case "Page.frameNavigated": if (!session && !p.frame.parentId) this.moved(this.address(p.frame), true); return;
      case "Page.navigatedWithinDocument": if (!session && p.frameId === this.topFrame) this.moved(p.url); return;
      case "Page.frameStartedLoading": if (!session && p.frameId === this.topFrame) this.loading = true; return;
      case "Page.frameStoppedLoading": if (!session && p.frameId === this.topFrame) this.loading = false; return;
      case "Page.javascriptDialogOpening": this.dialog = true; return;
      case "Page.javascriptDialogClosed": this.dialog = false; return;
      case "Page.windowOpen": this.opened = true; return;
      case "Runtime.executionContextDestroyed": this.forget(session, (id) => id === p.executionContextId); return;
      case "Runtime.executionContextsCleared": this.forget(session, () => true); return;
      case "Target.attachedToTarget":
        // Held by Chrome until the script is in place, then let go whatever happened.
        void (async () => {
          if (p.targetInfo?.type === "iframe") { this.sessions.set(p.sessionId, { parent: session, frameId: p.targetInfo.targetId }); await this.setup(p.sessionId).catch(() => undefined); }
          await this.raw("Runtime.runIfWaitingForDebugger", {}, p.sessionId);
          void this.plant();
          await this.beat();
        })().catch(() => undefined);
        return;
      case "Target.detachedFromTarget": this.sessions.delete(p.sessionId); this.forget(p.sessionId, () => true); return;
      case "Runtime.bindingCalled": if (p.name === BINDING) this.signal(p, session); return;
      default:
    }
  }
  forget(session, test) {
    for (const [key, id] of this.contexts) if (key.startsWith(`${session}|`) && test(id)) this.contexts.delete(key);
    for (const [key, ear] of this.ears) if (ear.session === session && test(ear.id)) this.ears.delete(key);
  }
  /** `fresh`: another document, whose script has everything to learn. */
  moved(url, fresh = false) {
    const before = this.allowed;
    if (fresh) this.epoch++;
    this.url = url; this.elements = []; this.shot = null; this.kept = null;
    if (!this.allowed) { this.title = ""; void this.blank(); } else if (!before || !this.casting) void this.cast();
    this.changed();
    if (fresh || before !== this.allowed) void this.beat();
  }
  /** A click, a key or a button of the pill, reported by the page script (never what was typed). */
  signal(p, session) {
    let m; try { m = JSON.parse(p.payload); } catch { return; }
    // A document has just begun: told at once, without waiting for a beat.
    if (m.k === "h") { const ear = this.hearFrom(session, p.executionContextId); ear.asked = null; void this.tellOne(ear); return; }
    if (m.k === "b") {
      // Mo never reaches the pill (judgeClick refuses it): a press is the person's.
      if (m.b === "stop") this.notify("stop", { why: "person" });
      else if (m.b === "pause") void this.setHuman(true);
      else if (m.b === "resume") void this.setHuman(false);
      return;
    }
    if (!this.allowed) return;
    if (m.k === "c") { this.kept = null; this.keepSoon(); return; }
    const frame = Array.from(this.contexts).find(([key, id]) => key.startsWith(`${session}|`) && id === p.executionContextId)?.[0] ?? `${session}|?`;
    if (this.ledger.seen({ ...m, frame }) === "person") void this.setHuman(true);
  }

  // ── Frames and the page script ──────────────────────────────────────────────────────────────────────
  async context(session, frameId, fresh = false) {
    const key = `${session}|${frameId}`;
    if (!fresh && this.contexts.has(key)) return this.contexts.get(key);
    const { executionContextId } = await this.send("Page.createIsolatedWorld", { frameId, worldName: WORLD }, session);
    await this.send("Runtime.evaluate", { expression: SOURCE, contextId: executionContextId, returnByValue: true }, session);
    this.contexts.set(key, executionContextId); this.hearFrom(session, executionContextId);
    return executionContextId;
  }
  async call(frame, fn, ...args) {
    const expression = `__mo.${fn}(${args.map((a) => JSON.stringify(a === undefined ? null : a)).join(",")})`;
    for (let attempt = 0; ; attempt++) {
      try {
        const contextId = await this.context(frame.session, frame.id, attempt > 0);
        const r = await this.send("Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true }, frame.session);
        if (r.exceptionDetails) throw new Error("page script");
        return r.result?.value;
      } catch (e) { if (attempt > 0 || e instanceof GuardError) throw e; this.contexts.delete(`${frame.session}|${frame.id}`); }
    }
  }
  /** The frames of the page, top first, each with its place on screen. One that is not on the list is kept, marked, never entered. */
  async frames() {
    const out = []; const queue = [];
    const { frameTree } = await this.send("Page.getFrameTree");
    this.topFrame = frameTree.frame.id;
    queue.push({ tree: frameTree, session: "", parent: null, owner: null });
    while (queue.length && out.length < FRAMES_MAX) {
      const { tree, session, parent, owner } = queue.shift();
      const url = this.address(tree.frame);
      const f = { session, id: tree.frame.id, parent, ok: parent ? parent.ok && frameAllowed(url, parent.ok) : siteVerdict(url).ok, ox: owner?.ox ?? 0, oy: owner?.oy ?? 0, box: owner?.box ?? null };
      out.push(f);
      if (!f.ok) continue;
      const base = session ? this.sessions.get(session)?.base ?? { x: 0, y: 0 } : { x: 0, y: 0 };
      for (const child of tree.childFrames ?? []) { const o = await this.place(session, child.frame.id, base); if (o) queue.push({ tree: child, session, parent: f, owner: o }); }
      // A frame of another site lives in its own process, under its own session.
      for (const [sid, s] of this.sessions) {
        if (!sid || s.parent !== session || out.some((x) => x.session === sid) || queue.some((q) => q.session === sid)) continue;
        const o = await this.place(session, s.frameId, base);
        if (!o) continue;
        s.base = { x: o.ox, y: o.oy };
        const t = await this.send("Page.getFrameTree", {}, sid).catch(() => null);
        if (t) queue.push({ tree: t.frameTree, session: sid, parent: f, owner: o });
      }
    }
    return out;
  }
  async place(session, frameId, base) {
    try {
      const { backendNodeId } = await this.send("DOM.getFrameOwner", { frameId }, session);
      const { model } = await this.send("DOM.getBoxModel", { backendNodeId }, session);
      return { ox: base.x + model.content[0], oy: base.y + model.content[1], box: { x: base.x + model.border[0], y: base.y + model.border[1], w: model.border[2] - model.border[0], h: model.border[5] - model.border[1] } };
    } catch { return null; } // not displayed
  }
  /** What is really under a point of the page, or what has the focus, through the frames. → { el, frame, x, y } */
  async descend(read) {
    const frames = await this.frames();
    let frame = frames[0];
    for (let depth = 0; depth < 6; depth++) {
      if (!frame.ok) return { el: { kind: "frame", labels: [] }, frame };
      const el = await read(frame);
      if (el?.kind !== "frame") return { el, frame, frames };
      const r = el.rect;
      const inside = r ? frames.filter((f) => f.parent === frame && f.box && Math.abs(f.box.x - frame.ox - r.x) <= 2 && Math.abs(f.box.y - frame.oy - r.y) <= 2 && Math.abs(f.box.w - r.w) <= 3 && Math.abs(f.box.h - r.h) <= 3) : [];
      if (inside.length !== 1) return { el: { kind: "frame", labels: [] }, frame };
      frame = inside[0];
    }
    return { el: { kind: "frame", labels: [] }, frame };
  }
  /** `aim` = { frame, ref }: in its frame, the page also says whether that element is still the one under the point. */
  hitAt(x, y, aim = null) { return this.descend((f) => (aim && sameFrame(f, aim.frame) ? this.call(f, "hit", x - f.ox, y - f.oy, aim.ref) : this.call(f, "hit", x - f.ox, y - f.oy))); }
  focusAt() { return this.descend((f) => this.call(f, "focusInfo")); }

  // ── Guards ──────────────────────────────────────────────────────────────────────────────────────────
  /** Asked again right before every input: a hand taken back or a page left meanwhile stops it there. */
  ready() {
    if (this.closed) throw new GuardError("closed", "Le partage de l'onglet est terminé.");
    if (this.human) throw new GuardError("human", TAKEN);
    if (this.job?.stopped) throw new GuardError("stopped", "Demande arrêtée : rien n'a été fait.");
    const site = siteVerdict(this.url);
    if (!site.ok) throw new GuardError("site", SITE_REFUSAL[site.why]);
    if (this.dialog) throw new GuardError("dialog", "Une fenêtre de confirmation de Chrome est ouverte dans l'onglet : c'est à la personne d'y répondre.");
    if (this.heard !== this.epoch) throw new GuardError("changed", MOVED);
  }
  hold(verdict) { if (!verdict.ok) throw new GuardError(verdict.code, verdict.message, verdict.label); }
  async markYours(label, at) {
    const mark = at ? await this.call(at.frame, "rectOfRef", at.ref).catch(() => null) : null;
    this.yours = { label, mark: mark ? { x: mark.x + at.frame.ox, y: mark.y + at.frame.oy, w: mark.w, h: mark.h } : null };
    this.changed();
    const [top] = await this.frames(); await this.paintTop(top);
  }

  // ── Actions ─────────────────────────────────────────────────────────────────────────────────────────
  /** @param {string} action @param {Record<string, any>} [args] @param {number | null} [id]  the relay's number for it, to cancel() it */
  run(action, args = {}, id = null) {
    const job = { id, stopped: false }; this.jobs.add(job);
    const next = this.chain.then(async () => {
      this.job = job; this.left = false; this.done = "";
      try { return await this.perform(action, args); } catch (e) {
        if (!this.left || (e instanceof GuardError && SAYS_MORE.has(e.code))) throw e;
        throw new GuardError("played", e instanceof GuardError && e.code === "dialog" ? `${PLAYED} ${e.message}` : PLAYED);
      } finally { this.job = null; this.jobs.delete(job); }
    });
    this.chain = next.catch(() => undefined);
    return next;
  }
  /** Read outside the queue: the action may be waiting in it, or for the page. */
  cancel(id) { for (const job of this.jobs) if (id !== null && job.id === id) job.stopped = true; }
  /** Right before an input is sent: from here on, it is done as far as anybody can tell. */
  sent() { this.left = true; if (this.done) this.notify("did", { text: this.done }); this.done = ""; }
  allow(id, ms) { this.right = typeof id === "string" && id.length >= 16 && ms > 0 ? { id, until: Date.now() + Math.min(ms, CREATE_MS) } : null; }
  revoke() { this.right = null; }
  /** The verdict on a click, with the right the relay named if it is the one this tab holds. Only in the page itself, not in a frame. */
  judge(el, args, frame) { const r = this.right; return judgeClick(el, { create: !!r && args.create === r.id && Date.now() < r.until && !frame?.parent, url: this.url }); }
  async perform(action, args) {
    await this.hear();
    this.ready();
    this.opened = false;
    if (action === "probe") return this.probe(args);
    if (this.yours && action !== "snapshot" && action !== "look") this.yours = null;
    try {
      switch (action) {
        case "open": return await this.open(args);
        case "snapshot": return await this.snapshot();
        case "look": return await this.look(args);
        case "click": return await this.click(args);
        case "type": return await this.type(args);
        case "press": return await this.press(args);
        case "scroll": return await this.scroll(args);
        case "wait": await sleep(num(args.ms, args.light === true ? 0 : 200, 8000) ?? 2000); return await this.after(args);
        case "screenshot": return await this.screenshot();
        default: throw new GuardError("action", "action inconnue");
      }
    } finally { if (this.working) { this.working = ""; this.changed(); } }
  }
  /** `done` is written in the card when the input leaves (sent()), not before: a refused click was not a click. */
  say(text, done = "") { this.working = text; this.done = done; this.changed(); }

  async snapshot() {
    await this.hear();
    this.ready();
    const r = await this.survey();
    this.elements = r.elements; this.kept = null;
    return { ...r.said, elements: r.elements.map(({ role, name, value, disabled }) => ({ role, name, ...(value ? { value } : {}), ...(disabled ? { disabled } : {}) })) };
  }
  /** What is on screen, frame by frame: read here, given by snapshot() and look(). */
  async survey() {
    const frames = await this.frames();
    const elements = []; let top = null; const texts = []; this.sensitive = false;
    for (const f of frames) {
      if (!f.ok) { if (f.box && f.box.w > 60 && f.box.h > 30) this.sensitive = true; continue; }
      const r = await this.call(f, "survey", ELEMENTS_MAX).catch(() => null);
      if (!r) continue;
      const place = this.docOf(f);
      if (!f.parent) { top = r; this.view = { ...this.view, w: r.w || this.view.w, h: r.h || this.view.h }; }
      if (r.sensitive) this.sensitive = true;
      if (r.body) texts.push(r.body);
      for (const e of r.elements) {
        const x = Math.round(e.x + f.ox), y = Math.round(e.y + f.oy);
        if (elements.length >= ELEMENTS_MAX || x < 0 || y < 0 || x > this.view.w || y > this.view.h) continue;
        elements.push({ ...e, x, y, frame: f, key: `${place}.${e.ref}` });
      }
    }
    // Asked again after reading: the page may have left for a sign-in meanwhile.
    this.ready();
    const text = top ? `${top.title} — ${texts.join(" ").slice(0, 1200)}` : "(page illisible pour l'instant — attends puis reprends un relevé)";
    return { elements, said: { url: plainUrl(this.url), text, scrollY: top?.scrollY ?? 0, height: top?.height ?? 0, ...(this.opened ? { note: "Un nouvel onglet s'est ouvert : tu ne le vois pas, seul l'onglet partagé t'est ouvert." } : {}) } };
  }
  /** The document of a frame, by a small number: another document in the same frame is another one, so are its elements. */
  docOf(f) {
    const id = `${f.session}|${this.contexts.get(`${f.session}|${f.id}`)}|${f.parent ? 0 : this.epoch}`;
    if (!this.places.has(id)) this.places.set(id, this.places.size + 1);
    return this.places.get(id);
  }
  /** The relevé of the fast loop. At once when the page has not moved since it was last read; `fresh` reads it again whatever it says. */
  async look(args = {}) {
    this.keepUntil = Date.now() + KEEP_MS;
    const kept = args.fresh === true ? null : this.kept;
    const r = kept ?? await this.survey();
    this.elements = r.elements; this.kept = r;
    return { ...r.said, kept: !!kept, elements: r.elements.map(({ role, name, value, disabled, row, key }) => ({ role, name, key, ...(value ? { value } : {}), ...(disabled ? { disabled } : {}), ...(row ? { row } : {}) })) };
  }
  /** The page has moved: read again once it is calm, while a request was made lately and nobody holds the hand. */
  keepSoon() {
    clearTimeout(this.keepTimer);
    if (this.closed || this.human || Date.now() > this.keepUntil) return;
    this.keepTimer = setTimeout(() => {
      this.chain = this.chain.then(async () => {
        if (this.closed || this.human || !this.allowed || this.kept || Date.now() > this.keepUntil || this.heard !== this.epoch) return;
        this.lastKeep = Date.now();
        const sensitive = this.sensitive; const r = await this.survey(); this.sensitive ||= sensitive;
        this.kept = r;
      }).catch(() => undefined);
    }, Math.max(KEEP_QUIET_MS, this.lastKeep + KEEP_EVERY_MS - Date.now()));
  }
  /** What an action gives back: the relevé, or for the fast loop how the page reacted. */
  async after(args, more = {}) {
    if (args.light !== true) return { ...more, ...(await this.snapshot()) };
    await this.hear();
    this.ready();
    return { ...more, url: plainUrl(this.url), ...(this.reacted ? { react: this.reacted.ms, moved: this.reacted.moved, calm: this.reacted.why } : {}), ...(this.opened ? { note: "Un nouvel onglet s'est ouvert : tu ne le vois pas, seul l'onglet partagé t'est ouvert." } : {}) };
  }

  /** The element an action is about, described now. → { el, x, y, frame, ref? } */
  async target(args) {
    if (Number.isInteger(args.index)) {
      const known = this.elements[args.index];
      if (!known) throw new GuardError("changed", "Index inconnu : reprends un relevé.");
      const r = await this.call(known.frame, "locate", known.ref).catch(() => ({ gone: true }));
      if (r.gone || !sameElement(known, r.el)) throw new GuardError("changed", `« ${known.name} » a changé depuis le relevé : rien n'a été fait. Reprends un relevé.`);
      const frame = (await this.frames()).find((f) => f.session === known.frame.session && f.id === known.frame.id);
      if (!frame || !frame.ok) throw new GuardError("changed", "La page a changé depuis le relevé : rien n'a été fait. Reprends un relevé.");
      return { el: r.el, x: r.x + frame.ox, y: r.y + frame.oy, frame, ref: known.ref };
    }
    // A point is given in pixels of the last capture.
    const k = this.shot?.width ? this.view.w / this.shot.width : 1;
    const x = num(args.x, 0, 10_000), y = num(args.y, 0, 10_000);
    if (x === null || y === null) throw new GuardError("action", "Donne l'index d'un élément du dernier relevé (ou x et y).");
    const px = Math.round(x * k), py = Math.round(y * k);
    if (px >= this.view.w || py >= this.view.h) throw new GuardError("unreadable", "Ce point est hors de la page visible.");
    const hit = await this.hitAt(px, py);
    return { el: hit.el, x: px, y: py, frame: hit.frame };
  }
  /** Same question as the action, asked by the relay before it lets the action go: it applies the rules on this answer. */
  async probe(args) {
    if (args.focus === true) return { url: plainUrl(this.url), el: (await this.focusAt()).el ?? null };
    const t = await this.target(args);
    if (args.click === true) { const v = this.judge(t.el, args, t.frame); if (v.code === "reserved" && !t.el?.own) await this.markYours(v.label, t.ref !== undefined ? t : null); }
    const el = t.el;
    return { url: plainUrl(this.url), el: el ?? null };
  }

  /** One click on an element already located: judged on what is under the point once the mouse is there, then pressed at once. */
  async strike(t, judge) {
    if (t.ref !== undefined) {
      const there = await this.call(t.frame, "reaches", t.ref, t.x - t.frame.ox, t.y - t.frame.oy).catch(() => false);
      if (!there) throw new GuardError("changed", "Un autre élément recouvre celui-ci : rien n'a été cliqué. Reprends un relevé.");
    }
    const still = await this.sure(t.frame);
    await this.mark(t.frame);
    this.notify("cursor", { x: t.x / this.view.w, y: t.y / this.view.h, label: t.el?.name ?? "" });
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: t.x, y: t.y });
    // From here to the press, one question to the page and nothing else.
    const hit = await this.hitAt(t.x, t.y, t.ref !== undefined ? t : null);
    // `aimed`: the element of the relevé itself, read with the point (page.mjs hit). Without one, what was judged first at this point.
    const now = t.ref !== undefined ? (hit.el?.aimed === undefined ? t.el : hit.el.aimed) : hit.el;
    if (!sameFrame(hit.frame, t.frame) || !sameElement(t.el, now)) throw new GuardError("changed", "La page a bougé : rien n'a été cliqué. Reprends un relevé.");
    const verdict = judge(hit.el);
    if (!verdict.ok) { if (verdict.code === "reserved" && !hit.el?.own) await this.markYours(verdict.label, t.ref !== undefined ? t : null); this.hold(verdict); }
    still();
    // Used up by the click it was given for, whatever becomes of it.
    if (verdict.creates) this.right = null;
    const p = { x: t.x, y: t.y, button: "left", clickCount: 1 };
    this.ledger.expect({ k: "p", frame: `${hit.frame.session}|${hit.frame.id}`, x: t.x - hit.frame.ox, y: t.y - hit.frame.oy });
    this.sent();
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", buttons: 1, ...p });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...p });
    return hit.el;
  }
  /** What has the focus, read again right before it receives something: still the element judged before. */
  async stillFocused(before) {
    const now = await this.focusAt();
    if (!sameFrame(now.frame, before.frame) || now.el?.ref !== before.el?.ref || !sameElement(before.el, now.el)) throw new GuardError("changed", "Le champ actif a changé : rien n'a été fait. Reprends un relevé.");
    return now;
  }
  /** Just before the page is touched: its changes are counted from here, in the page and in the frame touched. */
  async mark(frame) {
    const [top] = await this.frames();
    this.marked = { frames: frame && frame.id !== top.id ? [top, frame] : [top], epoch: this.epoch }; this.reacted = null;
    await Promise.all(this.marked.frames.map((f) => (f.ok ? this.call(f, "mark").catch(() => undefined) : null)));
    this.ready();
  }
  /** Until the page has reacted (reaction.mjs), never a delay decided in advance. */
  async settle() {
    const { frames, epoch } = this.marked ?? { frames: [], epoch: this.epoch };
    const sample = async () => {
      const list = this.epoch === epoch ? frames : (await this.frames().catch(() => [])).slice(0, 1);
      const all = (await Promise.all(list.map((f) => (f.ok ? this.call(f, "sample").catch(() => null) : null)))).filter(Boolean);
      const moved = all.filter((s) => s.changes > 0);
      return all.length ? { changes: moved.length, idle: moved.length ? Math.min(...moved.map((s) => s.idle)) : 0, busy: all.some((s) => s.busy) } : null;
    };
    this.reacted = await waitReaction({ sample, loading: () => this.loading, stopped: () => this.closed || this.human || this.dialog || !this.allowed || this.job?.stopped === true, pace: this.pace, page: this.pagePace });
    if (this.epoch !== epoch) this.reacted.moved = true;
    return this.reacted;
  }
  async click(args) {
    const t = await this.target(args);
    const verdict = this.judge(t.el, args, t.frame);
    if (!verdict.ok) { if (verdict.code === "reserved" && !t.el?.own) await this.markYours(verdict.label, t.ref !== undefined ? t : null); this.hold(verdict); }
    const name = t.el?.name || t.el?.labels?.[0] || "";
    this.say(`Mo clique « ${name.slice(0, 40)} »`, `Mo a cliqué « ${name.slice(0, 60)} »`);
    await this.strike(t, (el) => this.judge(el, args, t.frame));
    await this.settle();
    return this.after(args, { clicked: name.slice(0, 90) });
  }
  async type(args) {
    const text = typeof args.text === "string" ? args.text.slice(0, 5000) : "";
    const enter = args.enter === true;
    let name = ""; let aimed = null;
    if (Number.isInteger(args.index)) {
      const t = await this.target(args);
      this.hold(judgeType(t.el, text, { enter }));
      name = t.el.name; if (t.el.kind === "field" || t.el.kind === "search") aimed = t;
      this.say(`Mo remplit « ${name.slice(0, 40)} »`);
      if (t.el.kind === "select") { if (!(await this.call(t.frame, "focusRef", t.ref))) throw new GuardError("changed", "Cette liste ne prend pas le focus : clique-la."); } else await this.strike(t, (el) => judgeType(el, text, { enter }));
    }
    // The field that really has the focus decides, not the one that was aimed at.
    const focus = await this.focusAt();
    this.hold(judgeType(focus.el, text, { enter }));
    // A plain field was aimed at and the page put the cursor in another one: that one is not to be replaced.
    if (aimed && aimed.ref !== undefined && focus.el.ref !== undefined && (!sameFrame(focus.frame, aimed.frame) || focus.el.ref !== aimed.ref)) throw new GuardError("changed", MOVED);
    name ||= focus.el.name;
    const still = await this.sure(focus.frame);
    still();
    this.say(`Mo remplit « ${name.slice(0, 40)} »`, `Mo a rempli « ${name.slice(0, 60)} »`);
    if (focus.el.kind === "select") {
      const pick = await this.call(focus.frame, "choose", text);
      if (!pick?.ok) throw new GuardError("field", `Option introuvable dans « ${name} ».${pick?.options?.length ? ` Options : ${pick.options.join(", ")}.` : ""}`);
      // The option is judged under its own full name, not under the words that found it.
      this.hold(judgeType(focus.el, pick.text));
      await this.mark(focus.frame);
      this.hold(judgeType((await this.stillFocused(focus)).el, pick.text));
      still();
      this.sent();
      // The page compares the option with the one judged, in the same breath as it chooses it.
      if ((await this.call(focus.frame, "setOption", pick.index, pick.text, focus.el.ref)) !== true) { this.left = false; throw new GuardError("changed", "La liste a changé : rien n'a été choisi. Reprends un relevé."); }
    } else {
      await this.call(focus.frame, "prepare", args.replace === true);
      await this.mark(focus.frame);
      this.hold(judgeType((await this.stillFocused(focus)).el, text, { enter }));
      still();
      this.sent();
      await this.send("Input.insertText", { text });
      // The list of a search field answers the text before Enter chooses in it.
      if (enter) { await this.settle(); await this.key("Enter"); }
    }
    await this.settle();
    // Read back from the field itself, for the « done » of the fast loop.
    const value = args.light === true ? await this.call(focus.frame, "valueOf", null).catch(() => null) : null;
    return this.after(args, { typed: text.length, ...(typeof value === "string" ? { value } : {}) });
  }
  async key(key) {
    const focus = await this.focusAt();
    this.hold(judgeKey(key, focus.el));
    const still = await this.sure(focus.frame);
    await this.mark(focus.frame);
    this.hold(judgeKey(key, (await this.stillFocused(focus)).el));
    still();
    this.ledger.expect({ k: "k", key, frame: `${focus.frame.session}|${focus.frame.id}` });
    const p = { key, code: key, windowsVirtualKeyCode: KEYCODES[key], nativeVirtualKeyCode: KEYCODES[key] };
    this.sent();
    await this.send("Input.dispatchKeyEvent", { type: key === "Enter" ? "keyDown" : "rawKeyDown", ...p, ...(key === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}) });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...p });
  }
  async press(args) {
    const key = typeof args.key === "string" ? args.key : "";
    if (!KEYS.includes(key)) this.hold(judgeKey(key, { kind: "none" }));
    this.say(`Mo appuie sur ${key}`, `Mo a appuyé sur ${key}`);
    await this.key(key);
    await this.settle();
    return this.after(args);
  }
  async scroll(args) {
    const dy = num(args.dy, -3000, 3000) ?? 600;
    this.say("Mo fait défiler la page");
    await this.mark();
    this.sent();
    await this.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: num(args.x, 0, this.view.w - 1) ?? Math.round(this.view.w / 2), y: num(args.y, 0, this.view.h - 1) ?? Math.round(this.view.h / 2), deltaX: num(args.dx, -3000, 3000) ?? 0, deltaY: dy });
    await this.settle();
    return this.after(args);
  }
  async open(args) {
    if (args.url) {
      const url = openAddress(args.url);
      if (!url) throw new GuardError("site", SITE_REFUSAL.site);
      this.say("Mo ouvre une page", `Mo a ouvert ${new URL(url).hostname}`);
      await this.mark();
      this.sent();
      const r = await this.send("Page.navigate", { url });
      if (r?.errorText && !/ERR_ABORTED/.test(r.errorText)) { this.left = false; throw new GuardError("page", `La page ne s'est pas ouverte (${r.errorText}).`); }
      if (this.epoch === this.marked.epoch) this.loading = true; // until Chrome says the new page is there
      await this.settle();
    }
    return this.after(args);
  }
  async screenshot() {
    // Looked at afresh: a secret field or a frame Mo may not read keeps the whole picture here.
    await this.snapshot();
    if (this.sensitive) throw new GuardError("secret", "Un champ réservé à la personne (mot de passe, code, carte), un jeton, une clé ou un cadre d'un autre site est à l'écran : pas d'image. Travaille avec le relevé.");
    this.say("Mo regarde une image de la page"); this.notify("did", { text: "Mo a regardé une image de la page" });
    const url = this.url;
    const { data } = await this.send("Page.captureScreenshot", { format: "jpeg", quality: 60 });
    this.ready();
    if (url !== this.url) throw new GuardError("changed", "La page a changé pendant la capture : recommence.");
    const small = await this.shrink(data, SHOT_MAX_WIDTH);
    this.shot = { width: small.width };
    return { url: plainUrl(this.url), image: small.data, mime: "image/jpeg" };
  }
}
