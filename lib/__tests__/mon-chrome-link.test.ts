import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { EXTENSION_IDS, BRIDGE_TOKEN_MS, handleBridgeUpgrade, mintBridgeToken, useBridgeToken as spendToken } from "../../server/bridge.mjs";
import { mintViewToken, readViewToken } from "../../server/browser.mjs";
import { ChromeLink, EXTENSION_VERSION, MON_CHROME_PROTOCOL, olderThan, parseChromeOrder, readChromeState } from "@/lib/mo/my-chrome";

const secret = "s".repeat(32);

describe("Mon Chrome — jeton du pont", () => {
  it("sert une fois, à la personne qui l'a demandé", () => {
    const { token } = mintBridgeToken(secret, "user_abcdef");
    expect(spendToken([secret], token)).toBe("user_abcdef");
    expect(spendToken([secret], token)).toBeNull();
  });
  it("expiré, falsifié, d'une autre personne, d'un autre secret : refusé", () => {
    const now = 1_800_000_000_000;
    expect(spendToken([secret], mintBridgeToken(secret, "user_abcdef", now).token, now + BRIDGE_TOKEN_MS + 1)).toBeNull();
    const { token } = mintBridgeToken(secret, "user_abcdef", now);
    expect(spendToken([secret], token.replace("user_abcdef", "user_voisin"), now)).toBeNull();
    expect(spendToken([secret], token.replace(String(now + BRIDGE_TOKEN_MS), String(now + 9 * BRIDGE_TOKEN_MS)), now)).toBeNull();
    expect(spendToken([secret], `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`, now)).toBeNull();
    expect(spendToken(["x".repeat(32)], token, now)).toBeNull();
    // None of these attempts spent the real one.
    expect(spendToken([secret], token, now)).toBe("user_abcdef");
    for (const t of ["", null, undefined, "b1.user_abcdef", {}]) expect(spendToken([secret], t as string)).toBeNull();
  });
  it("jeton de vue et jeton de pont ne s'échangent pas", () => {
    expect(spendToken([secret], mintViewToken(secret, "user_abcdef").token)).toBeNull();
    expect(readViewToken([secret], mintBridgeToken(secret, "user_abcdef").token)).toBeNull();
  });
  it("la connexion exige l'origine de l'extension, puis un jeton valide en premier message", () => {
    class Server { handleUpgrade(_r: unknown, _s: unknown, _h: unknown, cb: (ws: unknown) => void) { cb(ws); } }
    let ws = new EventEmitter() as EventEmitter & { closed?: number; sent: string[]; close(c?: number): void; send(s: string): void };
    const connect = (origin: string | undefined, first?: unknown) => {
      ws = Object.assign(new EventEmitter(), { sent: [] as string[], closed: undefined as number | undefined, close(c?: number) { ws.closed = c ?? 1000; }, send(s: string) { ws.sent.push(s); } });
      let destroyed = false;
      handleBridgeUpgrade({ headers: { origin } }, { destroy: () => { destroyed = true; } }, Buffer.alloc(0), [secret], Server);
      if (first !== undefined) ws.emit("message", JSON.stringify(first), false);
      const ok = ws.sent.some((s) => JSON.parse(s).t === "ok");
      ws.emit("close");
      return { destroyed, ok, closed: ws.closed };
    };
    const ext = `chrome-extension://${EXTENSION_IDS[0]}`;
    for (const o of [undefined, "https://impulsemotion.ai", `chrome-extension://${"a".repeat(32)}`, `${ext}.exemple.fr`]) expect(connect(o).destroyed, String(o)).toBe(true);
    const { token } = mintBridgeToken(secret, "user_abcdef");
    expect(connect(ext, { t: "do", id: 1, token, protocol: 1 })).toMatchObject({ ok: false, closed: 4001 });
    expect(connect(ext, { t: "auth", token: mintViewToken(secret, "user_abcdef").token, protocol: 1 })).toMatchObject({ ok: false, closed: 4001 });
    expect(connect(ext, { t: "auth", token, protocol: 1 })).toMatchObject({ ok: true });
    expect(connect(ext, { t: "auth", token, protocol: 1 })).toMatchObject({ ok: false, closed: 4001 });
  });
});

describe("Mon Chrome — ordres dits ou tapés", () => {
  it("reconnaît prendre, rendre, arrêter, et laisse passer le reste", () => {
    for (const t of ["je prends la main", "Mo, je reprends la main.", "laisse-moi la main"]) expect(parseChromeOrder(t), t).toBe("take");
    for (const t of ["Mo, continue", "continue", "tu peux continuer", "Mo, continue avec le budget", "je te rends la main"]) expect(parseChromeOrder(t), t).toBe("give");
    for (const t of ["arrête mon Chrome", "Mo, coupe mon chrome", "arrête le partage", "ferme l'onglet"]) expect(parseChromeOrder(t), t).toBe("stop");
    for (const t of ["arrête", "stop", "ouvre mon Chrome", "coupe la deuxième", "arrête la campagne Noël", "les créas de Naturalia", "c'est bon"]) expect(parseChromeOrder(t), t).toBeNull();
  });
});

