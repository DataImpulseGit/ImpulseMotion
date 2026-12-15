/**
 * « Mon Chrome », page side: the link between Mo's page and the extension
 * (extension/) that shares ONE tab of the person's own Chrome. The picture comes
 * from the extension straight to this page, on the same computer; the actions
 * go from the relay to the extension without passing here. This page only hands
 * the extension a 60-second, single-use token obtained for the signed-in person.
 *
 * One link per page, kept outside React: folding the card, or opening another
 * page of the app, does not end the sharing. Closing the tab of Mo does.
 */

/** Fixed by the public key of extension/manifest.json (a test keeps them equal). */
export const EXTENSION_ID = "iimeeeocclhedlolkpanpppliinigohn";
export const EXTENSION_VERSION = "1.1.0";
export const MON_CHROME_PROTOCOL = 1;
export const EXTENSION_ARCHIVE = "/mo/mon-chrome.zip";
export const EXTENSION_FOLDER = "mo-mon-chrome";
/** The extension answers this address only. */
export const MO_ORIGIN = "https://impulsemotion.ai";
export const SHARE_SITES = [
  { name: "Meta Ads", url: "https://adsmanager.facebook.com/adsmanager/manage/campaigns" },
  { name: "Google Ads", url: "https://ads.google.com/aw/overview" },
  { name: "TikTok Ads", url: "https://ads.tiktok.com/i18n/dashboard" },
] as const;

export interface ChromeEntry { text: string; at: number }
export interface ChromeState {
  /** checking: first answer awaited · missing / outdated: to install · none: nothing shared · ready: the whole Chrome given, no page open yet · live: one tab shared. */
  phase: "checking" | "unsupported" | "wrong-address" | "missing" | "outdated" | "elsewhere" | "none" | "connecting" | "ready" | "live";
  /** The person gave the whole Chrome once (popup): Mo opens the pages of the platforms by itself. */
  all?: boolean;
  /** Why the last sharing ended. */
  why?: string;
  site?: string; title?: string; url?: string;
  /** False on a page Mo may not see (sign-in, billing, another site): no picture, no text. */
  allowed?: boolean;
  human?: boolean; hidden?: boolean;
  /** What Mo is doing, in one line. */
  working?: string;
  /** The label of the button the person has to click themselves. */
  yours?: string | null;
  last?: ChromeEntry | null; entries?: ChromeEntry[];
}

interface Port { postMessage(msg: unknown): void; disconnect(): void; onMessage: { addListener(fn: (msg: unknown) => void): void }; onDisconnect: { addListener(fn: () => void): void } }
export interface ExtensionRuntime { sendMessage(id: string, msg: unknown, reply: (answer: unknown) => void): void; connect(id: string, info: { name: string }): Port; readonly lastError?: unknown }
export interface ChromeLinkPorts {
  /** chrome.runtime as this page sees it: absent while no extension accepts the page. */
  runtime(): ExtensionRuntime | null;
  /** null = fine; else what the card explains instead of the installation. */
  obstacle(): "unsupported" | "wrong-address" | null;
  token(): Promise<{ token: string; relay: string } | { error: string }>;
  later(fn: () => void, ms: number): () => void;
}

const PHASES: ReadonlySet<string> = new Set(["elsewhere", "none", "connecting", "ready", "live"]);
const text = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : undefined);
const entry = (v: unknown): ChromeEntry | null => { const e = v as ChromeEntry | null; return e && typeof e.text === "string" && typeof e.at === "number" ? { text: e.text.slice(0, 160), at: e.at } : null; };
/** What the extension says of the sharing, taken field by field. */
export function readChromeState(raw: unknown): ChromeState {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const phase = (PHASES.has(String(r.phase)) ? r.phase : "none") as ChromeState["phase"];
  return {
    phase, all: r.all === true, why: text(r.why), site: text(r.site, 60), title: text(r.title, 120), url: text(r.url), allowed: r.allowed === true, human: r.human === true, hidden: r.hidden === true,
    working: text(r.working, 120), yours: text(r.yours, 90) ?? null, last: entry(r.last), entries: Array.isArray(r.entries) ? r.entries.map(entry).filter((e): e is ChromeEntry => !!e).slice(0, 20) : [],
  };
}
/** Older than the version this page was written with → to install again. */
export function olderThan(version: string, wanted: string): boolean {
  const a = version.split(".").map(Number), b = wanted.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d < 0; }
  return false;
}

