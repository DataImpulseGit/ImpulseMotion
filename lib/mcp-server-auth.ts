/**
 * OAuth 2.1 of the ImpulseMotion MCP server (app/api/mcp) — what Claude
 * (claude.ai, Claude Desktop, Claude Code) needs to connect a person's own
 * Claude to their ImpulseMotion account:
 *
 *   /.well-known/oauth-protected-resource      → where to authenticate (RFC 9728)
 *   /.well-known/oauth-authorization-server    → endpoints (RFC 8414)
 *   POST /api/oauth/register                   → dynamic client registration (RFC 7591), public clients
 *   /oauth/authorize                           → the person signs in to ImpulseMotion and approves
 *   POST /api/oauth/token                      → code + PKCE (S256) → access + refresh tokens
 *
 * Staff only (admin, consultant): a client account is refused at approval and
 * at every call. Codes and tokens are random 32-byte strings stored as sha256,
 * never in clear; a code is single-use and lives 10 minutes, an access token 1
 * hour, a refresh token 90 days (rotated at each use, the old one revoked).
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { effectiveRole } from "@/lib/roles";

export const ACCESS_TTL_S = 3600;
const CODE_TTL_MS = 10 * 60 * 1000;
const REFRESH_TTL_MS = 90 * 24 * 3600 * 1000;
export const MCP_SCOPE = "gonogo";

export class OAuthError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
  }
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const token = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;

/** The public origin as the caller sees it (Vercel sets x-forwarded-host). */
export function publicOrigin(req: Request): string {
  const h = req.headers;
  const host = h.get("x-forwarded-host") ?? h.get("host");
  const proto = h.get("x-forwarded-proto") ?? (host?.startsWith("localhost") ? "http" : "https");
  return host ? `${proto.split(",")[0].trim()}://${host.split(",")[0].trim()}` : new URL(req.url).origin;
}

