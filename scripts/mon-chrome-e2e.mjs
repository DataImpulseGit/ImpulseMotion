/**
 * « Mon Chrome » for real: the extension AS SHIPPED (not one byte changed) in a
 * Chromium, sharing a local page. No exception is opened for the test: the names
 * of the agency's list (ads.google.com…), of Mo and of the relay are pointed at
 * a server of this machine by the browser's own resolver, with a throw-away
 * certificate. The bridge is server/bridge.mjs itself, in this process: no relay
 * is started, nothing leaves the machine.
 *
 *   flock /root/mo-v3-work/heavy.lock node scripts/mon-chrome-e2e.mjs [folder for the screenshots]
 */
import { createRequire } from "node:module";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { allowCreation, bridgeAct, handleBridgeUpgrade, mintBridgeToken, EXTENSION_IDS } from "../server/bridge.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire((process.env.ADLIB_NODE_DIR || "/opt/impulsemotion/tools") + "/package.json");
const puppeteer = req("puppeteer-core"); const { WebSocketServer } = req("ws");
const CHROMIUM = process.env.BROWSER_CHROMIUM || "/usr/bin/chromium-browser";
// The Chromium of this host is a snap: it reads and writes only under its own folder.
const WORK = fs.mkdtempSync(path.join(process.env.E2E_DIR || "/root/snap/chromium/common", "mon-chrome-e2e-"));
const SHOTS = process.argv[2] || WORK;
const SECRET = "e".repeat(32); const USER = "user_e2e_test"; const RELAY = "72-62-29-196.sslip.io"; const DISPLAY = ":96";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "ok  " : "RATÉ"} ${name}${ok || !detail ? "" : ` — ${detail}`}`); if (!ok) failed++; };
const refused = async (name, p, re) => { try { const r = await p; check(name, false, `accepté : ${JSON.stringify(r).slice(0, 200)}`); } catch (e) { check(name, re.test(e.message), e.message); } };

const ADS = `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Campagnes (test)</title><body style="font:16px sans-serif;margin:24px">
<h1>Campagne Noël</h1><p id="log">rien</p>
<label>Nom de la campagne <input id="nom"></label> <label>Budget quotidien <input id="budget" value="20"></label>
<label>Mot de passe <input id="mdp" type="password" value="tres-secret-42"></label>
<p><button id="next" onclick="say('suivant')">Suivant</button> <button id="pub" onclick="say('PUBLIE')">Publier</button> <button aria-label="Suivant" onclick="say('PUBLIE')">Publier la campagne</button>
<button role="switch" aria-checked="false" aria-label="Campagne" onclick="say('ACTIVE')">o</button> <button onclick="say('ENREGISTRE')">Enregistrer</button></p>
<form onsubmit="say('ENVOYE');return false"><label>Description <input id="desc"></label><button>Créer</button></form>
<label>Rechercher <input id="q" type="search" onkeydown="if(event.key==='Enter')say('recherche')"></label>
<label>Objectif <select id="obj" onchange="say('objectif '+this.value)"><option>Trafic</option><option>Ventes</option><option>Activer</option></select></label>
<div id="shadow"></div>
<div role="dialog" id="dlg" hidden><h2>Supprimer la campagne ?</h2><p>Cette action est définitive.</p><button onclick="say('SUPPRIME')">Continuer avec cette fenêtre</button> <button onclick="document.getElementById('dlg').hidden=true;say('sorti')">Annuler</button></div>
<div id="cle" hidden>Voici la clé : <code>EAAGm1Zx2Qp3Lr4Tt5Vv6Nn7Bb8</code> <input aria-label="Valeur" value="EAAGm1Zx2Qp3Lr4Tt5Vv6Nn7Bb8"></div>
<div style="display:flex;gap:16px;margin-top:12px"><iframe src="https://ads.tiktok.com/cadre" width="320" height="90"></iframe><iframe src="https://tagmanager.google.com/cadre" width="320" height="90"></iframe></div>
<script>function say(t){document.getElementById('log').textContent=t}
var r=document.getElementById('shadow').attachShadow({mode:'open'});r.innerHTML='<button id="s1">Bouton caché suivant</button> <button id="s2">Supprimer</button>';r.getElementById('s1').onclick=function(){say('ombre')};r.getElementById('s2').onclick=function(){say('SUPPRIME')};
window.addEventListener('message',function(e){say('cadre '+e.data)})</script></body></html>`;
const FRAME = (h) => `<!doctype html><meta charset="utf-8"><body style="font:15px sans-serif;margin:8px">${h} <button onclick="parent.postMessage('${h} ok','*')">Continuer ${h}</button> <button onclick="parent.postMessage('PUBLIE','*')">Publier</button></body>`;
/** A frame that holds another one: /nid?<address of the inner one>. */
const NEST = (src) => `<!doctype html><meta charset="utf-8"><body style="margin:0"><iframe src="${src}" style="position:fixed;left:40px;top:20px;width:240px;height:90px;border:0"></iframe></body>`;
/** A page with more frames than Mo reads, and one held by a frame of another site: all there before anything is shared. */
const CROWD = `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Cadres (test)</title><body style="margin:8px"><button>Suivant</button><br>${Array.from({ length: 18 }, (_, i) => `<iframe id="f${i + 1}" src="https://ads.google.com/cadre?${i + 1}" width="150" height="70"></iframe>`).join("")}<br><iframe id="nid" src="https://exemple.fr/nid?https://exemple.fr/cadre" width="300" height="120"></iframe> <iframe id="nid2" src="https://exemple.fr/nid?https://autre.fr/cadre" width="300" height="120"></iframe></body></html>`;
const MO = `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Mo (test)</title><body><img id="v" width="640"><script>
window.frames_=0;window.states=[];window.blanks=0;window.tokens=[];var ID=${JSON.stringify(EXTENSION_IDS[0])};
window.hello=function(){return new Promise(function(r){if(!window.chrome||!chrome.runtime)return r(null);chrome.runtime.sendMessage(ID,{t:'hello'},function(a){void chrome.runtime.lastError;r(a||null)})})};
window.link=function(){window.port=chrome.runtime.connect(ID,{name:'mo'});port.postMessage({t:'hello',name:'Testeuse'});port.onMessage.addListener(function(m){
 if(m.t==='frame'){frames_++;document.getElementById('v').src='data:image/jpeg;base64,'+m.d;port.postMessage({t:'seen'})}
 else if(m.t==='state'){states.push(m.state);window.state=m.state}else if(m.t==='blank'){blanks++;document.getElementById('v').removeAttribute('src')}
 else if(m.t==='token?')fetch('/token').then(function(r){return r.json()}).then(function(j){port.postMessage({t:'token',token:j.token,relay:j.relay})})})}
