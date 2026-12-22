import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  item: null as Record<string, unknown> | null, follower: null as object | null, role: "consultant",
  update: vi.fn(async (a: { data: Record<string, unknown> }) => a.data), event: vi.fn(async (a: { data: Record<string, unknown> }) => a.data), items: vi.fn(async () => []), events: vi.fn(async () => []),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: (l: Promise<unknown>[]) => Promise.all(l),
    dashboard: { findUnique: async () => ({ id: "d1", name: "DT", kind: "client", metaAccountId: null, googleCustomerId: null, sources: [] }) },
    dashboardMember: { findUnique: async () => ({ creaReview: true }) },
    user: { findUnique: async () => ({ role: db.role }) },
    clientFollower: { findUnique: async () => db.follower, findMany: async () => [] },
    creaReviewItem: { findFirst: async () => db.item, update: db.update, findMany: db.items },
    creaReviewEvent: { create: db.event, findMany: db.events },
  },
}));
vi.mock("@/lib/scope", () => ({ getAccountScope: async () => ({ all: true }), dashboardInScope: () => true }));

import { addComment, loadBoard, recallItem, setVerdict, updateItem } from "@/lib/gonogo";

const staff = { userId: "candice", role: "admin", name: "Candice" }; // a consultant carries the applied role « admin »
const client = { userId: "c1", role: "client", name: "Léa" };
const media = JSON.stringify([{ file: "gn_abcdefgh12.png", kind: "image", label: "1:1" }]);
const internal = { id: "i1", stage: "internal", sharedAt: null, mediaJson: media, code: "", inspiLinksJson: "[]", createdAt: new Date() };

beforeEach(() => { vi.clearAllMocks(); db.item = { ...internal }; db.follower = { id: "f" }; db.role = "consultant"; });

describe("étape consultant", () => {
  it("validée par le consultant en charge → passe chez le client", async () => {
    await setVerdict(staff, "d1", "i1", "ok");
    expect(db.update.mock.calls[0][0].data).toMatchObject({ stage: "client", internalVerdict: "ok", verdict: null, teamStatus: null });
    expect(db.event.mock.calls[0][0].data).toMatchObject({ internal: true, verdict: "ok" });
  });
  it("no go → reste en interne", async () => {
    await setVerdict(staff, "d1", "i1", "non", "Logo faux");
    expect(db.update.mock.calls[0][0].data).toMatchObject({ internalVerdict: "non" });
    expect(db.update.mock.calls[0][0].data).not.toHaveProperty("stage");
  });
  it("un consultant qui n'est pas en charge (l'équipe créa) ne peut pas valider ; un admin oui", async () => {
    db.follower = null;
    await expect(setVerdict(staff, "d1", "i1", "ok")).rejects.toMatchObject({ status: 403 });
    await expect(recallItem(staff, "d1", "i1")).rejects.toMatchObject({ status: 403 });
    expect(db.update).not.toHaveBeenCalled();
    db.role = "admin";
    await setVerdict(staff, "d1", "i1", "ok");
    expect(db.update).toHaveBeenCalledTimes(1);
  });
  it("le client ne peut ni voir ni toucher une créa chez le consultant", async () => {
    await expect(setVerdict(client, "d1", "i1", "ok")).rejects.toMatchObject({ status: 404 });
    await expect(addComment(client, "d1", "i1", "x")).rejects.toMatchObject({ status: 404 });
    db.item = { ...internal, sharedAt: new Date() };
    await expect(setVerdict(client, "d1", "i1", "ok")).rejects.toMatchObject({ status: 409 });
  });
  it("la page montrait une autre étape → refusé", async () => {
    db.item = { ...internal, stage: "client" };
    await expect(setVerdict(staff, "d1", "i1", "ok", "", "internal")).rejects.toMatchObject({ status: 409 });
  });
});

describe("correction", () => {
  it("un nouveau visuel ou « corrigée » repasse devant le consultant", async () => {
    db.item = { ...internal, stage: "client", sharedAt: new Date() };
    await updateItem(staff, "d1", "i1", {}, { addMedia: [{ file: "gn_zzzzzzzz12.png", kind: "image", label: "" }] });
    await updateItem(staff, "d1", "i1", {}, { markFixed: true });
    for (const c of db.update.mock.calls) expect(c[0].data).toMatchObject({ stage: "internal", internalVerdict: null, verdict: null });
    expect(db.event.mock.calls[0][0].data).toMatchObject({ kind: "fixed", internal: true });
  });
  it("un simple changement de titre ne change pas l'étape", async () => {
    db.item = { ...internal, stage: "client", sharedAt: new Date() };
    await updateItem(staff, "d1", "i1", { title: "Nouveau" });
    expect(db.update.mock.calls[0][0].data).toEqual({ title: "Nouveau" });
  });
});

it("tableau du client : ni échanges internes, ni visuel en correction", async () => {
  db.items.mockResolvedValue([{ ...internal, sharedAt: new Date(), internalVerdict: "non", internalByName: "Candice" }] as never);
  const b = await loadBoard(client, "d1");
  expect(db.items).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ OR: [{ stage: "client" }, { sharedAt: { not: null } }] }) }));
  expect(db.events).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ internal: false }) }));
  expect(b.items[0]).toMatchObject({ media: [], internalVerdict: null, internalBy: "" });
  expect(b.reviewers).toEqual([]);
});
