/**
 * Dashboards opened by clients, prepared before they arrive.
 *
 * A dashboard reads Meta, Google and TikTok through the KPI cache, and the
 * default period (« 30 full days ending yesterday ») moves every night: the
 * first visit of the day found nothing ready and waited for every platform
 * (about 10 s on a large account, the creatives alone taking most of it).
 * `warmClientDashboards` resolves the widgets of every page of the dashboards
 * a client can open, on the periods of the page's buttons, so that visit is
 * served from the cache. Nothing is stored here: resolving fills the cache,
 * a failure stores nothing and the next pass tries again.
 */

import { prisma } from "@/lib/prisma";
import { getAccountProfileSettings } from "@/lib/account-settings";
import { getDashboardTikTokAccounts } from "@/lib/tiktok-dashboard";
import { resolveWidgets } from "@/lib/dashboard-widgets";
import { lastFullDays, prevRange } from "@/lib/date-ranges";

/** Timezone the default period of a dashboard is counted in: the Meta account's, TikTok's when alone, else UTC. */
export async function dashboardTimezone(dashboard: { id: string; metaAccountId: string | null; googleCustomerId: string | null }): Promise<string | null> {
  if (dashboard.metaAccountId) {
    try { return (await getAccountProfileSettings("meta", dashboard.metaAccountId)).timezone; } catch { return null; }
  }
  if (!dashboard.googleCustomerId) {
    // TikTok alone: the advertiser's timezone, kept when it was attached.
    try { return (await getDashboardTikTokAccounts(dashboard.id)).find((a) => a.timezone)?.timezone ?? null; } catch { return null; }
  }
  return null;
}

/** Periods of the buttons of the page; the first one is the period the page opens on. */
export const WARM_PERIODS = [30, 7, 90] as const;

export interface WarmReport {
  dashboards: number;
  /** One line per (dashboard, period) resolved: widgets read, widgets in error, time spent. */
  passes: Array<{ dashboard: string; days: number; widgets: number; errors: number; ms: number }>;
  failed: string[];
  /** True when the deadline cut the run short. */
  partial: boolean;
}

/**
 * Resolves the dashboards open to clients, one at a time (the platforms are
 * rate limited per account). The opening period of EVERY dashboard comes
 * first, the other periods follow while time remains.
 */
export async function warmClientDashboards(opts: { deadline: number; now?: Date }): Promise<WarmReport> {
  const dashboards = await prisma.dashboard.findMany({
    where: { OR: [{ user: { role: "client" } }, { members: { some: { dashboardHidden: false, user: { role: "client" } } } }] },
    select: {
      id: true, userId: true, name: true, metaAccountId: true, googleCustomerId: true,
      widgets: { orderBy: { position: "asc" }, select: { id: true, type: true, title: true, width: true, position: true, config: true, pageId: true } },
    },
  });
  const report: WarmReport = { dashboards: dashboards.length, passes: [], failed: [], partial: false };
  const timezones = new Map<string, string | null>();
  for (const days of WARM_PERIODS) {
    for (const d of dashboards) {
      if (Date.now() > opts.deadline) { report.partial = true; return report; }
      if (!d.widgets.length) continue;
      const started = Date.now();
      try {
        if (!timezones.has(d.id)) timezones.set(d.id, await dashboardTimezone(d));
        const range = lastFullDays(days, { tz: timezones.get(d.id), now: opts.now });
        // Every page at once: the widgets of all the tabs share the same account reads.
        const resolved = await resolveWidgets(d, d.widgets, range.since, range.until, { ...prevRange(range), kind: "prev" });
        report.passes.push({ dashboard: d.name, days, widgets: resolved.length, errors: resolved.filter((w) => w.error).length, ms: Date.now() - started });
      } catch (e) {
        report.failed.push(`${d.name} (${days} j) : ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
      }
    }
  }
  return report;
}
