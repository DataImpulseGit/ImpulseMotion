import { describe, expect, it, vi } from "vitest";
import type { ActClient } from "@/lib/mo/act";
import type { TemplateAnalysis } from "@/lib/creas/model";
import { parseCreativeAct, runCreativeAct, type CreativeActDeps } from "@/lib/mo/creative-acts";
import { applyCardUpdates, parseMoAnswer, type MoCard, type MoCreative } from "@/lib/mo/model";
import { AXES, applyVariationsEdit, axisProblem, batchUsd, brandLook, buildVariationPrompt, cleanEdit, generateLabel, isVariationsCard, namesIn, onAxes, promptLeak, reusesPhrase, scrub, startAxes, type VariationSource, type VariationsDoc } from "@/lib/mo/variations";
import { generateVariations, openVariations, pickSource } from "@/lib/mo/variations-run";
import { checkGeneration, type Quotas } from "@/lib/quotas";

const AT = "2026-12-15T10:00:00.000Z";
const NOW = Date.parse(AT);
const NAT: ActClient = { id: "d_nat", clientId: "cl_nat", name: "Naturalia", dashboardId: "d_nat", aliasIds: [] };
const FOU: ActClient = { id: "d_fou", clientId: "cl_fou", name: "La Fourche", dashboardId: "d_fou", aliasIds: [] };
const SLOGAN = "Le bio à prix juste livré chez vous";
const adlib: MoCreative = { name: "Greenweez", brand: "Greenweez", adId: "adlib:12345678", image: "https://scontent.example/pub.jpg", note: SLOGAN, metrics: {} };
const own: MoCreative = { name: "UGC Lisa", adId: "meta:120001", image: "/api/mo/ad-image/meta/120001", metrics: {} };
const made: MoCreative = { name: "Proposition 1", assetId: "ckgen1", image: "/api/studio/assets/ckgen1/file?inline=1", metrics: {} };
const board = (items: MoCreative[], extra: object = {}): MoCard => ({ id: "src12345", type: "creatives", title: "Créas Naturalia", clientId: "d_nat", clientName: "Naturalia", x: 0, y: 0, w: 660, h: 440, turn: 0, at: AT, items, ...extra }) as MoCard;
const ANALYSIS: TemplateAnalysis = {
  hook: "Comparaison de deux paniers", structure: "Titre en haut. Produit centré sur fond uni. Logo Greenweez en bas à droite. Le texte « Le bio à prix juste » barre l'image.",
  textZones: [{ role: "titre", text: "Faites le plein de bonnes choses" }], style: "Photo produit, lumière douce", palette: ["#112233"], cta: "Je commande maintenant", whyItWorks: "x", brief: "Reprends la promesse de Greenweez : Faites le plein de bonnes choses",
};
const BIG: Quotas = { teamDailyUsd: 5, userDailyUsd: 0, teamDailyImages: 0, warnAtPct: 80 } as Quotas;

