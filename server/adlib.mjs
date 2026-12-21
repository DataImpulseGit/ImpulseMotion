/**
 * Meta Ad Library, read from its public page (facebook.com/ads/library) with
 * the headless Chromium of the relay: competitors' ads with their picture,
 * video, text, start date — no token, no login (the API needs a person who
 * confirmed their identity, and gives no picture anyway).
 *
 *   searchAdLibrary({ q, country = "FR", limit = 24, active = true, brandOnly = true, force = false })
 *     → { ads, total, brandAds, ms, cached, at, ageMs, stale, refreshing, failed? }
 *     brandOnly: when the advertiser named in q is among the results, only its ads are kept
 *     force: « Relancer », reads again even when the answer is fresh
 *     ad = { id, pageName, body, started, platforms, image, video, poster, domain, snapshot }
 *
 * One Chromium at a time (1 vCPU), kept open between searches for 5 minutes.
 * Answers: server/adlib-cache.mjs (fresh 1 h, served up to 24 h while a new
 * reading runs behind) — a warm answer never starts Chromium. puppeteer-core lives in /opt/impulsemotion/tools
 * (outside the app's node_modules: Vercel must not install it).
 */

import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { createLibraryCache, libraryKey, shapeLibraryAnswer } from "./adlib-cache.mjs";

const TOOLS_DIR = process.env.ADLIB_NODE_DIR || "/opt/impulsemotion/tools";
const CHROMIUM = process.env.ADLIB_CHROMIUM || "/usr/bin/chromium-browser";
const IDLE_MS = 5 * 60_000;

let puppeteer = null;
export function adLibraryConfigured() {
  if (!fs.existsSync(CHROMIUM) || !fs.existsSync(path.join(TOOLS_DIR, "node_modules", "puppeteer-core"))) return false;
  if (!puppeteer) { try { puppeteer = createRequire(path.join(TOOLS_DIR, "package.json"))("puppeteer-core"); } catch { return false; } }
  return true;
}

let browser = null;
let idleTimer = null;
const cache = createLibraryCache({ onError: (e) => log(`relecture en fond : ${String(e?.message || e).slice(0, 160)}`) });

function log(msg) { console.log(`[adlib] ${msg}`); }

/* Chromium's profile: our own folder, removed as soon as Chromium exits.
 * Left to puppeteer, it lands in the snap's private /tmp and stays there when
 * Chromium is killed — 14 Go of them filled the disk on 2026-12-21 and took the
 * database down. Folders left by a crash are swept at the next launch. */
const PROFILE_ROOT = process.env.CHROMIUM_TMP_DIR || "/root/snap/chromium/common/impulsemotion-tmp";
const PROFILE_MAX_AGE_MS = 6 * 3600_000;
/* Snap Chromium's helpers keep writing for a moment after the main process dies: try again a little later. */
function dropProfile(dir) {
  for (const ms of [0, 3_000, 15_000]) setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { log(`profil non supprimé ${dir} : ${e.message}`); } }, ms).unref?.();
}
function sweepProfiles(keep) {
  let names = [];
  try { names = fs.readdirSync(PROFILE_ROOT); } catch { return; }
  for (const name of names) {
    const dir = path.join(PROFILE_ROOT, name);
    if (dir === keep) continue;
    try { if (Date.now() - fs.statSync(dir).mtimeMs > PROFILE_MAX_AGE_MS) dropProfile(dir); } catch { /* gone */ }
  }
}
function newProfile() {
  fs.mkdirSync(PROFILE_ROOT, { recursive: true });
  sweepProfiles(null);
  return fs.mkdtempSync(path.join(PROFILE_ROOT, "adlib-"));
}

async function getBrowser() {
  if (browser && browser.connected) return browser;
  const profile = newProfile();
  let b;
  try {
    b = await puppeteer.launch({ executablePath: CHROMIUM, headless: true, userDataDir: profile, args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--window-size=1400,2400"] });
  } catch (e) { dropProfile(profile); throw e; }
  const proc = b.process();
  if (proc && proc.exitCode === null) proc.once("exit", () => dropProfile(profile));
  else b.once("disconnected", () => setTimeout(() => dropProfile(profile), 2_000));
  browser = b;
  log("chromium lancé");
  return browser;
}
function touch() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => { try { await browser?.close(); } catch { /* fine */ } browser = null; log("chromium arrêté (inactif)"); }, IDLE_MS);
}

