/**
 * GET  /api/dashboards/[id]/widgets          → staff: every widget of every page, without its figures
 * POST /api/dashboards/[id]/widgets          → staff: add a widget
 *   Body: { type, title?, width?, config?, position?, after? }
 *   after = the widget of the same page it goes right below, or "start"
 * PUT  /api/dashboards/[id]/widgets          → staff: reorder
 *   Body: { order: string[] }  (widget ids, new order)
 */

import { MAX_WIDGETS_PER_PAGE } from "@/lib/dashboard-pages";
import { denyIfDashboardOutOfScope } from "@/lib/dashboard-auth";
import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_PAGE_ID } from "@/lib/dashboard-types";
import { prisma } from "@/lib/prisma";
import { requireStaff } from "@/lib/auth-helpers";
import { validateWidgetConfig, validateWidgetWidth } from "@/lib/dashboard-widgets";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const { id } = await params;
  const denied = await denyIfDashboardOutOfScope(guard.session, id);
  if (denied) return denied;
  const rows = await prisma.dashboardWidget.findMany({ where: { dashboardId: id }, orderBy: { position: "asc" }, select: { id: true, type: true, title: true, pageId: true, config: true } });
  const widgets = rows.map((w) => { let config = {}; try { config = JSON.parse(w.config || "{}"); } catch { /* keep {} */ } return { ...w, config }; });
  return NextResponse.json({ widgets }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const { id } = await params;
  const denied = await denyIfDashboardOutOfScope(guard.session, id);
  if (denied) return denied;

  const dashboard = await prisma.dashboard.findUnique({ where: { id }, select: { id: true } });
  if (!dashboard) return NextResponse.json({ error: "not found" }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  // Page (tab) the widget lands on: null = first page. Must belong to this dashboard.
  let pageId: string | null = null;
  if (typeof body.pageId === "string" && body.pageId && body.pageId !== DEFAULT_PAGE_ID) {
    const page = await prisma.dashboardPage.findFirst({ where: { id: body.pageId, dashboardId: id }, select: { id: true } });
    if (!page) return NextResponse.json({ error: "page introuvable" }, { status: 400 });
    pageId = page.id;
  }
  const onPage = await prisma.dashboardWidget.count({ where: { dashboardId: id, pageId } });
  if (onPage >= MAX_WIDGETS_PER_PAGE) {
    return NextResponse.json({ error: `${MAX_WIDGETS_PER_PAGE} widgets max par page` }, { status: 400 });
  }
  let config: Record<string, unknown>;
  try {
    config = validateWidgetConfig(String(body.type ?? ""), body.config);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "invalid config" }, { status: 400 });
  }

  const maxPos = await prisma.dashboardWidget.aggregate({
    where: { dashboardId: id, pageId },
    _max: { position: true },
  });
  const position = Number.isInteger(body.position)
    ? Number(body.position)
    : (maxPos._max.position ?? -1) + 1;

  const widget = await prisma.dashboardWidget.create({
    data: {
      dashboardId: id,
      pageId,
      type: String(body.type),
      title: typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 120) : null,
      width: validateWidgetWidth(body.width),
      position,
      config: JSON.stringify(config),
    },
  });
  if (typeof body.after === "string" && body.after) {
    // Placed among the widgets of its page, which are renumbered in the same order.
    const others = await prisma.dashboardWidget.findMany({ where: { dashboardId: id, pageId, id: { not: widget.id } }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { id: true } });
    const ids = others.map((w) => w.id);
    const at = body.after === "start" ? 0 : ids.indexOf(body.after) + 1;
    if (body.after === "start" || at > 0) {
      ids.splice(at, 0, widget.id);
      await prisma.$transaction(ids.map((wid, i) => prisma.dashboardWidget.update({ where: { id: wid }, data: { position: i } })));
    }
  }
  return NextResponse.json({ widget });
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const { id } = await params;
  const denied = await denyIfDashboardOutOfScope(guard.session, id);
  if (denied) return denied;

  const body = await req.json().catch(() => ({}));
  if (!Array.isArray(body.order) || body.order.some((x: unknown) => typeof x !== "string")) {
    return NextResponse.json({ error: "order must be an array of widget ids" }, { status: 400 });
  }
  const order = body.order as string[];

  const results = await prisma.$transaction(
    order.map((widgetId, index) =>
      prisma.dashboardWidget.updateMany({
        where: { id: widgetId, dashboardId: id },
        data: { position: index },
      }),
    ),
  );
  const matched = results.reduce((s, r) => s + r.count, 0);
  if (matched !== order.length) {
    return NextResponse.json(
      { error: `réorganisation partielle: ${matched}/${order.length} widgets trouvés — rechargez le dashboard` },
      { status: 409 },
    );
  }
  return NextResponse.json({ ok: true });
}
