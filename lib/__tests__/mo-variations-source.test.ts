/**
 * Whose picture leaves for the engine (recette S3.8), with the real
 * `sourceFacts`, `sourcePicture`, `brand` and `brandPicture`: only the
 * database, the network and the engine are fake. A card written by the model
 * can pair the client's id with someone else's picture; what is sent is then
 * our record's, or nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };
const db = vi.hoisted(() => ({ assets: [] as Array<Record<string, unknown>>, library: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  creativeAsset: {
    findFirst: async ({ where }: { where: { id: string; origin?: string } }) => db.assets.find((a) => a.id === where.id && (!where.origin || a.origin === where.origin)) ?? null,
    findMany: async ({ where }: { where: { alertClientId: { in: string[] }; origin: string } }) => db.assets.filter((a) => a.origin === where.origin && where.alertClientId.in.includes(a.alertClientId as string)),
  },
  adCatalog: { findFirst: async ({ where }: { where: { adId: string } }) => (where.adId === "120001" ? { platform: "meta", accountId: "act_1", creativeId: "9", imageUrl: "https://cdn.example/naturalia-120001.jpg", thumbnailUrl: null, title: "", body: "" } : null) },
  creativeTemplate: { findFirst: async ({ where }: { where: { id?: string } }) => (where.id === "tpl_own" ? { source: "own", brand: "Naturalia", title: "", body: "", alertClientId: "cl_nat", clientName: "Naturalia", file: "template-nat.png", imageUrl: null } : null) },
  alertClient: { findMany: async () => [{ id: "cl_nat", name: "Naturalia", hqSlug: null, accountsJson: JSON.stringify([{ platform: "meta", accountId: "1" }]) }] },
  dashboard: { findMany: async () => [] },
} }));
const b64 = (s: string) => `data:image/png;base64,${Buffer.from(s).toString("base64")}`;
vi.mock("@/lib/creas/media", async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchImageBytes: async (url: string) => (url.startsWith("https://") ? { buf: Buffer.from(`WEB ${url}`), mediaType: "image/png" } : null), mediaFileDataUri: async (file: string) => b64(`FILE ${file}`) }));
vi.mock("@/lib/creas/ad-library", () => ({ searchAdLibrary: async () => ({ ads: db.library }) }));

import { parseMoAnswer, type MoCard, type MoCreative } from "@/lib/mo/model";
import { batchUsd, isVariationsCard, onAxes, type VariationsCard } from "@/lib/mo/variations";
import { variationDeps, type VariationContext } from "@/lib/mo/variations-deps";
import { editVariations, generateVariations, openVariations, type VariationDeps } from "@/lib/mo/variations-run";

const FOREIGN = "https://scontent.example/greenweez.jpg";
const ref = (id: string, clientId: string, name: string) => ({ id, clientId, name, aliasIds: [], accounts: [], dashboardId: null, dashboardIds: [], hqSlug: null });
const asset = (id: string, extra: object = {}): Row => ({ id, alertClientId: "cl_nat", clientName: "Naturalia", origin: "mo", kind: "image", file: `${id}.png`, url: null, prompt: id, paramsJson: "{}", ...extra });

/** The card exactly as the model's answer makes it. */
function forged(item: object): MoCard {
  const spec = parseMoAnswer("```mo\n" + JSON.stringify({ say: "ok", cards: [{ type: "creatives", title: "Créas Naturalia", items: [{ name: "Visuel A", metrics: {}, ...item }] }] }) + "\n```").cards[0];
  return { ...spec, id: "src12345", x: 0, y: 0, w: 660, h: 440, turn: 0, at: "2026-12-15T10:00:00.000Z", clientId: "d_nat", clientName: "Naturalia" } as MoCard;
}
function world(card: MoCard) {
  const cards = [card];
  const generate = vi.fn(async (r: { images: string[]; prompt: string; model: string; ratio: string }) => ({ urls: ["https://fal.example/x.png"], files: ["x.png"], model: r.model, ratio: r.ratio, usd: 0.06 }));
  const real = variationDeps({ userId: "u1", boardId: "b1", email: null, name: "Léa", role: "admin", scope: { all: true }, clients: [ref("d_nat", "cl_nat", "Naturalia"), ref("d_fou", "cl_fou", "La Fourche")], clicked: true } as unknown as VariationContext);
  let seq = 0;
  const deps: VariationDeps = {
    ...real, generate,
    loadCards: async () => structuredClone(cards),
    updateCard: async (id, fn) => { const i = cards.findIndex((c) => c.id === id); const next = i < 0 ? null : fn(structuredClone(cards[i])); if (next) cards[i] = next; return next ? structuredClone(next) : null; },
    placeCard: async (spec, at) => { const c = { ...spec, id: `var0000${++seq}`, ...at, w: 660, h: 700, turn: 0, at: card.at } as MoCard; cards.push(c); return structuredClone(c); },
    journal: async () => {}, copyPicture: async (url) => `copy of ${url}`,
    engine: async () => ({ id: "nano", usd: 0.06 }), quota: async () => ({ ok: true }) as never,
    analyse: async () => ({ hook: "Comparaison", structure: "Produit centré sur fond uni. Logo Greenweez en bas à droite.", textZones: [], style: "Lumière douce", palette: [], cta: "", whyItWorks: "", brief: "" }) as never,
    file: async () => ({ assetId: "cknew", image: "/x", drive: null, width: 928, height: 1152 }),
  };
  const variation = () => cards.find((c): c is VariationsCard => isVariationsCard(c))!;
  const click = () => { const { id, variations: d } = variation(); return generateVariations({ cardId: id, batch: d.batch, usd: batchUsd(d.unitUsd ?? 0, onAxes(d).length) }, deps, "Léa"); };
  const sent = () => generate.mock.calls.map(([r]) => r.images.map((i) => Buffer.from(i.split(",")[1], "base64").toString()));
  return { deps, generate, variation, click, sent, cards };
}
const open = (w: ReturnType<typeof world>) => openVariations({ cardId: "src12345", item: 0 }, w.deps);

