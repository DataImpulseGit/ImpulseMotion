/**
 * How long do Mo's gestures take in a shared tab? Replayable: a Chromium of
 * this machine, the extension as it is in the repository, the real bridge in
 * this process, a local page that answers like a platform does (a request, then
 * the screen changes). Nothing leaves the machine, no relay is started.
 *
 *   flock /root/mo-v3-work/heavy.lock node scripts/mon-chrome-bench.mjs [--avant <older tree of the repository>] [--modele]
 *
 * --avant   the same gestures with the extension and the bridge of that tree
 *           (git worktree or git archive), for the « before » column;
 * --modele  the fast loop with the real model, on the Claude account of this
 *           host (a few hundred tokens); --voir prints what it writes. Without it the model is a script that
 *           writes at a chosen pace: what is measured is ours, not the model's.
 */
import { createRequire } from "node:module";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; };
const BEFORE = arg("--avant"); const REAL = process.argv.includes("--modele");
const req = createRequire((process.env.ADLIB_NODE_DIR || "/opt/impulsemotion/tools") + "/package.json");
const puppeteer = req("puppeteer-core"); const { WebSocketServer } = req("ws");
const WORK = fs.mkdtempSync(path.join(process.env.E2E_DIR || "/root/snap/chromium/common", "mon-chrome-bench-"));
const SECRET = "b".repeat(32); const USER = "user_bench_1"; const RELAY = "72-62-29-196.sslip.io"; const DISPLAY = ":95"; const ANSWER_MS = 120;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PAGE = `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Campagnes (banc)</title><body style="font:15px sans-serif;margin:16px"><h1 id="t">Campagnes</h1><p id="log">rien</p>
<label>Budget quotidien <input id="budget" value="20"></label> <label>Nom de la campagne <input id="nom" value="Noël 2026"></label> <button id="next">Suivant</button> <button id="pub">Publier</button> <button id="calme">Colonnes</button>
<table>${Array.from({ length: 40 }, (_, i) => `<tr><td>Campagne ${["Noël", "Pâques", "Rentrée", "Soldes"][i % 4]} ${i + 1}</td><td><button>Modifier</button></td></tr>`).join("")}</table>
<script>var n=0;document.getElementById('next').onclick=function(){fetch('/api').then(function(r){return r.text()}).then(function(){document.getElementById('log').textContent='étape '+(++n)})}</script></body></html>`;
const MO = `<!doctype html><meta charset="utf-8"><title>Mo</title><script>window.link=function(id){window.port=chrome.runtime.connect(id,{name:'mo'});port.postMessage({t:'hello',name:'Banc'});port.onMessage.addListener(function(m){if(m.t==='state')window.state=m.state;else if(m.t==='frame')port.postMessage({t:'seen'});else if(m.t==='token?')fetch('/token').then(function(r){return r.json()}).then(function(j){port.postMessage({t:'token',token:j.token,relay:j.relay})})})}</script>`;

