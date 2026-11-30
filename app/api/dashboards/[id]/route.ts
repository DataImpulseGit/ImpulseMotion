/**
 * GET    /api/dashboards/[id]?since&until   → dashboard + widgets with resolved data
 *        &stream=1 → the same, as NDJSON lines: `shell` at once (the page and its widgets marked
 *        `pending`), then one `widget` line per widget as soon as its figures are read, then `done`.
 *        The fast widgets never wait for the slow ones.
 * PATCH  /api/dashboards/[id]               → staff: rename / rebind accounts
 *        (tiktokAdvertiserId: attaches a TikTok Ads advertiser, checked at TikTok — lib/tiktok-binding ;
 *         ga4PropertyId: attaches the GA4 property, checked at Google — lib/ga4 ; "" or null detaches it)
 * DELETE /api/dashboards/[id]               → staff
 */

import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_PAGE_ID, DEFAULT_PAGE_NAME } from "@/lib/dashboard-types";
import { prisma } from "@/lib/prisma";
import { isValidHqSlug } from "@/lib/hq-client-context";
import { isStaff, requireSession, requireStaff } from "@/lib/auth-helpers";
import { loadDashboardFor, denyIfDashboardOutOfScope } from "@/lib/dashboard-auth";
import { bindingOutOfScope, getAccountScope, TIKTOK_SOURCES_SELECT } from "@/lib/scope";
import { bindTikTokAdvertiser, checkTikTokBinding } from "@/lib/tiktok-binding";
import type { TikTokAdvertiser } from "@/lib/tiktok-accounts";
import { attachGa4Property, checkGa4Property, detachGa4Property, getDashboardGa4Property, type Ga4Property } from "@/lib/ga4";
import { resolveWidgets, widgetShell, grantDashboardAccess, type CompareRange } from "@/lib/dashboard-widgets";
import { dashboardTimezone } from "@/lib/dashboard-warm";
import type { ResolvedWidget } from "@/lib/dashboard-types";
import { revokeUncoveredAccess } from "@/lib/dashboard-members";
import { describeRange, prevRange, rangeFromParams, validateRange, yearAgoRange } from "@/lib/date-ranges";

export const maxDuration = 60;

const CLIENT_UNAVAILABLE = "Données momentanément indisponibles. Réessayez un peu plus tard.";

/** A client never sees the technical reason of a failure (Meta, relay, tokens…): the platform and « indisponible ». The staff keeps it. */
function forClient(message: string): string {
  const platform = /^(Meta|Google|TikTok)\b/.exec(message)?.[1];
  return platform ? `${platform} : données momentanément indisponibles` : CLIENT_UNAVAILABLE;
}