function world(cards: MoCard[], over: Partial<CreativeActDeps> & { spent?: number; usd?: number } = {}) {
  const state = { cards: structuredClone(cards), usd: over.usd ?? 0.06, seq: 0 };
  const generate = vi.fn(async (r: { prompt: string; model: string; ratio: string; images: string[] }) => ({ urls: ["https://fal.example/x.png"], files: ["f.png"], model: r.model, ratio: r.ratio, usd: state.usd }));
  const deps: CreativeActDeps = {
    now: () => NOW, clicked: true,
    loadCards: async () => structuredClone(state.cards),
    updateCard: async (id, fn) => { const i = state.cards.findIndex((c) => c.id === id); const next = i >= 0 ? fn(structuredClone(state.cards[i])) : null; if (next) state.cards[i] = next; return next ? structuredClone(next) : null; },
    placeCard: async (spec, at) => { const c = { ...spec, id: `var${String(++state.seq).padStart(5, "0")}`, ...at, w: 660, h: 700, turn: 0, at: AT } as MoCard; state.cards.push(c); return structuredClone(c); },
    clients: async () => [NAT, FOU], journal: vi.fn(async () => {}),
    facts: async (item, client) => (item.adId?.startsWith("adlib:") ? { kind: "competitor", names: [item.brand ?? item.name], phrases: [item.note ?? ""].filter(Boolean) } : item.adId ? (client && client.id !== "d_nat" ? { kind: "competitor", names: ["Naturalia"], phrases: [] } : { kind: "own", names: [], phrases: [] }) : { kind: "generated", names: [], phrases: [] }),
    copyPicture: async () => "copie.jpg", pictureUrl: (id) => `/api/mo/b/source/${id}`,
    picture: async () => "data:image/png;base64,U09VUkNF", brandPicture: async () => "data:image/png;base64,TUFSUVVF",
    brand: async () => ({ look: { known: true, colors: ["#00AA55"], pictures: 1 }, brief: "Marque : Naturalia, magasins bio", pictures: ["ckbrand1"] }),
    engine: async () => ({ id: "fal-ai/nano-banana-2/edit", usd: state.usd }),
    quota: async (usd, n) => checkGeneration(BIG, { team: { usd: over.spent ?? 0, images: 0 }, user: { usd: 0, images: 0 } }, usd, n),
    analyse: vi.fn(async () => ANALYSIS), generate,
    file: async (_c, _out, meta) => ({ assetId: `ck${++state.seq}`, image: `/api/studio/assets/ck${state.seq}/file?inline=1`, drive: null, ...(meta.ratio === "4:5" ? { width: 928, height: 1152 } : {}) }),
    readBrand: async (brand) => ({ brand, ok: false, error: "Meta n'a pas répondu." }),
    ...over,
  };
  const doc = (id: string): VariationsDoc => { const c = state.cards.find((x) => x.id === id); if (!isVariationsCard(c)) throw new Error("pas une carte de variations"); return c.variations; };
  const items = (id: string) => (state.cards.find((x) => x.id === id) as Extract<MoCard, { type: "creatives" }>).items;
  return { state, deps, generate, doc, items };
}
const click = (w: ReturnType<typeof world>, id: string, over: object = {}) => { const d = w.doc(id); return { cardId: id, batch: d.batch, usd: batchUsd(d.unitUsd ?? 0, onAxes(d).length), ...over }; };

describe("ouvrir la carte (S3.5, S3.6)", () => {
  it.each([["concurrent", adlib, "competitor"], ["client", own, "own"], ["généré", made, "generated"]] as const)("depuis un visuel %s : remplie, deux axes cochés, prix affiché, moteur jamais appelé", async (_n, item, kind) => {
    const w = world([board([item])]);
    const r = await runCreativeAct({ action: "variations_open", cardId: "src12345", item: 0 }, w.deps, "Léa");
    const d = w.doc(r.card!.id);
    expect(d.source.kind).toBe(kind);
    expect(onAxes(d)).toHaveLength(2);
    expect(generateLabel(d)).toBe("Générer 2 visuels · 0,12 $");
    expect(d.run).toBeUndefined();
    expect(w.generate).not.toHaveBeenCalled();
  });
  it("le bouton et la phrase ouvrent la même carte, une seule fois", async () => {
    const w = world([board([adlib])]);
    const a = await runCreativeAct({ action: "variations_open", cardId: "src12345", item: 0 }, w.deps, "Léa");
    const b = await openVariations({ cardId: "src12345", item: 0 }, { ...w.deps, clicked: undefined });
    expect(b.card.id).toBe(a.card!.id);
    expect(w.state.cards).toHaveLength(2);
  });
  it("l'image de Meta est copiée chez nous dès l'ouverture", async () => {
    const w = world([board([adlib])]);
    const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
    expect(w.doc(card.id).source).toMatchObject({ file: "copie.jpg", image: `/api/mo/b/source/${card.id}` });
  });
  it("sans client connu : la carte le demande, et refuse de générer", async () => {
    const w = world([{ ...board([adlib]), clientId: undefined, clientName: undefined, title: "Pubs Greenweez", library: { country: "FR", brands: [{ name: "Greenweez", count: 1, advertiser: true }], media: "all", minDays: 0 } } as MoCard]);
    const r = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
    expect(r.say).toContain("Pour quel client");
    await expect(generateVariations(click(w, r.card.id), w.deps, "Léa")).rejects.toThrow("Choisis d'abord le client");
    await runCreativeAct({ action: "variations_edit", cardId: r.card.id, edit: {}, clientId: "d_nat" }, w.deps, "Léa");
    expect(w.state.cards.find((c) => c.id === r.card.id)).toMatchObject({ clientId: "d_nat", title: "Variations · Naturalia" });
    expect(w.generate).not.toHaveBeenCalled();
  });
  it("changer de client change la règle : le visuel de l'un devient une autre marque pour l'autre", async () => {
    const w = world([board([own])]);
    const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
    await runCreativeAct({ action: "variations_edit", cardId: card.id, edit: {}, clientId: "d_fou" }, w.deps, "Léa");
    expect(w.doc(card.id).source).toMatchObject({ kind: "competitor", names: ["Naturalia"] });
  });
  it("la gardée sert de départ quand rien n'est désigné", () => {
    const c = board([own, { ...made, verdict: "cut" }, { ...made, verdict: "keep" }]) as Extract<MoCard, { type: "creatives" }>;
    expect(pickSource(c, null)).toBe(2);
    expect(pickSource(c, 1)).toBe(1);
  });
});

