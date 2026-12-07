/**
 * Tracking monitor — which GA4 property belongs to which site.
 *
 * Few clients have a GA4 property attached to a dashboard, but the agency's
 * Google account reads ~170 of them. The index lists every web stream it can
 * see (measurement id G-…, site address) so a client's property is found from
 * the tag the robot saw firing on its site, or from the site's address.
 * Rebuilt once a week (≈ 220 light calls), kept in AppSetting.
 */

import { prisma } from "@/lib/prisma";
import { ga4Tool } from "@/lib/ga4";
import { relayDirectTool } from "@/lib/relay-tool";
import { bareHost } from "@/lib/tracking/site-parse";

const KEY = "tracking:ga4-index";
const MAX_AGE_MS = 7 * 86400_000;

export interface Ga4Stream { propertyId: string; propertyName: string; measurementId: string; host: string | null }
interface Stored { at: string; streams: Ga4Stream[] }

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const hostOf = (uri: unknown): string | null => { try { return typeof uri === "string" && uri ? bareHost(new URL(/^https?:/.test(uri) ? uri : `https://${uri}`).hostname) : null; } catch { return null; } };

async function build(log: (line: string) => void): Promise<Ga4Stream[]> {
  const rawAccounts = await relayDirectTool("mcp-google-analytics.list_accounts", {}, 40_000);
  const accounts = arr(obj(typeof rawAccounts === "string" ? JSON.parse(rawAccounts) : rawAccounts).accounts);
  const streams: Ga4Stream[] = [];
  for (const a of accounts) {
    const accountId = String(obj(a).name ?? "").replace(/^accounts\//, "");
    if (!accountId) continue;
    let properties: unknown[] = [];
    try { properties = arr(obj(await ga4Tool("list_properties", { account_id: accountId })).properties); } catch { continue; }
    for (const p of properties) {
      const propertyId = String(obj(p).name ?? "").replace(/^properties\//, "");
      if (!propertyId) continue;
      try {
        for (const s of arr(obj(await ga4Tool("list_data_streams", { property_id: propertyId })).dataStreams)) {
          const web = obj(obj(s).webStreamData);
          const measurementId = String(web.measurementId ?? "");
          if (measurementId) streams.push({ propertyId, propertyName: String(obj(p).displayName ?? propertyId), measurementId, host: hostOf(web.defaultUri) });
        }
      } catch { /* property without readable streams */ }
    }
  }
  log(`index GA4 : ${streams.length} flux web sur ${accounts.length} comptes`);
  return streams;
}

/** The index, rebuilt when it is older than a week. A failed rebuild keeps the previous one. */
export async function loadGa4Index(opts: { refresh?: boolean; log?: (line: string) => void } = {}): Promise<Ga4Stream[]> {
  const row = await prisma.appSetting.findUnique({ where: { key: KEY } });
  let stored: Stored | null = null;
  try { stored = row ? (JSON.parse(row.valueJson) as Stored) : null; } catch { stored = null; }
  const fresh = stored && Array.isArray(stored.streams) && Date.now() - Date.parse(stored.at) < MAX_AGE_MS;
  if (fresh && !opts.refresh) return stored!.streams;
  try {
    const streams = await build(opts.log ?? (() => undefined));
    if (streams.length) {
      const valueJson = JSON.stringify({ at: new Date().toISOString(), streams } satisfies Stored);
      await prisma.appSetting.upsert({ where: { key: KEY }, create: { key: KEY, valueJson, updatedBy: "tracking-monitor" }, update: { valueJson, updatedBy: "tracking-monitor" } });
      return streams;
    }
  } catch (e) {
    (opts.log ?? (() => undefined))(`index GA4 non reconstruit : ${e instanceof Error ? e.message : String(e)}`);
  }
  return stored?.streams ?? [];
}

/** The property of a site: by a tag seen on it first (certain), else by its address when one property only claims it. */
export function matchGa4Property(index: Ga4Stream[], seenIds: string[], hosts: string[]): { id: string; name: string; via: "tag" | "host" } | null {
  for (const id of seenIds) {
    const hit = index.find((s) => s.measurementId === id);
    if (hit) return { id: hit.propertyId, name: hit.propertyName, via: "tag" };
  }
  const wanted = new Set(hosts.map(bareHost));
  const byHost = new Map<string, Ga4Stream>();
  for (const s of index) if (s.host && wanted.has(s.host)) byHost.set(s.propertyId, s);
  if (byHost.size === 1) { const s = Array.from(byHost.values())[0]; return { id: s.propertyId, name: s.propertyName, via: "host" }; }
  return null;
}