export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/api/mcp`,
    authorization_servers: [origin],
    scopes_supported: [MCP_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "ImpulseMotion",
  };
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [MCP_SCOPE],
  };
}

/** https anywhere, or http on the loopback (Claude Code / Desktop callbacks). */
export function redirectUriAllowed(uri: string): boolean {
  if (typeof uri !== "string" || uri.length > 500 || /[\s#]/.test(uri)) return false;
  try {
    const u = new URL(uri);
    if (u.protocol === "https:") return !u.username && !u.password;
    if (u.protocol === "http:") return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    return false;
  } catch { return false; }
}

export async function registerClient(body: unknown) {
  const b = (body ?? {}) as { redirect_uris?: unknown; client_name?: unknown };
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris : [];
  if (!uris.length || uris.length > 10 || !uris.every((u) => typeof u === "string" && redirectUriAllowed(u))) {
    throw new OAuthError("invalid_redirect_uri", "redirect_uris : https, ou http://localhost");
  }
  const name = typeof b.client_name === "string" ? b.client_name.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 100) : "";
  const id = `imc_${randomBytes(16).toString("hex")}`;
  await prisma.mcpServerClient.create({ data: { id, name, redirectUrisJson: JSON.stringify(uris) } });
  return {
    client_id: id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

export async function getClient(id: string) {
  if (!/^imc_[a-f0-9]{32}$/.test(id)) return null;
  const c = await prisma.mcpServerClient.findUnique({ where: { id } });
  if (!c) return null;
  let uris: string[] = [];
  try { uris = JSON.parse(c.redirectUrisJson); } catch { uris = []; }
  return { id: c.id, name: c.name, redirectUris: uris };
}

export type AuthorizeRequest = { clientId: string; redirectUri: string; state: string; codeChallenge: string; clientName: string };

/** Checks the query of /oauth/authorize. Errors that cannot go back to the client (unknown client or redirect) throw. */
export async function checkAuthorizeRequest(q: Record<string, string | undefined>): Promise<AuthorizeRequest> {
  const client = await getClient(q.client_id ?? "");
  if (!client) throw new OAuthError("invalid_client", "application inconnue : reconnectez le connecteur depuis Claude");
  const redirectUri = q.redirect_uri ?? "";
  if (!client.redirectUris.includes(redirectUri)) throw new OAuthError("invalid_request", "adresse de retour non enregistrée");
  if (q.response_type !== "code") throw new OAuthError("unsupported_response_type", "response_type=code attendu");
  if (q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge ?? "")) throw new OAuthError("invalid_request", "PKCE S256 requis");
  return { clientId: client.id, redirectUri, state: (q.state ?? "").slice(0, 500), codeChallenge: q.code_challenge!, clientName: client.name || "Claude" };
}

export async function issueCode(req: AuthorizeRequest, userId: string): Promise<string> {
  const code = token("imcode");
  await prisma.mcpServerToken.create({
    data: { kind: "code", tokenHash: sha(code), clientId: req.clientId, userId, redirectUri: req.redirectUri, codeChallenge: req.codeChallenge, expiresAt: new Date(Date.now() + CODE_TTL_MS) },
  });
  return code;
}

export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const want = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const got = Buffer.from(challenge);
  return want.length === got.length && timingSafeEqual(want, got);
}

async function issueTokens(clientId: string, userId: string) {
  const access = token("imat");
  const refresh = token("imrt");
  await prisma.mcpServerToken.createMany({
    data: [
      { kind: "access", tokenHash: sha(access), clientId, userId, expiresAt: new Date(Date.now() + ACCESS_TTL_S * 1000) },
      { kind: "refresh", tokenHash: sha(refresh), clientId, userId, expiresAt: new Date(Date.now() + REFRESH_TTL_MS) },
    ],
  });
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: MCP_SCOPE };
}

async function staffUser(userId: string) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true, name: true, email: true } });
  return u && (u.role === "admin" || u.role === "consultant") ? u : null;
}

export async function exchangeToken(form: URLSearchParams) {
  const grant = form.get("grant_type");
  const clientId = form.get("client_id") ?? "";
  if (!(await getClient(clientId))) throw new OAuthError("invalid_client", "client inconnu", 401);

  if (grant === "authorization_code") {
    const row = await prisma.mcpServerToken.findUnique({ where: { tokenHash: sha(form.get("code") ?? "") } });
    if (!row || row.kind !== "code" || row.clientId !== clientId || row.usedAt || row.revokedAt || row.expiresAt < new Date()) {
      throw new OAuthError("invalid_grant", "code invalide ou expiré");
    }
    // Single use, even when the rest fails.
    const used = await prisma.mcpServerToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
    if (used.count !== 1) throw new OAuthError("invalid_grant", "code déjà utilisé");
    if ((form.get("redirect_uri") ?? row.redirectUri) !== row.redirectUri) throw new OAuthError("invalid_grant", "redirect_uri différente");
    if (!row.codeChallenge || !pkceMatches(form.get("code_verifier") ?? "", row.codeChallenge)) throw new OAuthError("invalid_grant", "PKCE invalide");
    if (!(await staffUser(row.userId))) throw new OAuthError("access_denied", "compte non autorisé", 403);
    return issueTokens(clientId, row.userId);
  }

  if (grant === "refresh_token") {
    const row = await prisma.mcpServerToken.findUnique({ where: { tokenHash: sha(form.get("refresh_token") ?? "") } });
    if (!row || row.kind !== "refresh" || row.clientId !== clientId || row.revokedAt || row.expiresAt < new Date()) {
      throw new OAuthError("invalid_grant", "refresh token invalide ou expiré");
    }
    const revoked = await prisma.mcpServerToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (revoked.count !== 1) throw new OAuthError("invalid_grant", "refresh token déjà utilisé");
    if (!(await staffUser(row.userId))) throw new OAuthError("access_denied", "compte non autorisé", 403);
    return issueTokens(clientId, row.userId);
  }

  throw new OAuthError("unsupported_grant_type", "grant_type : authorization_code ou refresh_token");
}

/** The staff member behind a bearer token, or null (expired, revoked, not staff anymore). */
export async function verifyAccessToken(bearer: string | null) {
  const m = /^Bearer\s+(imat_[A-Za-z0-9_-]{20,})$/i.exec(bearer ?? "");
  if (!m) return null;
  const row = await prisma.mcpServerToken.findUnique({ where: { tokenHash: sha(m[1]) } });
  if (!row || row.kind !== "access" || row.revokedAt || row.expiresAt < new Date()) return null;
  const u = await staffUser(row.userId);
  // The role as applied, like the site's session: a consultant sees every client.
  return u ? { userId: u.id, role: effectiveRole(u.role), name: u.name, email: u.email } : null;
}

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
  "Access-Control-Max-Age": "600",
};
