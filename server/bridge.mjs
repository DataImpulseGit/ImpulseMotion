/**
 * « Mon Chrome », relay side: the link with the extension (extension/) that
 * shares ONE tab of the person's own Chrome. Only actions and their results
 * travel here; the live picture goes from the extension to the Mo page without
 * leaving their computer, and no cookie ever comes.
 *
 *   mintBridgeToken / useBridgeToken   60 s, ONE use, for one person; never a view token (other key, other form)
 *   handleBridgeUpgrade(req, …)        the extension's WebSocket: the token is in the first message, never in the address
 *   bridgeOf(userId) / lostBridge      is their tab linked? was it, and is it gone?
 *   bridgeAct(userId, action, args)    one action of Mo in the tab
 *   allowCreation / revokeCreation     « crée la campagne », said by the person: one click on Google Ads, in this tab, for this board, a few minutes
 *   onLinked / watchBridge             for the fast loop (pilot.mjs): a tab has just been shared; the hand was taken, the tab is gone
 *
 * The rules of the extension (extension/rules.mjs) are applied here as well, on
 * what the extension says is under the click: the element is asked for first
 * (« probe »), judged, and only then is the action sent. The extension judges
 * again by itself. Neither side can waive the other's refusal.
 *
 * Logs say who linked, for how long and how many actions. Never a text, a key,
 * an address or a picture.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { CREATE_MS, ELEMENTS_MAX, IDLE_MS, KEYS, PROTOCOL, SITE_REFUSAL, formatSnapshot, judgeClick, judgeKey, judgeType, maskTokens, openAddress, plainUrl, sameElement, siteVerdict } from "../extension/rules.mjs";

export class BrowserError extends Error { constructor(message, status = 400, { code = "", label = "" } = {}) { super(message); this.status = status; this.code = code; this.label = label; } }

/** The identifier of the extension, fixed by the public key of its manifest (one more through the environment: the Chrome Web Store gives its own). */
export const EXTENSION_IDS = ["iimeeeocclhedlolkpanpppliinigohn", ...String(process.env.BROWSER_EXTENSION_IDS || "").split(",").map((s) => s.trim())].filter((s) => /^[a-p]{32}$/.test(s));
export const BRIDGE_TOKEN_MS = 60_000;
const ACT_TIMEOUT_MS = 45_000; const PROBE_TIMEOUT_MS = 20_000; const PING_MS = 20_000; const AUTH_MS = 8_000;
const MAX_MESSAGE = 3 * 1024 * 1024;
const log = (msg) => console.log(`[bridge] ${msg}`);

// ── Tokens ──────────────────────────────────────────────────────────────────────────────────────────────
const idOk = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{6,60}$/.test(v);
const sign = (secret, payload) => createHmac("sha256", `browser-bridge:${secret}`).update(payload).digest("base64url");
/** Tokens given and not used yet (nonce → end). A restart of the relay forgets them all: none survives. */
const given = new Map();
export function mintBridgeToken(secret, userId, now = Date.now()) {
  if (!idOk(userId) || !secret || secret.length < 16) throw new BrowserError("jeton impossible", 500);
  for (const [n, exp] of given) if (exp < now) given.delete(n);
  const exp = now + BRIDGE_TOKEN_MS; const nonce = randomBytes(16).toString("base64url");
  const payload = `b1.${userId}.${exp}.${nonce}`;
  given.set(nonce, exp);
  return { token: `${payload}.${sign(secret, payload)}`, expiresAt: exp };
}
/** → the user id of a valid token, which is spent by this very call; else null. */
export function useBridgeToken(secrets, token, now = Date.now()) {
  const m = /^(b1\.([A-Za-z0-9_-]{6,60})\.(\d{13})\.([A-Za-z0-9_-]{22}))\.([A-Za-z0-9_-]{43})$/.exec(String(token || ""));
  if (!m || Number(m[3]) < now) return null;
  const seen = Buffer.from(m[5]);
  const good = secrets.some((s) => { const want = Buffer.from(sign(String(s), m[1])); return want.length === seen.length && timingSafeEqual(want, seen); });
  if (!good || !given.has(m[4])) return null;
  given.delete(m[4]);
  return m[2];
}