/** The extension as the page sees it. */
function fakeExtension(hello: object | null = { ok: true, version: EXTENSION_VERSION, protocol: MON_CHROME_PROTOCOL }) {
  const posted: Array<Record<string, unknown>> = []; let say: (m: unknown) => void = () => undefined; let cut: () => void = () => undefined;
  const ext = {
    hello, posted, connected: 0, send: (m: unknown) => say(m), cut: () => cut(),
    runtime: { sendMessage: (_id: string, _m: unknown, reply: (a: unknown) => void) => reply(ext.hello), connect: () => { ext.connected++; return { postMessage: (m: Record<string, unknown>) => { posted.push(m); }, disconnect: () => undefined, onMessage: { addListener: (fn: (m: unknown) => void) => { say = fn; } }, onDisconnect: { addListener: (fn: () => void) => { cut = fn; } } }; } },
  };
  return ext;
}
function page(ext: ReturnType<typeof fakeExtension> | null, obstacle: "unsupported" | "wrong-address" | null = null) {
  const timers: Array<() => void> = []; const env = { ext };
  const link = new ChromeLink({ runtime: () => env.ext?.runtime ?? null, obstacle: () => obstacle, token: async () => ({ token: "T", relay: "wss://r" }), later: (fn) => { timers.push(fn); return () => { const i = timers.indexOf(fn); if (i >= 0) timers.splice(i, 1); }; } });
  return { link, env, tick: () => { for (const t of timers.splice(0)) t(); } };
}

describe("Mon Chrome — côté page", () => {
  it("la carte avance seule quand l'extension est installée", () => {
    const p = page(null); const off = p.link.subscribe(() => undefined);
    expect(p.link.getState().phase).toBe("missing");
    p.tick(); expect(p.link.getState().phase).toBe("missing");
    const ext = fakeExtension(); p.env.ext = ext; p.tick();
    expect(ext.connected).toBe(1);
    ext.send({ t: "state", state: { phase: "none" } });
    expect(p.link.getState().phase).toBe("none");
    off();
  });
  it("version ancienne, navigateur ou adresse qui ne conviennent pas", () => {
    const old = page(fakeExtension({ ok: true, version: "0.9.0", protocol: MON_CHROME_PROTOCOL })); old.link.subscribe(() => undefined);
    expect(old.link.getState().phase).toBe("outdated");
    const ff = page(null, "unsupported"); ff.link.subscribe(() => undefined);
    expect(ff.link.getState().phase).toBe("unsupported");
    expect([olderThan("1.0.0", "1.0.1"), olderThan("1.2", "1.1.9"), olderThan("1.0", "1.0.0")]).toEqual([true, false, false]);
  });
  it("image reçue puis vidée, jeton remis à la demande, ordres envoyés seulement pendant un partage", async () => {
    const ext = fakeExtension(); const p = page(ext); p.link.subscribe(() => undefined);
    const drawn: string[] = []; p.link.watch({ frame: (s) => drawn.push(s), blank: () => drawn.push("vide"), cursor: () => undefined });
    expect(p.link.order("arrête mon chrome")).toBeNull();
    ext.send({ t: "token?" }); await new Promise((r) => setTimeout(r));
    expect(ext.posted).toContainEqual({ t: "token", token: "T", relay: "wss://r" });
    ext.send({ t: "state", state: { phase: "live", allowed: true, human: false } });
    ext.send({ t: "frame", d: "/9j/AAAA" });
    expect(drawn.at(-1)).toBe("data:image/jpeg;base64,/9j/AAAA");
    expect(ext.posted.at(-1)).toEqual({ t: "seen" });
    ext.send({ t: "state", state: { phase: "live", allowed: false } });
    expect(drawn.at(-1)).toBe("vide");
    expect(p.link.order("je prends la main")).toBe("Tu as la main.");
    expect(ext.posted.at(-1)).toEqual({ t: "hand", human: true });
    ext.send({ t: "state", state: { phase: "live", allowed: true, human: true } });
    const n = ext.posted.length;
    expect(p.link.order("continue", true)).toBeNull(); expect(ext.posted.length).toBe(n); // overheard, Mo not named
    expect(p.link.order("Mo, continue", true)).toBeNull(); expect(ext.posted.at(-1)).toEqual({ t: "hand", human: false });
    const given = ext.posted.length; expect(p.link.order("je te rends la main", true)).toBeNull(); expect(ext.posted.length).toBe(given + 1); // says it by itself
    expect(p.link.sharing()).toBe(true);
    ext.cut(); expect(p.link.getState()).toMatchObject({ phase: "none" }); expect(p.link.getState().why).toMatch(/Rien d'autre/); expect(p.link.sharing()).toBe(false);
  });
  it("l'état reçu est lu champ par champ", () => {
    expect(readChromeState({ phase: "n'importe quoi", title: 12, entries: [{ text: "ok", at: 1 }, { text: 3 }] })).toMatchObject({ phase: "none", title: undefined, allowed: false, entries: [{ text: "ok", at: 1 }] });
  });
});
