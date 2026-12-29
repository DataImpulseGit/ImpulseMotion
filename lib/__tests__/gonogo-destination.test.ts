import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ items: [] as unknown[], ads: [] as unknown[], update: vi.fn(async (a: { data: Record<string, unknown> }) => a.data) }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    dashboard: { findUnique: async () => ({ id: "d1", name: "DT", kind: "client", metaAccountId: "act_1", googleCustomerId: null, sources: [] }) },
    dashboardMember: { findUnique: async () => ({ creaReview: true }) },
    user: { findUnique: async () => ({ role: "consultant" }) },
    clientFollower: { findUnique: async () => null, findMany: async () => [] },
    creaReviewItem: { findFirst: async () => db.items[0], findMany: async () => db.items, update: db.update },
    creaReviewEvent: { findMany: async () => [] },
    adCatalog: { findMany: async () => db.ads },
  },
}));
vi.mock("@/lib/scope", () => ({ getAccountScope: async () => ({ all: true }), dashboardInScope: () => true }));

import { loadBoard, updateItem, webUrl } from "@/lib/gonogo";

const staff = { userId: "s", role: "consultant", name: "S" };
const client = { userId: "c", role: "client", name: "C" };
const item = { id: "i1", stage: "client", sharedAt: new Date(), mediaJson: "[]", code: "S2-A", inspiLinksJson: "[]", destinationUrl: "", createdAt: new Date() };
const ad = (over: object) => ({ platform: "meta", name: "Promo S2-A", status: "PAUSED", campaignName: "", landingUrl: null, createdTime: null, ...over });

beforeEach(() => { vi.clearAllMocks(); db.items = [{ ...item }]; db.ads = []; });

describe("URL de destination", () => {
  it("accepte une adresse comme on la tape, refuse le reste", () => {
    expect(webUrl("www.site.fr/page?utm=a")).toBe("https://www.site.fr/page?utm=a");
    expect(webUrl("http://site.fr/")).toBe("http://site.fr/");
    for (const bad of ["", "bonjour", "deux mots.fr", "javascript:alert(1)", "javascript://site.fr/%0aalert(1)", "data:text/html,x", "https://moi:secret@site.fr", null]) expect(webUrl(bad)).toBeNull();
  });
  it("l'équipe la modifie ou la retire sans changer l'étape ; une adresse fausse est refusée", async () => {
    await updateItem(staff, "d1", "i1", { destinationUrl: "site.fr/a" });
    await updateItem(staff, "d1", "i1", { destinationUrl: "" });
    expect(db.update.mock.calls.map((c) => c[0].data)).toEqual([{ destinationUrl: "https://site.fr/a" }, { destinationUrl: "" }]);
    await expect(updateItem(staff, "d1", "i1", { destinationUrl: "javascript:alert(1)" })).rejects.toThrow("URL de destination");
    await expect(updateItem(staff, "d1", "i1", { destinationUrl: `https://site.fr/${"a".repeat(2000)}` })).rejects.toThrow("URL de destination");
  });
  it("le client ne peut pas la modifier", async () => {
    await expect(updateItem(client, "d1", "i1", { destinationUrl: "https://site.fr" })).rejects.toMatchObject({ status: 403 });
    expect(db.update).not.toHaveBeenCalled();
  });
  it("le client la voit, sauf pendant une correction", async () => {
    db.items = [{ ...item, destinationUrl: "https://site.fr/a" }];
    expect((await loadBoard(client, "d1")).items[0].destinationUrl).toBe("https://site.fr/a");
    db.items = [{ ...item, stage: "internal", destinationUrl: "https://site.fr/a" }];
    expect((await loadBoard(client, "d1")).items[0].destinationUrl).toBe("");
    expect((await loadBoard(staff, "d1")).items[0].destinationUrl).toBe("https://site.fr/a");
  });
  it("retrouve la page et la première date de sortie de la pub, les pubs actives d'abord", async () => {
    db.ads = [
      ad({ landingUrl: "https://site.fr/vieux", createdTime: new Date("2026-12-02T10:00:00Z") }),
      ad({ landingUrl: "https://site.fr/vieux" }),
      ad({ status: "ACTIVE", landingUrl: "https://site.fr/neuf", createdTime: new Date("2026-12-10T10:00:00Z") }),
      ad({ name: "Promo S2-AB", status: "ACTIVE", createdTime: new Date("2026-01-01T10:00:00Z") }),
    ];
    expect((await loadBoard(client, "d1")).items[0].live).toMatchObject({ status: "live", landingUrl: "https://site.fr/neuf", launchedAt: "2026-12-02T10:00:00.000Z" });
  });
  it("pas de pub : pas encore sortie", async () => { expect((await loadBoard(client, "d1")).items[0].live).toBeNull(); });
});