// ── The linked tabs ─────────────────────────────────────────────────────────────────────────────────────
/** @typedef {{ userId: string, ws: any, state: { url: string, allowed: boolean, why: string, human: boolean }, elements: any[], waiting: Map<number, any>, nextId: number, chain: Promise<any>, lastAt: number, startedAt: number, acts: number, timer: any, closed: boolean, watchers: Set<() => void>, right: null | { id: string, boardId: string, until: number, spent: boolean, stopped: () => boolean } }} Bridge */
/** @type {Map<string, Bridge>} */
const bridges = new Map();
/** People whose tab was linked and is gone: Mo says so, and never goes on in another browser by itself. */
const lost = new Map();

export const bridgeOf = (userId) => bridges.get(userId) ?? null;
export const lostBridge = (userId) => lost.get(userId) ?? null;
/** The person opened the server's browser themselves: it may be used. */
export const forgetLost = (userId) => { lost.delete(userId); };
/** Why nothing may be done in the tab right now, or null. The same answer as before each action. */
export function bridgeBlock(userId) { const b = bridges.get(userId); if (!b) return new BrowserError(LOST_MESSAGE, 410, { code: "closed" }); try { ready(b); return null; } catch (e) { return e; } }
/** `fn` runs at each change of the tab's state (hand taken, page off the list, link gone). → stop watching */
export function watchBridge(userId, fn) { const b = bridges.get(userId); if (!b) return () => undefined; b.watchers.add(fn); return () => { b.watchers.delete(fn); }; }
const linkedHooks = new Set();
/** `fn(userId)` runs each time a tab is linked. → stop */
export function onLinked(fn) { linkedHooks.add(fn); return () => { linkedHooks.delete(fn); }; }
const tellWatchers = (b) => { for (const fn of [...b.watchers]) { try { fn(); } catch { /* theirs */ } } };

// ── The right to create a campaign ──────────────────────────────────────────────────────────────────────
/** The person said something else since, or the turn is over: the right is gone, here and in the extension. */
export function revokeCreation(userId) {
  const b = bridges.get(userId); if (!b?.right) return;
  b.right = null;
  try { b.ws.send('{"t":"revoke"}'); } catch { /* gone */ }
}
/**
 * Called by the relay alone, on the person's last sentence (pilot.mjs creationTurn). Bound to this person, this
 * shared tab and this board; one click; gone at the end of the turn. → take it back
 */
export function allowCreation(userId, boardId, stopped = () => false, ms = CREATE_MS) {
  revokeCreation(userId);
  const b = bridges.get(userId); if (!b || !boardId) return () => undefined;
  const right = { id: randomBytes(16).toString("base64url"), boardId, until: Date.now() + ms, spent: false, stopped };
  b.right = right;
  try { b.ws.send(JSON.stringify({ t: "allow", id: right.id, ms })); } catch { /* gone */ }
  return () => { if (b.right === right) revokeCreation(userId); };
}
const rightOf = (b, board) => (b.right && !b.right.spent && board && b.right.boardId === board && !b.right.stopped() && Date.now() < b.right.until ? b.right : null);

export const bridgeStatus = () => ({ linked: bridges.size });

const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
/** The words of the page: a key or a token is hidden here again, whatever the extension did. */
const words = (v, max) => maskTokens(str(v, max));
const list = (v, max, each) => (Array.isArray(v) ? v.slice(0, max).map(each) : []);
/** What the extension says of an element, taken field by field. */
const cleanElement = (e) => (e && typeof e === "object" ? {
  role: str(e.role, 60), name: words(e.name, 240), labels: list(e.labels, 24, (l) => words(l, 240)), kind: str(e.kind, 20), row: words(e.row, 60), near: words(e.near, 1300), title: words(e.title, 120), submit: words(e.submit, 120), active: words(e.active, 120),
  ...(e.menu === true ? { menu: true } : {}), ...(e.form === true ? { form: true } : {}), ...(e.popup === true ? { popup: true } : {}),
  ...(e.secret === true ? { secret: true } : {}), ...(e.own === true ? { own: true } : {}), ...(e.disabled === true ? { disabled: true } : {}),
} : null);

