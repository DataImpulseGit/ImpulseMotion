/** Which sentences open the Variations card, and which keep their own way: the model, the warehouse, the fabrique de statics. */
import { describe, expect, it } from "vitest";
import { asksLikeThis, asksVariations, fold, mentionsVariations, parseFactoryIntent, parseFollowUpIntent, parseFollowUpQuick, parseNavIntent, parseQuickIntent } from "@/lib/mo/intents";

const clients = [{ id: "c1", name: "Naturalia" }, { id: "c2", name: "Cours Legendre" }];
const follow = (s: string, at?: { factory?: boolean }) => parseFollowUpQuick(s, clients, at);
const style = (s: string) => (follow(s) as { style?: string } | null)?.style;

describe("les gardées d'une fabrique restent à la fabrique", () => {
  it.each(["variations Noël des gardées", "fais des variations Noël des gardées", "fais-moi des variations Noël des gardées", "génère 3 variations Noël des créas gardées", "décline les gardées pour les parents de lycéens", "la même chose pour les parents de lycéens avec les gardées", "fais la même chose pour Noël avec les gardées"])("« %s » va au modèle, quelle que soit la carte", (s) => {
    expect(asksVariations(fold(s))).toBe(false);
    for (const factory of [true, false]) expect(follow(s, { factory })).toBeNull();
    expect(parseQuickIntent(s, clients)).toBeNull();
    expect(parseNavIntent(s, clients)).toBeNull();
    expect(parseFactoryIntent(s)).toBeNull();
  });
  it("sur la grille d'une fabrique, une cible ou une consigne va à la fabrique ; un visuel désigné ouvre la carte", () => {
    for (const s of ["la même chose pour les parents de lycéens", "fais la même chose pour les parents de lycéens", "fais 3 variations Noël", "trois variations pour les étudiants"]) expect(follow(s, { factory: true }), s).toBeNull();
    for (const s of ["décline la 3 en bleu nuit", "fais-en des variations", "deux autres comme ça"]) expect(follow(s, { factory: true }), s).toMatchObject({ kind: "more_like_this" });
  });
});

describe("la carte s'ouvre seulement si la phrase vise un visuel", () => {
  it.each([
    "montre la variation du budget de Naturalia", "montre les variations par semaine", "décline le budget par campagne", "décline la stratégie par canal", "prépare la déclinaison du plan média",
    "montre les variations mensuelles", "décline le plan", "prépare une déclinaison du deck", "fais une variante de la landing page", "décline la première campagne", "les variations de Naturalia", "montre les variations",
    "variations sur 7 jours", "fais une variante du plan média", "fais un deck comme ça", "garde la première variation", "la deuxième variation est mieux", "décline l'offre de Naturalia",
    "génère une autre accroche", "propose trois autres titres", "propose une autre idée de promo", "fais la même chose pour le budget",
  ])("« %s » : ni carte, ni page", (s) => {
    expect(follow(s)).toBeNull();
    expect(parseNavIntent(s, clients)).toBeNull();
  });
  it("« montre les créas de Naturalia et leurs variations » va à l'entrepôt", () => {
    const s = "Montre les créas de Naturalia et leurs variations";
    expect(parseQuickIntent(s, clients)).toMatchObject({ kind: "creatives", client: { id: "c1" } });
    expect(follow(s)).toBeNull();
  });
  it.each([
    ["fais-en des variations", { n: 2, style: "" }], ["fais 3 variations en bleu nuit", { n: 3, style: "en bleu nuit" }], ["décline la 3 en bleu nuit", { style: "en bleu nuit", target: { which: "index", index: 2 } }],
    ["trois variations de la première", { n: 3, style: "", target: { which: "index", index: 0 } }], ["décline celle-là", { target: { which: "this" } }], ["décline-la en bleu", { style: "en bleu" }],
    ["j'en veux trois variations plus sobres", { n: 3, style: "plus sobres" }], ["décline en trois versions", { n: 3, style: "" }], ["décline la deuxième en gros plan", { style: "en gros plan" }],
    ["décline la 2 pour la campagne de Noël", { target: { which: "index", index: 1 } }], ["tu peux me faire deux variantes", { n: 2 }], ["fais des variations Noël", { style: "noel" }], ["deux variations de la deuxième variation", { target: { which: "index", index: 1 } }],
    ["fais-moi trois variations pour Naturalia", { n: 3, client: { id: "c1" }, style: "" }], ["fais 2 variations du visuel A de Greenweez", { n: 2, style: "" }], ["fais-en 3 autres", { n: 3 }], ["encore deux autres en jaune", { n: 2, style: "en jaune" }],
  ] as const)("« %s » ouvre la carte", (s, want) => {
    expect(follow(s)).toMatchObject({ kind: "more_like_this", ...want });
  });
  it("l'ambiance proposée ne garde pas les mots vides", () => {
    expect(style("fais-en des variations de Noël")).toBe("noel");
    expect(style("montre des variations de la deuxième pour Naturalia")).toBe("");
    expect(style("fais quatre variations de cette pub dans un décor de cuisine")).toBe("dans un decor de cuisine");
    expect(style("décline la deuxième créa dans le style de Noël")).not.toMatch(/^(des?|du) /);
  });
  it("le garde-fou de la dépense reste large : une phrase rendue au modèle ne lui ouvre pas le moteur", () => {
    for (const s of ["variations Noël des gardées", "décline la stratégie par canal", "montre les variations par semaine", "fais la même chose pour Noël"]) expect(mentionsVariations(fold(s)) || asksLikeThis(fold(s)), s).toBe(true);
  });
});

