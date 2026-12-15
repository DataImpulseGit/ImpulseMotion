/**
 * « Mo, mon Chrome »: the service worker. It holds ONE link with the relay and
 * at most ONE tab at a time. Two ways, both chosen in popup.html by the person:
 *   one tab        this tab only: over with Arrêter, the tab, the Mo page, the banner, the link, or 20 idle minutes;
 *   whole Chrome   said once, kept until taken back (popup or card): while Mo is open, it may open by itself a page
 *                  of the platforms in the list (rules.mjs), and only those. Nothing else of this Chrome is read or
 *                  listed: the manifest gives these sites and no other.
 *
 *   popup  ──share──►  here  ──debugger──►  the shared tab (driver.mjs)
 *   Mo page (port, https://impulsemotion.ai only)  ◄── picture, state ──  here : stays on this computer
 *   relay (WebSocket, a 60 s single-use token the Mo page obtained)  ── actions ──►  here
 *
 * Nothing is logged. Stored: the one yes « whole Chrome », nothing else: no picture, no text, no key.
 */
import { MO_URL, relayAddressOk, senderIsMo } from "./config.mjs";
import { IDLE_MS, PROTOCOL, SITE_REFUSAL, openAddress, siteVerdict } from "./rules.mjs";
import { GuardError, TabDriver } from "./driver.mjs";

const VERSION = chrome.runtime.getManifest().version;
const ports = new Set(); // every open Mo page
let viewer = null; // the one that shows the tab
let who = ""; // name given by the Mo page, shown in the popup
let share = null; // { tabId, driver, ws, idle, lastAt, ack, entries, tokenWait } · no driver = linked, no page open yet
let all = false; // « whole Chrome », said by the person
let resting = false; // the link was taken elsewhere: not taken back without a click
let again = null; let tries = 0;
let ended = ""; // why the last sharing ended, for the card

const WHY = {
  person: "Partage arrêté.", tab: "L'onglet partagé a été fermé.", page: "La page de Mo a été fermée.", banner: "Partage arrêté depuis le bandeau de Chrome.",
  link: "Connexion perdue. Rien d'autre n'a été fait dans ton onglet.", idle: "Partage arrêté après 20 minutes sans activité.", replaced: "Mon Chrome a été relié ailleurs.", refused: "Le partage n'a pas pu démarrer.", revoked: "Mo n'a plus accès à ton Chrome.",
  extension: "Une autre extension de ton Chrome (mots de passe, traduction, bloqueur…) coupe Mo sur cette page. Désactive-la pour ce site, puis réessaie.",
};

// ── The Mo page ─────────────────────────────────────────────────────────────────────────────────────────
const post = (port, msg) => { try { port?.postMessage(msg); } catch { /* the page is gone */ } };
function stateFor(port) {
  if (port !== viewer) return { phase: "elsewhere" };
  if (!share) return { phase: "none", all, ...(ended ? { why: ended } : {}) };
  if (!share.driver) return { phase: share.live ? "ready" : "connecting", all, ...(ended ? { why: ended } : {}), entries: share.entries };
  return { all, phase: share.live ? "live" : "connecting", ...share.driver.state(), last: share.entries[0] ?? null, entries: share.entries };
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
    tell(); void arm();
  });
  post(port, { t: "state", state: stateFor(port) });
  void arm();
});

