/**
 * Google Analytics 4 of a client (Dashboard).
 *
 * The agency's Google account reads every GA4 property shared with it, through
 * the n8n MCP server « mcp-google-analytics » served by the relay (read-only).
 * A client is attached by its property id: checked at Google (the name comes
 * back), then stored as a DashboardSource of kind "ga4" (externalId = property
 * id, label = property name, config = currency and time zone). One property
 * per dashboard: attaching another replaces the first.
 */

import { prisma } from "@/lib/prisma";
import { cachedWithMeta, ttlForRange } from "@/lib/kpi-cache";
import { relayDirectTool } from "@/lib/relay-tool";
import { GA4_DIMENSION_INFO, GA4_METRIC_INFO, type Ga4DimensionId, type Ga4MetricId } from "@/lib/ga4-metrics";

export const GA4_SERVER = "mcp-google-analytics";
const TIMEOUT_MS = 30_000;
const PROPERTY_ID_RE = /^\d{5,15}$/;

export interface Ga4Property { id: string; name: string; currency: string | null; timeZone: string | null }

export function normalizeGa4PropertyId(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const id = String(raw).trim().replace(/^properties\//, "").replace(/\s+/g, "");
  return PROPERTY_ID_RE.test(id) ? id : null;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The tools of this server take one stringified JSON argument. */
export async function ga4Tool(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const raw = await relayDirectTool(`${GA4_SERVER}.${tool}`, { input: JSON.stringify(args) }, TIMEOUT_MS);
  const value = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Réponse GA4 illisible");
  return value as Record<string, unknown>;
}

/** Looks the property up at Google: its name is what the staff member confirms before attaching. */
export async function checkGa4Property(raw: unknown): Promise<{ ok: true; property: Ga4Property } | { ok: false; status: number; error: string }> {
  const id = normalizeGa4PropertyId(raw);
  if (!id) return { ok: false, status: 400, error: "Identifiant de propriété GA4 invalide : des chiffres seulement (Admin GA4 → Détails de la propriété)." };
  try {
    const p = await ga4Tool("get_property", { property_id: id });
    const name = text(p.displayName);
    if (!name) throw new Error("propriété sans nom");
    return { ok: true, property: { id, name, currency: text(p.currencyCode), timeZone: text(p.timeZone) } };
  } catch (e) {
    console.error("[ga4] get_property:", e instanceof Error ? e.message : String(e));
    return { ok: false, status: 400, error: "Cette propriété GA4 n'est pas lisible par le compte Google de l'agence : vérifiez l'identifiant, ou demandez l'accès en lecture au client." };
  }
}

/** The GA4 property attached to a dashboard and still in service. */
export async function getDashboardGa4Property(dashboardId: string): Promise<Ga4Property | null> {
  const row = await prisma.dashboardSource.findFirst({
    where: { dashboardId, kind: "ga4", status: { not: "disabled" } },
    orderBy: { createdAt: "desc" },
    select: { externalId: true, label: true, config: true },
  });
  const id = row ? normalizeGa4PropertyId(row.externalId) : null;
  if (!row || !id) return null;
  let config: Record<string, unknown> = {};
  try { config = JSON.parse(row.config || "{}") as Record<string, unknown>; } catch { /* keep {} */ }
  return { id, name: row.label ?? id, currency: text(config.currency), timeZone: text(config.timeZone) };
}

/** Stores a checked property on a dashboard; any other GA4 property of that dashboard is removed. */
export async function attachGa4Property(dashboardId: string, property: Ga4Property): Promise<void> {
  const config = JSON.stringify({ currency: property.currency, timeZone: property.timeZone });
  await prisma.$transaction([
    prisma.dashboardSource.deleteMany({ where: { dashboardId, kind: "ga4", externalId: { not: property.id } } }),
    prisma.dashboardSource.upsert({
      where: { dashboardId_kind_externalId: { dashboardId, kind: "ga4", externalId: property.id } },
      create: { dashboardId, kind: "ga4", externalId: property.id, label: property.name, config, status: "active" },
      update: { label: property.name, config, status: "active", lastError: null },
    }),
  ]);
}

export async function detachGa4Property(dashboardId: string): Promise<void> {
  await prisma.dashboardSource.deleteMany({ where: { dashboardId, kind: "ga4" } });
}

export interface Ga4Row { dimensions: string[]; metrics: number[] }
export interface Ga4Report { rows: Ga4Row[]; rowCount: number; fetchedAt: string }

/** Rows of a runReport answer; a malformed row is skipped rather than read as zeros. */
export function parseGa4Report(result: Record<string, unknown>): { rows: Ga4Row[]; rowCount: number } {
  const rows: Ga4Row[] = [];
  for (const r of Array.isArray(result.rows) ? result.rows : []) {
    if (!r || typeof r !== "object") continue;
    const row = r as { dimensionValues?: Array<{ value?: unknown }>; metricValues?: Array<{ value?: unknown }> };
    const metrics = (row.metricValues ?? []).map((m) => Number(m?.value));
    if (metrics.some((n) => !Number.isFinite(n))) continue;
    rows.push({ dimensions: (row.dimensionValues ?? []).map((d) => String(d?.value ?? "")), metrics });
  }
  return { rows, rowCount: typeof result.rowCount === "number" ? result.rowCount : rows.length };
}

interface ReportQuery {
  propertyId: string; since: string; until: string;
  metrics: readonly Ga4MetricId[];
  /** One of our dimension ids, or "date" for a daily series. */
  dimension?: Ga4DimensionId | "date";
  limit?: number;
}

/** One GA4 report, cached like the ad platforms (24 h for a closed range, 15 min when it touches today). */
export async function runGa4Report(q: ReportQuery, tz?: string | null): Promise<Ga4Report> {
  const dimension = q.dimension === "date" ? "date" : q.dimension ? GA4_DIMENSION_INFO[q.dimension].api : null;
  const metrics = q.metrics.map((m) => GA4_METRIC_INFO[m].api);
  const limit = Math.min(Math.max(q.limit ?? (dimension === "date" ? 400 : 10), 1), 400);
  const key = `ga4:${q.propertyId}:${q.since}:${q.until}:${dimension ?? "-"}:${metrics.join(",")}:${limit}`;
  const res = await cachedWithMeta(
    key,
    async () => {
      const body = {
        dateRanges: [{ startDate: q.since, endDate: q.until }],
        metrics: metrics.map((name) => ({ name })),
        ...(dimension ? { dimensions: [{ name: dimension }] } : {}),
        // A breakdown is read by sessions, a series in date order.
        orderBys: dimension === "date"
          ? [{ dimension: { dimensionName: "date" } }]
          : dimension ? [{ metric: { metricName: metrics[0] }, desc: true }] : undefined,
        limit,
      };
      return parseGa4Report(await ga4Tool("run_report", { property_id: q.propertyId, report_request: body }));
    },
    { ttlMs: ttlForRange({ since: q.since, until: q.until }, { tz }) },
  );
  return { ...res.data, fetchedAt: res.fetchedAt };
}

/** "20261123" → "2026-11-23". */
export const ga4Date = (v: string): string => (/^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}` : v);
