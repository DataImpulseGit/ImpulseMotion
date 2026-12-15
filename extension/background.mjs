/**
 * « Mo, mon Chrome »: the service worker. It holds ONE sharing at a time, born
 * from the person's click in popup.html and gone at the first of: Arrêter (pill,
 * card, popup), the tab closed, the Mo page closed, Chrome's own banner closed,
 * the link with the relay lost, 20 minutes without anything. It never starts
 * again by itself.
 *
 *   popup  ──share──►  here  ──debugger──►  the shared tab (driver.mjs)
 *   Mo page (port, https://impulsemotion.ai only)  ◄── picture, state ──  here : stays on this computer
 *   relay (WebSocket, a 60 s single-use token the Mo page obtained)  ── actions ──►  here
 *
 * Nothing is logged and nothing is stored: no picture, no text, no key.
 */
import { MO_URL, relayAddressOk, senderIsMo } from "./config.mjs";
import { IDLE_MS, PROTOCOL, SITE_REFUSAL } from "./rules.mjs";
import { GuardError, TabDriver } from "./driver.mjs";

const VERSION = chrome.runtime.getManifest().version;
const ports = new Set(); // every open Mo page
let viewer = null; // the one that shows the tab
let who = ""; // name given by the Mo page, shown in the popup
let share = null; // { tabId, driver, ws, idle, lastAt, ack, entries, tokenWait }
let ended = ""; // why the last sharing ended, for the card

const WHY = {
  person: "Partage arrêté.", tab: "L'onglet partagé a été fermé.", page: "La page de Mo a été fermée.", banner: "Partage arrêté depuis le bandeau de Chrome.",
  link: "Connexion perdue. Rien d'autre n'a été fait dans ton onglet.", idle: "Partage arrêté après 20 minutes sans activité.", replaced: "Mon Chrome a été relié ailleurs.", refused: "Le partage n'a pas pu démarrer.",
};

// ── The Mo page ─────────────────────────────────────────────────────────────────────────────────────────
const post = (port, msg) => { try { port?.postMessage(msg); } catch { /* the page is gone */ } };
function stateFor(port) {
  if (port !== viewer) return { phase: "elsewhere" };
  if (!share) return { phase: "none", ...(ended ? { why: ended } : {}) };
  return { phase: share.live ? "live" : "connecting", ...share.driver.state(), last: share.entries[0] ?? null, entries: share.entries };
}
const tell = () => { for (const p of ports) post(p, { t: "state", state: stateFor(p) }); };

chrome.runtime.onMessageExternal.addListener((msg, sender, reply) => {
  if (!senderIsMo(sender) || msg?.t !== "hello") return;
  reply({ ok: true, version: VERSION, protocol: PROTOCOL });
});

chrome.runtime.onConnectExternal.addListener((port) => {
  if (!senderIsMo(port.sender) || port.name !== "mo") { port.disconnect(); return; }
  ports.add(port);
  if (!viewer) viewer = port;
  port.onMessage.addListener((msg) => { if (msg && typeof msg === "object") void fromPage(port, msg); });
  port.onDisconnect.addListener(() => {
    ports.delete(port);
    if (viewer !== port) return;
    if (share) void end("page");
    viewer = ports.values().next().value ?? null;
    tell();
  });
  post(port, { t: "state", state: stateFor(port) });
});

async function fromPage(port, msg) {
  if (msg.t === "hello") { if (port === viewer || !who) who = typeof msg.name === "string" ? msg.name.slice(0, 60) : ""; return; }
  if (msg.t === "claim") { if (port !== viewer) { if (share) await end("replaced"); viewer = port; ended = ""; tell(); } return; }
  if (port !== viewer) return;
  switch (msg.t) {
    case "token": share?.tokenWait?.(msg); return;
    case "seen": share?.ack?.(); return;
    case "hand": if (share) { touch(); await share.driver.setHuman(msg.human === true); } return;
    case "stop": if (share) await end("person"); return;
    case "focus": if (share) await showTab(share.tabId); return;
    case "side": if (share) await sideBySide(port.sender.tab, msg.screen); return;
    default:
  }
}

async function showTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  if (tab) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
}
/** Mo on the left, the shared tab on the right, in its own window: Chrome then paints both. */
async function sideBySide(sender, screen) {
  const moTab = await chrome.tabs.get(sender.id); // where it is now: the person may have moved it
  const n = (v, d) => (Number.isFinite(v) ? Math.round(v) : d);
  const left = n(screen?.left, 0), top = n(screen?.top, 0), width = Math.max(800, n(screen?.width, 1440)), height = Math.max(500, n(screen?.height, 860));
  const half = Math.floor(width / 2);
  const tab = await chrome.tabs.get(share.tabId);
  const place = { left: left + half, top, width: width - half, height };
  if (tab.windowId === moTab.windowId) await chrome.windows.create({ tabId: share.tabId, ...place });
  else { await chrome.windows.update(tab.windowId, { state: "normal" }); await chrome.windows.update(tab.windowId, place); await chrome.tabs.update(share.tabId, { active: true }); }
  await chrome.windows.update(moTab.windowId, { state: "normal" });
  await chrome.windows.update(moTab.windowId, { left, top, width: half, height, focused: true });
}