function drop(b, why, { tell = null } = {}) {
  if (b.closed) return;
  b.closed = true;
  clearInterval(b.timer);
  if (bridges.get(b.userId) === b) { bridges.delete(b.userId); lost.set(b.userId, { at: Date.now(), why }); }
  for (const w of b.waiting.values()) w.fail(new BrowserError(LOST_MESSAGE, 410, { code: "closed" }));
  b.waiting.clear(); b.elements = [];
  if (tell) { try { b.ws.send(JSON.stringify({ t: "close", why: tell })); } catch { /* gone */ } }
  try { b.ws.close(1000); } catch { /* gone */ }
  tellWatchers(b); b.watchers.clear();
  log(`fin (${why}) — ${b.userId.slice(-6)}, ${Math.round((Date.now() - b.startedAt) / 1000)} s, ${b.acts} actions`);
}
const LOST_MESSAGE = "L'onglet de la personne n'est plus partagé. Rien n'a continué ailleurs. Dis-le-lui en une phrase : elle peut partager à nouveau un onglet depuis la carte « Mon Chrome ». N'essaie pas un autre navigateur.";

/** An authenticated link. One per person: a new one takes the place of the former. (Exported for the tests, with a stand-in socket.) */
export function attachBridge(ws, userId, { pingMs = PING_MS, idleMs = IDLE_MS } = {}) {
  const before = bridges.get(userId);
  if (before) drop(before, "remplacé", { tell: "replaced" });
  /** @type {Bridge} */
  const b = { userId, ws, state: { url: "", allowed: false, why: "site", human: false, all: false, tab: true }, elements: [], waiting: new Map(), nextId: 1, chain: Promise.resolve(), lastAt: Date.now(), startedAt: Date.now(), acts: 0, timer: null, closed: false, watchers: new Set(), right: null };
  bridges.set(userId, b); lost.delete(userId);
  b.timer = setInterval(() => {
    // The whole Chrome given: the extension lets the idle tab go by itself, the link may wait.
    if (!b.state.all && Date.now() - b.lastAt > idleMs) { drop(b, "inactif", { tell: "idle" }); return; }
    try { ws.send('{"t":"ping"}'); } catch { drop(b, "lien perdu"); }
  }, pingMs);
  b.timer.unref?.();
  ws.on("message", (data, isBinary) => {
    if (isBinary || b.closed) return;
    let m; try { m = JSON.parse(data.toString()); } catch { return; }
    if (!m || typeof m !== "object") return;
    if (m.t === "state") {
      const human = m.human === true;
      if (human !== b.state.human) b.lastAt = Date.now();
      if ((m.tab !== false) !== b.state.tab) { b.lastAt = Date.now(); b.elements = []; }
      b.state = { url: plainUrl(m.url), allowed: m.allowed === true, why: str(m.why, 10), human, all: m.all === true, tab: m.tab !== false };
      tellWatchers(b);
    } else if (m.t === "bye") drop(b, str(m.why, 20).replace(/[^a-z]/g, "") || "arrêté");
    else if (m.t === "res" && b.waiting.has(m.id)) { const w = b.waiting.get(m.id); b.waiting.delete(m.id); w.done(m); }
  });
  ws.on("close", () => drop(b, "lien perdu"));
  ws.on("error", () => undefined);
  ws.send(JSON.stringify({ t: "ok", protocol: PROTOCOL, idleMs }));
  log(`relié — ${userId.slice(-6)}`);
  for (const fn of linkedHooks) { try { fn(userId); } catch { /* theirs */ } }
  return b;
}

