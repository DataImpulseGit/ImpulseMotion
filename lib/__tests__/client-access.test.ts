import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => ({ session: null as object | null, add: vi.fn(), hide: vi.fn(), crea: vi.fn(), remove: vi.fn(), botUp: vi.fn(), follow: vi.fn(), memberRole: "client", kind: "client" }));
vi.mock("@/auth", () => ({ auth: async () => m.session }));
vi.mock("@/lib/dashboard-auth", () => ({ denyIfDashboardOutOfScope: async () => null }));
vi.mock("@/lib/dashboard-members", () => {
  class MemberError extends Error { constructor(msg: string, readonly status: number) { super(msg); } }
  return { MemberError, addDashboardMember: m.add, setDashboardHidden: m.hide, setCreaReview: m.crea, removeDashboardMember: m.remove };
});
vi.mock("@/lib/prisma", () => ({
  prisma: {
    dashboard: { findUnique: async () => ({ id: "d1", name: "Fepem", kind: m.kind, metaAccountId: "1", googleCustomerId: null, bot: { id: "b1", name: "Bot", enabled: true } }), findMany: async () => [{ id: "d1" }, { id: "d2" }] },
    dashboardMember: { findMany: async () => [], findUnique: async () => ({ user: { role: m.memberRole } }) },
    clientBotAccess: { findMany: async () => [], upsert: m.botUp, deleteMany: vi.fn() },
    user: { findMany: async () => [], findUnique: async () => ({ role: "consultant" }) },
    clientFollower: { findMany: async () => [], createMany: m.follow, deleteMany: vi.fn() },
  },
}));

import { GET, POST, PATCH, DELETE } from "@/app/api/dashboards/[id]/access/route";
import { NextRequest } from "next/server";

const ctx = { params: Promise.resolve({ id: "d1" }) };
const req = (body?: object, qs = "") => new NextRequest(`http://x/api${qs}`, body ? { method: "POST", body: JSON.stringify(body) } : {});
const consultant = { userId: "s1", role: "admin", baseRole: "consultant" };
const admin = { userId: "a1", role: "admin", baseRole: "admin" };

beforeEach(() => {
  vi.clearAllMocks();
  m.session = consultant; m.memberRole = "client"; m.kind = "client";
  m.add.mockResolvedValue({ member: { userId: "c1", user: { email: "c@marque.fr" } }, created: true, tempPassword: "tmp" });
});

describe("accès client", () => {
  it("un client connecté n'y a jamais accès", async () => {
    m.session = { userId: "c1", role: "client", baseRole: "client" };
    expect((await GET(req(), ctx)).status).toBe(403);
    expect((await POST(req({ email: "x@y.fr", gonogo: true }), ctx)).status).toBe(403);
  });
  it("un consultant ouvre le Go / No go seul : login client, dashboard masqué", async () => {
    const res = await POST(req({ email: "c@marque.fr", gonogo: true, role: "admin" }), ctx);
    expect(await res.json()).toMatchObject({ created: true, tempPassword: "tmp" });
    expect(m.add).toHaveBeenCalledWith(expect.objectContaining({ role: "client", dashboardHidden: true }));
    expect(m.crea).toHaveBeenCalledWith("d1", "c1", true);
  });
  it("assistant IA et consultants en charge : admin seulement", async () => {
    expect((await POST(req({ email: "c@marque.fr", bot: true }), ctx)).status).toBe(403);
    expect(m.add).not.toHaveBeenCalled();
    expect((await PATCH(req({ userId: "c1", access: "bot", on: true }), ctx)).status).toBe(403);
    expect((await PATCH(req({ userId: "s1", inCharge: true }), ctx)).status).toBe(403);
    m.session = admin;
    expect((await PATCH(req({ userId: "c1", access: "bot", on: true }), ctx)).status).toBe(200);
    expect((await PATCH(req({ userId: "s1", inCharge: true }), ctx)).status).toBe(200);
    expect(m.follow.mock.calls[0][0].data).toHaveLength(2);
  });
  it("aucun accès coché, membre de l'équipe ou dashboard consultant → refusé", async () => {
    expect((await POST(req({ email: "c@marque.fr" }), ctx)).status).toBe(400);
    m.memberRole = "consultant";
    expect((await DELETE(req(undefined, "?userId=s2"), ctx)).status).toBe(404);
    expect(m.remove).not.toHaveBeenCalled();
    m.kind = "consultant";
    expect((await POST(req({ email: "c@marque.fr", dashboard: true }), ctx)).status).toBe(404);
  });
});
