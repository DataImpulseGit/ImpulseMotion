"use server";

/**
 * Approval of /oauth/authorize: returns the address to send the browser back
 * to (the client's registered redirect, with the code or the refusal). The
 * page navigates there itself: a redirect answering a form post would be
 * stopped by the site's CSP (form-action 'self').
 */

import { auth } from "@/auth";
import { checkAuthorizeRequest, issueCode } from "@/lib/mcp-server-auth";

function back(redirectUri: string, params: Record<string, string>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  return u.toString();
}

export async function decide(query: Record<string, string>, allow: boolean): Promise<{ url: string }> {
  const req = await checkAuthorizeRequest(query);
  if (!allow) return { url: back(req.redirectUri, { error: "access_denied", state: req.state }) };
  const session = await auth();
  if (!session?.userId || (session.baseRole !== "admin" && session.baseRole !== "consultant")) {
    return { url: back(req.redirectUri, { error: "access_denied", error_description: "compte non autorisé", state: req.state }) };
  }
  const code = await issueCode(req, session.userId);
  return { url: back(req.redirectUri, { code, state: req.state }) };
}
