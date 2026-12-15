/**
 * The relay's own connections (HQ, Google data@, n8n tool servers, Claude
 * logins): their state, and the browser sign-in that repairs HQ.
 *
 * Read by /admin/connexions, a page only the owner opens (lib/owner.ts). The
 * HQ sign-in used to be a manual PKCE dance ending on a localhost address to
 * paste in a terminal; here HQ sends the browser back to the application,
 * which hands the code to the relay. The verifier and the tokens never leave
 * this process, and no answer of this module contains one.
 */
import crypto from "node:crypto";
import { execFile } from "node:child_process";

const HQ = "https://hq-mcp.hq.computer";
const HQ_RESOURCE = `${HQ}/mcp`;
/** Where HQ may send the browser back: this address only, never one a caller names. */
export const HQ_REDIRECT = process.env.HQ_OAUTH_REDIRECT || "https://impulsemotion.ai/api/admin/connections/callback";
const PENDING_TTL_MS = 10 * 60_000;
const PROBE_TTL_MS = 30_000;

export class ConnectionError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

/** Hides anything that looks like a credential in a line shown to a person or a model. */
export function redact(text) {
  return String(text)
    .replace(/(Bearer|Basic)\s+[^\s"',]+/gi, "$1 [masqué]")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[masqué]@")
    .replace(/((?:token|secret|password|passwd|code|key|verifier)["']?\s*[=:]\s*["']?)[^\s"',&}]{6,}/gi, "$1[masqué]")
    .replace(/[A-Za-z0-9_\-.+/=]{32,}/g, "[masqué]");
}

const LOG_TAGS = /\[(hq-oauth|auth-watch|gws-auth|gws|chat|tool|mcp-pool|quota|relay|server)\]/;
const LOG_TROUBLE = /erreur|error|impossible|indisponible|refus|échou|echou|failed|invalid|expir|déconnect|timed? ?out|\b(401|403|429|5\d\d)\b/i;

/** The journal lines that say something is wrong, latest last, without secrets. */
export function troubleLines(raw, max = 50) {
  return String(raw).split("\n").filter((l) => LOG_TAGS.test(l) && LOG_TROUBLE.test(l)).slice(-max).map((l) => redact(l).slice(0, 320));
}

export function createConnections({ hqOauth, gwsAuth, mcpServers, claudeLogins, fetchImpl = fetch, readJournal = defaultJournal, now = Date.now }) {
  const pending = new Map(); // state -> { verifier, clientId, at }
  let probe = null; // { at, value }
  let running = null;

  async function postJson(url, init) {
    const res = await fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    // HQ's error code is useful to the person; its free text could echo what we sent.
    if (!res.ok || !json) throw new ConnectionError(`HQ a refusé la connexion (HTTP ${res.status}${typeof json?.error === "string" ? `, ${redact(json.error).slice(0, 60)}` : ""}).`, 502);
    return json;
  }

  /** Registers a client and returns the address to open. */
  async function startHq() {
    for (const [k, p] of pending) if (now() - p.at > PENDING_TTL_MS) pending.delete(k);
    const reg = await postJson(`${HQ}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "MCP client", redirect_uris: [HQ_REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
    });
    if (typeof reg.client_id !== "string") throw new ConnectionError("HQ n'a pas enregistré la demande de connexion.", 502);
    const verifier = crypto.randomBytes(48).toString("base64url");
    const state = crypto.randomBytes(24).toString("base64url");
    pending.set(state, { verifier, clientId: reg.client_id, at: now() });
    const q = new URLSearchParams({
      response_type: "code", client_id: reg.client_id, redirect_uri: HQ_REDIRECT, scope: "openid email profile hq-mcp/use",
      code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state, resource: HQ_RESOURCE,
    });
    return { url: `${HQ}/oauth/authorize?${q}`, state };
  }

  /** Trades the code for tokens, checks HQ really answers with them, and only then replaces the stored ones. */
  async function finishHq({ state, code }) {
    const p = typeof state === "string" ? pending.get(state) : null;
    if (p) pending.delete(state); // single use, whatever happens next
    if (!p || now() - p.at > PENDING_TTL_MS) throw new ConnectionError("Cette demande de connexion a expiré. Cliquez de nouveau sur Reconnecter.", 410);
    if (typeof code !== "string" || !code || code.length > 4000) throw new ConnectionError("HQ n'a pas renvoyé de code.", 400);
    const t = await postJson(`${HQ}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: HQ_REDIRECT, client_id: p.clientId, code_verifier: p.verifier, resource: HQ_RESOURCE }),
    });
    if (typeof t.access_token !== "string" || typeof t.refresh_token !== "string") throw new ConnectionError("HQ n'a pas rendu de connexion durable. L'ancienne est gardée.", 502);
    const check = await probeMcp({ url: HQ_RESOURCE, type: "http", headers: { Authorization: `Bearer ${t.access_token}` } });
    if (!check.ok) throw new ConnectionError(`HQ a accepté la connexion mais ne répond pas (${check.detail}). L'ancienne est gardée.`, 502);
    hqOauth.adopt({
      client_id: p.clientId, token_endpoint: `${HQ}/oauth/token`, resource: HQ_RESOURCE,
      access_token: t.access_token, refresh_token: t.refresh_token,
      expires_at: now() + (Number(t.expires_in) > 0 ? Number(t.expires_in) : 3600) * 1000,
    });
    gwsAuth.reset?.(); // Google data@ is minted through HQ: its remembered failure is out of date
    probe = null;
    return { ok: true };
  }

  /** Asks a tool server for its greeting: no tool is called. */
  async function probeMcp({ url, type, headers = {} }) {
    const started = now();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
      const res = type === "sse"
        ? await fetchImpl(url, { headers: { Accept: "text/event-stream", ...headers }, signal: ctl.signal })
        : await fetchImpl(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "impulsemotion-relay", version: "1.0.0" } } }),
          signal: ctl.signal,
        });
      const ok = res.ok;
      const status = res.status;
      res.body?.cancel?.().catch?.(() => undefined);
      return { ok, ms: now() - started, detail: ok ? "répond" : status === 401 || status === 403 ? `accès refusé (${status})` : `erreur ${status}` };
    } catch (e) {
      return { ok: false, ms: now() - started, detail: e?.name === "AbortError" ? "pas de réponse en 8 s" : "injoignable" };
    } finally { clearTimeout(timer); }
  }

  async function checkHq() {
    const base = { id: "hq", name: "HQ", what: "Skills, projets et mémoire de l'agence", reconnect: true };
    const token = await hqOauth.getAccessToken().catch(() => null);
    if (!token) return { ...base, ok: false, detail: "déconnecté : la connexion a expiré" };
    const r = await probeMcp({ url: HQ_RESOURCE, type: "http", headers: { Authorization: `Bearer ${token}` } });
    return { ...base, ok: r.ok, detail: r.detail, ms: r.ms };
  }

  async function checkGoogle() {
    const viaHq = gwsAuth.source?.() === "hq";
    const base = { id: "google", name: "Google data@", what: "Drive, Sheets, Slides, Gmail et Agenda", reconnect: false };
    try { await gwsAuth.getAccessToken(); return { ...base, ok: true, detail: viaHq ? "connecté, par HQ" : "connecté" }; }
    catch (e) { return { ...base, ok: false, detail: redact(e?.message || "erreur").slice(0, 220), hint: viaHq ? "Cet accès passe par HQ : reconnectez HQ d'abord." : "À refaire par un administrateur du serveur." }; }
  }

  async function status({ refresh = false } = {}) {
    if (!refresh && probe && now() - probe.at < PROBE_TTL_MS) return probe.value;
    if (running) return running;
    running = (async () => {
      const hq = await checkHq(); // first: Google may depend on it
      const [google, ...tools] = await Promise.all([
        checkGoogle(),
        ...mcpServers().map(async (s) => {
          const r = await probeMcp(s);
          return { id: s.id, name: s.name, what: s.what, ok: r.ok, detail: r.detail, ms: r.ms, reconnect: false, ...(r.ok ? {} : { hint: "Cet accès est tenu par n8n : ouvrez le flux correspondant dans n8n." }) };
        }),
      ]);
      const claude = claudeLogins().map((l) => ({ id: `claude:${l.id}`, name: `Claude · ${l.label}`, what: "Abonnement qui répond aux consultants", ok: l.ok, detail: l.ok ? (l.until ? `connecté jusqu'au ${l.until}` : "connecté") : l.reason, reconnect: false, ...(l.ok ? {} : { hint: "À reconnecter depuis Consommation IA." }) }));
      const value = { checkedAt: new Date(now()).toISOString(), connections: [hq, google, ...tools, ...claude] };
      probe = { at: now(), value };
      return value;
    })().finally(() => { running = null; });
    return running;
  }

  async function errors({ hours = 24 } = {}) {
    const h = Math.min(168, Math.max(1, Math.round(Number(hours) || 24)));
    return { hours: h, lines: troubleLines(await readJournal(h)) };
  }

  return { startHq, finishHq, status, errors };
}

function defaultJournal(hours) {
  return new Promise((resolve, reject) => {
    execFile("journalctl", ["-u", "impulsemotion-relay", "--since", `-${hours}h`, "-n", "4000", "--no-pager", "-o", "short-iso"], { maxBuffer: 8 * 1024 * 1024, timeout: 15_000 },
      (err, out) => (err ? reject(new ConnectionError("Journal du relais illisible.", 500)) : resolve(out)));
  });
}
