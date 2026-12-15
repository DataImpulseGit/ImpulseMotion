/**
 * GET /api/admin/connections/start → sends the owner's browser to HQ's
 * sign-in. The state is kept in a cookie too, so the answer is only accepted
 * from the browser that asked: a link sent by someone else cannot attach
 * their HQ account to the agency's server.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireOwner } from "@/lib/auth-helpers";
import { CONNECTIONS_ORIGIN, HQ_STATE_COOKIE, relayConnections } from "@/lib/relay-connections";

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  // HQ comes back to impulsemotion.ai: started elsewhere, the session and the cookie would be missing there.
  if (req.nextUrl.hostname !== new URL(CONNECTIONS_ORIGIN).hostname) return NextResponse.redirect(`${CONNECTIONS_ORIGIN}/admin/connexions`);
  const guard = await requireOwner();
  if ("error" in guard) return guard.error;
  const r = await relayConnections<{ url: string; state: string }>("/hq/start", {});
  if (!r.ok || !r.json.url.startsWith("https://hq-mcp.hq.computer/")) {
    return NextResponse.redirect(`${CONNECTIONS_ORIGIN}/admin/connexions?erreur=${encodeURIComponent(r.ok ? "Adresse de connexion inattendue." : r.error)}`);
  }
  const res = NextResponse.redirect(r.json.url);
  res.headers.set("Cache-Control", "no-store");
  res.cookies.set(HQ_STATE_COOKIE, r.json.state, { httpOnly: true, secure: true, sameSite: "lax", path: "/api/admin/connections", maxAge: 600 });
  return res;
}