describe("le clic, et rien d'autre (S3.6, S3.7)", () => {
  it("sans clic : refus, moteur jamais appelé", async () => {
    const w = world([board([own])], { clicked: undefined });
    const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
    await expect(generateVariations(click(w, card.id), w.deps, "Mo")).rejects.toThrow("d'un clic");
    expect(w.generate).not.toHaveBeenCalled();
  });
  it("une demande qui porte une phrase n'est pas le bouton", () => {
    expect(parseCreativeAct({ action: "variations_generate", cardId: "var00001", batch: 0, usd: 0.12, said: "oui vas-y" })).toHaveProperty("error");
    expect(parseCreativeAct({ action: "variations_generate", cardId: "var00001", batch: 0, usd: 0.12, via: "voice" })).toHaveProperty("error");
    expect(parseCreativeAct({ action: "variations_generate", cardId: "var00001", batch: 0 })).toHaveProperty("error");
    expect(parseCreativeAct({ action: "variations_generate", cardId: "var00001", batch: 0, usd: 0.12 })).toEqual({ action: "variations_generate", cardId: "var00001", batch: 0, usd: 0.12 });
    expect(parseCreativeAct({ action: "verdict", cardId: "var00001" })).toBeNull();
  });
  it("le modèle ne peut ni écrire la carte, ni changer la sienne", async () => {
    const w = world([board([own])]);
    const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
    const forged = parseMoAnswer("```mo\n" + JSON.stringify({ say: "ok", cards: [{ type: "creatives", title: "X", items: [own], variations: w.doc(card.id) }] }) + "\n```").cards;
    expect(forged).toHaveLength(1);
    expect(forged[0]).not.toHaveProperty("variations");
    const { cards } = applyCardUpdates(w.state.cards, { updates: [{ id: card.id, type: "creatives", title: "Renommée", items: [adlib] } as never], remove: [] }, 1, AT);
    const after = cards.find((c) => c.id === card.id);
    expect(isVariationsCard(after) && after.items).toEqual([]);
  });
  it("deux clics : un seul lot", async () => {
    const w = world([board([own])]);
    const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
    const c = click(w, card.id);
    const [a, b] = await Promise.all([generateVariations(c, w.deps, "Léa"), generateVariations(c, w.deps, "Léa")]);
    expect([a.say, b.say].filter((s) => /déjà lancé/.test(s))).toHaveLength(1);
    expect(w.generate).toHaveBeenCalledTimes(2);
    await generateVariations(c, w.deps, "Léa");
    expect(w.generate).toHaveBeenCalledTimes(2);
    expect(w.items(card.id)).toHaveLength(2);
  });
  it("le prix a bougé entre l'affichage et le clic : nouveau prix montré, rien lancé", async () => {
    const w = world([board([own])]);
    const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
    const c = click(w, card.id);
    w.state.usd = 0.09;
    const r = await generateVariations(c, w.deps, "Léa");
    expect(r.say).toContain("0,18 $");
    expect(w.generate).not.toHaveBeenCalled();
    expect(w.doc(card.id)).toMatchObject({ unitUsd: 0.09, batch: 0 });
  });
  it("plafond dépassé : refus avant la dépense", async () => {
    const w = world([board([own])], { spent: 4.95 });
    const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
    await expect(generateVariations(click(w, card.id), w.deps, "Léa")).rejects.toThrow("Plafond");
    expect(w.generate).not.toHaveBeenCalled();
    expect(w.doc(card.id).batch).toBe(0);
  });
  it("prix inconnu ou nul : bouton éteint, rien lancé", async () => {
    for (const engine of [async () => null, async () => ({ id: "agnes", usd: 0 })]) {
      const w = world([board([own])], { engine });
      const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
      expect(generateLabel(w.doc(card.id))).toBe("Prix indisponible");
      await expect(generateVariations(click(w, card.id, { usd: 0.12 }), w.deps, "Léa")).rejects.toThrow("prix");
      expect(w.generate).not.toHaveBeenCalled();
    }
  });
  it("un visuel manque : dit, sans promettre qu'il n'est pas compté", async () => {
    const w = world([board([own])]);
    w.generate.mockRejectedValueOnce(new Error("délai"));
    const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
    const r = await generateVariations(click(w, card.id), w.deps, "Léa");
    expect(r.say).toContain("Un visuel n'est pas venu (accroche). Je ne sais pas s'il a été compté.");
    expect(w.doc(card.id).run).toMatchObject({ state: "done", made: 1 });
    expect(w.items(card.id)).toHaveLength(1);
  });
});

