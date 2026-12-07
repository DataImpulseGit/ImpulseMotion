/**
 * Tracking monitor — who is checked, and against what.
 *
 * The clients are those of the registry (AlertClient) that still spend. For
 * each one, without anybody filling anything in:
 *   sites → where its ads send people (landing pages of the creative warehouse, last 45 days)
 *   GA4   → the property attached to one of its dashboards; else found later from the tag the robot sees (ga4-index.ts)
 * A TrackingTarget row lets the staff correct either, or mute a client.
 */

import { prisma } from "@/lib/prisma";
import { parseAlertAccounts } from "@/lib/auto-alerts/clients";
import { isSiteHost, pickSiteHosts } from "@/lib/tracking/site-parse";

export interface TrackingClient {
  clientId: string;
  name: string;
  metaAccounts: Array<{ id: string; name: string }>;
  googleAccounts: Array<{ id: string; name: string }>;
  siteUrls: string[];
  siteSource: "manual" | "ads" | "none";
  /** Per site address, the page the ads use most on that host: tried when the home page shows no tag at all (country selector, 404…). */
  fallbackUrls: Record<string, string>;
  ga4: { id: string; name: string; via: "manual" | "dashboard" } | null;
  muted: boolean;
}

const normMeta = (id: string) => id.replace(/^act_/, "");
const normGoogle = (id: string) => id.replace(/-/g, "");

/** Addresses typed by the staff: one per line, « https:// » added when missing, anything that is not a web address dropped. */
export function parseSiteUrls(raw: string | null | undefined): string[] {
  const out: string[] = [];
  for (const line of (raw ?? "").split(/[\n,;]+/)) {
    const t = line.trim();
    if (!t) continue;
    try {
      const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
      if (isSiteHost(u.hostname)) out.push(u.toString());
    } catch { /* not an address */ }
  }
  return Array.from(new Set(out)).slice(0, 3);
}

export async function listTrackingClients(opts: { clientIds?: string[]; includeMuted?: boolean; ignoreTargets?: boolean } = {}): Promise<TrackingClient[]> {
  const [clients, targets, landings, pages, ga4Sources] = await Promise.all([
    prisma.alertClient.findMany({ where: { gone: false, dormant: false, ...(opts.clientIds ? { id: { in: opts.clientIds } } : {}) }, select: { id: true, name: true, accountsJson: true }, orderBy: { name: "asc" } }),
    opts.ignoreTargets ? Promise.resolve([]) : prisma.trackingTarget.findMany(),
    prisma.$queryRaw<Array<{ platform: string; accountId: string; host: string | null; n: number }>>`
      SELECT "platform", "accountId", lower(substring("landingUrl" from '^https?://([^/?#]+)')) AS host, count(*)::int AS n
      FROM "AdCatalog" WHERE "landingUrl" IS NOT NULL AND "lastSeenAt" > now() - interval '45 days'
      GROUP BY 1, 2, 3`,
    prisma.$queryRaw<Array<{ platform: string; accountId: string; page: string | null; n: number }>>`
      SELECT "platform", "accountId", substring("landingUrl" from '^(https?://[^?#]+)') AS page, count(*)::int AS n
      FROM "AdCatalog" WHERE "landingUrl" IS NOT NULL AND "lastSeenAt" > now() - interval '45 days'
      GROUP BY 1, 2, 3 ORDER BY 4 DESC`,
    prisma.dashboardSource.findMany({ where: { kind: "ga4", status: { not: "disabled" } }, select: { externalId: true, label: true, dashboard: { select: { metaAccountId: true, googleCustomerId: true } } }, orderBy: { createdAt: "asc" } }),
  ]);
  const targetOf = new Map(targets.map((t) => [t.clientId, t]));
  const landingOf = new Map<string, Array<{ host: string | null; n: number }>>();
  for (const l of landings) { const k = `${l.platform}:${l.accountId}`; const list = landingOf.get(k) ?? []; list.push({ host: l.host, n: l.n }); landingOf.set(k, list); }
  const ga4Of = new Map<string, { id: string; name: string }>();
  for (const s of ga4Sources) {
    const v = { id: s.externalId, name: s.label ?? s.externalId };
    if (s.dashboard.metaAccountId) ga4Of.set(`meta:${normMeta(s.dashboard.metaAccountId)}`, v);
    if (s.dashboard.googleCustomerId) ga4Of.set(`google:${normGoogle(s.dashboard.googleCustomerId)}`, v);
  }

  const out: TrackingClient[] = [];
  for (const c of clients) {
    const accounts = parseAlertAccounts(c.accountsJson);
    const metaAccounts = accounts.filter((a) => a.platform === "meta").map((a) => ({ id: normMeta(a.accountId), name: a.name }));
    const googleAccounts = accounts.filter((a) => a.platform === "google").map((a) => ({ id: normGoogle(a.accountId), name: a.name }));
    if (!metaAccounts.length && !googleAccounts.length) continue; // TikTok-only clients: nothing to cross-check yet
    const target = targetOf.get(c.id);
    if (target?.muted && !opts.includeMuted) continue;
    const manual = parseSiteUrls(target?.siteUrl);
    const keys = [...metaAccounts.map((a) => `meta:${a.id}`), ...googleAccounts.map((a) => `google:${a.id}`)];
    const hosts = pickSiteHosts(keys.flatMap((k) => landingOf.get(k) ?? []));
    const dashboardGa4 = keys.map((k) => ga4Of.get(k)).find(Boolean) ?? null;
    const fallbackUrls: Record<string, string> = {};
    if (!manual.length) {
      const mine = pages.filter((p) => keys.includes(`${p.platform}:${p.accountId}`) && p.page);
      for (const h of hosts) {
        const top = mine.find((p) => { try { return new URL(p.page as string).hostname.toLowerCase() === h && new URL(p.page as string).pathname.length > 1; } catch { return false; } });
        if (top?.page) fallbackUrls[`https://${h}/`] = top.page;
      }
    }
    out.push({
      fallbackUrls,
      clientId: c.id, name: c.name, metaAccounts, googleAccounts,
      siteUrls: manual.length ? manual : hosts.map((h) => `https://${h}/`),
      siteSource: manual.length ? "manual" : hosts.length ? "ads" : "none",
      ga4: target?.ga4PropertyId ? { id: target.ga4PropertyId, name: target.ga4PropertyId, via: "manual" } : dashboardGa4 ? { ...dashboardGa4, via: "dashboard" } : null,
      muted: !!target?.muted,
    });
  }
  return out;
}