// ── The popup ───────────────────────────────────────────────────────────────────────────────────────────
const POPUP = chrome.runtime.getURL("popup.html");
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // Only the extension's own window: a page or another extension cannot reach this listener with this address.
  if (sender.id !== chrome.runtime.id || sender.tab || sender.url !== POPUP) return;
  if (msg?.t === "status") { reply({ mo: !!viewer, who, sharing: share ? { tabId: share.tabId, live: share.live } : null }); return; }
  if (msg?.t === "share" && Number.isInteger(msg.tabId)) { start(msg.tabId).then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e instanceof GuardError ? e.message : "Le partage n'a pas démarré. Réessaie." })); return true; }
  if (msg?.t === "stop") { end("person").then(() => reply({ ok: true })); return true; }
  if (msg?.t === "openMo") { void chrome.tabs.create({ url: MO_URL }); reply({ ok: true }); }
});

// ── One sharing ─────────────────────────────────────────────────────────────────────────────────────────
let starting = false;
async function start(tabId) {
  if (starting) throw new GuardError("busy", "Un partage est en train de démarrer.");
  if (!viewer) throw new GuardError("page", "Ouvre d'abord Mo, puis reviens ici.");
  starting = true;
  try {
    if (share) await end("replaced");
    ended = "";
    const target = { tabId };
    try { await chrome.debugger.attach(target, "1.3"); } catch (e) {
      throw new GuardError("attach", /another debugger/i.test(String(e?.message)) ? "Ferme les outils de développement de cet onglet, ils bloquent Mo, puis réessaie." : "Chrome ne laisse pas partager cet onglet.");
    }
    const driver = new TabDriver({
      send: (method, params, sessionId) => chrome.debugger.sendCommand(sessionId ? { tabId, sessionId } : target, method, params),
      notify: (event, data) => { if (share?.driver === driver) fromDriver(event, data); },
      shrink,
    });
    share = { tabId, driver, ws: null, live: false, entries: [], lastAt: Date.now(), idle: null, ack: null, tokenWait: null };
    const mine = share;
    try {
      await driver.attach();
      await link(mine);
      if (share !== mine) throw new GuardError("closed", "Le partage a été arrêté.");
      mine.live = true;
      mine.idle = setInterval(() => { if (share !== mine) return; if (Date.now() - mine.lastAt > IDLE_MS) void end("idle"); else void seen(); }, 3_000);
      sendState();
      badge(true);
      tell();
      // Back to Mo, where the picture is.
      const mo = viewer?.sender?.tab;
      if (mo?.id !== undefined) await showTab(mo.id);
    } catch (e) {
      if (share === mine) await end("refused", e instanceof GuardError ? e.message : undefined);
      throw e;
    }
  } finally { starting = false; }
}
/** Is the shared tab the one in front of its window? (its identifier only: no address, no list of tabs) */
async function seen() {
  const s = share; if (!s) return;
  try { const tab = await chrome.tabs.get(s.tabId); const win = await chrome.windows.get(tab.windowId); s.driver.setHidden(!tab.active || win.state === "minimized"); } catch { /* closing */ }
}
chrome.tabs.onActivated.addListener(() => void seen());
const touch = () => { if (share) share.lastAt = Date.now(); };
function badge(on) {
  void chrome.action.setBadgeBackgroundColor({ color: "#7043F5" });
  void chrome.action.setBadgeText({ text: on ? "ON" : "" });
}

async function end(reason, message) {
  const s = share;
  if (!s) return;
  share = null;
  ended = message || WHY[reason] || WHY.person;
  clearInterval(s.idle);
  s.tokenWait?.(null);
  if (s.ws) { const ws = s.ws; s.ws = null; try { ws.send(JSON.stringify({ t: "bye", why: reason })); } catch { /* already closed */ } try { ws.close(1000); } catch { /* already closed */ } }
  badge(false);
  tell();
  if (reason !== "banner" && reason !== "tab") { await s.driver.stop().catch(() => undefined); await chrome.debugger.detach({ tabId: s.tabId }).catch(() => undefined); } else s.driver.gone();
}

chrome.debugger.onEvent.addListener((source, method, params) => { if (share && source.tabId === share.tabId) share.driver.onEvent(method, params ?? {}, source.sessionId ?? ""); });
chrome.debugger.onDetach.addListener((source, reason) => { if (share && source.tabId === share.tabId && !source.sessionId) void end(reason === "canceled_by_user" ? "banner" : "tab"); });

