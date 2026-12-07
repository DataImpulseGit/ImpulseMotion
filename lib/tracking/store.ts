/**
 * Tracking monitor — what is kept of a night.
 *
 * TrackingScan: one row per client per day (the reading and its verdict), 60
 * days kept. TrackingFinding: each problem followed over the nights. A finding
 * not seen again is closed after TWO quiet runs (one clean night can be a
 * banner the robot failed to accept), and reopened if it comes back.
 */

import { prisma } from "@/lib/prisma";
import { bareHost, mergeTags } from "@/lib/tracking/site-parse";
import { statusOf, type ClientReading, type Finding, type PreviousState, type ScanStatus } from "@/lib/tracking/types";

const KEEP_DAYS = 60;

/**
 * What the robot saw on each site over the last seven scans before `day`:
 * the union of the tags (a tag seen once in the week is expected tonight),
 * the containers and the consent tool of the most recent readable visit.
 * Visits where the site was down or blocked the robot teach nothing and are left out.
 */
export async function previousState(clientId: string, day: string): Promise<PreviousState | null> {
  const rows = await prisma.trackingScan.findMany({ where: { clientId, day: { lt: day } }, orderBy: { day: "desc" }, take: 7, select: { dataJson: true } });
  const byHost = new Map<string, PreviousState["sites"][number]>();
  for (const row of rows) {
    let reading: ClientReading;
    try { reading = JSON.parse(row.dataJson) as ClientReading; } catch { continue; }
    for (const s of reading.sites ?? []) {
      if (s.error !== null || s.blocked || s.status === null || s.status >= 400) continue;
      // Tags that need consent only count from a visit where consent was given (or not asked).
      const judged = s.consentClicked || !s.cmp;
      const key = bareHost(s.host);
      const cur = byHost.get(key);
      if (!cur) byHost.set(key, { host: s.host, after: judged ? s.after : { ...s.after, ga4: [], metaPixels: [], googleAdsHits: [] }, containers: s.containers, consentClicked: judged, cmp: s.cmp, status: s.status, blocked: false, error: null });
      else if (judged) byHost.set(key, { ...cur, after: mergeTags(cur.after, s.after), consentClicked: true });
      else byHost.set(key, { ...cur, after: { ...cur.after, gtm: mergeTags(cur.after, s.after).gtm } });
    }
  }
  return byHost.size ? { sites: Array.from(byHost.values()) } : null;
}

export interface SaveResult { status: ScanStatus; opened: Finding[]; resolved: string[] }

/**
 * Stores the scan and moves the findings: seen → open (created, or reopened),
 * not seen → one more miss, closed at two. `opened` = findings that were not
 * open before this run: what a digest may announce.
 */
export async function saveScan(clientId: string, runDay: string, reading: ClientReading, findings: Finding[], durationMs: number): Promise<SaveResult> {
  // A client set aside (an access is missing) keeps its reading, but carries no verdict and no open finding.
  const aside = (reading.missing?.length ?? 0) > 0;
  if (aside) findings = [];
  const status = aside ? "unknown" : statusOf(findings, reading);
  const dataJson = JSON.stringify(reading);
  const counts = { critical: findings.filter((f) => f.severity === "critical").length, warning: findings.filter((f) => f.severity === "warning").length };
  await prisma.trackingScan.upsert({
    where: { clientId_day: { clientId, day: runDay } },
    create: { clientId, day: runDay, status, dataJson, durationMs, ...counts },
    update: { status, dataJson, durationMs, ...counts, createdAt: new Date() },
  });

  const existing = await prisma.trackingFinding.findMany({ where: { clientId } });
  const byKey = new Map(existing.map((f) => [f.key, f]));
  const now = new Date();
  const opened: Finding[] = [];
  const resolved: string[] = [];
  for (const f of findings) {
    const prev = byKey.get(f.key);
    if (!prev) {
      await prisma.trackingFinding.create({ data: { clientId, key: f.key, kind: f.kind, layer: f.layer, severity: f.severity, title: f.title, detail: f.detail, firstSeenAt: now, lastSeenAt: now } });
      opened.push(f);
    } else {
      const reopened = prev.status !== "open";
      // A warning that turns critical is news too.
      const escalated = !reopened && prev.severity !== "critical" && f.severity === "critical";
      await prisma.trackingFinding.update({
        where: { id: prev.id },
        data: { kind: f.kind, layer: f.layer, severity: f.severity, title: f.title, detail: f.detail, status: "open", missCount: 0, lastSeenAt: now, resolvedAt: null, ...(reopened ? { firstSeenAt: now, notifiedAt: null } : {}) },
      });
      if (reopened || escalated) opened.push(f);
    }
  }
  const seen = new Set(findings.map((f) => f.key));
  for (const prev of existing) {
    if (prev.status !== "open" || seen.has(prev.key)) continue;
    const missCount = prev.missCount + 1;
    // Context lines (info) vanish at once; a problem needs two quiet runs.
    const close = aside || prev.severity === "info" || missCount >= 2;
    await prisma.trackingFinding.update({ where: { id: prev.id }, data: close ? { status: "resolved", resolvedAt: now, missCount } : { missCount } });
    if (close) resolved.push(prev.title);
  }
  return { status, opened, resolved };
}

export async function pruneScans(): Promise<void> {
  const limit = new Date(Date.now() - KEEP_DAYS * 86400_000).toISOString().slice(0, 10);
  await prisma.trackingScan.deleteMany({ where: { day: { lt: limit } } });
  await prisma.trackingFinding.deleteMany({ where: { status: "resolved", resolvedAt: { lt: new Date(Date.now() - KEEP_DAYS * 86400_000) } } });
}
