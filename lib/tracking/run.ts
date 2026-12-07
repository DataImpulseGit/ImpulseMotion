/**
 * Tracking monitor — one night's run (scripts/tracking-monitor.ts, systemd timer on the relay host).
 *
 * Client after client, one at a time (1 vCPU, one Chromium): open the sites,
 * find the GA4 property, read the tools, apply the rules, store. A read that
 * fails is written down for that client and never becomes an alert; a client
 * that fails entirely does not stop the others.
 *
 * Slack: OFF unless TRACKING_SLACK=1 and TRACKING_SLACK_CHANNEL are set. Then
 * ONE message per run, only for breaks that opened this run (critical), ten
 * lines at most, and a same break on many clients at once is said in one line
 * (it is the platform or the robot, not forty clients).
 */

import { prisma } from "@/lib/prisma";
import { postDigest } from "@/lib/auto-alerts/slack";
import { ACCESS_LABEL, missingAccess, type AccessGap } from "@/lib/tracking/access";
import { SITE_REGRESSION_KINDS, addDays, evaluate, sumWindow } from "@/lib/tracking/checks";
import { composeDigest } from "@/lib/tracking/digest";
import { mergeTags } from "@/lib/tracking/site-parse";
import { loadGa4Index, matchGa4Property, type Ga4Stream } from "@/lib/tracking/ga4-index";
import { readAdsAccount, readGa4, readPixels } from "@/lib/tracking/sources";
import { previousState, pruneScans, saveScan } from "@/lib/tracking/store";
import { listTrackingClients, type TrackingClient } from "@/lib/tracking/targets";
import { statusOf, type ClientReading, type DayValue, type Finding, type ScanStatus, type SiteObservation } from "@/lib/tracking/types";

export interface SiteScannerLike { scan(url: string): Promise<SiteObservation>; close(): Promise<void> }

export interface RunOptions {
  clientIds?: string[];
  /** Read and judge, send nothing, store no scan and no finding (the tracking tables are not even read; only the weekly GA4 index is cached). */
  dry?: boolean;
  /** Stop starting new clients after this time (ms epoch). */
  deadline: number;
  refreshGa4Index?: boolean;
  log?: (line: string) => void;
}

export interface ClientResult { clientId: string; name: string; status: ScanStatus; findings: Finding[]; opened: Finding[]; errors: ClientReading["errors"]; ms: number; reading: ClientReading }
export interface RunSummary { day: string; clients: ClientResult[]; skipped: number; /** Clients set aside: an access is missing. */ aside: number; digest: string | null; sent: boolean }

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200);

/** Keeps the busiest series only: a pixel can know sixty custom events, the page shows a dozen. */
function trimSeries(map: Record<string, DayValue[]>, max: number): Record<string, DayValue[]> {
  const entries = Object.entries(map).map(([k, s]) => [k, s, s.reduce((a, d) => a + d.value, 0)] as const).filter(([, , total]) => total > 0);
  entries.sort((a, b) => b[2] - a[2]);
  return Object.fromEntries(entries.slice(0, max).map(([k, s]) => [k, s]));
}

async function readClient(client: TrackingClient, scanner: SiteScannerLike | null, index: Ga4Stream[], day: string): Promise<{ reading: ClientReading; ga4Identified: boolean }> {
  const reading: ClientReading = { day, sites: [], pixels: [], ads: [], ga4: null, errors: [] };
  if (scanner) {
    for (const url of client.siteUrls) {
      let obs = await scanner.scan(url);
      // A home page that shows nothing (country selector, 404, timeout) says nothing about the pages the ads use: read the busiest landing page instead.
      const fallback = client.fallbackUrls[url];
      const empty = obs.error !== null || (obs.status !== null && obs.status >= 400 && !obs.blocked) || (!obs.blocked && !obs.after.gtm.length && !obs.after.ga4Loaded.length && !obs.after.ga4.length && !obs.after.metaPixels.length);
      if (empty && fallback) {
        const second = await scanner.scan(fallback);
        if (second.error === null && !second.blocked && (second.status ?? 500) < 400) obs = second;
      }
      reading.sites.push(obs);
    }
  }

  // Ad accounts first: an account that spent nothing in 28 days is left out of the checks.
  for (const [platform, accounts] of [["meta", client.metaAccounts], ["google", client.googleAccounts]] as const) {
    for (const a of accounts) {
      try {
        const series = await readAdsAccount(platform, a, day);
        if (series.actions) series.actions = trimSeries(series.actions, 15);
        if (sumWindow(series.spend, day, 28) > 0) reading.ads.push(series);
      } catch (e) { reading.errors.push({ source: `${platform === "meta" ? "Meta" : "Google Ads"} ${a.name}`, message: message(e) }); }
    }
  }
  const activeMeta = client.metaAccounts.filter((a) => reading.ads.some((s) => s.platform === "meta" && s.accountId === a.id));
  if (activeMeta.length) {
    try {
      reading.pixels = (await readPixels(activeMeta, day)).map((p) => ({ ...p, events: trimSeries(p.events, 12) }));
    } catch (e) { reading.errors.push({ source: "Pixel Meta", message: message(e) }); }
  }

  const seenIds = Array.from(new Set(reading.sites.flatMap((s) => [...s.after.ga4, ...s.after.ga4Loaded])));
  const property = client.ga4 ?? matchGa4Property(index, seenIds, reading.sites.map((s) => s.host));
  if (property) {
    try {
      const ga4 = await readGa4(property, day);
      // A manual id has no name yet: take the one of the index when it knows the property.
      if (ga4.propertyName === ga4.propertyId) ga4.propertyName = index.find((s) => s.propertyId === ga4.propertyId)?.propertyName ?? ga4.propertyName;
      ga4.keyEvents = trimSeries(ga4.keyEvents, 12);
      reading.ga4 = ga4;
    } catch (e) { reading.errors.push({ source: `GA4 ${property.name}`, message: message(e) }); }
  }
  return { reading, ga4Identified: !!property };
}