function fromDriver(event, data) {
  const s = share;
  switch (event) {
    case "frame": {
      // One picture at a time: the next one is asked for when this one is on screen.
      const ack = data.ack;
      if (ack) { let done = false; const once = () => { if (!done) { done = true; ack(); } }; s.ack = once; setTimeout(once, 1500); }
      post(viewer, { t: "frame", d: data.data });
      return;
    }
    case "blank": post(viewer, { t: "blank", why: data.why, message: SITE_REFUSAL[data.why] ?? "" }); return;
    case "cursor": post(viewer, { t: "cursor", ...data }); return;
    case "did": s.entries = [{ text: data.text, at: Date.now() }, ...s.entries].slice(0, 20); tell(); return;
    case "state": if (data.human) touch(); sendState(); tell(); return;
    case "stop": void end(data.why); return;
    default:
  }
}

// ── The relay ───────────────────────────────────────────────────────────────────────────────────────────
function sendState() {
  const s = share; if (!s?.ws || s.ws.readyState !== 1) return;
  const { url, allowed, why, human } = s.driver.state();
  s.ws.send(JSON.stringify({ t: "state", url, allowed, why, human }));
}
async function link(s) {
  const grant = await new Promise((resolve) => {
    s.tokenWait = (m) => { s.tokenWait = null; resolve(m); };
    setTimeout(() => s.tokenWait?.(null), 15_000);
    post(viewer, { t: "token?" });
  });
  if (!grant?.token || !relayAddressOk(grant.relay)) throw new GuardError("link", typeof grant?.error === "string" && grant.error ? grant.error.slice(0, 200) : "Mo n'a pas répondu. Recharge la page de Mo, puis réessaie.");
  const ws = new WebSocket(grant.relay);
  s.ws = ws;
  await new Promise((resolve, reject) => {
    const fail = () => reject(new GuardError("link", "Le serveur de Mo n'a pas accepté la liaison. Réessaie."));
    const timer = setTimeout(fail, 10_000);
    ws.onopen = () => ws.send(JSON.stringify({ t: "auth", token: grant.token, protocol: PROTOCOL, version: VERSION }));
    ws.onclose = () => { clearTimeout(timer); fail(); if (share === s && s.live) void end("link"); };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m?.t === "ok") { clearTimeout(timer); resolve(); return; }
      if (share === s) void fromRelay(s, ws, m);
    };
  });
}
async function fromRelay(s, ws, m) {
  // An application-level ping: the traffic also keeps this service worker awake.
  if (m?.t === "ping") { ws.send('{"t":"pong"}'); return; }
  if (m?.t === "close") { void end(m.why === "idle" ? "idle" : m.why === "replaced" ? "replaced" : "link"); return; }
  // Out of the queue of actions: the one it names may be waiting there.
  if (m?.t === "cancel") { if (Number.isInteger(m.id)) s.driver.cancel(m.id); return; }
  if (m?.t === "allow") { s.driver.allow(m.id, Number(m.ms)); return; }
  if (m?.t === "revoke") { s.driver.revoke(); return; }
  if (m?.t !== "do" || !Number.isInteger(m.id) || typeof m.action !== "string") return;
  touch();
  let out;
  try { out = { ok: true, result: await s.driver.run(m.action, m.args && typeof m.args === "object" ? m.args : {}, m.id) }; } catch (e) {
    out = { ok: false, code: e instanceof GuardError ? e.code : "page", ...(e instanceof GuardError && e.label ? { label: e.label } : {}), error: e instanceof GuardError ? e.message : "L'onglet n'a pas répondu comme prévu. Reprends un relevé." };
  }
  if (ws.readyState === 1) ws.send(JSON.stringify({ t: "res", id: m.id, ...out }));
}

/** A capture brought down to a useful size (a Retina screen gives four times the pixels). */
async function shrink(base64, maxWidth) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const bmp = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
  const width = Math.min(maxWidth, bmp.width), height = Math.round((bmp.height * width) / bmp.width);
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d").drawImage(bmp, 0, 0, width, height);
  bmp.close();
  const out = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.6 })).arrayBuffer());
  let bin = ""; for (let i = 0; i < out.length; i += 0x8000) bin += String.fromCharCode(...out.subarray(i, i + 0x8000));
  return { data: btoa(bin), width };
}

// A worker that was restarted has lost its sharing: whatever tab is still attached is let go, never taken up again.
badge(false);
chrome.debugger.getTargets().then((targets) => { for (const t of targets) if (t.attached && t.tabId !== undefined && t.tabId !== share?.tabId) chrome.debugger.detach({ tabId: t.tabId }).catch(() => undefined); }).catch(() => undefined);
