/**
 * /api/dashboards/[id]/access — « Accès client » (lib/client-access.ts), staff.
 *   GET                                               → ClientAccess
 *   POST   { email, name?, dashboard, gonogo, bot }   → { created, tempPassword? } (shown once)
 *   PATCH  { userId, access, on }                     → access: "dashboard" | "gonogo" | "bot" (admin)
 *   PATCH  { userId, inCharge }                       → admin: consultant in charge
 *   DELETE ?userId=…                                  → takes the person out of this client
 * Every write answers with the up-to-date ClientAccess in `state`.
 */

import { NextRequest, NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth-helpers";
import { denyIfDashboardOutOfScope } from "@/lib/dashboard-auth";
import { MemberError } from "@/lib/dashboard-members";
import { addClientPerson, loadClientAccess, removeClientPerson, setClientAccess, setInCharge } from "@/lib/client-access";

type Ctx = { params: Promise<{ id: string }> };
type By = { userId: string; isAdmin: boolean };

async function run(params: Ctx["params"], fn: (id: string, by: By) => Promise<object | void>): Promise<NextResponse> {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error as NextResponse;
  const { id } = await params;
  const denied = await denyIfDashboardOutOfScope(guard.session, id);
  if (denied) return denied;
  const by = { userId: guard.session.userId, isAdmin: guard.session.baseRole === "admin" };
  try {
    const extra = await fn(id, by);
    return NextResponse.json({ ...(extra ?? {}), state: await loadClientAccess(id, by.isAdmin) });
  } catch (e) {
    if (e instanceof MemberError) return NextResponse.json({ error: e.message }, { status: e.status });
    throw e;
  }
}

export async function GET(_req: NextRequest, { params }: Ctx) {
  return run(params, async () => {});
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const b = await req.json().catch(() => ({}));
  return run(params, (id, by) => addClientPerson(id, {
    email: String(b?.email ?? ""),
    name: typeof b?.name === "string" ? b.name : null,
    access: { dashboard: b?.dashboard === true, gonogo: b?.gonogo === true, bot: b?.bot === true },
  }, by));
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const b = await req.json().catch(() => ({}));
  return run(params, async (id, by) => {
    const userId = typeof b?.userId === "string" ? b.userId : "";
    if (userId && typeof b.inCharge === "boolean") {
      if (!by.isAdmin) throw new MemberError("un admin choisit les consultants en charge", 403);
      return setInCharge(id, userId, b.inCharge);
    }
    if (!userId || typeof b?.on !== "boolean" || !["dashboard", "gonogo", "bot"].includes(b?.access)) throw new MemberError("userId, access et on requis", 400);
    return setClientAccess(id, userId, b.access, b.on, by);
  });
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  return run(params, async (id) => {
    const userId = req.nextUrl.searchParams.get("userId");
    if (!userId) throw new MemberError("userId requis", 400);
    await removeClientPerson(id, userId);
  });
}
