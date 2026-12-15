/** The model's ways to the image engine, with a fake engine: « des variations » never reaches it (recette S3.6, S3.8). */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ said: "" }));
const relayFalImage = vi.hoisted(() => vi.fn());
const relayImage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: {
  moBoard: { findUnique: async () => ({ id: "b1", cardsJson: "[]", messagesJson: JSON.stringify([{ role: "user", content: db.said, at: new Date().toISOString() }]) }) },
  creativeAsset: { findFirst: async ({ where }: { where: { id: string; origin?: string } }) => (where.id === "logo1" && where.origin === "asset" ? { file: null, url: null } : null) },
  dashboard: { findMany: async () => [] },
} }));
vi.mock("@/lib/studio", async (orig) => ({ ...(await orig<Record<string, unknown>>()), relayFalImage, relayImage, relayFalModels: async () => null }));
vi.mock("@/lib/quotas", async (orig) => ({ ...(await orig<Record<string, unknown>>()), readQuotas: async () => ({}), spentToday: async () => ({ team: { usd: 0, images: 0 }, user: { usd: 0, images: 0 } }) }));

import { MO_TOOL_NAMES, runMoTool, type MoToolContext } from "@/lib/mo/tools";

const client = { id: "d_nat", clientId: "cl_nat", aliasIds: [], name: "Naturalia", accounts: [], dashboardId: null, dashboardIds: [], hqSlug: null };
const ctx = { userId: "u1", boardId: "b1", role: "consultant", email: null, name: "Léa", registry: { scope: { all: true }, clients: [client] } } as unknown as MoToolContext;
const gen = (args: object) => runMoTool(ctx, "generate_creatives", { client: "d_nat", prompt: "un panier de légumes sur une table", ...args });

describe("le modèle et les variations", () => {
  beforeEach(() => { db.said = "crée un visuel pour Naturalia"; });

  it.each(["deux autres comme ça", "j'en veux encore deux dans le même style mais plus sobres et avec du bleu", "fais-en des variations", "décline la 2 pour Naturalia"])("« %s » : generate_creatives refuse et renvoie à la carte", async (said) => {
    db.said = said;
    await expect(gen({})).rejects.toThrow(/variations_open/);
  });
  it("refuse une pub, un visuel ou une adresse en référence : seulement les éléments de marque du client", async () => {
    for (const ref of ["meta:120001", "adlib:12345678", "ckgen1", "https://scontent.example/pub.jpg"]) await expect(gen({ references: [ref] })).rejects.toThrow(/élément de marque/);
  });
  it("refuse une variation cachée dans le titre ou la description", async () => {
    await expect(gen({ title: "2 variations Greenweez" })).rejects.toThrow(/variations_open/);
    await expect(gen({ prompt: "Variante de la pub Greenweez" })).rejects.toThrow(/variations_open/);
  });
  it("prix inconnu : rien ne part, même pour un visuel neuf", async () => {
    await expect(gen({ references: ["logo1"] })).rejects.toThrow(/Prix du moteur inconnu/);
  });
  it("aucun outil ne lance le lot de la carte", () => {
    expect(MO_TOOL_NAMES.filter((t) => /variation/.test(t))).toEqual(["variations_open", "factory_variations"]);
  });
  it("le moteur n'a jamais été appelé", () => { expect(relayFalImage).not.toHaveBeenCalled(); expect(relayImage).not.toHaveBeenCalled(); });
});
