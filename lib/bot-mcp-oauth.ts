/**
 * OAuth connection of a client bot's MCP server, for servers that refuse a
 * bare URL (Zoho MCP answers 401 « Authentication required » with a
 * `WWW-Authenticate: Bearer resource_metadata=…` header since late 2026).
 *
 * The flow is the MCP authorization spec, through the SDK's helpers:
 *   1. start  — discovery (protected resource → authorization server), dynamic
 *      client registration, PKCE; the admin is sent to the server's consent page.
 *   2. finish — /api/mcp-oauth/callback (public: the state is the proof) exchanges the code for tokens.
 *   3. bearer — each bot turn / test gets a valid access token, refreshed a
 *      little before it expires (the refresh token is stored with it).
 *
 * Everything (client secret, tokens, PKCE verifier) lives encrypted in
 * BotMcpServer.oauthEnc (lib/secrets.ts); the page only sees « connecté le … ».
 */

import crypto from "node:crypto";
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type { AuthorizationServerMetadata, OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { appUrl } from "@/lib/app-url";

export const BOT_MCP_OAUTH_CALLBACK = "/api/mcp-oauth/callback";
const PENDING_MAX_MS = 15 * 60_000;
/** Refresh this long before the access token expires. */
const REFRESH_MARGIN_MS = 2 * 60_000;

type StoredOAuth = {
  v: 1;
  authServer: string;
  meta?: AuthorizationServerMetadata;
  resource?: string;
  scope?: string;
  redirectUri: string;
  client: OAuthClientInformationFull;
  tokens?: { accessToken: string; refreshToken?: string; expiresAt?: number };
  pending?: { state: string; verifier: string; at: number };
};

function read(enc: string | null | undefined): StoredOAuth | null {
  if (!enc) return null;
  try { return JSON.parse(decryptSecret(enc)) as StoredOAuth; } catch { return null; }
}
const write = (o: StoredOAuth) => encryptSecret(JSON.stringify(o));

/** True when the server's answer says it wants OAuth (shown as a « Connecter » button). */
export function looksLikeOAuthRequired(error: string | null | undefined): boolean {
  return !!error && /authentication required|unauthori[sz]ed|\b401\b|invalid_token/i.test(error);
}

const redirectUri = () => `${appUrl()}${BOT_MCP_OAUTH_CALLBACK}`;
const tokensOf = (t: { access_token: string; refresh_token?: string; expires_in?: number }, previousRefresh?: string) => ({
  accessToken: t.access_token,
  refreshToken: t.refresh_token || previousRefresh,
  expiresAt: typeof t.expires_in === "number" ? Date.now() + t.expires_in * 1000 : undefined,
});
const clean = (e: unknown, url: string) => (e instanceof Error ? e.message : String(e)).split(url).join("<adresse>").slice(0, 300);

/**
 * Step 1: returns the consent URL to open. A client registered earlier with
 * the same redirect is reused; the PKCE verifier waits in oauthEnc.
 */
export async function startBotMcpOAuth(row: { id: string; urlEnc: string; oauthEnc: string | null }): Promise<{ authorizationUrl: string } | { error: string }> {
  const url = decryptSecret(row.urlEnc);
  try {
    const info = await discoverOAuthServerInfo(url);
    const meta = info.authorizationServerMetadata;
    const authServer = String(info.authorizationServerUrl);
    const resource = info.resourceMetadata?.resource ? String(info.resourceMetadata.resource) : undefined;
    const scopes = info.resourceMetadata?.scopes_supported ?? meta?.scopes_supported ?? [];
    const scope = scopes.length ? scopes.join(" ") : undefined;
    const redirect = redirectUri();
    const prev = read(row.oauthEnc);
    let client = prev && prev.authServer === authServer && prev.redirectUri === redirect ? prev.client : null;
    if (!client) {
      if (!meta?.registration_endpoint) return { error: "Ce serveur demande une connexion OAuth mais n'accepte pas l'inscription automatique d'une application : il faut un identifiant client fourni par l'éditeur." };
      client = await registerClient(authServer, {
        metadata: meta,
        clientMetadata: {
          client_name: "ImpulseMotion (assistant client)",
          redirect_uris: [redirect],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: meta.token_endpoint_auth_methods_supported?.includes("none") ? "none" : "client_secret_post",
          ...(scope ? { scope } : {}),
        },
      });
    }
    const state = `${row.id}.${crypto.randomBytes(18).toString("base64url")}`;
    const { authorizationUrl, codeVerifier } = await startAuthorization(authServer, { metadata: meta, clientInformation: client, redirectUrl: redirect, scope, state, resource });
    const next: StoredOAuth = { v: 1, authServer, meta, resource, scope, redirectUri: redirect, client, tokens: prev?.tokens, pending: { state, verifier: codeVerifier, at: Date.now() } };
    await prisma.botMcpServer.update({ where: { id: row.id }, data: { oauthEnc: write(next) } });
    return { authorizationUrl: authorizationUrl.toString() };
  } catch (e) {
    return { error: `Connexion OAuth impossible : ${clean(e, url)}` };
  }
}

/** Step 2 (callback): checks the state, exchanges the code, keeps the tokens. Returns the bot's dashboard id for the redirect. */
export async function finishBotMcpOAuth(state: string, code: string): Promise<{ dashboardId: string } | { error: string; dashboardId?: string }> {
  const id = state.split(".")[0];
  const row = id ? await prisma.botMcpServer.findUnique({ where: { id }, select: { id: true, oauthEnc: true, bot: { select: { dashboardId: true } } } }) : null;
  if (!row) return { error: "Connexion inconnue (lien périmé ?)." };
  const dashboardId = row.bot.dashboardId;
  const o = read(row.oauthEnc);
  const p = o?.pending;
  if (!o || !p || p.state.length !== state.length || !crypto.timingSafeEqual(Buffer.from(p.state), Buffer.from(state))) return { error: "Connexion refusée : le lien ne correspond pas à la dernière demande. Recommencez depuis la page du bot.", dashboardId };
  if (Date.now() - p.at > PENDING_MAX_MS) return { error: "Connexion expirée (plus de 15 minutes). Recommencez.", dashboardId };
  try {
    const t = await exchangeAuthorization(o.authServer, { metadata: o.meta, clientInformation: o.client, authorizationCode: code, codeVerifier: p.verifier, redirectUri: o.redirectUri, resource: o.resource });
    const next: StoredOAuth = { ...o, tokens: tokensOf(t), pending: undefined };
    await prisma.botMcpServer.update({ where: { id: row.id }, data: { oauthEnc: write(next), oauthConnectedAt: new Date(), lastError: null } });
    return { dashboardId };
  } catch (e) {
    return { error: `Échange du code refusé : ${e instanceof Error ? e.message.slice(0, 200) : e}`, dashboardId };
  }
}

const refreshing = new Map<string, Promise<string | null>>();

/**
 * Step 3: a valid access token for the server, refreshed when it is about to
 * expire; null when the server is not connected (or the refresh was refused:
 * an admin must click « Connecter » again — lastError says so).
 */
export async function botMcpBearer(row: { id: string; oauthEnc: string | null }, minValidMs = REFRESH_MARGIN_MS): Promise<string | null> {
  const margin = Math.max(REFRESH_MARGIN_MS, minValidMs);
  const o = read(row.oauthEnc);
  if (!o?.tokens?.accessToken) return null;
  if (!o.tokens.expiresAt || o.tokens.expiresAt - margin > Date.now()) return o.tokens.accessToken;
  if (!o.tokens.refreshToken) return null;
  const running = refreshing.get(row.id);
  if (running) return running;
  const job = (async () => {
    // Another instance may have refreshed already: read the row again first.
    const fresh = read((await prisma.botMcpServer.findUnique({ where: { id: row.id }, select: { oauthEnc: true } }))?.oauthEnc);
    const cur = fresh ?? o;
    if (cur.tokens?.accessToken && cur.tokens.expiresAt && cur.tokens.expiresAt - margin > Date.now()) return cur.tokens.accessToken;
    try {
      const t = await refreshAuthorization(cur.authServer, { metadata: cur.meta, clientInformation: cur.client, refreshToken: cur.tokens!.refreshToken!, resource: cur.resource });
      const next: StoredOAuth = { ...cur, tokens: tokensOf(t, cur.tokens!.refreshToken) };
      await prisma.botMcpServer.update({ where: { id: row.id }, data: { oauthEnc: write(next) } });
      return next.tokens!.accessToken;
    } catch (e) {
      const msg = `Connexion OAuth expirée, cliquez sur « Connecter » pour la refaire (${e instanceof Error ? e.message.slice(0, 120) : e}).`;
      console.error(`[bot-mcp-oauth] ${row.id} : ${msg}`);
      await prisma.botMcpServer.update({ where: { id: row.id }, data: { lastError: msg } }).catch(() => undefined);
      return null;
    }
  })().finally(() => refreshing.delete(row.id));
  refreshing.set(row.id, job);
  return job;
}

/** Bearer of each row that has an OAuth connection (others pass through untouched). */
export async function withOAuthBearers<T extends { id: string; oauthEnc: string | null }>(rows: T[], minValidMs?: number): Promise<Array<T & { oauthBearer?: string | null }>> {
  return Promise.all(rows.map(async (r) => (r.oauthEnc ? { ...r, oauthBearer: await botMcpBearer(r, minValidMs) } : r)));
}

/** Forgets the connection (tokens and client): « Déconnecter ». */
export async function forgetBotMcpOAuth(id: string) {
  await prisma.botMcpServer.update({ where: { id }, data: { oauthEnc: null, oauthConnectedAt: null } });
}