beforeEach(() => { db.assets = [asset("ckgen1"), asset("ckown1", { origin: "asset", paramsJson: JSON.stringify({ asset: true, board: "b1" }) })]; db.library = []; });

describe("l'id du client avec l'image d'un autre", () => {
  it.each([
    ["visuel généré", { assetId: "ckgen1", image: FOREIGN }, "generated", "FILE ckgen1.png", "/api/studio/assets/ckgen1/file?inline=1"],
    ["fichier du client", { assetId: "ckown1", image: FOREIGN }, "own", "FILE ckown1.png", "/api/studio/assets/ckown1/file?inline=1"],
    ["pub du client", { adId: "meta:120001", image: FOREIGN }, "own", "WEB https://cdn.example/naturalia-120001.jpg", "/api/mo/ad-image/meta/120001"],
  ])("%s : notre image part et s'affiche, jamais celle de la carte", async (_n, item, kind, expected, shown) => {
    const card = forged(item);
    expect((card as { items: MoCreative[] }).items[0].image).toBe(FOREIGN);
    const w = world(card);
    await open(w);
    expect(w.variation().variations.source).toMatchObject({ kind, image: shown });
    expect(w.variation().variations.source.file).toBeUndefined();
    await w.click();
    expect(w.sent()).toEqual([[expected], [expected]]);
    expect(JSON.stringify([w.sent(), w.generate.mock.calls])).not.toContain("greenweez");
  });
  it("même avec une copie étrangère déjà écrite sur la carte : relu au clic", async () => {
    const w = world(forged({ assetId: "ckgen1", image: FOREIGN }));
    await open(w);
    await w.deps.updateCard(w.variation().id, (c) => (isVariationsCard(c) ? { ...c, variations: { ...c.variations, source: { ...c.variations.source, image: FOREIGN, file: "greenweez.jpg" } } } : null));
    await w.click();
    expect(w.sent()).toEqual([["FILE ckgen1.png"], ["FILE ckgen1.png"]]);
  });
  it("ouverte pour un autre client puis rendue au sien : la copie faite entre-temps ne part pas", async () => {
    const w = world(forged({ adId: "meta:120001", image: FOREIGN }));
    await openVariations({ cardId: "src12345", item: 0, clientId: "d_fou" }, w.deps);
    expect(w.variation().variations.source).toMatchObject({ kind: "competitor", file: `copy of ${FOREIGN}` });
    await editVariations({ cardId: w.variation().id, edit: {}, clientId: "d_nat" }, w.deps);
    expect(w.variation().variations.source).toMatchObject({ kind: "own", image: "/api/mo/ad-image/meta/120001" });
    await w.click();
    expect(w.sent()[0]).toEqual(["WEB https://cdn.example/naturalia-120001.jpg"]);
  });
  it("template du client : son fichier", async () => {
    const w = world(forged({}));
    expect(await w.deps.picture({ kind: "own", name: "T", names: [], phrases: [], templateId: "tpl_own", image: FOREIGN, file: "greenweez.jpg" })).toBe(b64("FILE template-nat.png"));
  });
  it("visuel rangé sous aucun client : celui de personne, donc pas du client", async () => {
    db.assets = [asset("ckgen1", { alertClientId: null, clientName: "" })];
    const w = world(forged({ assetId: "ckgen1", image: FOREIGN }));
    await open(w);
    expect(w.variation().variations.source.kind).toBe("competitor");
    await w.click();
    expect(w.sent()).toEqual([[], []]);
  });
  it("image du web sans fiche : autre marque, et la carte sait encore générer", async () => {
    const w = world(forged({ image: FOREIGN }));
    await open(w);
    expect(w.variation().variations.source).toMatchObject({ kind: "competitor", names: [] });
    await w.click();
    expect(w.sent()).toEqual([[], []]);
    // Its brand is written nowhere: the clause of the reading that names one is dropped.
    expect(w.generate.mock.calls[0][0].prompt).toContain("Produit centré sur fond uni");
    expect(w.generate.mock.calls[0][0].prompt).not.toContain("Greenweez");
  });
});

