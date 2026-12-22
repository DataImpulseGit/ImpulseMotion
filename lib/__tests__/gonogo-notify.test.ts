import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({ find: vi.fn(), raw: vi.fn(), update: vi.fn(), dash: vi.fn(), users: vi.fn(), followers: vi.fn() }));
const slack = vi.hoisted(() => ({ resolve: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: { creaReviewEvent: { findMany: db.find, updateMany: db.update }, $queryRaw: db.raw, dashboard: { findUnique: db.dash }, user: { findMany: db.users }, clientFollower: { count: db.followers } },
}));
vi.mock("@/lib/client-alerts/slack-dm", async (orig) => ({ ...(await orig<object>()), resolveSlackIdentity: slack.resolve, sendSlackDm: slack.send }));

import { audienceOf, composeMessage, isDue, notifyGonogo, type NotifyEvent } from "@/lib/gonogo-notify";
import { SlackDmError } from "@/lib/client-alerts/slack-dm";
import { pickPage } from "@/lib/client-logo";

const NOW = Date.parse("2026-12-22T15:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000);
const item = { title: "Ski <été>", code: "S2-A", deletedAt: null, stage: "client", internalVerdict: "ok", createdById: "nathan" };
const ev = (o: Partial<NotifyEvent>): NotifyEvent => ({ id: "e", dashboardId: "d1", itemId: "i1", userId: "c1", userName: "Léa", userRole: "client", internal: false, kind: "verdict", verdict: "ok", comment: "", createdAt: ago(12), item, ...o });
const waitingItem = { ...item, stage: "internal", internalVerdict: null };
const deposit = (o: Partial<NotifyEvent> = {}) => ev({ userId: "nathan", userName: "Nathan", userRole: "admin", internal: true, kind: "created", verdict: null, item: waitingItem, ...o });
const feedback = (o: Partial<NotifyEvent> = {}) => ev({ userId: "candice", userName: "Candice", userRole: "admin", internal: true, verdict: "non", comment: "Logo faux", item: { ...waitingItem, internalVerdict: "non" }, ...o });

describe("audienceOf", () => {
  it("dépôt → consultant, retour du consultant → créa, réponse du client → consultant", () => {
    expect(audienceOf(deposit())).toBe("review");
    expect(audienceOf(deposit({ kind: "fixed" }))).toBe("review");
    expect(audienceOf(feedback())).toBe("creator");
    expect(audienceOf(deposit({ kind: "comment" }))).toBe("review");
    expect(audienceOf(ev({}))).toBe("client");
    expect(audienceOf(ev({ userRole: "admin" }))).toBeNull();
  });
});

describe("isDue", () => {
  it("client : 10 minutes de calme, 30 au plus ; équipe : 3 et 10", () => {
    expect(isDue("client", [ago(20), ago(3)], NOW)).toBe(false);
    expect(isDue("client", [ago(20), ago(10)], NOW)).toBe(true);
    expect(isDue("client", [ago(31), ago(1)], NOW)).toBe(true);
    expect(isDue("review", [ago(3)], NOW)).toBe(true);
    expect(isDue("creator", [ago(2)], NOW)).toBe(false);
    expect(isDue("client", [], NOW)).toBe(false);
  });
});

describe("composeMessage", () => {
  it("client : garde le dernier avis de chaque créa et échappe le texte", () => {
    const t = composeMessage("client", "DT", "d1", [ev({ createdAt: ago(15) }), ev({ verdict: "revoir", comment: "Logo <!channel> trop petit" })])!;
    expect(t).toContain("1 à revoir · 1 commentaire");
    expect(t).not.toContain("validée");
    expect(t).toContain("Ski &lt;été&gt;");
    expect(t).not.toContain("<!channel>");
    expect(t).toContain("/go-no-go/d1|Ouvrir le tableau>");
  });
  it("commentaire général, et rien pour une créa supprimée", () => {
    expect(composeMessage("client", "DT", "d1", [ev({ itemId: null, item: null, kind: "comment", verdict: null, comment: "Bravo" })])).toContain("Commentaire général");
    expect(composeMessage("client", "DT", "d1", [ev({ item: { ...item, deletedAt: ago(1) } })])).toBeNull();
  });
  it("consultant : les créas à valider, plus celles déjà traitées", () => {
    expect(composeMessage("review", "DT", "d1", [deposit(), deposit({ itemId: "i2" })])).toContain("2 créas à valider avant envoi au client (Nathan)");
    expect(composeMessage("review", "DT", "d1", [deposit({ item })])).toBeNull();
  });
  it("créa : no go avec le retour, rien quand c'est validé", () => {
    const t = composeMessage("creator", "DT", "d1", [feedback()])!;
    expect(t).toContain("retours du consultant sur vos créas (Candice)");
    expect(t).toContain("No go");
    expect(t).toContain("« Logo faux »");
    expect(composeMessage("creator", "DT", "d1", [feedback(), feedback({ verdict: "ok", comment: "", createdAt: ago(5) })])).toBeNull();
  });
});

describe("notifyGonogo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.find.mockResolvedValue([ev({})]);
    db.raw.mockResolvedValue([{ id: "e" }]);
    db.followers.mockResolvedValue(1);
    db.dash.mockResolvedValue({ name: "DT", followers: [{ user: { id: "candice", name: "Candice", email: null } }] });
    db.users.mockResolvedValue([{ id: "nathan", name: "Nathan", email: null }]);
    slack.resolve.mockImplementation(async (id: string) => ({ slackUserId: `U_${id}` }));
    slack.send.mockResolvedValue(undefined);
  });
  it("réponse du client et dépôt → le consultant en charge", async () => {
    expect(await notifyGonogo(NOW)).toMatchObject({ sent: 1, failed: [] });
    expect(slack.send.mock.calls[0][0]).toBe("U_candice");
    db.find.mockResolvedValue([deposit()]);
    await notifyGonogo(NOW);
    expect(slack.send.mock.calls[1][0]).toBe("U_candice");
  });
  it("no go du consultant → la personne qui a déposé la créa", async () => {
    db.find.mockResolvedValue([feedback()]);
    await notifyGonogo(NOW);
    expect(slack.send).toHaveBeenCalledTimes(1);
    expect(slack.send.mock.calls[0][0]).toBe("U_nathan");
  });
  it("personne n'est prévenu de ce qu'il a fait lui-même", async () => {
    db.find.mockResolvedValue([deposit({ userId: "candice" })]);
    await notifyGonogo(NOW);
    expect(slack.send).not.toHaveBeenCalled();
  });
  it("aucun consultant en charge : l'alerte attend au lieu d'être perdue", async () => {
    db.followers.mockResolvedValue(0);
    db.find.mockResolvedValue([deposit()]);
    await notifyGonogo(NOW);
    expect(db.raw).not.toHaveBeenCalled();
  });
  it("rien si un autre passage a déjà pris les réponses", async () => {
    db.raw.mockResolvedValue([]);
    await notifyGonogo(NOW);
    expect(slack.send).not.toHaveBeenCalled();
  });
  it("refus de Slack → on réessaie ; réponse incertaine → jamais de doublon", async () => {
    slack.send.mockRejectedValue(new SlackDmError("non", "non", false));
    await notifyGonogo(NOW);
    expect(db.update).toHaveBeenCalledTimes(1);
    db.update.mockClear();
    slack.send.mockRejectedValue(new SlackDmError("?", "?", true));
    await notifyGonogo(NOW);
    expect(db.update).not.toHaveBeenCalled();
  });
});

it("logo : la page au nom du client, jamais une silhouette", () => {
  const p = (id: string, name: string, is_silhouette = false) => ({ id, name, picture: { data: { url: "https://x.fbcdn.net/a", is_silhouette } } });
  expect(pickPage([p("1", "Franceemploidomicile"), p("2", "Fepem - Fédération")], "Fepem")?.id).toBe("2");
  expect(pickPage([p("1", "Fepem", true)], "Fepem")).toBeNull();
});
