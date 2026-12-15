/** GET /api/admin/connections[?refresh=1] → the state of the relay's connections. Owner only. */
import { NextRequest, NextResponse } from "next/server";
import { requireOwner } from "@/lib/auth-helpers";
import { relayConnections, type ConnectionsStatus } from "@/lib/relay-connections";

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const guard = await requireOwner();
  if ("error" in guard) return guard.error;
  const r = await relayConnections<ConnectionsStatus>(req.nextUrl.searchParams.get("refresh") === "1" ? "?refresh=1" : "");
  return r.ok
    ? NextResponse.json(r.json, { headers: { "Cache-Control": "no-store" } })
    : NextResponse.json({ error: r.error }, { status: r.status });
}
