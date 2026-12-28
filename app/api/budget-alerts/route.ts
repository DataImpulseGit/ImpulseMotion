/**
 * /api/budget-alerts — staff: the clients of the budget sheet, and one's own Slack alerts.
 *   GET ?dashboardId=  → BudgetView (one client when a dashboard is given)
 *   PUT { key, enabled } → { ok, warning? }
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
  const userId = guard.session.userId!;
  const body = (await req.json().catch(() => null)) as { key?: unknown; enabled?: unknown } | null;
  if (typeof body?.key !== "string" || typeof body.enabled !== "boolean") return NextResponse.json({ error: "demande invalide" }, { status: 400 });
  if (body.enabled) {
    const view = await loadBudgetView(userId, await getAccountScope(guard.session)).catch(() => null);
    if (!view) return NextResponse.json({ error: "Feuille des budgets illisible, réessayez." }, { status: 502 });
    const row = view.rows.find((r) => r.key === body.key);
    if (!row) return NextResponse.json({ error: "client introuvable" }, { status: 404 });
    if (row.limit?.level === "blocked") return NextResponse.json({ error: row.limit.reason }, { status: 409 });
  }
  await setBudgetAlert(userId, body.key, body.enabled);
  if (!body.enabled) return NextResponse.json({ ok: true });
  // Said now rather than discovered the day the budget is exceeded.
  let warning: string | undefined;
  try {
    const slack = await resolveSlackIdentity(userId);
    if (!slack.slackUserId) warning = "Slack ne connaît pas votre adresse e-mail : indiquez celle de votre compte Slack dans la page Alertes, sinon aucun message ne partira.";
  } catch {
    warning = "Alerte enregistrée, mais Slack n'a pas pu être vérifié pour le moment.";
  }
  return NextResponse.json({ ok: true, ...(warning ? { warning } : {}) });
}
