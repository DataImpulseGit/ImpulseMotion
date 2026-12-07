/**
 * Tracking monitor — settings of one client, staff only.
 *
 * PATCH { siteUrl?, ga4PropertyId?, muted?, note? }
 *   siteUrl       the page(s) the robot opens, one per line ("" = back to the automatic choice: where the ads send people)
 *   ga4PropertyId the GA4 property to compare with ("" = automatic), checked at Google before it is kept
 *   muted         true = the client is left out of the nightly check
 * The client must be in the caller's scope (lib/scope.ts). Applies from the next night.
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireStaff } from "@/lib/auth-helpers";
import { clientInScope, parseAlertAccounts } from "@/lib/auto-alerts/clients";
import { checkGa4Property } from "@/lib/ga4";
import { getAccountScope } from "@/lib/scope";
import { parseSiteUrls } from "@/lib/tracking/targets";

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ clientId: string }> }) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const { clientId } = await ctx.params;
  const client = await prisma.alertClient.findUnique({ where: { id: clientId }, select: { id: true, accountsJson: true } });
  const scope = await getAccountScope(guard.session);
  if (!client || !clientInScope(scope, parseAlertAccounts(client.accountsJson))) return NextResponse.json({ error: "Client introuvable" }, { status: 404 });

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const data: { siteUrl?: string | null; ga4PropertyId?: string | null; muted?: boolean; note?: string | null } = {};
  if (typeof body.siteUrl === "string") {
    const urls = parseSiteUrls(body.siteUrl);
    if (body.siteUrl.trim() && !urls.length) return NextResponse.json({ error: "Adresse de site invalide : une adresse web par ligne (https://www.exemple.fr/)." }, { status: 400 });
    data.siteUrl = urls.length ? urls.join("\n") : null;
  }
  if (typeof body.ga4PropertyId === "string") {
    if (!body.ga4PropertyId.trim()) data.ga4PropertyId = null;
    else {
      const checked = await checkGa4Property(body.ga4PropertyId);
      if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: checked.status });
      data.ga4PropertyId = checked.property.id;
    }
  }
  if (typeof body.muted === "boolean") data.muted = body.muted;
  if (typeof body.note === "string") data.note = body.note.trim().slice(0, 500) || null;
  if (!Object.keys(data).length) return NextResponse.json({ error: "Rien à modifier" }, { status: 400 });

  const updatedBy = guard.session.user?.email ?? guard.session.userId;
  const target = await prisma.trackingTarget.upsert({ where: { clientId }, create: { clientId, ...data, updatedBy }, update: { ...data, updatedBy } });
  return NextResponse.json({ target: { siteUrl: target.siteUrl ?? "", ga4PropertyId: target.ga4PropertyId ?? "", muted: target.muted, note: target.note ?? "" } });
}
