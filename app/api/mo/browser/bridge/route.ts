/**
 * POST /api/mo/browser/bridge → { token, relay, expiresAt } for « Mon Chrome »:
 * the Mo page hands them to the extension, which opens its link with the relay
 * (server/bridge.mjs). The token is the signed-in person's, lasts 60 s and
 * serves once; it opens that link and nothing else. Staff only, behind MO_BROWSER=1.
 */

import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth-helpers";
import { RELAY_URLS } from "@/lib/relay-server";
import { moBrowserOpen } from "@/lib/mo/turn";

export const maxDuration = 30;

export async function POST() {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const headers = { "Cache-Control": "no-store" };
  const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });
  if (!moBrowserOpen()) return fail("Mon Chrome n'est pas activé.", 503);
  // The extension connects from the person's computer: the relay's public address, in HTTPS only.
  const relay = RELAY_URLS.find((u) => /^https:\/\//.test(u));
  const secret = process.env.RELAY_SHARED_SECRET || "";
  if (!relay || !secret) return fail("Relay non configuré.", 503);
  try {
    const res = await fetch(`${relay}/api/browser/bridge`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ userId: guard.session.userId }),
      signal: AbortSignal.timeout(12_000),
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; token?: string; expiresAt?: number; path?: string; error?: string } | null;
    if (res.status === 404) return fail("Le relay n'a pas encore « Mon Chrome » : il faut le mettre à jour.", 502);
    if (!res.ok || !json?.ok || !json.token || !json.path) return fail(json?.error || "Mo n'a pas pu préparer la liaison.", 502);
    return NextResponse.json({ token: json.token, relay: `wss://${new URL(relay).host}${json.path}`, expiresAt: json.expiresAt }, { headers });
  } catch {
    return fail("Mo est injoignable pour l'instant.", 502);
  }
}
