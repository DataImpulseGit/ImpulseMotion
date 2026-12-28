import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ set: vi.fn(), who: vi.fn(), staff: vi.fn() }));
vi.mock("@/lib/auth-helpers", () => ({ requireStaff: m.staff }));
vi.mock("@/lib/scope", () => ({ getAccountScope: async () => ({ all: true }), dashboardIdInScope: async () => true }));
vi.mock("@/lib/client-alerts/slack-dm", () => ({ resolveSlackIdentity: m.who }));
vi.mock("@/lib/budget-alerts", () => ({
  setBudgetAlert: m.set,
  loadBudgetView: async () => ({ people: [{ id: "u2", name: "Alex" }], rows: [{ key: "ok", limit: null }, { key: "ko", limit: { level: "blocked", reason: "aucun compte" } }] }),
}));
import { PUT } from "@/app/api/budget-alerts/route";

const put = async (body: unknown) => (await PUT(new Request("http://x/api/budget-alerts", { method: "PUT", body: JSON.stringify(body) }) as never))!;

describe("PUT /api/budget-alerts", () => {
  beforeEach(() => { vi.clearAllMocks(); m.staff.mockResolvedValue({ session: { userId: "u1" } }); m.who.mockResolvedValue({ slackUserId: "U12345678" }); });
  it("adds a colleague, and checks THEIR Slack", async () => {
    expect((await put({ key: "ok", userId: "u2", enabled: true })).status).toBe(200);
    expect(m.set).toHaveBeenCalledWith("u2", "ok", true);
    expect(m.who).toHaveBeenCalledWith("u2");
  });
  it("says when Slack does not know the person", async () => {
    m.who.mockResolvedValue({ slackUserId: null });
    expect(await (await put({ key: "ok", userId: "u2", enabled: true })).json()).toMatchObject({ slackUnknown: true, warning: expect.stringContaining("Alex") });
  });
  it("refuses somebody outside the team and a client whose alert is impossible, but lets a recipient go", async () => {
    expect((await put({ key: "ok", userId: "client", enabled: true })).status).toBe(404);
    expect((await put({ key: "ko", userId: "u2", enabled: true })).status).toBe(409);
    expect(m.set).not.toHaveBeenCalled();
    expect((await put({ key: "ko", userId: "u2", enabled: false })).status).toBe(200);
  });
});
