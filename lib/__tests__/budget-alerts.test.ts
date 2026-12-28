import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ subs: vi.fn(), update: vi.fn(), accounts: vi.fn() }));
const io = vi.hoisted(() => ({ sheet: vi.fn(), meta: vi.fn(), google: vi.fn(), dm: vi.fn(), who: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { budgetAlert: { findMany: db.subs, updateMany: db.update }, cockpitAccount: { findMany: db.accounts }, cockpitClient: { findMany: async () => [] } } }));
vi.mock("@/lib/kpi-cache", () => ({ cached: (_k: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/cockpit/sheet", async (orig) => ({ ...(await orig<object>()), fetchBudgetSheet: io.sheet }));
vi.mock("@/lib/cockpit/fx", () => ({ loadFx: async () => ({ rates: { EUR: 1, USD: 0.5 }, note: "" }) }));
vi.mock("@/lib/cockpit/fetch", () => ({ metaSeries: io.meta, googleSeries: io.google, tiktokSeries: vi.fn() }));
vi.mock("@/lib/client-alerts/slack-dm", async (orig) => ({ ...(await orig<object>()), sendSlackDm: io.dm, resolveSlackIdentity: io.who }));

import { alertLimit, alreadyTold, budgetMonth, budgetStatus, composeBudgetMessage, runBudgetAlerts, type AccountSpend } from "@/lib/budget-alerts";
import { SlackDmError } from "@/lib/client-alerts/slack-dm";

const acc = (plat: AccountSpend["plat"], spend: number | null, currency = "EUR"): AccountSpend => ({ plat, accountId: plat, name: plat, currency, spend });
const client = { currency: "EUR", budget: { meta: 1000, google: 500, tiktok: null } };
const now = new Date("2026-12-28T12:00:00Z");

describe("budgetStatus", () => {
  it("compares the total, not each platform", () => {
    expect(budgetStatus(client, [acc("meta", 1100), acc("google", 300)], {}).over).toBe(false);
    expect(budgetStatus(client, [acc("meta", 1100), acc("google", 401)], {}).over).toBe(true);
    expect(budgetStatus(client, [acc("meta", 1000), acc("google", 500)], {}).over).toBe(false);
  });
  it("converts to the currency of the sheet", () => {
    expect(budgetStatus(client, [acc("meta", 2000, "USD"), acc("google", 0)], { EUR: 1, USD: 0.5 }).spent).toBe(1000);
  });
  it("never concludes on an unread account or an unknown currency", () => {
    expect(budgetStatus(client, [acc("meta", 5000), acc("google", null)], {})).toMatchObject({ complete: false, over: false });
    expect(budgetStatus(client, [acc("meta", 5000, "XXX"), acc("google", 0)], { EUR: 1 }).over).toBe(false);
  });
  it("leaves out platforms without account or without budget, on both sides", () => {
    expect(budgetStatus(client, [acc("meta", 900), acc("tiktok", 800)], {})).toMatchObject({ budget: 1000, spent: 900, over: false, withoutAccount: ["google"] });
  });
});

it("says why an alert is impossible, waiting or partial", () => {
  const c = { key: "marque", sheetNames: ["Marque"], otherPlatforms: [] as string[] };
  const ok = budgetStatus(client, [acc("meta", 1), acc("google", 1)], {});
  expect(alertLimit(c, ok)).toBeNull();
  expect(alertLimit(c, budgetStatus(client, [], {}))).toMatchObject({ level: "blocked", reason: expect.stringContaining("Meta et Google") });
  expect(alertLimit(c, budgetStatus({ currency: "EUR", budget: { meta: null, google: null, tiktok: null } }, [], {}))?.level).toBe("waiting");
  expect(alertLimit({ ...c, otherPlatforms: ["Bing"] }, budgetStatus(client, [acc("meta", 1)], {}))).toMatchObject({ level: "partial", reason: expect.stringMatching(/Google.*Bing/) });
  expect(alertLimit({ ...c, key: "france", sheetNames: ["France Montgolfière", "France Emploi Domicile"] }, ok)?.level).toBe("blocked");
});

it("checks the month that ended one last time on the 1st", () => {
  expect(budgetMonth(now)).toEqual({ key: "2026-12", range: { since: "2026-12-01", until: "2026-12-28" } });
  expect(budgetMonth(new Date("2027-01-01T07:25:00Z"))).toEqual({ key: "2026-12", range: { since: "2026-12-01", until: "2026-12-31" } });
});

it("tells again only for a raised budget or a new month", () => {
  const sub = { sentMonth: "2026-12", sentBudget: 1500 };
  expect(alreadyTold(sub, "2026-12", 1500)).toBe(true);
  expect(alreadyTold(sub, "2026-12", 2000)).toBe(false);
  expect(alreadyTold(sub, "2027-01", 1500)).toBe(false);
});

it("writes the message", () => {
  const text = composeBudgetMessage("A & B", "2026-12", budgetStatus(client, [acc("meta", 1800)], {}));
  expect(text).toContain("*A &amp; B* : budget de décembre 2026 dépassé");
  expect(text).toContain("1 800 € dépensés pour 1 000 € prévus (+800 €, 180 % du budget)");
  expect(text).toContain("aucun compte relié : Google");
});

describe("runBudgetAlerts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.subs.mockResolvedValue([{ id: "s1", userId: "u1", clientKey: "marque", sentMonth: null, sentBudget: null }]);
    db.update.mockResolvedValue({ count: 1 });
    db.accounts.mockResolvedValue([{ clientKey: "marque", platform: "meta", accountId: "1", name: "Marque", currency: "EUR" }]);
    io.sheet.mockResolvedValue([{ client: "Marque", team: null, country: null, platform: "meta", platformRaw: "FB/IG", currency: "EUR", month: "2026-12", budget: 1000, targetRoas: null, targetCpl: null }]);
    io.meta.mockResolvedValue({ currency: "EUR", days: [{ spend: 700 }, { spend: 400 }] });
    io.who.mockResolvedValue({ slackUserId: "U12345678" });
  });
  it("sends one private message and records it", async () => {
    expect(await runBudgetAlerts({ now })).toMatchObject({ checked: 1, sent: 1, over: ["Marque"] });
    expect(io.dm).toHaveBeenCalledWith("U12345678", expect.stringContaining("*Marque*"));
    expect(db.update).toHaveBeenCalledTimes(1);
  });
  it("reads nothing more once told", async () => {
    db.subs.mockResolvedValue([{ id: "s1", userId: "u1", clientKey: "marque", sentMonth: "2026-12", sentBudget: 1000 }]);
    await runBudgetAlerts({ now });
    expect(io.meta).not.toHaveBeenCalled();
    expect(io.dm).not.toHaveBeenCalled();
  });
  it("stays silent when an account cannot be read", async () => {
    io.meta.mockRejectedValue(new Error("rate limit"));
    expect(await runBudgetAlerts({ now })).toMatchObject({ sent: 0, over: [] });
  });
  it("tries again after a refusal, never when the message may have left", async () => {
    io.dm.mockRejectedValueOnce(new SlackDmError("refus", "refus", false));
    await runBudgetAlerts({ now });
    expect(db.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: { sentMonth: null, sentBudget: null } }));
    db.update.mockClear();
    io.dm.mockRejectedValueOnce(new SlackDmError("doute", "doute", true));
    await runBudgetAlerts({ now });
    expect(db.update).toHaveBeenCalledTimes(1);
  });
});
