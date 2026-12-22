import { describe, it, expect, vi, beforeEach } from "vitest";

const dashFind = vi.fn();
const memberFind = vi.fn();
let inScope = true;
vi.mock("@/lib/prisma", () => ({
  prisma: {
    dashboard: { findUnique: (...a: unknown[]) => dashFind(...a) },
    dashboardMember: { findUnique: (...a: unknown[]) => memberFind(...a) },
  },
}));
vi.mock("@/lib/scope", () => ({ getAccountScope: async () => ({ all: false }), dashboardInScope: () => inScope }));

import { gonogoAccess, newFileName, GonogoError } from "@/lib/gonogo";

const dash = { id: "d1", name: "Decathlon Travel", kind: "client", metaAccountId: "1", googleCustomerId: null, sources: [] };

beforeEach(() => { dashFind.mockReset(); memberFind.mockReset(); inScope = true; dashFind.mockResolvedValue(dash); });

describe("gonogoAccess", () => {
  it("client avec l'espace Go / No go → ouvert, sans gestion", async () => {
    memberFind.mockResolvedValue({ creaReview: true });
    const a = await gonogoAccess({ userId: "c1", role: "client" }, "d1");
    expect(a.canManage).toBe(false);
  });
  it("client rattaché sans l'espace (dashboard ou bot seulement) → 403", async () => {
    memberFind.mockResolvedValue({ creaReview: false });
    await expect(gonogoAccess({ userId: "c1", role: "client" }, "d1")).rejects.toMatchObject({ status: 403 });
  });
  it("client non rattaché → 403", async () => {
    memberFind.mockResolvedValue(null);
    await expect(gonogoAccess({ userId: "c2", role: "client" }, "d1")).rejects.toBeInstanceOf(GonogoError);
  });
  it("consultant dans son périmètre → gestion", async () => {
    const a = await gonogoAccess({ userId: "s1", role: "consultant" }, "d1");
    expect(a.canManage).toBe(true);
    expect(memberFind).not.toHaveBeenCalled();
  });
  it("consultant hors périmètre → 403", async () => {
    inScope = false;
    await expect(gonogoAccess({ userId: "s1", role: "consultant" }, "d1")).rejects.toMatchObject({ status: 403 });
  });
  it("client inconnu → 404", async () => {
    dashFind.mockResolvedValue(null);
    await expect(gonogoAccess({ userId: "s1", role: "admin" }, "zz")).rejects.toMatchObject({ status: 404 });
  });
});

describe("newFileName", () => {
  it("nomme le fichier par l'app, jamais par l'expéditeur", () => {
    expect(newFileName("S2-A 9x16.MOV").file).toMatch(/^gn_[a-f0-9]{24}\.mp4$/);
    expect(newFileName("visuel.jpeg")).toMatchObject({ kind: "image" });
    expect(newFileName("video/quicktime").kind).toBe("video");
    expect(newFileName("image/png").file.endsWith(".png")).toBe(true);
    expect(() => newFileName("../../etc/passwd")).toThrow();
    expect(() => newFileName("doc.pdf")).toThrow();
  });
});