describe("une autre marque n'inspire qu'une structure (S3.8)", () => {
  it("ce qui part au moteur : ni son image, ni son nom, ni ses phrases, ni le brief de lecture", async () => {
    const w = world([board([adlib])]);
    const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
    await generateVariations(click(w, card.id), w.deps, "Léa");
    expect(w.generate).toHaveBeenCalledTimes(2);
    for (const [body] of w.generate.mock.calls) {
      const sent = JSON.stringify(body);
      expect(body.images).toEqual(["data:image/png;base64,TUFSUVVF"]);
      expect(sent).not.toContain("U09VUkNF");
      expect(sent.toLowerCase()).not.toContain("greenweez");
      for (const p of [SLOGAN, "prix juste", "Faites le plein", "bonnes choses", "Je commande maintenant", "scontent"]) expect(sent).not.toContain(p);
      expect(body.prompt).toContain("Produit centré sur fond uni");
      expect(body.prompt).toContain("Interdits : logo, nom");
      expect(body.prompt).toContain("Naturalia");
    }
  });
  it("sans image de marque, le moteur ne reçoit aucune image", async () => {
    const w = world([board([adlib])], { brand: async () => ({ look: { known: false, colors: [], pictures: 0 }, brief: "", pictures: [] }) });
    const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
    await generateVariations(click(w, card.id), w.deps, "Léa");
    expect(w.generate.mock.calls.every(([b]) => b.images.length === 0)).toBe(true);
  });
  it("une accroche qui recopie la pub ou nomme la marque est refusée avant la dépense", async () => {
    for (const value of ["Le bio à prix juste, toute l'année", "Mieux que Greenweez"]) {
      const w = world([board([adlib])]);
      const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
      await runCreativeAct({ action: "variations_edit", cardId: card.id, edit: { axes: [{ key: "hook", value }] } }, w.deps, "Léa");
      await expect(generateVariations(click(w, card.id), w.deps, "Léa")).rejects.toThrow("Accroche");
      expect(w.generate).not.toHaveBeenCalled();
      expect(w.doc(card.id).batch).toBe(0);
    }
  });
  it("une accroche proposée qui reprend la pub revient à un départ neutre", async () => {
    const w = world([board([adlib])]);
    const { card } = await openVariations({ cardId: "src12345", item: 0, axes: { hook: SLOGAN } }, w.deps);
    expect(w.doc(card.id).axes[0].value).toBe(AXES.hook.start);
  });
  it("le visuel du client, lui, part bien avec la demande", async () => {
    const w = world([board([own])]);
    const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
    await generateVariations(click(w, card.id), w.deps, "Léa");
    expect(w.generate.mock.calls[0][0].images).toEqual(["data:image/png;base64,U09VUkNF", "data:image/png;base64,TUFSUVVF"]);
    expect(w.deps.analyse).not.toHaveBeenCalled();
  });
  const src: VariationSource = { kind: "competitor", name: "Greenweez", names: ["Greenweez"], phrases: [SLOGAN, "Just do it now"] };
  it("nettoie une description et reconnaît une phrase reprise", () => {
    expect(scrub("Titre en haut. Logo Greenweez à droite. Bouton « Commander ».", src)).toBe("Titre en haut. Bouton.");
    expect(reusesPhrase("le BIO à prix juste", src.phrases)).toBe(true);
    expect(reusesPhrase("le bio près de chez toi", src.phrases)).toBe(false);
    expect(namesIn("Nature & Découvertes", ["Nature"], "Nature & Découvertes")).toBeNull();
    expect(namesIn("une pub nature", ["Nature"], "Nature & Découvertes")).toBe("Nature");
    expect(axisProblem({ key: "hook", value: "", on: true }, src)).toBe("À remplir, ou à décocher.");
  });
  it("le dernier contrôle refuse image, nom ou phrase", () => {
    expect(promptLeak({ prompt: "ok", pictures: ["source"] }, src, "Naturalia")).toContain("image");
    expect(promptLeak({ prompt: "façon greenweez", pictures: [] }, src, "Naturalia")).toContain("nom");
    expect(promptLeak({ prompt: "le bio à prix juste", pictures: [] }, src, "Naturalia")).toContain("phrase");
    expect(promptLeak({ prompt: "produit centré", pictures: ["brand"] }, src, "Naturalia")).toBeNull();
  });
});