describe("une pub de la bibliothèque au nom du client", () => {
  const item = { name: "Naturalia", adId: "adlib:12345678", image: FOREIGN };
  it("Meta la donne avec son image : c'est celle-là qui part", async () => {
    db.library = [{ id: "12345678", pageName: "Naturalia", imageUrl: "https://meta.example/vraie.jpg" }];
    const w = world(forged(item));
    await open(w);
    expect(w.variation().variations.source).toMatchObject({ kind: "own", file: "copy of https://meta.example/vraie.jpg" });
    await w.click();
    expect(w.sent()[0]).toEqual(["WEB https://meta.example/vraie.jpg"]);
  });
  it("Meta ne donne pas d'image : traitée comme une autre marque", async () => {
    db.library = [{ id: "12345678", pageName: "Naturalia", imageUrl: null }];
    const w = world(forged(item));
    await open(w);
    expect(w.variation().variations.source.kind).toBe("competitor");
    await w.click();
    expect(w.sent()).toEqual([[], []]);
  });
  it("plus confirmée au moment du clic : la carte le dit, rien ne part", async () => {
    db.library = [{ id: "12345678", pageName: "Naturalia", imageUrl: "https://meta.example/vraie.jpg" }];
    const w = world(forged(item));
    await open(w);
    db.library = [];
    expect((await w.click()).say).toContain("Rien n'est lancé");
    expect(w.generate).not.toHaveBeenCalled();
    expect(w.variation().variations).toMatchObject({ batch: 0, source: { kind: "competitor" } });
    await w.click();
    expect(w.sent()).toEqual([[], []]);
  });
});

describe("les images de la marque jointes d'office", () => {
  const logo = () => asset("cklogo", { origin: "asset", prompt: "Logo Naturalia", paramsJson: JSON.stringify({ ratio: "1:1", asset: true }) });
  const drop = () => asset("ckdrop", { origin: "asset", prompt: "capture greenweez", paramsJson: JSON.stringify({ ratio: "1:1", asset: true, board: "b1" }) });
  it("un fichier déposé sur le tableau n'y est jamais ; la carte montre toutes celles qui partent", async () => {
    db.assets = [drop(), logo(), asset("ckpack", { origin: "asset", prompt: "Packshot" }), asset("ckgen1")];
    const w = world(forged({ assetId: "ckgen1" , image: "/api/studio/assets/ckgen1/file" }));
    const kit = await w.deps.brand({ id: "d_nat", clientId: "cl_nat", name: "Naturalia", dashboardId: null, aliasIds: [] });
    expect(kit.pictures).toEqual(["cklogo", "ckpack"]);
    expect(await w.deps.brandPicture("ckdrop")).toBeNull();
    await open(w);
    expect(w.variation().variations.brand?.images).toEqual(["/api/studio/assets/cklogo/file?inline=1", "/api/studio/assets/ckpack/file?inline=1"]);
    await w.click();
    expect(w.sent()[0]).toEqual(["FILE ckgen1.png", "FILE cklogo.png", "FILE ckpack.png"]);
  });
  it("une image ajoutée entre l'affichage et le clic : montrée d'abord, rien ne part", async () => {
    const w = world(forged({ assetId: "ckgen1", image: FOREIGN }));
    await open(w);
    db.assets.push(logo());
    expect((await w.click()).say).toContain("Les images de Naturalia ont changé");
    expect(w.generate).not.toHaveBeenCalled();
    expect(w.variation().variations.brand?.images).toHaveLength(1);
    await w.click();
    expect(w.generate).toHaveBeenCalledTimes(2);
  });
});