export async function runTracking(scanner: SiteScannerLike | null, opts: RunOptions): Promise<RunSummary> {
  const log = opts.log ?? (() => undefined);
  const runDay = new Date().toISOString().slice(0, 10);
  const day = addDays(runDay, -1);
  const clients = await listTrackingClients({ clientIds: opts.clientIds, ignoreTargets: opts.dry });
  const index = await loadGa4Index({ refresh: opts.refreshGa4Index, log });
  log(`${clients.length} clients à contrôler, journée jugée : ${day}`);

  // Several clients can share a site (three Vorwerk entities, one vorwerk.com): each address is opened once per run.
  const seen = new Map<string, Promise<SiteObservation>>();
  const cached: SiteScannerLike | null = scanner && {
    scan: (url) => { const hit = seen.get(url); if (hit) return hit; const p = scanner.scan(url); seen.set(url, p); return p; },
    close: () => scanner.close(),
  };
  const results: ClientResult[] = [];
  let skipped = 0;
  let aside = 0;
  for (const client of clients) {
    if (Date.now() > opts.deadline) { skipped++; continue; }
    const t0 = Date.now();
    try {
      const { reading, ga4Identified } = await readClient(client, cached, index, day);
      const previous = opts.dry ? null : await previousState(client.clientId, runDay);
      // Only clients we can read end to end are judged: the others are set aside with what is missing.
      const missing: AccessGap[] = missingAccess(reading, { siteKnown: client.siteUrls.length > 0, ga4Identified, previous, sitesSkipped: !scanner });
      if (missing.length) {
        reading.missing = missing;
        const ms = Date.now() - t0;
        if (!opts.dry) await saveScan(client.clientId, runDay, reading, [], ms);
        aside++;
        log(`à l'écart ${client.name} — accès manquant : ${missing.map((m) => ACCESS_LABEL[m]).join(", ")}, ${Math.round(ms / 1000)} s`);
        continue;
      }
      let findings = evaluate(reading, previous);
      // A tag that « no longer fires » is read a second time before it is believed: what either visit saw counts.
      if (scanner && findings.some((f) => SITE_REGRESSION_KINDS.has(f.kind))) {
        for (let i = 0; i < reading.sites.length; i++) {
          const first = reading.sites[i];
          const second = await scanner.scan(first.url);
          if (second.error !== null || second.blocked) continue;
          reading.sites[i] = { ...second, consentClicked: first.consentClicked || second.consentClicked, before: mergeTags(first.before, second.before), after: mergeTags(first.after, second.after), containers: second.containers.length ? second.containers : first.containers };
        }
        findings = evaluate(reading, previous);
      }
      const ms = Date.now() - t0;
      let status = statusOf(findings, reading);
      let opened: Finding[] = [];
      if (!opts.dry) { const saved = await saveScan(client.clientId, runDay, reading, findings, ms); status = saved.status; opened = saved.opened; }
      else opened = findings;
      results.push({ clientId: client.clientId, name: client.name, status, findings, opened, errors: reading.errors, ms, reading });
      log(`${status.padEnd(8)} ${client.name} — ${findings.filter((f) => f.severity === "critical").length} rupture(s), ${findings.filter((f) => f.severity === "warning").length} à corriger, ${reading.errors.length} lecture(s) en échec, ${Math.round(ms / 1000)} s`);
    } catch (e) {
      log(`échec    ${client.name} — ${message(e)}`);
    }
  }
  if (aside) log(`${aside} client(s) mis à l'écart : accès manquant, aucun constat ouvert`);
  if (skipped) log(`${skipped} client(s) non contrôlé(s) : temps imparti écoulé`);

  const appUrl = (process.env.TRACKING_APP_URL || "https://impulsemotion.ai").replace(/\/$/, "");
  const digest = composeDigest(results, appUrl);
  let sent = false;
  const channel = process.env.TRACKING_SLACK_CHANNEL?.trim();
  if (digest && !opts.dry && process.env.TRACKING_SLACK === "1" && channel) {
    try {
      await postDigest(channel, digest, { id: "tracking", name: "Tracking" });
      sent = true;
      const keys = results.flatMap((r) => r.opened.filter((f) => f.severity === "critical").map((f) => ({ clientId: r.clientId, key: f.key })));
      for (const k of keys) await prisma.trackingFinding.updateMany({ where: k, data: { notifiedAt: new Date() } });
    } catch (e) { log(`Slack : envoi refusé — ${message(e)}`); }
  }
  if (!opts.dry) await pruneScans().catch(() => undefined);
  return { day, clients: results, skipped, aside, digest, sent };
}