async function fromPage(port, msg) {
  if (msg.t === "hello") { if (port === viewer || !who) who = typeof msg.name === "string" ? msg.name.slice(0, 60) : ""; return; }
  if (msg.t === "claim") { if (port !== viewer) { if (share) await end("replaced"); viewer = port; ended = ""; tell(); } resting = false; void arm(); return; }
  if (port !== viewer) return;
  switch (msg.t) {
    case "token": share?.tokenWait?.(msg); return;
    case "seen": share?.ack?.(); return;
    case "hand": if (share?.driver) { touch(); await share.driver.setHuman(msg.human === true); } return;
    case "stop": if (share) await stopTab("person"); return;
    case "open": if (share && !share.driver) await openPage(share, msg.url, true).catch((e) => { ended = e instanceof GuardError ? e.message : "La page ne s'est pas ouverte."; tell(); }); return;
    case "revoke": await grant(false); return;
    case "focus": if (share?.driver) await showTab(share.tabId); return;
    case "side": if (share?.driver) await sideBySide(port.sender.tab, msg.screen); return;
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
  if (msg?.t === "status") { reply({ mo: !!viewer, who, all, sharing: share?.driver ? { tabId: share.tabId, live: share.live } : null }); return; }
  if (msg?.t === "all" && typeof msg.on === "boolean") { grant(msg.on).then(() => reply({ ok: true }), () => reply({ ok: false, error: "L'autorisation n'a pas été gardée. Réessaie." })); return true; }
  if (msg?.t === "share" && Number.isInteger(msg.tabId)) { start(msg.tabId).then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e instanceof GuardError ? e.message : "Le partage n'a pas démarré. Réessaie." })); return true; }
  if (msg?.t === "stop") { stopTab("person").then(() => reply({ ok: true })); return true; }
  if (msg?.t === "openMo") { void chrome.tabs.create({ url: MO_URL }); reply({ ok: true }); }
});

// ── One sharing ─────────────────────────────────────────────────────────────────────────────────────────
let starting = false;
const newShare = () => ({ tabId: null, driver: null, ws: null, live: false, entries: [], lastAt: Date.now(), idle: null, ack: null, tokenWait: null, opened: null, quiet: 0, losses: [] });
const ATTACH = (e) => {
  const said = String(e?.message);
  return new GuardError("attach", /another debugger/i.test(said) ? "Ferme les outils de développement de cet onglet, ils bloquent Mo, puis réessaie." : /different extension/i.test(said) ? WHY.extension : "Chrome ne laisse pas partager cet onglet.");
};
/** The tab becomes the one of this sharing. */
async function take(s, tabId) {
  const target = { tabId };
  try { await chrome.debugger.attach(target, "1.3"); } catch (e) { throw ATTACH(e); }
  const driver = new TabDriver({
    send: (method, params, sessionId) => chrome.debugger.sendCommand(sessionId ? { tabId, sessionId } : target, method, params),
    notify: (event, data) => { if (share?.driver === driver) fromDriver(event, data); },
    shrink,
  });
  s.tabId = tabId; s.driver = driver; s.lastAt = Date.now();
  try { await driver.attach(); } catch (e) {
    const lost = s.driver !== driver;
    if (!lost) { s.driver = null; s.tabId = null; await driver.stop().catch(() => undefined); await chrome.debugger.detach(target).catch(() => undefined); }
    throw e instanceof GuardError && !lost ? e : new GuardError("attach", ended || WHY.tab);
  }
  if (share !== s || s.driver !== driver) throw new GuardError("closed", ended || WHY.person);
  badge(true);
}
function alive(s) {
  s.live = true;
  clearInterval(s.idle);
  s.idle = setInterval(() => { if (share !== s || !s.driver) return; if (Date.now() - s.lastAt > IDLE_MS) void stopTab("idle"); else void seen(); }, 3_000);
}
async function backToMo() { const mo = viewer?.sender?.tab; if (mo?.id !== undefined) await showTab(mo.id); }

/** The person's click on a tab. */
async function start(tabId) {
  if (starting) throw new GuardError("busy", "Un partage est en train de démarrer.");
  if (!viewer) throw new GuardError("page", "Ouvre d'abord Mo, puis reviens ici.");
  starting = true;
  try {
    ended = "";
    // Linked already (whole Chrome): the tab only takes the place of the other one.
    if (share?.live && all) { const s = share; await letGo(s); await take(s, tabId); sendState(); tell(); await backToMo(); return; }
    if (share) await end("replaced");
    ended = "";
    const mine = share = newShare();
    try {
      await take(mine, tabId);
      await link(mine);
      if (share !== mine) throw new GuardError("closed", ended || "Le partage a été arrêté.");
      alive(mine); resting = false;
      sendState(); tell();
      await backToMo(); // where the picture is
    } catch (e) {
      if (share === mine) await end("refused", e instanceof GuardError ? e.message : undefined);
      throw e;
    }
  } finally { starting = false; }
}

