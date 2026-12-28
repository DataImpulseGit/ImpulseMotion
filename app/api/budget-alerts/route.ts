/**
 * /api/budget-alerts — staff: the clients of the budget sheet, and who gets the Slack message.
 *   GET ?dashboardId=  → BudgetView (one client when a dashboard is given)
 *   PUT { key, userId, enabled } → adds or removes a recipient, any staff member: { ok, warning? }
 */

import { NextRequest, NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth-helpers";
import { dashboardIdInScope, getAccountScope } from "@/lib/scope";
import { loadBudgetView, setBudgetAlert } from "@/lib/budget-alerts";
import { resolveSlackIdentity } from "@/lib/client-alerts/slack-dm";

export const maxDuration = 60;
const headers = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const scope = await getAccountScope(guard.session);
  const dashboardId = req.nextUrl.searchParams.get("dashboardId") ?? undefined;
  if (dashboardId && !(await dashboardIdInScope(scope, dashboardId))) return NextResponse.json({ error: "not found" }, { status: 404, headers });
  try {
    return NextResponse.json(await loadBudgetView(guard.session.userId!, scope, dashboardId), { headers });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502, headers });
  }
}

export async function PUT(req: NextRequest) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const body = (await req.json().catch(() => null)) as { key?: unknown; userId?: unknown; enabled?: unknown } | null;
  if (typeof body?.key !== "string" || typeof body.userId !== "string" || typeof body.enabled !== "boolean") return NextResponse.json({ error: "demande invalide" }, { status: 400 });
  const { key, userId, enabled } = body as { key: string; userId: string; enabled: boolean };
  const view = await loadBudgetView(guard.session.userId!, await getAccountScope(guard.session)).catch(() => null);
  if (!view) return NextResponse.json({ error: "Feuille des budgets illisible, réessayez." }, { status: 502 });
  const row = view.rows.find((r) => r.key === key);
  if (!row) return NextResponse.json({ error: "client introuvable" }, { status: 404 });
  // Only the team: a client never gets this message.
  const person = view.people.find((p) => p.id === userId);
  if (!person) return NextResponse.json({ error: "personne introuvable dans l'équipe" }, { status: 404 });
  if (enabled && row.limit?.level === "blocked") return NextResponse.json({ error: row.limit.reason }, { status: 409 });
  await setBudgetAlert(userId, key, enabled);
  if (!enabled) return NextResponse.json({ ok: true });
  // Said now rather than discovered the day the budget is exceeded.
  let warning: string | undefined;
  let slackUnknown = false;
  try {
    slackUnknown = !(await resolveSlackIdentity(userId)).slackUserId;
    if (slackUnknown) warning = `Slack ne connaît pas l'adresse de ${person.name} : aucun message ne partira tant que cette personne n'a pas indiqué son adresse Slack dans la page Alertes.`;
  } catch {
    warning = `${person.name} fait partie des destinataires, mais Slack n'a pas pu être vérifié pour le moment.`;
  }
  return NextResponse.json({ ok: true, slackUnknown, ...(warning ? { warning } : {}) });
}