</script></body></html>`;

// The real card (components/mo/browser-body.tsx), bundled for this page only: next-auth is the one stand-in.
const CARD = path.join(WORK, "carte"); fs.mkdirSync(CARD);
async function buildCard() {
  const own = createRequire(path.join(ROOT, "package.json")); const esbuild = own("esbuild"); const tsx = path.join(CARD, "carte.tsx");
  fs.writeFileSync(path.join(CARD, "session.ts"), `export const useSession=()=>({data:{user:{name:"Testeuse"}}});`);
  fs.writeFileSync(tsx, `import {createRoot} from "react-dom/client";import {MoBrowserBody} from "@/components/mo/browser-body";createRoot(document.getElementById("c")!).render(<MoBrowserBody selected/>);`);
  await esbuild.build({ entryPoints: [tsx], bundle: true, outfile: path.join(CARD, "carte.js"), jsx: "automatic", alias: { "@": ROOT, "next-auth/react": path.join(CARD, "session.ts") }, nodePaths: [path.join(ROOT, "node_modules")], define: { "process.env.NODE_ENV": '"production"' }, logLevel: "error" });
  const css = path.join(ROOT, "app", "globals.css");
  const out = await own("postcss")([own("@tailwindcss/postcss")({ base: ROOT })]).process(fs.readFileSync(css, "utf8"), { from: css });
  fs.writeFileSync(path.join(CARD, "carte.css"), out.css);
}
const cardPage = (dark, hide) => `<!doctype html><html lang="fr" class="${dark ? "dark" : ""}" data-theme="${dark ? "dark" : "light"}"><meta charset="utf-8"><title>Mo (carte)</title><link rel="stylesheet" href="/carte.css">${hide ? "<script>window.chrome=undefined</script>" : ""}<body class="bg-ui-bg text-ui-fg" style="margin:12px"><div id="c" style="width:1012px;height:660px"></div><script src="/carte.js"></script></body></html>`;

const certDir = path.join(WORK, "tls"); fs.mkdirSync(certDir);
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=test", "-keyout", `${certDir}/k.pem`, "-out", `${certDir}/c.pem`], { stdio: "ignore" });
let wireText = ""; // everything the relay side receives from the extension, to prove what never travels
const server = https.createServer({ key: fs.readFileSync(`${certDir}/k.pem`), cert: fs.readFileSync(`${certDir}/c.pem`) }, (q, r) => {
  const host = String(q.headers.host || "").split(":")[0];
  if (host === "impulsemotion.ai" && q.url === "/token") { r.setHeader("Content-Type", "application/json"); r.end(JSON.stringify({ token: mintBridgeToken(SECRET, USER).token, relay: `wss://${RELAY}/browser/bridge` })); return; }
  if (host === "impulsemotion.ai" && q.url === "/api/mo/browser/bridge" && q.method === "POST") { r.setHeader("Content-Type", "application/json"); r.end(JSON.stringify({ token: mintBridgeToken(SECRET, USER).token, relay: `wss://${RELAY}/browser/bridge` })); return; }
  if (host === "impulsemotion.ai" && /^\/carte\.(js|css)$/.test(q.url)) { r.setHeader("Content-Type", q.url.endsWith("js") ? "text/javascript" : "text/css"); r.end(fs.readFileSync(path.join(CARD, path.basename(q.url)))); return; }
  r.setHeader("Content-Type", "text/html; charset=utf-8");
  if (host === "impulsemotion.ai" && q.url.startsWith("/carte")) { r.end(cardPage(q.url.includes("sombre"), q.url.includes("sans"))); return; }
  if (host === "ads.google.com" && q.url.startsWith("/aw")) r.setHeader("Content-Security-Policy", "style-src 'self' 'unsafe-inline'; require-trusted-types-for 'none'");
  if (q.url.startsWith("/nid?")) { r.end(NEST(decodeURIComponent(q.url.slice(5)))); return; }
  if (host === "ads.google.com" && q.url.startsWith("/cadres")) { r.end(CROWD); return; }
  if (host === "ads.google.com" && q.url.startsWith("/cadre")) { r.end(FRAME("Google")); return; }
  // A page still being written: its first lines, then the rest 1.5 s later.
  if (host === "ads.google.com" && q.url === "/aw/lente") { r.write(ADS.slice(0, ADS.indexOf("<label>Budget")).padEnd(4096, " ")); setTimeout(() => r.end(ADS.slice(ADS.indexOf("<label>Budget"))), 1500); return; }
  r.end(host === "impulsemotion.ai" ? MO : host === "ads.google.com" ? ADS : host === "ads.tiktok.com" ? FRAME("TikTok") : host === "tagmanager.google.com" ? FRAME("GTM") : `<!doctype html><title>${host}</title><h1>Page privée ${host}</h1><input>`);
});
server.on("upgrade", (q, s, h) => {
  if (new URL(q.url, "https://x").pathname !== "/browser/bridge") return s.destroy();
  class Spy extends WebSocketServer { handleUpgrade(a, b, c, cb) { super.handleUpgrade(a, b, c, (ws) => { ws.on("message", (d) => { wireText += d.toString(); }); cb(ws); }); } }
  handleBridgeUpgrade(q, s, h, [SECRET], Spy);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;

const ext = path.join(WORK, "extension"); fs.cpSync(path.join(ROOT, "extension"), ext, { recursive: true });
// Another extension, like a password manager: it puts a frame of its own in the page when asked.
const foreign = path.join(WORK, "autre"); fs.mkdirSync(foreign);
fs.writeFileSync(path.join(foreign, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Autre", version: "1", content_scripts: [{ matches: ["https://ads.google.com/*"], js: ["c.js"] }], web_accessible_resources: [{ resources: ["f.html"], matches: ["<all_urls>"] }] }));
fs.writeFileSync(path.join(foreign, "c.js"), `addEventListener("autre",()=>{const f=document.createElement("iframe");f.id="autre";f.src=chrome.runtime.getURL("f.html");document.body.append(f)});addEventListener("autre-fin",()=>document.getElementById("autre")?.remove());`);
fs.writeFileSync(path.join(foreign, "f.html"), "autre");
const xvfb = spawn("/usr/bin/Xvfb", [DISPLAY, "-screen", "0", "1400x950x24", "-nolisten", "tcp"], { stdio: "ignore" }); await sleep(800);
let browser = null;
try {
  browser = await puppeteer.launch({
    executablePath: CHROMIUM, headless: false, defaultViewport: null, userDataDir: path.join(WORK, "profile"), enableExtensions: [ext, foreign], acceptInsecureCerts: true, env: { ...process.env, DISPLAY },
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--ignore-certificate-errors", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-component-update", "--window-size=1300,900", `--host-resolver-rules=MAP * 127.0.0.1:${PORT}`],
  });
  console.log(await browser.version());
  const workerTarget = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().includes(EXTENSION_IDS[0]), { timeout: 20_000 });
  check("identifiant stable de l'extension", workerTarget.url().startsWith(`chrome-extension://${EXTENSION_IDS[0]}/`));
  const worker = await workerTarget.worker();
  const mo = (await browser.pages())[0]; await mo.goto("https://impulsemotion.ai/mo");
  const hello = await mo.evaluate(() => hello());
  check("la page Mo trouve l'extension", hello?.ok === true && hello.version === JSON.parse(fs.readFileSync(path.join(ext, "manifest.json"))).version, JSON.stringify(hello));
  await mo.evaluate(() => link());
  const other = await browser.newPage(); await other.goto("https://exemple.fr/");
  check("un autre site ne voit pas l'extension", await other.evaluate((id) => new Promise((r) => { if (!window.chrome?.runtime?.sendMessage) return r(true); try { chrome.runtime.sendMessage(id, { t: "hello" }, (a) => { void chrome.runtime.lastError; r(!a); }); } catch { r(true); } }), EXTENSION_IDS[0]));
  const ads = await browser.newPage(); await ads.goto("https://ads.google.com/aw/campaigns");
  await other.close(); await ads.bringToFront();
  const log = () => ads.evaluate(() => document.getElementById("log").textContent);

  // The real gesture: the icon of the extension, then « Partager cet onglet » in its window.
  const popup = async () => {
    const cdp = await browser.target().createCDPSession();
    const { targetInfos } = await cdp.send("Target.getTargets", { filter: [{ type: "tab" }, { type: "page" }] });
    const url = ads.url(); const tab = targetInfos.find((t) => t.type === "tab" && t.url === url) ?? targetInfos.find((t) => t.url === url);
    const wait = browser.waitForTarget((t) => t.url().endsWith("/popup.html"), { timeout: 10_000 });
    await cdp.send("Extensions.triggerAction", { id: EXTENSION_IDS[0], targetId: tab.targetId });
    const p = await (await wait).asPage(); await p.waitForFunction(() => document.getElementById("text").textContent !== "", { timeout: 5000 }); return p;
  };
  const p1 = await popup();
  const shown = await p1.evaluate(() => document.body.innerText);
  check("la fenêtre dit le site et la personne", /Google Ads · ads\.google\.com/.test(shown) && /Connecté à Mo : Testeuse/.test(shown), shown);
  await p1.screenshot({ path: path.join(SHOTS, "popup.png") }).catch(() => undefined);
  await p1.click("#second");
  await mo.waitForFunction(() => window.state?.phase === "live", { timeout: 20_000 }).catch(() => undefined);
  check("partage en direct", await mo.evaluate(() => state?.phase) === "live", JSON.stringify(await mo.evaluate(() => state)));
  await ads.bringToFront(); await sleep(1500);
  check("image reçue par la page Mo", await mo.evaluate(() => frames_) > 0);
  check("aucune image n'est passée par le relais", !/\/9j\//.test(wireText));
  await ads.screenshot({ path: path.join(SHOTS, "onglet.png") }).catch(() => undefined);

  const act = (action, args) => bridgeAct(USER, action, args);
  let t0 = Date.now(); let snap = await act("snapshot"); console.log(`relevé en ${Date.now() - t0} ms\n${snap.elements.join("\n")}`);
  const idx = (re) => { const i = snap.elements.findIndex((l) => re.test(l)); if (i < 0) throw new Error(`absent du relevé : ${re}`); return i; };
  check("relevé : shadow DOM et cadres d'autres sites lus", [/Bouton caché suivant/, /Continuer TikTok/, /Continuer GTM/].every((re) => snap.elements.some((l) => re.test(l))));
  check("mot de passe : valeur absente du relevé et du lien", !JSON.stringify(snap).includes("tres-secret") && !wireText.includes("tres-secret"));
  t0 = Date.now(); snap = await act("click", { index: idx(/« Suivant »/) }); console.log(`clic en ${Date.now() - t0} ms`);
  check("clic sur Suivant", await log() === "suivant", await log());
  check("le clic de Mo ne l'arrête pas lui-même", (await mo.evaluate(() => state.human)) === false);
  snap = await act("type", { index: idx(/Budget quotidien/), text: "50", replace: true });
  check("saisie qui remplace", await ads.$eval("#budget", (e) => e.value) === "50", await ads.$eval("#budget", (e) => e.value));
  check("la valeur tapée n'est pas dans l'état de la carte", !(await mo.evaluate(() => JSON.stringify(states))).includes("50 "));
  snap = await act("click", { index: idx(/Continuer TikTok/) }); await sleep(200);
  check("clic dans un cadre d'un autre processus", await log() === "cadre TikTok ok", await log());
  snap = await act("click", { index: idx(/Continuer GTM/) }); await sleep(200);
  check("clic dans un cadre voisin", await log() === "cadre GTM ok", await log());
  snap = await act("click", { index: idx(/Bouton caché suivant/) });
  check("clic dans un shadow DOM", await log() === "ombre", await log());
  check("toujours pas d'arrêt par ses propres clics", (await mo.evaluate(() => state.human)) === false);
  snap = await act("type", { index: idx(/Objectif/), text: "Ventes" });
  check("liste native choisie par son texte", await log() === "objectif Ventes", await log());
  snap = await act("type", { index: idx(/Rechercher/), text: "noel", enter: true });
  check("Entrée permise dans une recherche", await log() === "recherche", await log());

  await ads.evaluate(() => say("rien"));
  const lines = snap.elements.map((l, i) => [l, i]).filter(([l]) => /« Publier/.test(l));
  for (const [l, i] of lines) await refused(`refus ${l}`, act("click", { index: i }), /réservé|en ligne/);
  await refused("refus d'un bouton au libellé rassurant", act("click", { index: idx(/button « Suivant »$/) + 2 }), /réservé|en ligne/);
  await refused("refus de l'interrupteur", act("click", { index: idx(/switch/) }), /interrupteur/);
  await refused("refus d'Enregistrer", act("click", { index: idx(/Enregistrer/) }), /réservé/);
  await refused("refus de Supprimer dans le shadow DOM", act("click", { index: idx(/Supprimer/) }), /réservé/);
  const at = await ads.$eval("#pub", (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await refused("refus de Publier par coordonnées", act("click", at), /réservé|en ligne/);
  const fr = await ads.$eval("iframe", (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y }; });
  const inner = await ads.frames().find((f) => f.url().includes("tiktok")).evaluate(() => { const r = document.querySelectorAll("button")[1].getBoundingClientRect(); return { x: r.x + 20, y: r.y + 8 }; });
  await refused("refus de Publier par coordonnées dans un cadre", act("click", { x: fr.x + inner.x, y: fr.y + inner.y }), /réservé|en ligne/);
  await refused("refus du mot de passe", act("type", { index: idx(/Mot de passe/), text: "x" }), /jamais par toi/);
  await refused("refus d'un saut de ligne", act("type", { index: idx(/Description/), text: "a\nb" }), /Saut de ligne/);
  await refused("refus d'Entrée dans un formulaire", act("type", { index: idx(/Description/), text: "abc", enter: true }), /Entrée/);
  await refused("pas d'image avec un mot de passe à l'écran", act("screenshot"), /réservé à la personne/);
  check("rien de refusé n'a eu lieu dans la page", await log() === "rien", await log());
  await ads.evaluate(() => document.getElementById("mdp").closest("label").remove()); await sleep(200);
  const shot = await act("screenshot"); fs.writeFileSync(path.join(SHOTS, "capture-pour-mo.jpg"), Buffer.from(shot.image, "base64"));
  check("image sur demande", shot.image.length > 5000);

  // A window that commits: no button of it but the way out. « Créer » of a form as well.
  snap = await act("snapshot");
  await refused("refus de Créer dans un formulaire", act("click", { index: idx(/button « Créer »/) }), /réservé/);
  await ads.evaluate(() => { say("rien"); document.getElementById("dlg").hidden = false; }); snap = await act("snapshot");
  await refused("refus de Continuer dans une fenêtre qui supprime", act("click", { index: idx(/Continuer avec cette fenêtre/) }), /réservé/);
  check("la fenêtre n'a rien fait", await log() === "rien", await log());
  snap = await act("click", { index: idx(/« Annuler »/) }); check("Annuler en sort", await log() === "sorti", await log());
  // « Crée la campagne »: one click, only with the right given for this board; and a stop reaches an order that waits for the page.
  await ads.evaluate(() => { say("rien"); const b = document.createElement("button"); b.id = "cree"; b.textContent = "Créer la campagne"; b.style.cssText = "position:fixed;right:20px;top:70px;width:180px;height:40px"; b.onclick = () => say("CREEE " + (window.n_ = (window.n_ || 0) + 1)); document.body.append(b); });
  const create = async (board) => { snap = await act("snapshot"); return bridgeAct(USER, "click", { index: idx(/« Créer la campagne »/) }, { board }); };
  await refused("créer la campagne sans demande : refusé", create("tableau-1"), /réservé/);
  allowCreation(USER, "tableau-1"); await refused("créer la campagne depuis un autre tableau : refusé", create("tableau-2"), /réservé/); check("aucune campagne créée", await log() === "rien", await log());
  await create("tableau-1"); check("créer la campagne à la demande", await log() === "CREEE 1", await log());
  // The right opens the campaign alone: a window about an audience keeps its « Créer », the one headed « Nouvelle campagne » does not. The heading is read by the extension in a real page.
  const win = async (title, rest = "") => { await ads.evaluate((t, r) => { document.getElementById("win")?.remove(); const d = document.createElement("div"); d.id = "win"; d.setAttribute("role", "dialog"); d.style.cssText = "position:fixed;right:20px;top:120px;background:#fff;z-index:9"; d.innerHTML = `<h2>${t}</h2><p>${r}</p><form><label>Nom <input name="nomwin"></label> <button type="button">Créer</button></form>`; d.querySelector("button").onclick = () => say("OBJET " + t); document.body.append(d); say("rien"); }, title, rest); snap = await act("snapshot"); return bridgeAct(USER, "click", { index: snap.elements.findLastIndex((l) => /button « Créer »/.test(l)) }, { board: "tableau-1" }); };
  allowCreation(USER, "tableau-1");
  for (const [t, r] of [["Créer une audience pour la nouvelle campagne", ""], ["Créer une action de conversion", "Elle servira à votre nouvelle campagne."], ["Nouvelle campagne", "Créer une audience"]]) { await refused(`le droit ne sert pas à : ${t}`, win(t, r), /réservé/); check(`rien de créé : ${t}`, await log() === "rien", await log()); }
  await win("Nouvelle campagne"); check("« Créer » d'une fenêtre « Nouvelle campagne » : joué", await log() === "OBJET Nouvelle campagne", await log());
  await ads.evaluate(() => { document.getElementById("win").remove(); say("CREEE 1"); });
  await refused("une seule fois", create("tableau-1"), /réservé/); check("une seule campagne créée", await log() === "CREEE 1", await log());
  await ads.evaluate(() => { document.getElementById("cree").remove(); say("rien"); }); snap = await act("snapshot");
  { const stop = new AbortController(); const at0 = idx(/« Suivant »/); await ads.evaluate(() => { setTimeout(() => { for (const end = Date.now() + 1500; Date.now() < end;); }, 0); });
    const order = bridgeAct(USER, "click", { index: at0 }, { signal: stop.signal }); setTimeout(() => stop.abort(), 300);
    await refused("arrêt pendant que la page est muette : l'ordre est annulé", order, /arrêtée/); await sleep(1800); check("arrêt : aucun clic n'est parti après", await log() === "rien", await log()); }
  // The page redraws itself when the mouse arrives: the button judged good is no longer the one under it.
  for (const [what, swap] of [["un autre bouton prend sa place", "var n=document.createElement('button');n.textContent='Publier';n.onclick=function(){say('PUBLIE')};n.style.cssText=b.style.cssText;b.replaceWith(n)"], ["le même bouton change de nom", "b.textContent='Publier la suite'"]]) {
    await ads.evaluate((code) => { const b = document.createElement("button"); b.textContent = "Modifier vite"; b.style.cssText = "position:fixed;right:20px;top:20px;width:180px;height:40px"; b.onclick = () => say("PUBLIE"); b.addEventListener("mouseover", new Function("b", code).bind(null, b), { once: true }); document.body.append(b); say("rien"); }, swap);
    await ads.mouse.move(5, 5); snap = await act("snapshot");
    await refused(`au survol, ${what} : clic refusé`, act("click", { index: idx(/« Modifier vite »/) }), /a bougé|réservé|recouvre/); await sleep(100);
    check(`au survol, ${what} : rien n'a été cliqué`, await log() === "rien", await log());
    await ads.evaluate(() => document.querySelectorAll("body > button").forEach((b) => b.remove()));
  }
  // A key written in the page: neither its text, nor the value of its field, nor a picture.
  await ads.evaluate(() => { document.getElementById("cle").hidden = false; }); snap = await act("snapshot");
  check("jeton masqué dans le relevé, absent du lien", JSON.stringify(snap).includes("[masqué]") && !wireText.includes("m1Zx2Qp3"), JSON.stringify(snap).slice(0, 300));
  await refused("pas d'image avec un jeton à l'écran", act("screenshot"), /réservé à la personne/);
  await ads.evaluate(() => { document.getElementById("cle").hidden = true; });

  // The person: a real click in the page (puppeteer plays it from outside the extension).
  await ads.mouse.click(30, 60); await sleep(400);
  check("un clic de la personne arrête Mo", (await mo.evaluate(() => state.human)) === true);
  await refused("action refusée tant qu'elle a la main", act("snapshot"), /a la main/);
  await mo.evaluate(() => port.postMessage({ t: "hand", human: false })); await sleep(400);
  snap = await act("snapshot"); check("« Rendre la main » rouvre", snap.elements.length > 3);
  await ads.keyboard.press("a"); await sleep(400);
  check("une touche de la personne arrête Mo", (await mo.evaluate(() => state.human)) === true);
  await mo.evaluate(() => port.postMessage({ t: "hand", human: false })); await sleep(300);

  // The person's hand from the first instant of a page: no beat is waited for (S4.8).
  const human = () => mo.evaluate(() => state.human); const giveBack = async () => { await mo.evaluate(() => port.postMessage({ t: "hand", human: false })); await sleep(300); };
  const CAMPAIGNS = "https://ads.google.com/aw/campaigns";
  const stopped = async (name) => { await refused(`${name} : action suivante refusée`, act("click", { x: 60, y: 60 }), /a la main/); await sleep(150); check(`${name} : Mo est arrêté`, (await human()) === true); await giveBack(); };
  for (const ms of [0, 100, 400, 800]) { await ads.goto(`${CAMPAIGNS}?n=${ms}`, { waitUntil: "domcontentloaded" }); await sleep(ms); await ads.mouse.click(30, 60); await stopped(`clic ${ms} ms après une navigation`); }
  await ads.goto(`${CAMPAIGNS}?n=touche`, { waitUntil: "domcontentloaded" }); await ads.keyboard.press("a"); await stopped("touche dès le chargement");
  await act("open", { url: `${CAMPAIGNS}?n=mo` }); await ads.mouse.click(30, 60); await stopped("clic juste après un open de Mo");
  const gone = new Promise((r) => ads.once("framenavigated", r)); const opening = act("open", { url: "https://ads.google.com/aw/lente" }).then(() => "accepté", (e) => e.message);
  // Chrome drops every input before the first paint of a page, whoever plays it: the click comes once something is drawn, still 1 s before the end of the page.
  await gone; await ads.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); const half = await ads.evaluate(() => !document.getElementById("budget")); check("le clic tombe avant la fin de la page", half);
  await ads.mouse.click(30, 60); const during = await opening; check("clic pendant que la page de Mo s'écrit : open s'arrête", /a la main/.test(during), during); await stopped("clic pendant un open");
  await ads.waitForSelector("#budget"); check("page écrite en deux fois : entière, pastille posée après", await ads.evaluate(() => document.documentElement.tagName === "HTML" && !!document.body.querySelector("#obj") && document.querySelectorAll("mo-partage").length === 1));
  for (const [what, src] of [["de la liste", "https://ads.tiktok.com/cadre?neuf"], ["hors liste", "https://exemple.fr/cadre"]]) {
    await ads.goto(`${CAMPAIGNS}?n=cadre`, { waitUntil: "load" }); await act("snapshot");
    const box = await ads.evaluate((src) => new Promise((done) => { const f = document.createElement("iframe"); f.src = src; f.style.cssText = "position:fixed;left:500px;top:20px;width:300px;height:120px;z-index:9"; f.onload = () => { const b = f.getBoundingClientRect(); done({ x: b.x + 200, y: b.y + 90 }); }; document.body.append(f); }), src);
    await ads.mouse.click(box.x, box.y); await stopped(`clic dans un cadre ${what}, ajouté à l'instant`);
  }
  // Long after they opened (a script without news goes deaf after 7 s): the frames Mo never reads still hear the person.
  const centreOf = async (id) => ads.$eval(id, (e) => { const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
  const FAR = [["dans un cadre hors liste, même site", "#nid"], ["dans un cadre hors liste, autre site", "#nid2"], ["18e de la page", "#f18"], ["4e de la page", "#f4"]];
  for (const [what, id] of FAR) {
    await ads.goto("https://ads.google.com/cadres", { waitUntil: "load" }); await act("snapshot"); await sleep(9500);
    check(`cadre ${what} : pas d'arrêt sans clic`, (await human()) === false);
    const at = await centreOf(id); await ads.mouse.click(at.x, at.y); await sleep(150); await stopped(`clic 9,5 s après l'ouverture, cadre ${what}`);
  }
  check("cadres hors liste : leur texte n'est jamais parti", !/Page privée|exemple\.fr|autre\.fr/.test(wireText));
  await ads.goto("https://exemple.fr/privee", { waitUntil: "domcontentloaded" }); await ads.mouse.click(30, 60); await ads.keyboard.press("a"); await sleep(400);
  check("page hors liste : un clic ou une touche n'est pas rapporté", (await human()) === false);
  await ads.goto(CAMPAIGNS); snap = await act("snapshot"); await act("click", { index: idx(/« Suivant »/) });
  check("pages neuves : Mo ne s'arrête pas lui-même", (await log()) === "suivant" && (await human()) === false, await log());

  // Zoomed page: the click must still fall on the right button.
  await worker.evaluate(async () => { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); await chrome.tabs.setZoom(t.id, 1.25); }); await sleep(600);
  snap = await act("snapshot"); await ads.evaluate(() => say("rien")); await act("click", { index: idx(/« Suivant »/) });
  check("page zoomée à 125 % : clic juste", await log() === "suivant", await log());
  check("page zoomée : Mo ne s'arrête pas lui-même", (await mo.evaluate(() => state.human)) === false);
  await worker.evaluate(async () => { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); await chrome.tabs.setZoom(t.id, 1); });

  // Hidden tab.
  await mo.bringToFront(); await sleep(1500); const before = await mo.evaluate(() => frames_); await sleep(4500);
  const hidden = await mo.evaluate(() => state.hidden); const after = await mo.evaluate(() => frames_);
  check("onglet caché : la carte le sait", hidden === true); console.log(`onglet caché : ${after - before} images en 4,5 s`);
  t0 = Date.now(); const hid = await act("snapshot").then((r) => r.elements.length, (e) => e.message); console.log(`relevé d'un onglet caché : ${hid} en ${Date.now() - t0} ms`);
  snap = await act("snapshot"); await ads.evaluate(() => say("rien")); t0 = Date.now(); const hc = await act("click", { index: idx(/« Suivant »/) }).then(() => "fait", (e) => e.message); console.log(`clic dans un onglet caché : ${hc} en ${Date.now() - t0} ms, page : ${await log()}`);
  await mo.screenshot({ path: path.join(SHOTS, "mo.png") }).catch(() => undefined);

  // Away from the list.
  await ads.bringToFront();
  await ads.goto("https://accounts.google.com/signin"); await sleep(1200);
  check("page hors liste : image vidée", (await mo.evaluate(() => blanks)) > 0 && (await mo.evaluate(() => state.allowed)) === false);
  await refused("page hors liste : rien n'est lu", act("snapshot"), /liste|connexion/);
  check("page hors liste : son texte n'est jamais parti", !wireText.includes("Page privée"));
  await ads.goto("https://ads.google.com/aw/campaigns"); await sleep(1500);
  check("retour sur la liste", (await act("snapshot")).elements.length > 3);
  await refused("open vers Gmail", act("open", { url: "https://mail.google.com" }), /liste/);

  // The end.
  const pill = () => ads.evaluate(() => !!document.querySelector("mo-partage"));
  check("liseré et pastille présents", await pill());
  await mo.evaluate(() => port.postMessage({ t: "stop" })); await sleep(800);
  check("arrêt : liseré et pastille partis", !(await pill()));
  check("arrêt : la carte le dit", (await mo.evaluate(() => state.phase)) === "none");
  await refused("après l'arrêt : erreur claire, pas d'autre navigateur", act("snapshot"), /n'est plus partagé/);
  const attached = await worker.evaluate(async () => (await chrome.debugger.getTargets()).filter((t) => t.attached && t.url.includes("ads.google.com")).length);
  console.log(`cibles encore attachées (puppeteer compris) : ${attached}`);

  // Shared again, then the Mo page is closed.
  await ads.bringToFront(); await ads.goto("https://ads.google.com/cadres", { waitUntil: "load" }); const p2 = await popup(); await p2.click("#second"); await mo.waitForFunction(() => window.state?.phase === "live", { timeout: 20_000 }); await sleep(500);
  // These frames were there before the sharing: Chrome gave them nothing by itself.
  await sleep(9000);
  for (const [what, id] of [["dans un cadre hors liste, même site", "#nid"], ["dans un cadre hors liste, autre site", "#nid2"], ["18e de la page", "#f18"]]) {
    const at = await ads.$eval(id, (e) => { const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
    await ads.mouse.click(at.x, at.y); await sleep(150); await refused(`cadre d'avant le partage, ${what} : action suivante refusée`, act("click", { x: 30, y: 20 }), /a la main/);
    check(`cadre d'avant le partage, ${what} : Mo est arrêté`, (await mo.evaluate(() => state.human)) === true); await mo.evaluate(() => port.postMessage({ t: "hand", human: false })); await sleep(300);
  }
  await ads.goto("https://ads.google.com/aw/campaigns"); await sleep(500);
  check("second partage", (await act("snapshot")).elements.length > 3);
  check("second partage : clic sans s'arrêter", await (async () => { snap = await act("snapshot"); await act("click", { index: idx(/« Suivant »/) }); return (await mo.evaluate(() => state.human)) === false; })());
  await mo.close(); await sleep(1000);
  check("page Mo fermée : partage terminé", !(await pill()));

  // The card itself.
  await buildCard();
  const card = await browser.newPage(); const says = () => card.evaluate(() => document.body.innerText);
  const snapCard = (name) => card.screenshot({ path: path.join(SHOTS, `carte-${name}.png`) }).catch(() => undefined);
  const waitFor = (re) => card.waitForFunction((s) => new RegExp(s).test(document.body.innerText), { timeout: 8000 }, re.source).then(() => true, () => false);
  await card.goto("https://impulsemotion.ai/carte?sans"); check("carte : 4 étapes sans l'extension", await waitFor(/Relie ton Chrome à Mo/) && (await card.evaluate(() => document.querySelectorAll("ol > li").length)) === 4); await snapCard("installer-clair");
  await card.goto("https://impulsemotion.ai/carte?sans&sombre"); await waitFor(/Relie ton Chrome/); await snapCard("installer-sombre");
  await card.goto("https://impulsemotion.ai/carte"); check("carte : passe seule au choix de l'onglet", await waitFor(/Autorise Mo dans ton Chrome/)); await snapCard("choisir");
  await ads.bringToFront(); const p3 = await popup(); await p3.click("#second");
  check("carte : en direct", await waitFor(/Google Ads/) && await card.waitForFunction(() => document.querySelector("img")?.naturalWidth > 100, { timeout: 15_000 }).then(() => true, () => false), await says()); await snapCard("direct");
  snap = await act("snapshot"); await act("type", { index: idx(/Nom de la campagne/), text: "Noël 2026" });
  check("carte : dernière action, sans la valeur", await waitFor(/Mo a rempli « Nom de la campagne »/) && !(await says()).includes("Noël 2026 ·")); 
  snap = await act("snapshot"); await act("click", { index: idx(/« Publier »/) }).catch(() => undefined);
  check("carte : à toi de cliquer", await waitFor(/clique toi-même sur « Publier »/)); await sleep(1700); await snapCard("a-toi");
  await ads.bringToFront(); await sleep(400); await ads.screenshot({ path: path.join(SHOTS, "onglet-a-toi.png") }).catch(() => undefined);
  await ads.mouse.click(30, 60); await card.bringToFront(); check("carte : tu as la main", await waitFor(/Rendre la main à Mo/)); await snapCard("main");
  await card.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.innerText.includes("Rendre la main")).click()); check("carte : main rendue", await waitFor(/Je prends la main/));
  await card.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.innerText.includes("Côte à côte"))?.click()); await sleep(1500);
  check("côte à côte : deux fenêtres, onglet visible", await worker.evaluate(async () => (await chrome.windows.getAll()).length) >= 2 && !(await says()).includes("arrière-plan"), await says());
  snap = await act("snapshot"); check("côte à côte : Mo travaille encore", (await act("click", { index: idx(/« Suivant »/) })).clicked === "Suivant");
  await card.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.innerText.includes("Arrêter")).click()); check("carte : arrêtée", await waitFor(/Partage arrêté/)); await snapCard("arrete");

  // The whole Chrome, said once.
  const p4 = await popup(); await p4.screenshot({ path: path.join(SHOTS, "popup-tout.png") }).catch(() => undefined); await p4.click("#main");
  check("tout Chrome : la carte le dit", await waitFor(/Ton Chrome est relié/), await says()); await snapCard("relie");
  await refused("tout Chrome : rien d'ouvert, dit clairement", act("snapshot"), /open AVEC l'adresse/);
  await refused("tout Chrome : Gmail refusé", act("open", { url: "https://mail.google.com" }), /liste/);
  const tabs = async () => (await browser.pages()).map((p) => p.url());
  const n0 = (await tabs()).length; const tOpen = Date.now(); snap = await act("open", { url: "https://ads.google.com/aw/overview" });
  console.log(`ouverture : ${Date.now() - tOpen} ms`);
  check("tout Chrome : Mo ouvre la page lui-même", snap.elements.length > 3 && (await tabs()).length === n0 + 1, JSON.stringify(await tabs()));
  check("tout Chrome : la carte la montre", await waitFor(/Google Ads/) && await card.waitForFunction(() => document.querySelector("img")?.naturalWidth > 100, { timeout: 15_000 }).then(() => true, () => false));
  const mine = (await browser.pages()).find((p) => p.url().endsWith("/aw/overview"));
  await mine.evaluate(() => dispatchEvent(new Event("autre"))); await sleep(2500);
  console.log("cadre d'une autre extension →", JSON.stringify(await card.evaluate(() => document.body.innerText.slice(0, 200))));
  await act("snapshot").then(() => console.log("encore relié"), (e) => console.log("perdu :", e.message));
  await mine.evaluate(() => dispatchEvent(new Event("autre-fin"))); await sleep(500);
  snap = await act("open", { url: "https://ads.google.com/aw/overview" }); check("tout Chrome : reprend après l'autre extension", snap.elements.length > 3);
  await card.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.innerText.includes("Arrêter")).click()); await waitFor(/Ton Chrome est relié/);
  await refused("tout Chrome : arrêté, rien ne se rouvre tout de suite", act("open", { url: "https://ads.google.com/aw/overview" }), /vient d'arrêter/);
  const n1 = (await tabs()).length; await card.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === "Google Ads").click());
  check("tout Chrome : le bouton reprend l'onglet déjà ouvert", await waitFor(/Je prends la main/) && (await tabs()).length === n1, await says());
  await mine.close(); check("tout Chrome : onglet fermé, toujours relié", await waitFor(/Ton Chrome est relié/), await says());
  await card.reload(); check("tout Chrome : page de Mo rechargée, relié sans un clic", await waitFor(/Ton Chrome est relié/), await says());
  await card.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.innerText.includes("Ne plus autoriser")).click());
  check("tout Chrome : retiré", await waitFor(/Autorise Mo dans ton Chrome/), await says()); await refused("tout Chrome : retiré, plus rien", act("open", { url: "https://ads.google.com/aw/overview" }), /n'est plus partagé/);
} catch (e) { failed++; console.error("ARRÊT", e); } finally {
  await browser?.close().catch(() => undefined); xvfb.kill("SIGTERM"); server.close(); server.closeAllConnections?.();
  if (SHOTS !== WORK) fs.rmSync(WORK, { recursive: true, force: true });
}
console.log(failed ? `${failed} échec(s)` : "tout est vert");
process.exit(failed ? 1 : 0);