describe("axes et format (S3.9)", () => {
  const base = (): VariationsDoc => ({ source: { kind: "own", name: "A", names: [], phrases: [] }, axes: startAxes(), ratio: "4:5", unitUsd: 0.06, batch: 0 });
  it("de 2 à 4 axes, quoi qu'on demande", () => {
    expect(onAxes({ axes: startAxes({ n: 1 }) })).toHaveLength(2);
    expect(onAxes({ axes: startAxes({ n: 12 }) })).toHaveLength(4);
    const bleu = startAxes({ style: "en bleu nuit" });
    expect(onAxes({ axes: bleu }).map((a) => a.key)).toContain("mood");
    expect(bleu.find((a) => a.key === "mood")?.value).toBe("En bleu nuit");
    const less = applyVariationsEdit(base(), cleanEdit({ axes: [{ key: "hook", on: false }] }), NOW);
    expect(onAxes(less)).toHaveLength(2);
    const more = applyVariationsEdit(base(), cleanEdit({ axes: [{ key: "setting", on: true, value: "Au marché" }, { key: "inconnu", on: true }] }), NOW);
    expect(onAxes(more).map((a) => a.value)).toContain("Au marché");
    expect(generateLabel(more)).toBe("Générer 3 visuels · 0,18 $");
  });
  it("un format inconnu est ignoré, rien ne bouge pendant la génération", () => {
    expect(cleanEdit({ ratio: "3:4" })).toEqual({});
    const running = { ...base(), run: { state: "running" as const, at: AT, n: 2 } };
    expect(applyVariationsEdit(running, { ratio: "1:1" }, NOW + 1000)).toBe(running);
    expect(applyVariationsEdit(running, { ratio: "1:1" }, NOW + 3_600_000).ratio).toBe("1:1");
  });
  it("le format demandé est celui envoyé, écrit, et vérifié sur le fichier", async () => {
    const w = world([board([own])]);
    const { card } = await openVariations({ cardId: "src12345", item: 0 }, w.deps);
    await generateVariations(click(w, card.id), w.deps, "Léa");
    expect(w.generate.mock.calls[0][0]).toMatchObject({ ratio: "4:5", n: 1 });
    expect(w.generate.mock.calls[0][0].prompt).toContain("Format 4:5");
    expect(w.items(card.id)[0].metrics.Format).toBe("4:5");
    const bad = world([board([own])], { file: async () => ({ assetId: "ckx", image: "/x", drive: null, width: 1000, height: 1000 }) });
    const c2 = (await openVariations({ cardId: "src12345", item: 0 }, bad.deps)).card;
    await generateVariations(click(bad, c2.id), bad.deps, "Léa");
    expect(bad.items(c2.id)[0].metrics.Format).toBe("1000 × 1000");
    expect(bad.doc(c2.id).run?.error).toContain("pas au format 4:5");
  });
  it("une demande ne change qu'un point et tient dans la limite du moteur", () => {
    const p = buildVariationPrompt({ doc: { ...base(), brand: { known: true, colors: ["#00AA55"], pictures: 1 } }, axis: { key: "mood", value: "Nuit d'hiver", on: true }, clientName: "Naturalia", brief: "x".repeat(5000), brandPictures: 1 });
    expect(p).toContain("Nuit d'hiver");
    expect(p).not.toContain(AXES.hook.start);
    expect(p.length).toBeLessThanOrEqual(3900);
    expect(p).toContain("Format 4:5");
  });
  it("lit couleurs et ton dans le brief de la marque, sinon rien", () => {
    expect(brandLook("- Couleurs : #00aa55, #FFFFFF\n- Ton de la marque : simple, chaleureux")).toEqual({ colors: ["#00AA55", "#FFFFFF"], tone: "simple, chaleureux" });
    expect(brandLook("rien")).toEqual({ colors: [] });
  });
});