/** One browser, one shared tab, with the code of `tree`. */
async function bench(tree, play) {
  const { bridgeAct, handleBridgeUpgrade, mintBridgeToken, EXTENSION_IDS } = await import(path.join(tree, "server/bridge.mjs"));
  const dir = fs.mkdtempSync(path.join(WORK, "run-")); fs.cpSync(path.join(tree, "extension"), path.join(dir, "ext"), { recursive: true });
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=banc", "-keyout", `${dir}/k.pem`, "-out", `${dir}/c.pem`], { stdio: "ignore" });
  const server = https.createServer({ key: fs.readFileSync(`${dir}/k.pem`), cert: fs.readFileSync(`${dir}/c.pem`) }, (q, r) => {
    const host = String(q.headers.host).split(":")[0];
    if (q.url === "/token") { r.end(JSON.stringify({ token: mintBridgeToken(SECRET, USER).token, relay: `wss://${RELAY}/browser/bridge` })); return; }
    if (q.url === "/api") { setTimeout(() => r.end("ok"), ANSWER_MS); return; }
    r.setHeader("Content-Type", "text/html; charset=utf-8"); r.end(host === "impulsemotion.ai" ? MO : PAGE);
  });
  server.on("upgrade", (q, s, h) => handleBridgeUpgrade(q, s, h, [SECRET], WebSocketServer));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await puppeteer.launch({ executablePath: process.env.BROWSER_CHROMIUM || "/usr/bin/chromium-browser", headless: false, defaultViewport: null, userDataDir: path.join(dir, "profile"), enableExtensions: [path.join(dir, "ext")], acceptInsecureCerts: true, env: { ...process.env, DISPLAY },
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--ignore-certificate-errors", "--no-first-run", "--disable-background-networking", "--disable-component-update", "--window-size=1300,900", `--host-resolver-rules=MAP * 127.0.0.1:${server.address().port}`] });
  try {
    const id = EXTENSION_IDS[0]; await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().includes(id), { timeout: 20_000 });
    const mo = (await browser.pages())[0]; await mo.goto("https://impulsemotion.ai/mo"); await mo.evaluate((x) => link(x), id);
    const ads = await browser.newPage(); await ads.goto("https://ads.google.com/aw/campaigns"); await ads.bringToFront();
    const cdp = await browser.target().createCDPSession(); const { targetInfos } = await cdp.send("Target.getTargets", { filter: [{ type: "tab" }, { type: "page" }] });
    const popup = browser.waitForTarget((t) => t.url().endsWith("/popup.html"), { timeout: 10_000 });
    await cdp.send("Extensions.triggerAction", { id, targetId: (targetInfos.find((t) => t.type === "tab" && t.url === ads.url()) ?? targetInfos.find((t) => t.url === ads.url())).targetId });
    const p = await (await popup).asPage(); await p.waitForFunction(() => document.getElementById("text").textContent !== ""); await p.click("#main");
    await mo.waitForFunction(() => window.state?.phase === "live", { timeout: 20_000 }); await ads.bringToFront(); await sleep(1500);
    return await play({ act: (a, x, o) => bridgeAct(USER, a, x, o), ads });
  } finally { await browser.close().catch(() => undefined); server.close(); server.closeAllConnections?.(); }
}
const median = (l) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)];
const timed = async (n, fn) => { const l = []; for (let i = 0; i < n; i++) { const t = performance.now(); await fn(i); l.push(performance.now() - t); await sleep(250); } return Math.round(median(l)); };

/** The gestures as Mo's ordinary path makes them (by index, a relevé back each time). */
async function gestures({ act, ads }) {
  let snap = await act("snapshot"); const idx = (re) => snap.elements.findIndex((l) => re.test(l)); const out = {};
  out["clic, la page répond en 120 ms"] = await timed(7, async () => { snap = await act("click", { index: idx(/« Suivant »/) }); });
  const steps = await ads.evaluate(() => document.getElementById("log").textContent); if (steps !== "étape 7") throw new Error(`clics perdus : ${steps}`);
  if (!snap.page.includes("étape 7")) throw new Error("le relevé rendu ne montre pas la réponse de la page");
  out["clic sans effet visible"] = await timed(5, async () => { snap = await act("click", { index: idx(/« Colonnes »/) }); });
  out["saisie d'un champ"] = await timed(5, async (i) => { snap = await act("type", { index: idx(/Budget quotidien/), text: String(50 + i), replace: true }); });
  out["touche Tab"] = await timed(5, async () => { snap = await act("press", { key: "Tab" }); });
  out["défilement"] = await timed(5, async (i) => { snap = await act("scroll", { dy: i % 2 ? -300 : 300 }); });
  out["ouverture d'une page"] = await timed(3, async (i) => { snap = await act("open", { url: `https://ads.google.com/aw/campaigns?n=${i}` }); });
  return out;
}