// ── The whole Chrome ─────────────────────────────────────────────────────────────────────────
/** The person's yes, or its end. Only the popup says yes; the card may only take it back. */
async function grant(on) {
  await chrome.storage.local.set({ all: on });
  all = on; resting = false; ended = "";
  if (!on) { clearTimeout(again); if (share) await end("revoked"); tell(); return; }
  tell(); await arm();
}
/** Links this Chrome to the relay without any tab: Mo then opens the page it is asked for. */
async function arm() {
  if (!all || resting || share || starting || !viewer) return;
  clearTimeout(again);
  const mine = share = newShare();
  try { tell(); await link(mine); if (share !== mine) return; alive(mine); tries = 0; ended = ""; sendState(); tell(); } catch (e) {
    if (share !== mine) return;
    await end("refused", e instanceof GuardError ? e.message : undefined);
    again = setTimeout(() => void arm(), Math.min(60_000, 5_000 * 2 ** tries++));
  }
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** The address of a tab, only readable on the sites of the manifest. */
const whereIs = async (tabId) => { const tab = await chrome.tabs.get(tabId).catch(() => null); return tab ? { url: tab.url ?? "", loading: tab.status !== "complete" } : null; };
/** A page of the list opened for Mo: the person's own tab if it is already there, as it is; else a new one. */
async function openPage(s, raw, byPerson = false) {
  if (!all) throw new GuardError("notab", "Aucun onglet n'est partagé.");
  if (!byPerson && Date.now() < s.quiet) throw new GuardError("human", "La personne vient d'arrêter Mo dans son Chrome : ne rouvre rien, dis-le-lui en une phrase.");
  const url = openAddress(raw);
  if (!url) throw new GuardError("site", SITE_REFUSAL.site);
  if (s.opening) throw new GuardError("busy", "Une page est déjà en train de s'ouvrir.");
  s.opening = true; ended = "";
  try {
    if (s.driver) await letGo(s);
    const want = new URL(url);
    const there = want.search || want.hash ? [] : (await chrome.tabs.query({ url: `https://${want.hostname}/*` })).filter((t) => { if (t.incognito || !siteVerdict(t.url).ok) return false; const p = new URL(t.url).pathname; return want.pathname === "/" || p === want.pathname || p.startsWith(want.pathname.replace(/\/?$/, "/")); });
    there.sort((a, b) => Number(b.id === s.opened) - Number(a.id === s.opened) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
    let id = there[0]?.id;
    // In front while it loads: Chrome does not draw a tab that was never shown.
    if (id !== undefined) await showTab(id);
    else {
      const mo = viewer?.sender?.tab?.id === undefined ? null : await chrome.tabs.get(viewer.sender.tab.id).catch(() => null);
      id = (await chrome.tabs.create({ url, active: true, ...(mo ? { windowId: mo.windowId, index: mo.index + 1 } : {}) })).id;
      s.opened = id;
    }
    let at = null;
    for (let i = 0; i < 50; i++) {
      at = await whereIs(id);
      if (!at) throw new GuardError("closed", WHY.tab);
      if (at.url && !at.loading) break;
      if (i > 24 && siteVerdict(at.url).ok) break; // a page that never ends loading is there all the same
      await pause(300);
    }
    if (share !== s) throw new GuardError("closed", ended || WHY.link);
    const site = siteVerdict(at.url);
    // Left in front of the person: it is for them to sign in.
    if (!site.ok) throw new GuardError("site", !at.url || site.why === "login" ? "La page demande une connexion. Connecte-toi dans l'onglet que Mo vient d'ouvrir, puis redemande." : SITE_REFUSAL[site.why]);
    await take(s, id);
    s.entries = [{ text: `Mo a ouvert ${site.name}`, at: Date.now() }, ...s.entries].slice(0, 20);
    sendState(); tell();
    await backToMo();
  } finally { s.opening = false; }
}
/** The tab is released; the link stays. */
async function letGo(s, gone = false) {
  const { driver, tabId } = s; if (!driver) return;
  s.driver = null; s.tabId = null; badge(false);
  if (gone) driver.gone(); else { await driver.stop().catch(() => undefined); await chrome.debugger.detach({ tabId }).catch(() => undefined); }
}
/** The sharing of the tab is over: the whole Chrome stays linked if the person said so, else everything ends. */
async function stopTab(reason) {
  const s = share; if (!s) return;
  if (!all || !s.live) { await end(reason); return; }
  ended = WHY[reason] || "";
  // Nothing opens again for a moment: the request under way must not undo the stop.
  if (reason === "person" || reason === "banner") s.quiet = Date.now() + 20_000;
  await letGo(s, reason === "tab" || reason === "banner");
  sendState(); tell();
}
/** Chrome let the tab go although it is still open (another extension put its own frame in the page): taken again, twice at most. */
async function lostTab(s, tabId) {
  const open = await whereIs(tabId);
  if (share !== s || s.tabId !== tabId) return;
  if (!open) { await stopTab("tab"); return; }
  if (!s.live) { await end("extension"); return; }
  s.losses = [...s.losses.filter((t) => Date.now() - t < 60_000), Date.now()];
  await letGo(s, true); sendState(); tell();
  if (s.losses.length <= 2) {
    await pause(700);
    if (share !== s || s.driver) return;
    try { await take(s, tabId); sendState(); tell(); return; } catch { /* said below */ }
  }
  if (share !== s || s.driver) return;
  if (all) { ended = WHY.extension; tell(); } else await end("extension");
}
/** Is the shared tab the one in front of its window? (its identifier only: no address, no list of tabs) */
async function seen() {
  const s = share; if (!s?.driver) return;
  try { const tab = await chrome.tabs.get(s.tabId); const win = await chrome.windows.get(tab.windowId); s.driver?.setHidden(!tab.active || win.state === "minimized"); } catch { /* closing */ }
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
  if (reason === "replaced") resting = true;
  await letGo(s, reason === "banner" || reason === "tab" || reason === "extension");
  if (all && reason === "link") { clearTimeout(again); again = setTimeout(() => void arm(), 3_000); }
}

chrome.debugger.onEvent.addListener((source, method, params) => { if (share?.driver && source.tabId === share.tabId) share.driver.onEvent(method, params ?? {}, source.sessionId ?? ""); });
chrome.debugger.onDetach.addListener((source, reason) => { if (share?.driver && source.tabId === share.tabId && !source.sessionId) void (reason === "canceled_by_user" ? stopTab("banner") : lostTab(share, source.tabId)); });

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
    case "stop": void stopTab(data.why); return;
    default:
  }
}

