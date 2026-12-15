/** GET /api/admin/connections/callback?code&state — HQ's answer. Handed to the relay, which holds the verifier and keeps the tokens. */
import { NextRequest, NextResponse } from "next/server";
import { requireOwner } from "@/lib/auth-helpers";
import { CONNECTIONS_ORIGIN, HQ_STATE_COOKIE, relayConnections } from "@/lib/relay-connections";

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const guard = await requireOwner();
  if ("error" in guard) return guard.error;
  const back = (query: string) => {
    const res = NextResponse.redirect(`${CONNECTIONS_ORIGIN}/admin/connexions?${query}`);
    res.cookies.set(HQ_STATE_COOKIE, "", { path: "/api/admin/connections", maxAge: 0 });
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("Referrer-Policy", "no-referrer");
    return res;
  };
  const q = req.nextUrl.searchParams;
  const state = q.get("state") ?? "";
  if (!state || state !== req.cookies.get(HQ_STATE_COOKIE)?.value) return back(`erreur=${encodeURIComponent("Cette réponse ne correspond pas à votre demande. Cliquez de nouveau sur Reconnecter.")}`);
  if (q.get("error")) return back(`erreur=${encodeURIComponent(q.get("error") === "access_denied" ? "L'accès a été refusé dans HQ." : "HQ n'a pas terminé la connexion.")}`);
  const r = await relayConnections<{ ok: boolean }>("/hq/finish", { state, code: q.get("code") ?? "" });
  return back(r.ok ? "reconnecte=hq" : `erreur=${encodeURIComponent(r.error)}`);
}
