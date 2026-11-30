import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const session = vi.fn();
const loadDashboard = vi.fn();
const resolve = vi.fn();
const findMany = vi.fn();
const settings = vi.fn();
vi.mock("@/lib/auth-helpers", () => ({ requireSession: () => session(), requireStaff: () => session(), isStaff: (s: { role?: string }) => s?.role === "admin" || s?.role === "consultant" }));
vi.mock("@/lib/dashboard-auth", () => ({ loadDashboardFor: (...a: unknown[]) => loadDashboard(...a), denyIfDashboardOutOfScope: async () => null }));
vi.mock("@/lib/dashboard-widgets", () => ({
  resolveWidgets: (...a: unknown[]) => resolve(...a),
  widgetShell: (w: { id: string; type: string; title: string | null; width: string; position: number; pageId?: string | null }) => ({ id: w.id, type: w.type, title: w.title, width: w.width, position: w.position, pageId: w.pageId ?? null, config: {} }),
  grantDashboardAccess: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { dashboard: { findMany: (...a: unknown[]) => findMany(...a) } } }));
vi.mock("@/lib/account-settings", () => ({ getAccountProfileSettings: (...a: unknown[]) => settings(...a) }));
vi.mock("@/lib/tiktok-dashboard", () => ({ getDashboardTikTokAccounts: async () => [] }));
vi.mock("@/lib/scope", () => ({ bindingOutOfScope: vi.fn(), getAccountScope: vi.fn(), TIKTOK_SOURCES_SELECT: {} }));
vi.mock("@/lib/tiktok-binding", () => ({ bindTikTokAdvertiser: vi.fn(), checkTikTokBinding: vi.fn() }));
vi.mock("@/lib/dashboard-members", () => ({ revokeUncoveredAccess: vi.fn() }));
vi.mock("@/lib/hq-client-context", () => ({ isValidHqSlug: () => true }));

import { GET } from "@/app/api/dashboards/[id]/route";
import { warmClientDashboards } from "@/lib/dashboard-warm";

const W = (id: string, type = "kpi") => ({ id, type, title: id, width: "third", position: 0, config: "{}", pageId: null });
const DASH = { id: "d1", userId: "u1", name: "Marque", metaAccountId: "act_1", googleCustomerId: null, monthlyBudget: null, budgetCurrency: null, pages: [], widgets: [W("fast"), W("slow", "top_creatives")] };
const ctx = { params: Promise.resolve({ id: "d1" }) };
const get = async (q: string) => (await GET(new NextRequest(`https://app.test/api/dashboards/d1?since=2026-11-01&until=2026-11-28${q}`), ctx)) as Response;
const lines = async (res: Response) => (await res.text()).trim().split("\n").map((l) => JSON.parse(l));

beforeEach(() => {
  for (const m of [session, loadDashboard, resolve, findMany, settings]) m.mockReset();
  session.mockResolvedValue({ session: { userId: "c1", role: "client" } });
  loadDashboard.mockResolvedValue({ status: 200, dashboard: DASH });
  settings.mockResolvedValue({ timezone: "Europe/Paris" });
});