/** Runs in the page: one record per « ID dans la bibliothèque » / « Library ID ». */
function extractInPage(max) {
  const ID_RE = /(?:ID dans la biblioth[èe]que|Identifiant de la biblioth[èe]que|Library ID)\s*:?\s*(\d{6,})/;
  const clean = (s) => String(s || "").replace(/[​-‏﻿]/g, "").trim();
  const out = [];
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const idNodes = [];
  while (walker.nextNode()) {
    const n = walker.currentNode; const p = n.parentElement;
    if (!p || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(p.tagName)) continue;
    if (ID_RE.test(n.textContent || "")) idNodes.push(n);
  }
  const labels = /^(Active|Inactive|Actif|Started running|Début de diffusion|Platforms|Plateformes|Transparence UE|EU transparency|Sponsored|Sponsorisé|See ad details|Voir les détails|Library ID|ID dans la biblioth|Identifiant|Open Dropdown|Ouvrir la liste|This ad has multiple versions|Cette publicité a plusieurs versions|Learn more|En savoir plus|Shop now|Acheter|Sign up|S'inscrire|Contact us|Nous contacter|Book now|Réserver|Get offer|Obtenir l'offre|Download|Télécharger|Apply now|Postuler|Subscribe|S'abonner|Watch more|Voir plus|Send message|Envoyer un message|\d+ ads use this creative|\d+ publicités utilisent)/i;
  for (const node of idNodes) {
    const id = (clean(node.textContent).match(/(\d{6,})/) || [])[1];
    if (!id || seen.has(id)) continue;
    let el = node.parentElement, card = null;
    for (let depth = 0; el && depth < 14; depth++, el = el.parentElement) {
      const txt = el.innerText || "";
      if ((txt.match(/(?:ID dans la biblioth[èe]que|Identifiant de la biblioth[èe]que|Library ID)\s*:?\s*\d{6,}/g) || []).length > 1) break;
      // The widest block holding this ad alone, its picture loaded or not yet.
      if (/(Début de diffusion|Started running)/.test(txt)) card = el;
    }
    if (!card) continue;
    seen.add(id);
    const txt = card.innerText || "";
    const imgs = [...card.querySelectorAll("img")].map((i) => ({ src: i.currentSrc || i.src, w: i.naturalWidth || i.width, h: i.naturalHeight || i.height })).filter((i) => /fbcdn|scontent/.test(i.src) && !/emoji|rsrc|static/.test(i.src));
    const big = imgs.filter((i) => i.w >= 120 && i.h >= 120).sort((a, b) => b.w * b.h - a.w * a.h)[0] || null;
    const avatar = imgs.find((i) => i.w <= 80 && i.h <= 80) || null;
    const video = card.querySelector("video");
    const poster = video ? video.poster || null : null;
    const started = clean((txt.match(/(?:Started running on|Début de diffusion le)\s*([^\n]+)/i) || [])[1] || "") || null;
    const platforms = ["Facebook", "Instagram", "Messenger", "Audience Network", "Threads"].filter((p) => new RegExp(`\\b${p}\\b`).test(txt));
    const lines = txt.split("\n").map(clean).filter(Boolean);
    const idx = lines.findIndex((l) => /(ID dans la biblioth|Identifiant de la biblioth|Library ID)/.test(l));
    const after = lines.slice(idx + 1).filter((l) => !labels.test(l) && !/^(https?:\/\/|[a-z0-9.-]+\.[a-z]{2,}$)/i.test(l));
    // The advertiser is the line above « Sponsorisé », even when it looks like an address (« Greenweez.com »); its text comes right below.
    const sp = lines.findIndex((l, i) => i > idx && /^(Sponsorisé|Sponsored)$/i.test(l));
    const above = sp > idx + 1 ? lines[sp - 1] : "";
    const pageName = above && above.length <= 80 && !labels.test(above) ? above : after.find((l) => l.length <= 60) || "";
    const below = sp > 0 ? lines.slice(sp + 1).filter((l) => !labels.test(l)) : [];
    const stop = below.findIndex((l) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(l));
    const body = (stop > 0 ? below.slice(0, stop).join(" ") : "") || after.filter((l) => l !== pageName).sort((a, b) => b.length - a.length)[0] || "";
    const domain = (txt.match(/\b(?:[a-z0-9-]+\.)+(?:fr|com|io|co|net|org|eu|shop|store|be|ch)\b/i) || [])[0] || null;
    out.push({ id, pageName, body: body.slice(0, 500), started, platforms, image: big ? big.src : poster, video: video ? (video.currentSrc || video.src || video.querySelector("source")?.src || null) : null, poster, avatar: avatar ? avatar.src : null, domain: domain ? domain.toLowerCase() : null, snapshot: `https://www.facebook.com/ads/library/?id=${id}` });
    if (out.length >= max) break;
  }
  const results = (document.body.innerText.match(/~?\s?([\d\s., ]+)\s*(r[ée]sultats?|results?)/i) || [])[1] || null;
  const none = /(aucune publicit[ée]|aucun r[ée]sultat|no ads match|no results)/i.test(document.body.innerText);
  return { ads: out, none, total: results ? Number(String(results).replace(/[^\d]/g, "")) || null : null };
}

/** One reading of Meta's public page: every ad found (80 at most), whoever the advertiser. Runs alone (the cache's queue). */
async function readLibraryPage({ term, country, active }) {
  const t0 = Date.now();
  const b = await getBrowser();
  touch();
  const page = await b.newPage();
  try {
    await page.setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36");
    await page.setExtraHTTPHeaders({ "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8" });
    await page.setViewport({ width: 1400, height: 2400 });
    const url = `https://www.facebook.com/ads/library/?active_status=${active ? "active" : "all"}&ad_type=all&country=${encodeURIComponent(country)}&q=${encodeURIComponent(term)}&search_type=keyword_unordered&media_type=all`;
    await page.goto(url, { waitUntil: "networkidle2", timeout: 60_000 });
    for (const label of ["Refuser les cookies optionnels", "Decline optional cookies"]) {
      const ok = await page.$$eval("div[role=button], button", (els, l) => { const e = els.find((x) => (x.textContent || "").trim() === l); if (e) { e.click(); return true; } return false; }, label).catch(() => false);
      if (ok) break;
    }
    await new Promise((r) => setTimeout(r, 2500));
    for (let i = 0; i < 3; i++) { await page.evaluate(() => window.scrollBy(0, 2400)); await new Promise((r) => setTimeout(r, 1600)); }
    const out = await page.evaluate(extractInPage, 80);
    // Neither an ad, nor a count, nor « aucune publicité » : the page did not load what was asked (blocked, or changed). Not « no ads ».
    if (!out.ads.length && out.total === null && !out.none) throw new Error("la page de Meta n'a rien affiché");
    const ms = Date.now() - t0;
    log(`« ${term} » (${country}) : ${out.ads.length} pubs lues sur ${out.total ?? "?"} en ${ms} ms`);
    return { ads: out.ads, total: out.total, ms };
  } finally {
    touch();
    try { await page.close(); } catch { /* fine */ }
  }
}

export async function searchAdLibrary({ q, country = "FR", limit = 24, active = true, brandOnly = true, force = false } = {}) {
  if (!adLibraryConfigured()) throw new Error("bibliothèque Meta non configurée sur le relay (chromium ou puppeteer-core absent)");
  const term = String(q || "").trim().slice(0, 100);
  if (!term) return { ads: [], total: 0, brandAds: 0, brandOnly: false, ms: 0, cached: false };
  const r = await cache.get(libraryKey({ q: term, country, active }), () => readLibraryPage({ term, country, active }), { force });
  return { ...shapeLibraryAnswer(r.value, { q: term, limit, brandOnly }), ms: r.cached ? 0 : r.value.ms, cached: r.cached, at: r.at, ageMs: r.ageMs, stale: r.stale, refreshing: r.refreshing, ...(r.failed ? { failed: true } : {}) };
}
