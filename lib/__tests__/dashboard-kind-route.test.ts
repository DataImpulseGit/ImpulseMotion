import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const staff = vi.fn();
const admin = vi.fn();
const create = vi.fn();
const outOfScope = vi.fn();
const idInScope = vi.fn();
const addMember = vi.fn();
const deny = (status: number) => ({ error: NextResponse.json({ error: "forbidden" }, { status }) });
vi.mock("@/lib/auth-helpers", () => ({ requireSession: () => staff(), requireStaff: () => staff(), requireAdmin: () => admin() }));
vi.mock("@/lib/dashboard-auth", () => ({ isStaff: () => true }));
vi.mock("@/lib/scope", () => ({
  getAccountScope: async () => ({ all: false }),
  dashboardWhere: () => ({}),
  bindingOutOfScope: (...a: unknown[]) => outOfScope(...a),
  dashboardIdInScope: (...a: unknown[]) => idInScope(...a),
}));
vi.mock("@/lib/tiktok-binding", () => ({ checkTikTokBinding: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { dashboard: { findMany: vi.fn() } } }));
vi.mock("@/lib/dashboard-widgets", () => ({ createDashboardForUser: (...a: unknown[]) => create(...a) }));
vi.mock("@/lib/dashboard-members", () => ({ addDashboardMember: (...a: unknown[]) => addMember(...a), parseEmails: (v: unknown) => (Array.isArray(v) ? v : []) }));

import { POST } from "@/app/api/dashboards/route";

const post = async (body: unknown) => (await POST(new NextRequest("https://app.test/api/dashboards", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }))) as Response;

beforeEach(() => {
  for (const m of [staff, admin, create, outOfScope, idInScope, addMember]) m.mockReset();
  staff.mockResolvedValue({ session: { userId: "c1", role: "consultant", baseRole: "consultant" } });
  admin.mockResolvedValue(deny(403));
  outOfScope.mockReturnValue(null);
  idInScope.mockResolvedValue(true);
  create.mockResolvedValue({ id: "d9", name: "X" });
});

describe("POST /api/dashboards — type de dashboard", () => {
  it("un consultant crée un dashboard consultant, à partir d'un modèle", async () => {
    const res = await post({ kind: "consultant", name: "DT — suivi", clientName: "Decathlon Travel", metaAccountId: "123", template: "leadgen" });
    expect(res.status).toBe(200);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ userId: "c1", kind: "consultant", template: "leadgen", copyFromId: null, accountLabel: "Decathlon Travel", metaAccountId: "123" }));
    expect(addMember).not.toHaveBeenCalled();
  });

  it("un consultant ne crée pas de dashboard client (admin seulement)", async () => {
    expect((await post({ metaAccountId: "123" })).status).toBe(403);
    expect((await post({ kind: "client", metaAccountId: "123" })).status).toBe(403);
    expect(create).not.toHaveBeenCalled();
  });

  it("refuse un compte hors périmètre et un dashboard à copier hors périmètre", async () => {
    outOfScope.mockReturnValue("999");
    expect((await post({ kind: "consultant", metaAccountId: "999" })).status).toBe(403);
    outOfScope.mockReturnValue(null);
    idInScope.mockResolvedValue(false);
    expect((await post({ kind: "consultant", metaAccountId: "123", copyFromId: "autre" })).status).toBe(404);
    expect(create).not.toHaveBeenCalled();
  });

  it("copie d'un dashboard lisible ; jamais de client rattaché à un dashboard consultant", async () => {
    expect((await post({ kind: "consultant", googleCustomerId: "456", copyFromId: "d1" })).status).toBe(200);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ kind: "consultant", copyFromId: "d1" }));
    create.mockClear();
    expect((await post({ kind: "consultant", metaAccountId: "123", clients: ["a@b.fr"] })).status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("admin : le dashboard client garde son comportement (modèle par défaut)", async () => {
    admin.mockResolvedValue({ session: { userId: "a1", role: "admin", baseRole: "admin" } });
    addMember.mockResolvedValue({ created: true, tempPassword: "x" });
    const res = await post({ metaAccountId: "123", clients: ["client@marque.fr"] });
    expect(res.status).toBe(200);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ kind: "client", template: "overview" }));
    expect(addMember).toHaveBeenCalledWith(expect.objectContaining({ email: "client@marque.fr", role: "client" }));
  });
});
