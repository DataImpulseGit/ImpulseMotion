/**
 * HQ (hq-mcp.hq.computer) OAuth token holder for the relay.
 *
 * The Claude CLI only loads the host's claude.ai connectors (HQ included) when
 * it authenticates with the Claude subscription. On Bedrock those connectors
 * are absent, so the relay reaches HQ through a plain HTTP MCP entry and
 * supplies the bearer token itself.
 *
 * The token file is written once by hand after a browser OAuth flow (PKCE,
 * dynamically registered public client — HQ offers no static API key):
 *   { client_id, token_endpoint, resource, access_token, refresh_token, expires_at }
 * expires_at in ms. Access tokens last an hour; this module refreshes them
 * with the refresh_token (rotated when HQ returns a new one) and rewrites the
 * file, mode 0600. If the refresh token itself dies, getAccessToken() returns
 * null and the caller drops HQ for that chat, with a log line.
 *
 * A dead refresh token is not asked again at every chat (each one waited for
 * the refusal): the module remembers it and answers null at once. It looks at
 * the file instead: as soon as someone has signed in again and written a new
 * one, it is taken up, without restarting the relay. The file also wins over
 * the memory when it holds a later token (another process renewed it).
 */
import fs from "node:fs";
import path from "node:path";

const TOKEN_FILE = process.env.HQ_OAUTH_FILE || "/root/.config/impulsemotion/hq-oauth.json";
// Refresh this long before expiry so a token handed to a spawned CLI outlives the turn.
const REFRESH_MARGIN_MS = 10 * 60 * 1000;

// After a refusal that is not final (network, 5xx), the next try waits this long.
const RETRY_AFTER_MS = 60 * 1000;

let cache = null;
let inflight = null;
/** The refresh token HQ refused for good: never sent again, only a new file ends it. */
let deadRefreshToken = null;
let retryAt = 0;

function load() {
  try {
    const t = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8"));
    if (typeof t.access_token === "string" && typeof t.refresh_token === "string") return t;
    console.error("[hq-oauth] fichier de jeton incomplet");
  } catch (err) {
    if (err.code !== "ENOENT") console.error("[hq-oauth] fichier de jeton illisible:", err.message);
  }
  return null;
}

function save(t) {
  const tmp = path.join(path.dirname(TOKEN_FILE), `.hq-oauth.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(t, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, TOKEN_FILE);
}

async function refresh(t) {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: t.refresh_token,
    client_id: t.client_id,
    ...(t.resource ? { resource: t.resource } : {}),
  });
  const res = await fetch(t.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (res.status === 400 && /invalid_grant/.test(text)) deadRefreshToken = t.refresh_token;
    throw new Error(`refresh ${res.status} ${text.slice(0, 200)}`);
  }
  const j = await res.json();
  if (typeof j.access_token !== "string") throw new Error("refresh: pas d'access_token");
  const next = {
    ...t,
    access_token: j.access_token,
    refresh_token: typeof j.refresh_token === "string" ? j.refresh_token : t.refresh_token,
    expires_at: Date.now() + (Number(j.expires_in) > 0 ? Number(j.expires_in) : 3600) * 1000,
  };
  save(next);
  console.log(`[hq-oauth] jeton renouvelé, expire ${new Date(next.expires_at).toISOString()}`);
  return next;
}

/** Takes over a connection freshly made in the browser (server/connections.mjs), without a restart. */
export function adopt(t) {
  save(t);
  cache = t;
  deadRefreshToken = null;
  retryAt = 0;
  console.log("[hq-oauth] nouvelle connexion enregistrée");
}

/** Whether a token file exists at all (used to decide if HQ can be offered on Bedrock). */
export function configured() {
  return fs.existsSync(TOKEN_FILE);
}

/** True when HQ has refused our sign-in for good: someone has to connect HQ again. */
export function needsSignIn() {
  return !!deadRefreshToken && (!cache || cache.refresh_token === deadRefreshToken);
}

const usable = (t) => (t && t.expires_at > Date.now() ? t.access_token : null);

/** Current HQ access token, refreshed when close to expiry; null when unavailable. */
export async function getAccessToken() {
  if (!cache) cache = load();
  if (cache && cache.expires_at - REFRESH_MARGIN_MS > Date.now()) return cache.access_token;
  if (inflight) return inflight;
  // Close to expiry (or dead): has the file moved on without us?
  const onDisk = load();
  if (onDisk && (!cache || (onDisk.refresh_token !== cache.refresh_token && onDisk.expires_at >= cache.expires_at))) { cache = onDisk; retryAt = 0; }
  if (!cache) return null;
  if (cache.expires_at - REFRESH_MARGIN_MS > Date.now()) return cache.access_token;
  if (cache.refresh_token === deadRefreshToken || Date.now() < retryAt) return usable(cache);
  inflight = refresh(cache)
    .then((t) => { cache = t; deadRefreshToken = null; return t.access_token; })
    .catch((err) => {
      retryAt = Date.now() + RETRY_AFTER_MS;
      console.error("[hq-oauth] renouvellement impossible:", err.message, needsSignIn() ? "— HQ est à reconnecter (nouveau fichier de jeton), plus aucun essai d'ici là" : "");
      // Keep the old token if it has not actually expired yet.
      return usable(cache);
    })
    .finally(() => { inflight = null; });
  return inflight;
}