function sanitizeWidgetsForClient<T extends { error?: string; data?: unknown }>(widgets: T[]): T[] {
  return widgets.map((w) => {
    const out = { ...w };
    if (out.error) out.error = forClient(out.error);
    const data = out.data as { errors?: unknown } | undefined;
    if (data && Array.isArray(data.errors)) out.data = { ...data, errors: data.errors.map((e) => forClient(String(e))) } as T["data"];
    return out;
  });
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireSession();
  if ("error" in guard) return guard.error;
  const { id } = await params;

  const loaded = await loadDashboardFor(guard.session, id);
  if (loaded.status !== 200) {
    return NextResponse.json({ error: loaded.status === 404 ? "not found" : "forbidden" }, { status: loaded.status });
  }
  const { dashboard } = loaded;

  // Default window = last 30 FULL days ending yesterday in the account timezone
  // (same rule as the portfolio, so both surfaces show the same number).
  const timezone = await dashboardTimezone(dashboard);
  const parsed = rangeFromParams(req.nextUrl.searchParams, "last_30", { tz: timezone });
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { since, until } = parsed.range;

  // Comparison window: prev (default) | year | none | custom (cmpSince/cmpUntil)
  const compareParam = req.nextUrl.searchParams.get("compare") ?? "prev";
  const cmpSince = req.nextUrl.searchParams.get("cmpSince");
  const cmpUntil = req.nextUrl.searchParams.get("cmpUntil");
  let compare: CompareRange | null | undefined = undefined;
  if (compareParam === "none") {
    compare = null;
  } else if (compareParam === "year") {
    const shifted = yearAgoRange({ since, until });
    // clamp Feb 29 → Feb 28 on non-leap years (Date.parse rolls over instead of failing)
    const clamp = (d: string) => {
      const p = new Date(d + "T00:00:00Z");
      return Number.isNaN(p.getTime()) || !p.toISOString().startsWith(d) ? `${d.slice(0, 4)}-02-28` : d;
    };
    compare = { since: clamp(shifted.since), until: clamp(shifted.until), kind: "year" };
  } else if (compareParam === "custom") {
    const v = validateRange(cmpSince, cmpUntil);
    if (!v.ok) return NextResponse.json({ error: `cmpSince/cmpUntil : ${v.error}` }, { status: 400 });
    compare = { ...v.range, kind: "custom" };
  } else {
    compare = { ...prevRange({ since, until }), kind: "prev" };
  }

  // Pages (tabs): the implicit first page « Général » holds the widgets with
  // pageId = null (every dashboard created before pages existed), explicit
  // pages follow. Only the active page's widgets are resolved — each widget
  // costs ads API calls.
  const pages = dashboard.pages.length
    ? [{ id: DEFAULT_PAGE_ID, name: DEFAULT_PAGE_NAME, position: -1, intent: null }, ...dashboard.pages]
    : [];
  const requestedPage = req.nextUrl.searchParams.get("page");
  const activePageId = pages.length ? (pages.find((p) => p.id === requestedPage)?.id ?? DEFAULT_PAGE_ID) : DEFAULT_PAGE_ID;
  const pageWidgets = dashboard.widgets.filter((w) => (activePageId === DEFAULT_PAGE_ID ? w.pageId === null : w.pageId === activePageId));

  const staff = isStaff(guard.session);
  const described = describeRange({ since, until }, { tz: timezone });
  // Shown in the staff settings form only (a client has no use for the property id).
  const ga4 = staff ? await getDashboardGa4Property(dashboard.id).catch(() => null) : null;
  const head = {
    dashboard: {
      id: dashboard.id,
      userId: dashboard.userId,
      name: dashboard.name,
      kind: dashboard.kind,
      metaAccountId: dashboard.metaAccountId,
      googleCustomerId: dashboard.googleCustomerId,
      monthlyBudget: dashboard.monthlyBudget,
      budgetCurrency: dashboard.budgetCurrency,
      timezone,
      ...(ga4 ? { ga4: { id: ga4.id, name: ga4.name } } : {}),
    },
    since,
    until,
    rangeLabel: described.label,
    partialDay: described.partialDay,
    compare,
  };
  const forViewer = (list: ResolvedWidget[]) => (staff ? list : sanitizeWidgetsForClient(list));
  // e.g. unlinked dashboard (no Meta nor Google account) — surface the reason, not a 500
  const allFailed = (message: string) => pageWidgets.map((w) => ({ ...widgetShell(w), error: message }));

  if (req.nextUrl.searchParams.get("stream") === "1") {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let open = true;
        const send = (line: unknown) => {
          if (!open) return;
          try { controller.enqueue(encoder.encode(JSON.stringify(line) + "\n")); } catch { open = false; }
        };
        send({ type: "shell", ...head, pages, activePageId, widgets: pageWidgets.map((w) => ({ ...widgetShell(w), pending: true })) });
        try {
          await resolveWidgets(dashboard, pageWidgets, since, until, compare, (w) => send({ type: "widget", widget: forViewer([w])[0] }));
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          for (const w of forViewer(allFailed(message))) send({ type: "widget", widget: w });
          send({ type: "error", error: staff ? message : CLIENT_UNAVAILABLE });
        }
        send({ type: "done" });
        if (open) controller.close();
      },
    });
    return new Response(stream, {
      headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" },
    });
  }

  let widgets: ResolvedWidget[] = [];
  let error: string | null = null;
  try {
    widgets = await resolveWidgets(dashboard, pageWidgets, since, until, compare);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    error = message;
    widgets = allFailed(message);
  }
  widgets = forViewer(widgets);
  if (!staff && error) error = CLIENT_UNAVAILABLE;
  return NextResponse.json({
    ...head,
    ...(error ? { error } : {}),
    pages,
    activePageId,
    widgets,
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const { id } = await params;
  const denied = await denyIfDashboardOutOfScope(guard.session, id);
  if (denied) return denied;

  // With its TikTok advertisers: a change of owner must take them back from the old one too.
  const existing = await prisma.dashboard.findUnique({ where: { id }, include: { sources: TIKTOK_SOURCES_SELECT } });
  if (!existing) return NextResponse.json({ error: "not found" }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  const data: Record<string, unknown> = {};
  if (typeof body.name === "string" && body.name.trim()) data.name = body.name.trim();
  if (body.metaAccountId === null || typeof body.metaAccountId === "string") {
    data.metaAccountId = body.metaAccountId ? String(body.metaAccountId).replace(/^act_/, "") : null;
  }
  if (body.googleCustomerId === null || typeof body.googleCustomerId === "string") {
    data.googleCustomerId = body.googleCustomerId ? String(body.googleCustomerId).replace(/-/g, "") : null;
  }
  // denyIfDashboardOutOfScope above only cleared the accounts the dashboard has
  // *today*. Re-binding it to another account grants ACL on that account below,
  // so the incoming ids need the same check.
  const scope = await getAccountScope(guard.session);
  const offending = bindingOutOfScope(scope, {
    metaAccountId: data.metaAccountId as string | null | undefined,
    googleCustomerId: data.googleCustomerId as string | null | undefined,
  });
  if (offending) {
    return NextResponse.json({ error: `compte hors périmètre : ${offending}` }, { status: 403 });
  }
  // A TikTok advertiser is not a column: checked here, stored as a source below.
  let tiktok: TikTokAdvertiser | null = null;
  if (typeof body.tiktokAdvertiserId === "string" && body.tiktokAdvertiserId.trim()) {
    const checked = await checkTikTokBinding(body.tiktokAdvertiserId, scope);
    if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: checked.status });
    tiktok = checked.advertiser;
  }
  // Same for the GA4 property: looked up at Google first, stored as a source below.
  let ga4: Ga4Property | null = null;
  const ga4Detach = "ga4PropertyId" in body && (body.ga4PropertyId === null || body.ga4PropertyId === "");
  if (typeof body.ga4PropertyId === "string" && body.ga4PropertyId.trim()) {
    const checked = await checkGa4Property(body.ga4PropertyId);
    if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: checked.status });
    ga4 = checked.property;
  }
  // HQ folder of the client (projects/{slug}); changing it drops the cached brief.
  if (body.hqSlug === null || body.hqSlug === "" || typeof body.hqSlug === "string") {
    const slug = typeof body.hqSlug === "string" ? body.hqSlug.trim().toLowerCase() : "";
    if (slug && !isValidHqSlug(slug)) return NextResponse.json({ error: "hqSlug invalide (a-z, 0-9, tirets)" }, { status: 400 });
    if ((slug || null) !== existing.hqSlug) {
      data.hqSlug = slug || null;
      data.hqContextMd = null;
      data.hqContextAt = null;
    }
  }
  // Opt-in AI reporting: null | "weekly" | "monthly"
  if (body.reportFrequency === null || ["weekly", "monthly", "none"].includes(String(body.reportFrequency))) {
    data.reportFrequency = body.reportFrequency && body.reportFrequency !== "none" ? String(body.reportFrequency) : null;
  }
  // Monthly media budget of the client (pacing) — takes precedence over AccountBudget.
  if ("monthlyBudget" in body) {
    if (body.monthlyBudget === null || body.monthlyBudget === "") data.monthlyBudget = null;
    else {
      const n = Number(body.monthlyBudget);
      if (!Number.isFinite(n) || n <= 0 || n > 1e9) return NextResponse.json({ error: "monthlyBudget doit être un nombre > 0" }, { status: 400 });
      data.monthlyBudget = Math.round(n * 100) / 100;
    }
  }
  if ("budgetCurrency" in body) {
    if (body.budgetCurrency === null || body.budgetCurrency === "") data.budgetCurrency = null;
    else {
      const c = String(body.budgetCurrency).trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(c)) return NextResponse.json({ error: "budgetCurrency doit être un code ISO 4217 (EUR, ZAR…)" }, { status: 400 });
      data.budgetCurrency = c;
    }
  }
  // Re-link the dashboard to another client login (grants matching ACL rows).
  // Handing an account to another login is ACL management → admin only.
  if (typeof body.userId === "string" && body.userId && body.userId !== existing.userId) {
    if (guard.session.baseRole !== "admin") {
      return NextResponse.json({ error: "réservé aux admins" }, { status: 403 });
    }
    const target = await prisma.user.findUnique({ where: { id: body.userId } });
    if (!target) return NextResponse.json({ error: "target user not found" }, { status: 404 });
    data.userId = body.userId;
  }
  if (Object.keys(data).length === 0 && !tiktok && !ga4 && !ga4Detach) {
    return NextResponse.json({ error: "nothing to update" }, { status: 400 });
  }
  if (tiktok) await bindTikTokAdvertiser(id, tiktok);
  if (ga4) await attachGa4Property(id, ga4);
  else if (ga4Detach) await detachGa4Property(id);
  if (Object.keys(data).length === 0) return NextResponse.json({ dashboard: existing });
  const dashboard = await prisma.dashboard.update({ where: { id }, data });
  // Access follows the binding: the owner (resolver's ACL re-check) and every
  // attached person get the new accounts, and lose the old ones unless another
  // dashboard of theirs still covers them.
  const members = await prisma.dashboardMember.findMany({ where: { dashboardId: id }, select: { userId: true } });
  const people = new Set([dashboard.userId, ...members.map((m) => m.userId)]);
  for (const uid of people) await grantDashboardAccess(uid, dashboard);
  for (const uid of new Set([...people, existing.userId])) await revokeUncoveredAccess(uid, existing);
  return NextResponse.json({ dashboard });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const { id } = await params;
  const denied = await denyIfDashboardOutOfScope(guard.session, id);
  if (denied) return denied;
  const existing = await prisma.dashboard.findUnique({
    where: { id },
    select: {
      userId: true, metaAccountId: true, googleCustomerId: true, members: { select: { userId: true } },
      sources: { where: { kind: "tiktok" }, select: { kind: true, externalId: true } },
    },
  });
  await prisma.dashboard.delete({ where: { id } }).catch(() => null);
  // Closing the silo closes the access it had opened.
  if (existing) {
    for (const uid of new Set([existing.userId, ...existing.members.map((m) => m.userId)])) {
      await revokeUncoveredAccess(uid, existing);
    }
  }
  return NextResponse.json({ ok: true });
}
