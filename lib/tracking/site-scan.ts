/**
 * Tracking monitor — the robot that opens a client's site (relay host only).
 *
 * A headless Chromium loads the page like a first-time visitor, records which
 * tags fire BEFORE any consent, accepts the consent banner, then records what
 * fires once consent is given. Each site gets a fresh private session, so a
 * consent given yesterday or on another site never leaks into tonight's read.
 *
 * The measurement hits themselves (GA4 collect, Meta /tr, Google Ads
 * conversion…) are recorded then CANCELLED: the robot never writes a visit
 * into a client's analytics or ad accounts. Pictures, fonts and videos are
 * not downloaded (1 vCPU host).
 *
 * puppeteer-core lives in /opt/impulsemotion/tools, like for server/adlib.mjs
 * and server/browser.mjs — this file is only imported by
 * scripts/tracking-monitor.ts, never by the Next.js application.
 */

import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import { MEASUREMENT_HIT_RE, TRACKING_URL_RE, cmpOf, mergeTags, parseGtmContainer, parseHits, type Hit } from "@/lib/tracking/site-parse";
import { EMPTY_TAGS, type GtmContainer, type SiteObservation } from "@/lib/tracking/types";

const TOOLS_DIR = process.env.ADLIB_NODE_DIR || "/opt/impulsemotion/tools";
const CHROMIUM = process.env.TRACKING_CHROMIUM || process.env.ADLIB_CHROMIUM || "/usr/bin/chromium-browser";
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const NAV_TIMEOUT_MS = 40_000;
const SETTLE_MS = 6_000;
/** A fresh browser every N sites: a long-lived Chromium grows on a 4 GB host. */
const RECYCLE_EVERY = 12;

/* eslint-disable @typescript-eslint/no-explicit-any -- puppeteer-core is loaded at run time from the tools folder, without its types */
type Browser = any;
type Page = any;

let puppeteer: any = null;
function loadPuppeteer(): any {
  if (puppeteer) return puppeteer;
  const req = createRequire(path.join(TOOLS_DIR, "package.json"));
  puppeteer = req("puppeteer-core");
  return puppeteer;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** « Accept everything » buttons of the consent tools, by their stable id or class. */
const ACCEPT_SELECTORS = [
    "#axeptio_btn_acceptAll", "#didomi-notice-agree-button", "#onetrust-accept-btn-handler", "#accept-recommended-btn-handler",
    "#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll", "#CybotCookiebotDialogBodyButtonAccept", "#tarteaucitronPersonalize2", ".tarteaucitronAllow",
    "[data-testid='uc-accept-all-button']", "#hs-eu-confirmation-button", ".cky-btn-accept", ".cmplz-accept", "#popin_tc_privacy_button_2", "#popin_tc_privacy_button",
    ".iubenda-cs-accept-btn", "#sd-cmp button.sd-cmp-JnaLO", ".cookiefirst-root button[data-cookiefirst-action='accept']", "#cookie_action_close_header", "#wt-cli-accept-all-btn",
    "#shopify-pc__banner__btn-accept", ".cc-allow", ".cc-btn.cc-dismiss", "button[data-cookiebanner='accept_button']", "#cookiescript_accept", ".osano-cm-accept-all", "#termly-code-snippet-support button[data-tid='banner-accept']",
];

/**
 * Runs inside the page: finds the « accept everything » button of the consent
 * banner and clicks it. Known tools first (their button has a stable id), then
 * any visible button whose label says so — shadow roots included.
 */
function clickAcceptInPage(SELECTORS: string[]): string | null {
  const LABEL = /^(ok[, ]*)?(tout accepter|accepter et fermer|accepter et continuer|accepter tout|accepter tous les cookies|accepter les cookies|accepter|j['’]accepte( tout)?|ok pour moi|autoriser tous les cookies|autoriser tout|tout autoriser|autoriser|accept all cookies|accept all|accept cookies|accept|allow all cookies|allow all|i agree|i accept|agree|got it|alle akzeptieren|akzeptieren|aceptar todo|aceptar todas|aceptar|accetta tutti|accetta|alles accepteren|accepteren|d['’]accord|continuer|ok)( ?[!.✓])?$/i;
  const visible = (el: Element): boolean => {
    const r = (el as HTMLElement).getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return false;
    const s = getComputedStyle(el as HTMLElement);
    return s.visibility !== "hidden" && s.display !== "none" && s.opacity !== "0";
  };
  const roots: Array<Document | ShadowRoot> = [document];
  const collect = (root: Document | ShadowRoot) => {
    for (const el of Array.from(root.querySelectorAll("*"))) {
      const sr = (el as HTMLElement).shadowRoot;
      if (sr) { roots.push(sr); collect(sr); }
    }
  };
  collect(document);
  for (const root of roots) {
    for (const sel of SELECTORS) {
      const el = root.querySelector(sel);
      if (el && visible(el)) { (el as HTMLElement).click(); return sel; }
    }
  }
  for (const root of roots) {
    const nodes = Array.from(root.querySelectorAll("button, a, [role='button'], input[type='button'], input[type='submit']"));
    for (const el of nodes) {
      const label = ((el as HTMLInputElement).value || el.textContent || "").replace(/\s+/g, " ").trim();
      if (!label || label.length > 40 || !LABEL.test(label) || !visible(el)) continue;
      // « OK » / « Continuer » alone are only trusted inside something that talks about cookies.
      if (/^(ok|continuer|got it|agree)\b/i.test(label)) {
        let p: Element | null = el.parentElement; let near = "";
        for (let i = 0; i < 6 && p; i++, p = p.parentElement) near = p.textContent ?? "";
        if (!/cookie|consent|traceur|rgpd|gdpr|vie privée|privacy/i.test(near.slice(0, 3000))) continue;
      }
      (el as HTMLElement).click();
      return `label:${label}`;
    }
  }
  return null;
}

/**
 * Some tools (Axeptio) draw their banner inside a CLOSED shadow root, which page scripts cannot enter.
 * The DevTools search does: it finds the button wherever it is, and the click is sent to that node.
 */
async function acceptThroughDevtools(page: Page): Promise<boolean> {
  let cdp: any = null;
  try {
    cdp = await page.createCDPSession();
    await cdp.send("DOM.enable");
    await cdp.send("DOM.getDocument", { depth: 0 });
    const { searchId, resultCount } = await cdp.send("DOM.performSearch", { query: ACCEPT_SELECTORS.join(", "), includeUserAgentShadowDOM: true });
    if (!resultCount) return false;
    const { nodeIds } = await cdp.send("DOM.getSearchResults", { searchId, fromIndex: 0, toIndex: 1 });
    const { object } = await cdp.send("DOM.resolveNode", { nodeId: nodeIds[0] });
    await cdp.send("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: "function(){ this.click(); }" });
    return true;
  } catch { return false; } finally { await cdp?.detach().catch(() => undefined); }
}

/** Tries every frame of the page (most consent tools draw in the page, some in an iframe). */
async function acceptConsent(page: Page): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const frame of page.frames()) {
      try {
        const hit = await frame.evaluate(clickAcceptInPage, ACCEPT_SELECTORS);
        if (hit) return true;
      } catch { /* frame gone or cross-origin restrictions: next */ }
    }
    if (await acceptThroughDevtools(page)) return true;
    await sleep(2_000);
  }
  return false;
}