/** The extension's connection: the right origin, then one valid token within a few seconds, or it is closed. */
export function handleBridgeUpgrade(req, socket, head, secrets, WebSocketServer) {
  const origin = String(req.headers.origin || "");
  if (!EXTENSION_IDS.some((id) => origin === `chrome-extension://${id}`)) { try { socket.destroy(); } catch { /* gone */ } return; }
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE, perMessageDeflate: false });
  wss.handleUpgrade(req, socket, head, (ws) => {
    const timer = setTimeout(() => ws.close(4001, "auth"), AUTH_MS);
    ws.on("error", () => undefined);
    ws.once("message", (data, isBinary) => {
      clearTimeout(timer);
      let m = null; try { m = isBinary ? null : JSON.parse(data.toString()); } catch { /* refused below */ }
      const userId = m?.t === "auth" && m.protocol === PROTOCOL ? useBridgeToken(secrets, m.token) : null;
      if (!userId) { ws.close(4001, "auth"); return; }
      attachBridge(ws, userId);
    });
  });
}

/** One message to the extension, its answer awaited. Stopped meanwhile (`signal`): the extension is told, and what it has not played yet is never played. */
function ask(b, action, args, ms, signal = null) {
  return new Promise((resolve, reject) => {
    const id = b.nextId++;
    const timer = setTimeout(() => { b.waiting.delete(id); reject(new BrowserError("L'onglet de la personne n'a pas répondu à temps (il est peut-être caché). Reprends un relevé, ou demande-lui de l'afficher.", 504, { code: "timeout" })); }, ms);
    const cancel = () => { try { b.ws.send(JSON.stringify({ t: "cancel", id })); } catch { /* gone */ } };
    const settle = (fn) => (v) => { clearTimeout(timer); signal?.removeEventListener("abort", cancel); fn(v); };
    b.waiting.set(id, { fail: settle(reject), done: settle((m) => (m.ok === true && m.result && typeof m.result === "object" ? resolve(m.result) : reject(new BrowserError(str(m.error, 600) || "L'onglet a refusé.", STATUS[m.code] ?? 400, { code: str(m.code, 20), label: str(m.label, 120) })))) });
    try { b.ws.send(JSON.stringify({ t: "do", id, action, args })); } catch { drop(b, "lien perdu"); return; }
    if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
  });
}
const STATUS = { human: 423, reserved: 403, secret: 403, unreadable: 403, site: 403, key: 400, changed: 409, played: 409, stopped: 409, dialog: 409, notab: 409, busy: 409, attach: 409, timeout: 504, closed: 410 };

const ACTIONS = new Set(["open", "snapshot", "look", "click", "type", "press", "scroll", "wait", "screenshot"]);
const hold = (v) => { if (!v.ok) throw new BrowserError(v.message, STATUS[v.code] ?? 400, { code: v.code, label: v.label }); };
/** Who holds the hand, and where the tab is: asked before each thing sent. */
function ready(b, opening = false) {
  if (b.closed) throw new BrowserError(LOST_MESSAGE, 410, { code: "closed" });
  if (b.state.human) throw new BrowserError("La personne a la main dans son onglet : dis-le-lui en une phrase et arrête-toi. Tu reprendras quand elle dira « Mo, continue » ou cliquera « Rendre la main à Mo ».", 423, { code: "human" });
  // The whole Chrome is given and no page is open, or the one open is off the list: only an address can follow.
  if (b.state.all && opening) return;
  if (b.state.all && !b.state.tab) throw new BrowserError(NO_PAGE, 409, { code: "notab" });
  const site = b.state.allowed ? siteVerdict(b.state.url) : { ok: false, why: b.state.why };
  if (!site.ok) throw new BrowserError(SITE_REFUSAL[site.why] ?? SITE_REFUSAL.site, 403, { code: "site" });
}
const NO_PAGE = "Le Chrome de la personne est relié et tu as le droit d'y ouvrir une page, mais aucune n'est ouverte : appelle open AVEC l'adresse de la plateforme demandée (Meta : https://adsmanager.facebook.com/adsmanager/manage/campaigns · Google Ads : https://ads.google.com/aw/overview · TikTok : https://ads.tiktok.com/i18n/dashboard).";
const finite = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/**
 * One action of Mo in the person's tab → the same compact result as the server's browser gives.
 * Fast loop: `look` gives the elements themselves, each with its lasting `key`; `key` aims an action at one of them;
 * `light: true` gives the page's reaction instead of a relevé; `guard()` is asked at the last moment, after the
 * checks: false = the request was stopped meanwhile, nothing leaves. It is told which time it is asked: « check » before
 * the checks, « send » when nothing but its answer stands between the order and the tab.
 * @param {string} userId @param {string} action @param {Record<string, any>} [args] @param {{ guard?: (when: "check" | "send") => boolean, signal?: AbortSignal | null, board?: string }} [o]
 *   `signal`: the request is stopped, also once the order has left · `board`: whose turn it is, for the right to create (never named by the model)
 */