describe("des variations qui existent déjà : le modèle, jamais la carte", () => {
  const EXISTING = [
    "quelles variantes de pubs marchent le mieux", "quelles variations de la première ont le mieux marché", "combien de variantes de visuels on a testé pour Naturalia", "est-ce qu'on a déjà des variations de cette créa",
    "compare les variations de cette pub", "supprime les variations de cette pub", "mets les variations des pubs dans le drive", "envoie les variations de la pub au client",
    "laquelle des variations de la première est la meilleure", "qui a fait les variations de cette pub", "où sont les variations de la première", "on a déjà des variations de cette créa", "tu as généré trois variations de la première", "on a déjà fait deux variantes de cette pub",
    "arrête les variations de cette pub", "range les variations de la première dans un dossier", "publie les variations de la première", "garde les variations de la première", "mets en ligne les deux variantes de la pub",
    "montre les variations de la première", "affiche-moi toutes les déclinaisons de cette pub", "fais voir les variations de la première", "fais un tableau des variations de la première", "télécharge les variantes de la deuxième créa",
    "compare les variations", "trois variations de la première marchent mieux", "ne fais pas de variations de cette pub", "arrête de faire des variations de la première", "comment décliner cette pub", "laquelle je décline", "la première pub décline depuis lundi",
    "fais 3 variations de la première et envoie-les au client", "garde la première et décline-la en bleu", "mets les variations des pubs de Naturalia dans le drive", "quelles variations des pubs de Naturalia marchent le mieux", "supprime les variations des pubs de Naturalia",
  ];
  it.each(EXISTING)("« %s »", (s) => {
    expect(asksVariations(fold(s))).toBe(false);
    for (const at of [undefined, { factory: true }, { factory: false }]) expect(follow(s, at)).toBeNull();
    expect(parseQuickIntent(s, clients)).toBeNull();
    expect(parseNavIntent(s, clients)).toBeNull();
  });
  it("ni verdict ni publication du visuel d'origine quand la phrase parle de ses variations", () => {
    for (const s of ["arrête les variations de cette pub", "garde les variations de la première", "publie les variations de la première", "mets en ligne les deux variantes de la pub", "supprime les variations de cette pub"]) expect(parseFollowUpIntent(s), s).toBeNull();
    expect(parseFollowUpIntent("garde la première variation")).toMatchObject({ kind: "verdict", verdict: "keep", target: { which: "index", index: 0 } });
  });
  it.each(["Montre les variations des pubs de Naturalia", "montre les déclinaisons de la pub de Naturalia"])("« %s » va à l'entrepôt", (s) => {
    expect(asksVariations(fold(s))).toBe(false);
    expect(parseNavIntent(s, clients)).toBeNull();
    expect(parseQuickIntent(s, clients)).toMatchObject({ kind: "creatives", client: { id: "c1" } });
    for (const at of [undefined, { factory: true }]) expect(follow(s, at)).toBeNull();
  });
  it.each([
    ["fais trois variations de cette pub", { n: 3, style: "" }], ["fais de cette pub trois variantes", { n: 3 }], ["prépare des variations de la première", { target: { which: "index", index: 0 } }], ["génère 3 variations de la deuxième", { n: 3, target: { which: "index", index: 1 } }],
    ["propose-moi deux variantes de cette créa", { n: 2, style: "" }], ["je voudrais trois variations de la première", { n: 3, style: "" }], ["donne-moi deux variations de cette pub", { n: 2, style: "" }], ["est-ce que tu peux faire deux variations de la première", { n: 2, style: "" }],
    ["tu peux décliner cette pub en bleu", { style: "en bleu" }], ["j'ai besoin de trois variations de la première", { n: 3, style: "" }], ["cette pub, décline-la en bleu", { style: "en bleu" }], ["variations Noël", { style: "noel" }], ["il me faut deux ou trois variantes de la première", { style: "" }],
    ["trois variations de la première ambiance marché de Noël", { n: 3, style: "ambiance marche de noel" }], ["encore deux variantes de celle-là", { n: 2, style: "" }], ["fais d'autres versions plus sobres", { n: 2, style: "plus sobres" }], ["super, fais-en trois variations plus sobres", { n: 3, style: "plus sobres" }],
    ["la deuxième, fais-en trois variantes en rouge", { n: 3, style: "en rouge", target: { which: "index", index: 1 } }], ["décline la 2 en bleu plus clair", { style: "en bleu plus clair" }],
  ] as const)("« %s » ouvre toujours la carte", (s, want) => {
    expect(follow(s)).toMatchObject({ kind: "more_like_this", ...want });
  });
});