async function fetchContainer(id: string): Promise<GtmContainer> {
  try {
    const res = await fetch(`https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(15_000), headers: { "User-Agent": USER_AGENT } });
    if (!res.ok) return { id, version: null, refs: [] };
    return parseGtmContainer(id, await res.text());
  } catch { return { id, version: null, refs: [] }; }
}

async function scanOnce(browser: Browser, url: string): Promise<SiteObservation> {
  const host = new URL(url).hostname.toLowerCase();
  const t0 = Date.now();
  const obs: SiteObservation = { host, url, finalUrl: null, status: null, error: null, blocked: false, ms: 0, cmp: null, consentClicked: false, before: EMPTY_TAGS(), after: EMPTY_TAGS(), containers: [] };
  const context = await browser.createBrowserContext();
  let hits: Hit[] = [];
  const all: Hit[] = [];
  try {
    const page: Page = await context.newPage();
    await page.setUserAgent(USER_AGENT);
    await page.setViewport({ width: 1366, height: 900 });
    await page.setExtraHTTPHeaders({ "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.6" });
    await page.setRequestInterception(true);
    page.on("request", (req: any) => {
      const u: string = req.url();
      const tracked = TRACKING_URL_RE.test(u);
      if (tracked) { const h = { url: u.slice(0, 1500), body: req.method() === "POST" ? String(req.postData() ?? "").slice(0, 1500) : null }; hits.push(h); all.push(h); }
      const type: string = req.resourceType();
      // The hit is on record: it must not reach the client's tools. Heavy assets are skipped too.
      if ((tracked && MEASUREMENT_HIT_RE.test(u)) || (!tracked && (type === "image" || type === "media" || type === "font"))) { req.abort().catch(() => undefined); return; }
      req.continue().catch(() => undefined);
    });
    try {
      const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });
      obs.status = res ? res.status() : null;
      obs.finalUrl = page.url();
    } catch (e) {
      obs.error = (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 160);
    }
    if (obs.error === null) {
      // Many sites hold their scripts until the visitor moves (lazy-loading plugins): a mouse move and a wheel notch, like a person arriving.
      await sleep(1_500);
      await page.mouse.move(300, 300).catch(() => undefined);
      await page.mouse.move(520, 410, { steps: 5 }).catch(() => undefined);
      await page.mouse.wheel({ deltaY: 200 }).catch(() => undefined);
      await sleep(SETTLE_MS - 1_500);
      const title: string = await page.title().catch(() => "");
      // Bot walls: nothing can be said about the tags of a page we were not shown.
      obs.blocked = obs.status === 403 || obs.status === 429 || /just a moment|attention required|access denied|are you a robot|captcha|pardon our interruption/i.test(title);
      obs.before = parseHits(hits);
      hits = [];
      if (!obs.blocked) {
        obs.consentClicked = await acceptConsent(page);
        // A scroll wakes the tags that wait for an interaction.
        await page.mouse.wheel({ deltaY: 600 }).catch(() => undefined);
        await page.mouse.move(640, 480, { steps: 4 }).catch(() => undefined);
        await sleep(SETTLE_MS);
      }
      obs.after = mergeTags(obs.before, parseHits(hits));
      obs.cmp = cmpOf(all);
    }
  } finally {
    await context.close().catch(() => undefined);
  }
  obs.containers = await Promise.all(obs.after.gtm.slice(0, 4).map(fetchContainer));
  obs.ms = Date.now() - t0;
  return obs;
}

/* Chromium's profile: our own folder, removed as soon as Chromium exits (left to
 * puppeteer it stays in the snap's private /tmp when Chromium is killed — that
 * filled the disk on 2026-12-21). Leftovers older than 6 h are swept at launch. */
const PROFILE_ROOT = process.env.CHROMIUM_TMP_DIR || "/root/snap/chromium/common/impulsemotion-tmp";
const PROFILE_MAX_AGE_MS = 6 * 3600_000;
/* Snap Chromium's helpers keep writing for a moment after the main process dies: try again a little later. */
function dropProfile(dir: string) {
  for (const ms of [0, 3_000, 15_000]) setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* next sweep */ } }, ms).unref?.();
}
function newProfile(): string {
  fs.mkdirSync(PROFILE_ROOT, { recursive: true });
  try {
    for (const name of fs.readdirSync(PROFILE_ROOT)) {
      const dir = path.join(PROFILE_ROOT, name);
      try { if (Date.now() - fs.statSync(dir).mtimeMs > PROFILE_MAX_AGE_MS) dropProfile(dir); } catch { /* gone */ }
    }
  } catch { /* unreadable: launch anyway */ }
  return fs.mkdtempSync(path.join(PROFILE_ROOT, "tracking-"));
}

export interface SiteScanner {
  scan(url: string): Promise<SiteObservation>;
  close(): Promise<void>;
}

/** One Chromium for the run, recycled regularly; a page that fails to load is tried a second time before it is called down. */
export function createSiteScanner(): SiteScanner {
  let browser: Browser = null;
  let served = 0;
  const open = async () => {
    if (browser && served < RECYCLE_EVERY) return browser;
    if (browser) await browser.close().catch(() => undefined);
    const profile = newProfile();
    try {
      browser = await loadPuppeteer().launch({
        executablePath: CHROMIUM, headless: true, userDataDir: profile,
        args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--lang=fr-FR", "--window-size=1366,900", "--disable-blink-features=AutomationControlled", "--mute-audio"],
      });
    } catch (e) { dropProfile(profile); throw e; }
    const proc = browser.process();
    if (proc && proc.exitCode === null) proc.once("exit", () => dropProfile(profile));
    else browser.once("disconnected", () => setTimeout(() => dropProfile(profile), 2_000));
    served = 0;
    return browser;
  };
  return {
    async scan(url: string) {
      let obs: SiteObservation | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const b = await open();
          served++;
          obs = await scanOnce(b, url);
        } catch (e) {
          // The browser itself died: start a new one for the second attempt.
          if (browser) await browser.close().catch(() => undefined);
          browser = null;
          const host = (() => { try { return new URL(url).hostname.toLowerCase(); } catch { return url; } })();
          obs = { host, url, finalUrl: null, status: null, error: `navigateur : ${(e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 120)}`, blocked: false, ms: 0, cmp: null, consentClicked: false, before: EMPTY_TAGS(), after: EMPTY_TAGS(), containers: [] };
        }
        const failed = obs.error !== null || (obs.status !== null && obs.status >= 500);
        if (!failed) break;
        await sleep(5_000);
      }
      return obs as SiteObservation;
    },
    async close() {
      if (browser) await browser.close().catch(() => undefined);
      browser = null;
    },
  };
}