describe("à qui est le visuel", () => {
  it("la page du client : son nom, au plus son pays ou son adresse ; jamais une marque qui le contient", async () => {
    const { isOwnPage, idsOf } = await import("@/lib/mo/variations-deps");
    expect(["Naturalia", "Naturalia France", "naturalia.fr"].every((p) => isOwnPage(p, "Naturalia"))).toBe(true);
    expect(["Naturalia Beauty", "Vic Plus Green avec Naturalia", "Greenweez.com", ""].some((p) => isOwnPage(p, "Naturalia"))).toBe(false);
    expect(idsOf({ adId: "adlib:12345678", image: "https://x" })).toEqual({ libraryId: "12345678" });
    expect(idsOf({ image: "/api/mo/ad-image/meta/120001" })).toEqual({ ad: { platform: "meta", adId: "120001" } });
    expect(idsOf({ image: "https://x/y.jpg" })).toEqual({});
  });
});

describe("les filtres et la relance de la bibliothèque", () => {
  const lib = () => board([adlib, { ...adlib, adId: "adlib:222222", video: true }], { library: { country: "FR", brands: [{ name: "Greenweez", count: 2, advertiser: true, at: AT }], media: "all", minDays: 0 } });
  it("un filtre ne relit rien ; une relance ratée garde ce qui était là", async () => {
    const w = world([lib()]);
    const read = vi.spyOn(w.deps, "readBrand");
    const r = await runCreativeAct(parseCreativeAct({ action: "library", cardId: "src12345", media: "video" }) as never, w.deps, "Léa");
    expect(r.card).toMatchObject({ library: { media: "video" } });
    expect(read).not.toHaveBeenCalled();
    const again = await runCreativeAct({ action: "library_read", cardId: "src12345", brand: "Greenweez" }, w.deps, "Léa");
    expect(read).toHaveBeenCalledWith("Greenweez", { country: "FR", force: true });
    expect(again.say).toContain("Meta n'a pas répondu");
    expect(w.items("src12345")).toHaveLength(2);
  });
});
