/** Which sentences open the Variations card, and which keep their own way: the model, the warehouse, the fabrique de statics. */
import { describe, expect, it } from "vitest";
import { asksLikeThis, asksVariations, fold, mentionsVariations, parseFactoryIntent, parseFollowUpQuick, parseNavIntent, parseQuickIntent } from "@/lib/mo/intents";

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