const RETRY_MS = 2000;

export class ChromeLink {
  private state: ChromeState = { phase: "checking" };
  private listeners = new Set<() => void>();
  private screens = new Set<{ frame(src: string): void; blank(): void; cursor(c: { x: number; y: number; label: string }): void }>();
  private port: Port | null = null;
  private cancel: (() => void) | null = null;
  private looking = false;
  private name = "";
  /** The last picture, for a card shown again (a still page sends no new one). */
  private lastFrame: string | null = null;
  constructor(private readonly ports: ChromeLinkPorts) {}

  /** Is a tab shared right now? Sent with each message: an ordinary sentence is then about that tab (lib/mo/turn.ts). */
  sharing = (): boolean => this.state.phase === "live";
  getState = (): ChromeState => this.state;
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    this.look();
    return () => { this.listeners.delete(fn); if (!this.listeners.size) { this.cancel?.(); this.cancel = null; } };
  };
  /** Where the live picture is drawn: outside React, ten times a second. */
  watch(screen: { frame(src: string): void; blank(): void; cursor(c: { x: number; y: number; label: string }): void }): () => void {
    this.screens.add(screen);
    if (this.lastFrame) screen.frame(this.lastFrame);
    return () => { this.screens.delete(screen); };
  }
  setName(name: string) { if (name === this.name) return; this.name = name; this.port?.postMessage({ t: "hello", name }); }

  private set(next: ChromeState) { this.state = next; for (const fn of this.listeners) fn(); }
  private retry(ms = RETRY_MS) { this.cancel?.(); this.cancel = this.listeners.size ? this.ports.later(() => { this.cancel = null; this.look(); }, ms) : null; }

  /** Is the extension there? Asked again every 2 s while the card is shown, so the card moves on by itself after the installation. */
  look() {
    if (this.port || this.looking) return;
    const obstacle = this.ports.obstacle();
    if (obstacle) { if (this.state.phase !== obstacle) this.set({ phase: obstacle }); return; }
    const runtime = this.ports.runtime();
    const absent = () => { this.looking = false; if (this.state.phase !== "missing") this.set({ phase: "missing" }); this.retry(); };
    if (!runtime) { absent(); return; }
    this.looking = true;
    try {
      runtime.sendMessage(EXTENSION_ID, { t: "hello" }, (answer) => {
        void runtime.lastError; // read, or Chrome complains of an unchecked error
        const a = answer as { ok?: boolean; version?: string; protocol?: number } | null | undefined;
        if (!a?.ok) { absent(); return; }
        this.looking = false;
        if (a.protocol !== MON_CHROME_PROTOCOL || olderThan(String(a.version ?? "0"), EXTENSION_VERSION)) { if (this.state.phase !== "outdated") this.set({ phase: "outdated" }); this.retry(); return; }
        this.connect(runtime);
      });
    } catch { absent(); }
  }
  private connect(runtime: ExtensionRuntime) {
    const port = runtime.connect(EXTENSION_ID, { name: "mo" });
    this.port = port;
    port.onMessage.addListener((msg) => { if (this.port === port) void this.receive(port, msg as { t?: string } & Record<string, unknown>); });
    port.onDisconnect.addListener(() => {
      void runtime.lastError;
      if (this.port !== port) return;
      const wasLive = this.state.phase === "live";
      this.port = null; this.clearPicture();
      this.set({ phase: "none", ...(wasLive ? { why: "L'extension s'est arrêtée. Rien d'autre n'a été fait dans ton onglet." } : {}) });
      this.retry(600);
    });
    port.postMessage({ t: "hello", name: this.name });
  }
  private clearPicture() { this.lastFrame = null; for (const s of this.screens) s.blank(); }
  private async receive(port: Port, m: { t?: string } & Record<string, unknown>) {
    switch (m?.t) {
      case "state": { const next = readChromeState(m.state); if (next.phase !== "live" || !next.allowed) this.clearPicture(); this.set(next); return; }
      case "frame": {
        if (typeof m.d !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(m.d.slice(0, 64))) return;
        this.lastFrame = `data:image/jpeg;base64,${m.d}`;
        for (const s of this.screens) s.frame(this.lastFrame);
        port.postMessage({ t: "seen" });
        return;
      }
      case "blank": this.clearPicture(); return;
      case "cursor": if (typeof m.x === "number" && typeof m.y === "number") for (const s of this.screens) s.cursor({ x: m.x, y: m.y, label: text(m.label, 60) ?? "" }); return;
      case "token?": { const g = await this.ports.token(); port.postMessage({ t: "token", ...g }); return; }
      default:
    }
  }

  // ── The person's buttons ──────────────────────────────────────────────────────────────────────────────
  private post(msg: object): boolean { if (!this.port) return false; this.port.postMessage(msg); return true; }
  hand(human: boolean) { return this.post({ t: "hand", human }); }
  stop() { return this.post({ t: "stop" }); }
  focusTab() { return this.post({ t: "focus" }); }
  /** Opens a platform without any model (whole Chrome given, nothing open). */
  open(url: string) { return this.post({ t: "open", url }); }
  revoke() { return this.post({ t: "revoke" }); }
  useHere() { return this.post({ t: "claim" }); }
  sideBySide(screen: { left: number; top: number; width: number; height: number }) { return this.post({ t: "side", screen }); }
  /**
   * A sentence about the tab itself. « Je prends la main » and « arrête mon Chrome » end there (→ what Mo answers);
   * « Mo, continue » gives the hand back and goes on to Mo as a request (→ null), so the work resumes. With the
   * microphone left open (`overheard`), Mo must be named: a colleague saying « continue » gives nothing back.
   * « Je te rends la main » says it by itself.
   */
  order(said: string, overheard = false): string | null {
    if (this.state.phase === "ready") { const site = parseOpenSite(said); return site && this.open(site.url) ? `J'ouvre ${site.name} dans ton Chrome.` : null; }
    if (this.state.phase !== "live") return null;
    const o = parseChromeOrder(said);
    if (o === "stop") { this.stop(); return "Partage arrêté."; }
    if (o === "take") { this.hand(true); return "Tu as la main."; }
    if (o === "give" && this.state.human && (!overheard || NAMED.test(foldText(said)) || HANDED.test(foldText(said)))) this.hand(false);
    return null;
  }
}