/** The fast loop on the same tab: « mets 50 € de budget », four orders. */
async function fast({ act, ads }) {
  const { runPilot } = await import(path.join(ROOT, "server/pilot-loop.mjs")); const { PageText } = await import(path.join(ROOT, "server/pilot-page.mjs"));
  let model; let leave = () => undefined;
  if (REAL) {
    const pool = await import(path.join(ROOT, "server/sessions.mjs")); const { createPilotModel } = await import(path.join(ROOT, "server/pilot-model.mjs"));
    const cwd = path.join(WORK, "cwd"); fs.mkdirSync(cwd, { recursive: true });
    model = createPilotModel({ userId: USER, pool, accounts: { pick: () => "host", ok: () => true, refused: () => false, spawn: () => ({ cwd, env: { ...process.env, MAX_THINKING_TOKENS: "0" }, stdio: ["pipe", "pipe", "pipe"] }) } });
    const t = performance.now(); await model.prewarm(); console.log(`préchauffage du modèle : ${Math.round(performance.now() - t)} ms`); leave = () => pool.evictAll("banc");
  } else {
    // First word after 600 ms, then a line every 60 ms: the pace seen on this host with a warm session.
    model = { begin: () => undefined, ask: async (prompt, { onText, signal }) => {
      const n = (re) => re.exec(prompt)?.[1]; const b = n(/#(\d+) [^\n]*« Budget quotidien »/), s = n(/#(\d+) button « Suivant »/);
      await sleep(600); for (const l of [`type #${b} "50"\n`, "press Tab\n", `click #${s}\n`, 'done "Le budget affiche 50."\n']) { if (signal.aborted) return { ended: false }; onText(l); await sleep(60); }
      return { ended: true };
    } };
  }
  // The page is ours and holds nothing: what the model writes may be read here.
  if (process.argv.includes("--voir")) { const ask = model.ask; model = { ...model, ask: (prompt, o) => { let out = ""; return ask(prompt, { ...o, onText: (t) => { out += t; o.onText(t); } }).then((r) => { console.log(`\n> ${prompt.split("\nPage : ")[0].slice(0, 700)}\n< ${out.replace(/\n/g, "\n< ")}`); return r; }); } }; }
  const runs = []; const page = new PageText(); await act("look", {});
  const REQUESTS = REAL ? ["mets le budget quotidien à 50", "mets le budget quotidien à 75 puis clique sur Suivant", "renomme la campagne en Pâques 2027", "descends un peu", "mets le budget quotidien à 50 puis clique sur Suivant"] : Array(5).fill("mets 50 de budget puis suivant");
  for (const request of REQUESTS) {
    await ads.evaluate(() => { document.getElementById("budget").value = "20"; scrollTo(0, 0); }); await sleep(900);
    page.restart(); model.begin(); const played = []; const t0 = performance.now();
    const r = await runPilot({ request, page, model, tab: { look: (o) => act("look", o ?? {}), act: async (a, x, guard) => { const s = performance.now(); const v = await act(a, x, { guard }); played.push([s - t0, performance.now() - t0]); return v; }, shot: async () => null, blocked: () => null } });
    const total = Math.round(performance.now() - t0); const gaps = played.slice(1).map(([s], i) => Math.round(s - played[i][1]));
    runs.push({ request: REAL ? request : undefined, fin: r.outcome, dit: REAL ? r.text.slice(0, 90) : undefined, tours: r.turns, "1re action partie": Math.round(played[0]?.[0] ?? -1), "entre deux ordres": gaps.length ? Math.max(...gaps) : null, "durée d'un ordre": played.length ? Math.round(median(played.map(([s, e]) => e - s))) : null, total });
    await model.settled?.();
  }
  leave(); console.table(runs);
}

const xvfb = spawn("/usr/bin/Xvfb", [DISPLAY, "-screen", "0", "1400x950x24", "-nolisten", "tcp"], { stdio: "ignore" }); await sleep(800);
let code = 0;
try {
  const before = BEFORE ? await bench(path.resolve(BEFORE), gestures) : null;
  const after = await bench(ROOT, async (b) => { const g = await gestures(b); await fast(b); return g; });
  console.table(Object.fromEntries(Object.entries(after).map(([k, v]) => [k, before ? { "avant (ms)": before[k], "après (ms)": v } : { "après (ms)": v }])));
} catch (e) { code = 1; console.error(e); } finally { xvfb.kill("SIGTERM"); fs.rmSync(WORK, { recursive: true, force: true }); }
process.exit(code);