// ── The relay ───────────────────────────────────────────────────────────────────────────────────────────
function sendState() {
  const s = share; if (!s?.ws || s.ws.readyState !== 1) return;
  const { url, allowed, why, human } = s.driver?.state() ?? { url: "", allowed: false, why: "site", human: false };
  s.ws.send(JSON.stringify({ t: "state", url, allowed, why, human, all, tab: !!s.driver }));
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
    // Cut from here (the tab was taken away meanwhile): the real reason, not « the server ».
    const fail = () => reject(new GuardError("link", share !== s && ended ? ended : "Le serveur de Mo n'a pas accepté la liaison. Réessaie."));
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
  if (m?.t === "cancel") { if (Number.isInteger(m.id)) s.driver?.cancel(m.id); return; }
  if (m?.t === "allow") { s.driver?.allow(m.id, Number(m.ms)); return; }
  if (m?.t === "revoke") { s.driver?.revoke(); return; }
  if (m?.t !== "do" || !Number.isInteger(m.id) || typeof m.action !== "string") return;
  touch();
  let out;
  try {
    const args = m.args && typeof m.args === "object" ? m.args : {};
    let given = args;
    if (all && m.action === "open" && args.url && (!s.driver || !s.driver.state().allowed)) { await openPage(s, args.url); given = { ...args, url: undefined }; }
    if (!s.driver) throw new GuardError("notab", "Aucune page n'est ouverte : open avec l'adresse de la plateforme.");
    out = { ok: true, result: await s.driver.run(m.action, given, m.id) };
  } catch (e) {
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
chrome.storage.local.get("all").then((v) => { all = v?.all === true; tell(); void arm(); }, () => undefined);