const foldText = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’]/g, " ").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const ADDRESS = "(?:(?:ok|bon|allez|vas y|mo|mot|maux) )*";
const TAKE = new RegExp(`^${ADDRESS}(?:(?:je|j) (?:prends?|reprends?)|laisse moi|donne moi|rends moi) la main(?: (?:mo|merci|stp))?$`);
const GIVE = new RegExp(`^${ADDRESS}(?:(?:tu peux )?(?:continue[rsz]?|poursui[st]|poursuivre|reprendre|reprends)(?: la main)?|je te (?:rends|redonne|laisse) la main)\\b`);
const HANDED = new RegExp(`^${ADDRESS}je te (?:rends|redonne|laisse) la main\\b`);
const NAMED = /\b(?:mo|mot|maux)\b/;
const STOP = new RegExp(`^${ADDRESS}(?:arrete|stoppe?|coupe|ferme|deconnecte|termine)(?: (?:de partager|le partage(?: de)?|la recopie(?: de)?))?(?: (?:mon|le|l) (?:chrome|onglet|partage))?(?: (?:mo|merci|stp))?$`);
const OPEN_VERB = "(?:ouvre[sz]?|ouvrir|montre[rsz]?|affiche[rsz]?|lance[rsz]?|va|aller?|emmene)(?: ?moi)?";
const OPEN_SITE = new RegExp(`^${ADDRESS}(?:(?:non|alors|est ce que tu peux|tu peux|peux tu|je veux que tu|je voudrais que tu|il faut que tu) )*(?:me |m )?${OPEN_VERB} (?:(?:sur|dans|la|le|l|mon|mes|une|page|compte|interface|de) )*(meta(?: ads)?(?: manager)?|facebook(?: ads)?(?: manager)?|ads manager|business manager|google ads|tiktok(?: ads)?|google analytics|analytics|tag manager|google tag manager|merchant center)(?: (?:dans|sur) (?:(?:mon|le|google|ton) )*chrome)?(?: (?:stp|s il te plait|merci|mo))*$`);
const SITE_OF: Array<[RegExp, { name: string; url: string }]> = [
  [/business/, { name: "Meta Business", url: "https://business.facebook.com/latest/home" }], [/meta|facebook|^ads manager/, { name: "Meta Ads", url: SHARE_SITES[0].url }],
  [/google ads/, { name: "Google Ads", url: SHARE_SITES[1].url }], [/tiktok/, { name: "TikTok Ads", url: SHARE_SITES[2].url }],
  [/analytics/, { name: "Google Analytics", url: "https://analytics.google.com/" }], [/tag manager/, { name: "Tag Manager", url: "https://tagmanager.google.com/" }], [/merchant/, { name: "Merchant Center", url: "https://merchants.google.com/" }],
];
/** « Montre-moi Meta dans Google Chrome »: the platform alone. With anything more (a client, a campaign), it goes to Mo. */
export function parseOpenSite(said: string): { name: string; url: string } | null {
  const what = OPEN_SITE.exec(foldText(said).replace(/\btik tok\b/g, "tiktok"))?.[1];
  return what ? SITE_OF.find(([re]) => re.test(what))![1] : null;
}
/** give: « Mo, continue … », the rest of the sentence being the request. Null: a sentence like another. */
export function parseChromeOrder(said: string): "take" | "give" | "stop" | null {
  const t = foldText(said);
  if (TAKE.test(t)) return "take";
  if (STOP.test(t) && /\b(chrome|onglet|partage|partager|recopie)\b/.test(t)) return "stop";
  if (GIVE.test(t)) return "give";
  return null;
}

// ── The page's own link ─────────────────────────────────────────────────────────────────────────────────
async function askToken(): Promise<{ token: string; relay: string } | { error: string }> {
  try {
    const res = await fetch("/api/mo/browser/bridge", { method: "POST" });
    const json = (await res.json().catch(() => null)) as { token?: string; relay?: string; error?: string } | null;
    return res.ok && json?.token && json.relay ? { token: json.token, relay: json.relay } : { error: json?.error || "Mo n'a pas pu préparer la liaison." };
  } catch { return { error: "Mo est injoignable pour l'instant." }; }
}
function obstacleHere(): "unsupported" | "wrong-address" | null {
  const ua = navigator.userAgent;
  if (!/\b(Chrome|Chromium|Edg)\//.test(ua) || /Mobile|Android/.test(ua)) return "unsupported";
  return window.location.origin === MO_ORIGIN ? null : "wrong-address";
}
export const myChrome = new ChromeLink({
  runtime: () => (globalThis as { chrome?: { runtime?: ExtensionRuntime } }).chrome?.runtime ?? null,
  obstacle: obstacleHere,
  token: askToken,
  later: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
});