export function bridgeAct(userId, action, args = {}, { guard = () => true, signal = null, board = "" } = {}) {
  const b = bridges.get(userId);
  if (!b) return Promise.reject(new BrowserError(LOST_MESSAGE, 410));
  if (!ACTIONS.has(action)) return Promise.reject(new BrowserError("action inconnue", 400));
  const next = b.chain.then(() => perform(b, action, args, { guard, signal, board }));
  b.chain = next.catch(() => undefined);
  return next;
}

/** The extension said no before touching anything: the right to create was not used. */
const UNTOUCHED = new Set(["reserved", "secret", "unreadable", "changed", "stopped", "dialog"]);

async function perform(b, action, args, { guard, signal, board }) {
  const opening = action === "open" && !!args.url;
  const go = (when) => { ready(b, opening); if (signal?.aborted || !guard(when)) throw new BrowserError("Demande arrêtée : rien n'a été fait.", 409, { code: "stopped" }); };
  go("check");
  b.lastAt = Date.now(); b.acts++;
  const known = typeof args.key === "string" && (action === "click" || action === "type") ? b.elements.findIndex((e) => e.key && e.key === args.key) : -1;
  if (known < 0 && typeof args.key === "string" && (action === "click" || action === "type")) throw new BrowserError("Cet élément n'est plus dans le relevé : rien n'a été fait. Reprends un relevé.", 409, { code: "changed" });
  const index = known >= 0 ? known : Number.isInteger(args.index) ? args.index : undefined;
  const at = index !== undefined ? { index } : { x: finite(args.x), y: finite(args.y) };
  let send = {}; let where = ""; let creates = null;
  /** The element as it is now, still the one of the relevé the model has read. */
  const probe = async (what) => {
    const r = await ask(b, "probe", what, PROBE_TIMEOUT_MS, signal); where = plainUrl(r.url);
    const el = cleanElement(r.el);
    if (what.index !== undefined && !sameElement(b.elements[what.index], el)) throw new BrowserError("Cet élément a changé depuis le relevé : rien n'a été fait. Reprends un relevé.", 409, { code: "changed" });
    ready(b);
    return el;
  };
  switch (action) {
    case "open": {
      if (args.url) { const url = openAddress(args.url); if (!url) throw new BrowserError(SITE_REFUSAL.site, 403); send = { url }; }
      break;
    }
    case "click": {
      if (index === undefined && (at.x === undefined || at.y === undefined)) throw new BrowserError("Donne l'index d'un élément du dernier relevé (ou x et y).", 400);
      // A refused click is never sent; `click: true` lets the extension show the person where to click.
      const right = rightOf(b, board);
      const verdict = judgeClick(await probe({ ...at, click: true, ...(right ? { create: right.id } : {}) }), { create: !!right, url: where });
      hold(verdict);
      if (verdict.creates) creates = right;
      send = { ...at, ...(creates ? { create: creates.id } : {}) };
      break;
    }
    case "type": {
      const text = str(args.text, 5000); const enter = args.enter === true;
      hold(judgeType(index !== undefined ? await probe({ index }) : await probe({ focus: true }), text, { enter }));
      send = { text, ...(index !== undefined ? { index } : {}), ...(args.replace === true ? { replace: true } : {}), ...(enter ? { enter: true } : {}) };
      break;
    }
    case "press": {
      const key = str(args.key, 12);
      if (!KEYS.includes(key)) hold(judgeKey(key, { kind: "none" }));
      hold(judgeKey(key, await probe({ focus: true })));
      send = { key };
      break;
    }
    case "look": send = args.fresh === true ? { fresh: true } : {}; break;
    case "scroll": send = { dx: finite(args.dx), dy: finite(args.dy), x: finite(args.x), y: finite(args.y) }; break;
    case "wait": send = { ms: finite(args.ms) }; break;
    default:
  }
  if (creates && rightOf(b, board) !== creates) throw new BrowserError("La demande de créer la campagne n'est plus valable : ce clic revient à la personne.", 403, { code: "reserved", label: "Créer la campagne" });
  go("send");
  if (creates) creates.spent = true;
  const light = args.light === true && action !== "look" && action !== "snapshot" && action !== "screenshot";
  const r = await ask(b, action, light ? { ...send, light: true } : send, ACT_TIMEOUT_MS, signal).catch((e) => {
    if (creates) { if (UNTOUCHED.has(e.code)) creates.spent = false; else e.creates = true; }
    throw e;
  });
  if (creates) log(`clic « Créer la campagne » joué à la demande de la personne — ${b.userId.slice(-6)}`);
  b.lastAt = Date.now();
  // The answer is believed only for a page of the list.
  if (!siteVerdict(r.url).ok) throw new BrowserError(SITE_REFUSAL.site, 403, { code: "site" });
  if (light) return { url: plainUrl(r.url), react: finite(r.react) ?? 0, moved: r.moved === true, note: str(r.note, 300), ...(creates ? { creates: true } : {}), ...(action === "click" ? { clicked: words(r.clicked, 90) } : {}), ...(typeof r.value === "string" ? { value: words(r.value, 400) } : {}) };
  if (action === "screenshot") {
    if (typeof r.image !== "string" || r.image.length > MAX_MESSAGE || !/^[A-Za-z0-9+/]+=*$/.test(r.image)) throw new BrowserError("Image illisible.", 502);
    return { image: r.image, mime: "image/jpeg", url: plainUrl(r.url) };
  }
  b.elements = list(r.elements, ELEMENTS_MAX, (e) => ({ role: str(e?.role, 60), name: words(e?.name, 90), value: /^input:password/.test(str(e?.role, 60)) ? "" : words(e?.value, 90), disabled: e?.disabled === true, ...(action === "look" ? { key: str(e?.key, 30), row: words(e?.row, 60) } : {}) }));
  if (action === "look") return { url: plainUrl(r.url), text: words(r.text, 1500), scrollY: finite(r.scrollY) ?? 0, height: finite(r.height) ?? 0, note: str(r.note, 300), kept: r.kept === true, elements: b.elements.map((e) => ({ ...e })) };
  return {
    ...(action === "click" ? { clicked: words(r.clicked, 90) } : {}), ...(action === "type" ? { typed: send.text.length } : {}),
    ...formatSnapshot({ text: words(r.text, 1500), scrollY: finite(r.scrollY) ?? 0, height: finite(r.height) ?? 0, elements: b.elements }, { url: plainUrl(r.url), note: str(r.note, 300) }),
  };
}

/** The relay stops, or the person's access ends: every link is cut. */
export function closeBridges(userId = null) { for (const b of [...bridges.values()]) if (!userId || b.userId === userId) drop(b, "relais arrêté", { tell: "link" }); }