describe("GET /api/dashboards/[id]?stream=1", () => {
  it("envoie la page tout de suite, puis chaque widget dès qu'il est prêt", async () => {
    resolve.mockImplementation(async (_d, widgets: Array<{ id: string }>, _s, _u, _c, onResolved: (w: unknown) => void) => {
      const out = widgets.map((w) => ({ id: w.id, data: { value: w.id } }));
      onResolved(out[0]);
      onResolved(out[1]);
      return out;
    });
    const res = await get("&stream=1");
    expect(res.headers.get("content-type")).toContain("ndjson");
    const out = await lines(res);
    expect(out.map((l) => l.type)).toEqual(["shell", "widget", "widget", "done"]);
    expect(out[0].widgets.map((w: { id: string; pending: boolean; data?: unknown }) => [w.id, w.pending, w.data])).toEqual([["fast", true, undefined], ["slow", true, undefined]]);
    expect(out[0]).toMatchObject({ since: "2026-11-01", until: "2026-11-28", dashboard: { id: "d1", timezone: "Europe/Paris" } });
    expect(out[1].widget).toMatchObject({ id: "fast", data: { value: "fast" } });
  });

  it("client : la raison technique d'une panne ne sort jamais, même en flux", async () => {
    resolve.mockImplementation(async (_d, _w, _s, _u, _c, onResolved: (w: unknown) => void) => {
      onResolved({ id: "fast", error: "Meta : (#17) User request limit reached" });
      return [];
    });
    const out = await lines(await get("&stream=1"));
    expect(out[1].widget.error).toBe("Meta : données momentanément indisponibles");
  });

  it("dashboard sans compte : chaque widget reçoit l'erreur et le flux se termine", async () => {
    resolve.mockRejectedValue(new Error("Aucun compte lié"));
    session.mockResolvedValue({ session: { userId: "s1", role: "admin" } });
    const out = await lines(await get("&stream=1"));
    expect(out.map((l) => l.type)).toEqual(["shell", "widget", "widget", "error", "done"]);
    expect(out[1].widget.error).toBe("Aucun compte lié");
  });

  it("sans stream : la réponse JSON d'avant, inchangée", async () => {
    resolve.mockResolvedValue([{ id: "fast", data: 1 }, { id: "slow", data: 2 }]);
    const body = await (await get("")).json();
    expect(body.widgets).toHaveLength(2);
    expect(body.activePageId).toBeTruthy();
    expect(body.error).toBeUndefined();
  });
});

describe("warmClientDashboards", () => {
  it("prépare la période d'ouverture de tous les dashboards avant les autres périodes", async () => {
    findMany.mockResolvedValue([
      { id: "d1", userId: "u1", name: "A", metaAccountId: "act_1", googleCustomerId: null, widgets: [W("a")] },
      { id: "d2", userId: "u2", name: "B", metaAccountId: "act_2", googleCustomerId: null, widgets: [W("b")] },
      { id: "d3", userId: "u3", name: "Vide", metaAccountId: "act_3", googleCustomerId: null, widgets: [] },
    ]);
    resolve.mockImplementation(async (_d, widgets: unknown[]) => widgets.map(() => ({ data: 1 })));
    const report = await warmClientDashboards({ deadline: Date.now() + 60_000, now: new Date("2026-11-30T05:00:00Z") });
    expect(report.passes.map((p) => `${p.dashboard}:${p.days}`)).toEqual(["A:30", "B:30", "A:7", "B:7", "A:90", "B:90"]);
    // 30 full days ending yesterday (Paris), compared with the 30 days before: the page's own request.
    expect(resolve.mock.calls[0].slice(2, 5)).toEqual(["2026-10-31", "2026-11-29", { since: "2026-10-01", until: "2026-10-30", kind: "prev" }]);
    expect(findMany.mock.calls[0][0].where.OR).toHaveLength(2);
    expect(report.partial).toBe(false);
  });

  it("une panne n'arrête pas les autres dashboards ; l'heure limite coupe proprement", async () => {
    findMany.mockResolvedValue([
      { id: "d1", userId: "u1", name: "A", metaAccountId: "act_1", googleCustomerId: null, widgets: [W("a")] },
      { id: "d2", userId: "u2", name: "B", metaAccountId: "act_2", googleCustomerId: null, widgets: [W("b")] },
    ]);
    resolve.mockImplementation(async (d: { id: string }) => { if (d.id === "d1") throw new Error("Meta en panne"); return [{ data: 1 }]; });
    const report = await warmClientDashboards({ deadline: Date.now() + 60_000 });
    expect(report.failed).toHaveLength(3);
    expect(report.passes.filter((p) => p.dashboard === "B")).toHaveLength(3);
    expect((await warmClientDashboards({ deadline: Date.now() - 1 })).partial).toBe(true);
  });
});
