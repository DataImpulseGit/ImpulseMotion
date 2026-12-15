import { describe, expect, it } from "vitest";
import { parseBoardCommands, runBoardCommands, heardAs, type BoardCommand, type Repeat } from "@/lib/mo/commands";
import { withClientAliases } from "@/lib/mo/intents";
import type { MoCard } from "@/lib/mo/model";
import { fakeBoard } from "./mo-board-fake";
import { MAX_SIZE } from "@/lib/mo/geometry";

const clients = withClientAliases([{ id: "nat", name: "Naturalia" }, { id: "cl", name: "Cours Legendre" }, { id: "lpev", name: "LPEV" }, { id: "fou", name: "La Fourche" }]);
const card = (id: string, type: MoCard["type"], title: string, at: string, over: Partial<MoCard> = {}): MoCard => ({ id, type, title, at, turn: 0, x: 0, y: 0, w: 400, h: 300, items: [], columns: [], rows: [], markdown: "", series: [], ...over }) as unknown as MoCard;
const cards: MoCard[] = [
  card("f", "frame", "Naturalia", "2026-12-15T08:00:00Z", { clientId: "nat", clientName: "Naturalia", w: 1200, h: 900 } as Partial<MoCard>),
  card("k", "kpis", "Chiffres Naturalia", "2026-12-15T09:00:00Z", { x: 24, y: 68, clientId: "nat", clientName: "Naturalia", frame: "f" }),
  card("c", "creatives", "Créas Naturalia", "2026-12-15T09:01:00Z", { x: 464, y: 68, clientId: "nat", clientName: "Naturalia", frame: "f" }),
  card("t", "table", "Campagnes en cours", "2026-12-15T09:02:00Z", { x: 1400, y: 0 }),
  card("g", "chart", "Courbe par jour", "2026-12-15T09:03:00Z", { x: 1900, y: 0 }),
];
const ctx = { cards, clients };
const parse = (s: string, c = ctx) => parseBoardCommands(s, c);
const near = (a: number, b: number) => Math.abs(a - b) < 0.0001;

/** `verb axis factor target` in short: what each phrase must become. */
const short = (c: BoardCommand): string => {
  const f = (n: number) => (n >= 1 ? `x${+n.toFixed(2)}` : `/${+(1 / n).toFixed(2)}`);
  const at = (r: { ids: string[] | null; all?: boolean } | null) => (!r ? "-" : r.ids ? `${r.ids.join("+")}${r.all ? "!" : ""}` : "?");
  switch (c.verb) {
    case "zoom": return `zoom ${f(c.factor)}`;
    case "zoom_to": return `zoom_to ${c.k}`;
    case "fit": return `fit ${c.axis}`;
    case "focus": return `focus ${at(c.target)}`;
    case "resize": return `resize ${c.axis} ${f(c.factor)} ${at(c.target)}`;
    case "move_to": return `move_to ${c.spot.x ?? "."} ${c.spot.y ?? "."} ${at(c.target)}`;
    case "move_by": return `move_by ${c.x} ${c.y} ${at(c.target)}`;
    case "arrange": return `arrange ${c.layout}`;
    case "grid": return `grid ${c.by === "across" ? "across" : "cols" in c.by ? `${c.by.cols} cols` : `${c.by.rows} rows`} ${at(c.target)}`;
    case "select": return `select ${at(c.target)}`;
    case "close": return `close ${at(c.target)}`;
    case "rail": return `rail ${c.side} ${c.open ? "open" : "close"}`;
    case "fullscreen": return `fullscreen ${c.on ? "on" : "off"}`;
    case "again": return `again ${c.factor ?? "same"}`;
    case "undo": return c.sure ? "undo!" : "undo";
  }
};

const TAKEN: Array<[string, string]> = [
  // La vue
  ["zoom", "zoom x1.25"], ["zoome", "zoom x1.25"], ["zoom avant", "zoom x1.25"], ["zoome un peu", "zoom x1.15"], ["zoome beaucoup", "zoom x1.8"], ["zoom deux fois plus", "zoom x2"], ["rapproche-toi", "zoom x1.25"], ["c'est trop petit", "zoom x1.25"], ["je vois rien", "zoom x1.25"],
  ["dézoome", "zoom /1.25"], ["dézoome un peu", "zoom /1.15"], ["zoom arrière", "zoom /1.25"], ["recule", "zoom /1.25"], ["Mo, est-ce que tu peux dézoomer s'il te plaît ?", "zoom /1.25"], ["prends du recul", "zoom /1.25"],
  ["zoom à 80 %", "zoom_to 0.8"], ["zoome à 150 pour cent", "zoom_to 1.5"], ["zoom à cinquante pour cent", "zoom_to 0.5"], ["zoom à 500 %", "zoom_to 2.2"], ["zoom à 5 %", "zoom_to 0.2"], ["zoom 120", "zoom_to 1.2"],
  ["tout voir", "fit both"], ["montre-moi tout", "fit both"], ["vue d'ensemble", "fit both"], ["je veux tout voir", "fit both"], ["dézoome tout", "fit both"],
  // Une carte cadrée
  ["zoom sur les créas", "focus c"], ["zoome sur les créas de Naturalia", "focus c"], ["montre-la en gros", "focus ?"], ["montre les chiffres en gros", "focus k"], ["zoom sur les campagnes", "focus t"], ["zoom sur la carte", "focus ?"], ["centre sur le graphique", "focus g"], ["zoom là-dessus", "focus ?"], ["zoom sur Naturalia", "focus f"], ["mets-la en plein écran", "focus ?"],
  // Largeur
  ["zoom en horizontal", "resize x x1.35 ?"], ["Zoome à l'horizontale.", "resize x x1.35 ?"], ["élargis", "resize x x1.35 ?"], ["élargis-la", "resize x x1.35 ?"], ["plus large", "resize x x1.35 ?"], ["étire sur les côtés", "resize x x1.35 ?"], ["étire-la", "resize x x1.35 ?"], ["agrandis en largeur", "resize x x1.35 ?"], ["agrandis à l'horizontale", "resize x x1.35 ?"], ["élargis un peu les créas", "resize x x1.15 c"], ["élargis beaucoup le tableau", "resize x x1.8 t"], ["fais-la deux fois plus large", "resize x x2 ?"], ["rends le graphique plus large", "resize x x1.35 g"], ["élargis le tableau", "resize x x1.35 t"], ["élargis le cadre de Naturalia", "resize x x1.35 f"], ["augmente la largeur", "resize x x1.35 ?"], ["zoome les créas en horizontal", "resize x x1.35 c"], ["double la largeur", "resize x x2 ?"], ["bien plus large", "resize x x1.8 ?"],
  // Hauteur
  ["agrandis en vertical", "resize y x1.35 ?"], ["zoom vertical", "resize y x1.35 ?"], ["agrandis à la verticale", "resize y x1.35 ?"], ["plus haut", "resize y x1.35 ?"], ["allonge", "resize y x1.35 ?"], ["allonge-la un peu", "resize y x1.15 ?"], ["étire vers le bas", "resize y x1.35 ?"], ["agrandis la carte en hauteur", "resize y x1.35 ?"], ["agrandis le tableau en hauteur", "resize y x1.35 t"], ["rallonge les créas de Naturalia", "resize y x1.35 c"],
  // Les deux, et l'inverse
  ["agrandis", "resize both x1.3 ?"], ["plus grand", "resize both x1.3 ?"], ["agrandis la carte des créas", "resize both x1.3 c"], ["agrandis deux fois", "resize both x2 ?"],
  ["réduis", "resize both /1.3 ?"], ["rétrécis-la", "resize both /1.3 ?"], ["plus petit", "resize both /1.3 ?"], ["moins large", "resize x /1.35 ?"], ["moins haut", "resize y /1.35 ?"], ["rétrécis en horizontal", "resize x /1.35 ?"], ["réduis un peu la hauteur", "resize y /1.15 ?"], ["réduis le tableau", "resize both /1.3 t"], ["agrandis en horizontal et en vertical", "resize both x1.3 ?"], ["je voudrais que tu élargisses la carte", "resize x x1.35 ?"],
  // Les mots d'axe sur la vue
  ["agrandis tout en horizontal", "fit x"], ["zoome la vue en vertical", "fit y"],
  // Ranger
  ["range", "arrange grid"], ["range tout", "arrange grid"], ["mets de l'ordre", "arrange grid"], ["range en ligne", "arrange row"], ["mets les cartes côte à côte", "arrange row"], ["range à l'horizontale", "arrange row"], ["en colonne", "arrange column"], ["empile", "arrange column"], ["range les cartes en colonne", "arrange column"], ["range tout à la verticale", "arrange column"], ["aligne les cartes les unes sous les autres", "arrange column"],
  // Déplacer
  ["mets-la à gauche", "move_to start . ?"], ["mets les créas en haut à droite", "move_to end start c"], ["mets-la au milieu", "move_to center center ?"], ["pousse à droite", "move_by 1 0 ?"], ["décale-la un peu vers la gauche", "move_by -0.4 0 ?"], ["déplace le graphique vers le bas", "move_by 0 1 g"], ["mets-la plus haut", "move_by 0 -1 ?"],
  // Sélection, fermeture
  ["sélectionne les créas", "select c!"], ["sélectionne tout", "select k+c+t+g!"], ["sélectionne les chiffres et les créas", "select k+c!"], ["désélectionne tout", "select -"], ["sélectionne la deuxième carte", "select c!"],
  ["ferme-la", "close ?"], ["enlève la carte", "close ?"], ["ferme le tableau", "close t"], ["retire les créas", "close c"], ["vire cette carte", "close ?"], ["ferme la dernière carte", "close g"],
  // Menus
  ["affiche le menu", "rail left open"], ["cache le menu", "rail left close"], ["montre les pages", "rail left open"], ["ferme le journal", "rail right close"], ["ouvre le journal", "rail right open"], ["cache les menus", "rail both close"], ["enlève les côtés", "rail both close"], ["ouvre le menu de droite", "rail right open"], ["cache les pages et le journal", "rail both close"],
  // Plein écran
  ["plein écran", "fullscreen on"], ["mets en plein écran", "fullscreen on"], ["passe en plein écran", "fullscreen on"], ["en grand écran", "fullscreen on"], ["agrandis le tableau", "fullscreen on"], ["mets le tableau en plein écran", "fullscreen on"], ["quitte le plein écran", "fullscreen off"], ["sors du plein écran", "fullscreen off"], ["écran normal", "fullscreen off"],
  // Encore, annule
  ["encore", "again same"], ["encore un peu", "again 1.15"], ["encore une fois", "again same"], ["annule", "undo"], ["non, annule", "undo"], ["reviens", "undo"], ["remets comme avant", "undo!"], ["reviens en arrière", "undo!"],
  // Fautes de transcription
  ["zoum en horizontal", "resize x x1.35 ?"], ["zum", "zoom x1.25"], ["dezoom", "zoom /1.25"], ["des zooms", "zoom /1.25"], ["des oms", "zoom /1.25"], ["et largis", "resize x x1.35 ?"], ["elargie", "resize x x1.35 ?"], ["a grandi", "resize both x1.3 ?"], ["agrandit en verticale", "resize y x1.35 ?"], ["retrecit", "resize both /1.3 ?"], ["zoom a l horizontal", "resize x x1.35 ?"], ["zoom orizontal", "resize x x1.35 ?"], ["plein et cran", "fullscreen on"], ["pleins écrans", "fullscreen on"], ["rangé", "arrange grid"], ["M. élargis.", "resize x x1.35 ?"], ["et tire sur les côtés", "resize x x1.35 ?"],
];

/** Deux ordres dans une phrase. */
const CHAINS: Array<[string, string[]]> = [
  ["élargis les créas et range tout", ["resize x x1.35 c", "arrange grid"]],
  ["élargis-la puis agrandis en vertical", ["resize x x1.35 ?", "resize y x1.35 ?"]],
  ["Plein écran, et tout voir.", ["fullscreen on", "fit both"]],
  ["cache les menus, zoome un peu", ["rail both close", "zoom x1.15"]],
];

const LEFT_ALONE = [
  "montre les créas de LPEV", "montre les créas de Naturalia cette semaine", "garde la deuxième", "coupe la dernière", "vire la dernière", "vire-la", "garde celle-là",
  "zoom sur le CPA de la semaine dernière", "zoom sur les ventes", "zoom sur les créas de LPEV", "zoom sur les créas de La Fourche", "zoom sur la concurrence",
  "décline en vertical", "décline-la en 9:16", "format horizontal", "une version verticale", "refais-la en plus grand", "refais la même plus grande", "fais-en une version plus large", "génère deux visuels plus grands", "crée une image horizontale",
  "augmente le budget", "réduis le budget de 20 %", "augmente le budget de la campagne Naturalia", "agrandis l'audience", "élargis l'audience", "élargis aux campagnes", "élargis à toutes les campagnes", "élargis le ciblage", "réduis les dépenses", "retire la campagne", "retire la pub", "enlève l'audience 18-24",
  "range ça dans un tableur", "mets ça dans un Google Sheet", "élargis la colonne CPA", "trie le tableau par CPA", "mets les chiffres dessous", "mets en ligne", "mets-la en ligne", "mets tout en ligne",
  "le CPA de Naturalia cette semaine", "compare avec la semaine d'avant", "encore deux comme ça en jaune", "deux autres comme ça", "plus sobre",
  "ouvre le cockpit de Naturalia", "ouvre mon tableau", "ouvre le studio", "affiche les créas", "montre le journal de Naturalia", "ouvre les rapports", "ferme la conversation",
  "ne zoome pas", "n'élargis pas la carte", "pourquoi c'est trop petit chez Naturalia", "fais un zoom sur la stratégie de marque", "explique-moi le graphique", "élargis la réflexion à toute la marque", "prépare le monthly de LPEV", "annule la campagne", "annule la publication", "supprime le client", "enlève le logo", "bonjour Mo", "oui", "non", "ok", "continue", "la deuxième", "élargis les créas et dis-moi pourquoi elles marchent", "ferme les créas et montre le CPA",
];

describe("F2.1 — les commandes du tableau, dites ou tapées", () => {
  it.each(TAKEN)("« %s » → %s", (said, want) => { expect(parse(said)?.map(short)).toEqual([want]); });
  it.each(CHAINS)("« %s » : les deux", (said, want) => { expect(parse(said)?.map(short)).toEqual(want); });
  it("couvre au moins 80 formulations", () => expect(TAKEN.length).toBeGreaterThanOrEqual(80));
});

describe("F2.2 — ce qui n'est pas pour le tableau continue son chemin", () => {
  it.each(LEFT_ALONE)("« %s »", (said) => { expect(parse(said)).toBeNull(); });
  it("au moins 40 phrases", () => expect(LEFT_ALONE.length).toBeGreaterThanOrEqual(40));
  it("un type de carte absent du tableau n'est pas une commande", () => {
    const empty = { cards: [], clients };
    expect(parse("zoom sur les créas", empty)).toBeNull();
    expect(parse("ferme le tableau", empty)).toBeNull();
  });
  it("sans carte, un mot d'axe vise la vue", () => {
    expect(parse("zoom en horizontal", { cards: [], clients })?.map(short)).toEqual(["fit x"]);
    expect(parse("agrandis", { cards: [], clients })?.map(short)).toEqual(["zoom x1.25"]);
  });
});

describe("F2.4 — vitesse", () => {
  it("moins de 50 ms par phrase au pire, avec 300 clients et 40 cartes", () => {
    const many = { cards: [...cards, ...Array.from({ length: 40 }, (_, i) => card(`x${i}`, "note", `Note ${i} du client`, "2026-12-15T07:00:00Z", { clientId: `z${i}`, clientName: `Client numéro ${i}` }))], clients: [...clients, ...Array.from({ length: 300 }, (_, i) => ({ id: `z${i}`, name: `Client numéro ${i}` }))] };
    const all = [...TAKEN.map((t) => t[0]), ...CHAINS.map((c) => c[0]), ...LEFT_ALONE];
    parse(all[0], many);
    let worst = 0;
    // The best of three: the machine of the tests is shared.
    for (const s of all) { let best = Infinity; for (let i = 0; i < 3; i++) { const t0 = performance.now(); parse(s, many); best = Math.min(best, performance.now() - t0); } worst = Math.max(worst, best); }
    expect(worst).toBeLessThan(50);
  });
});

describe("ce que la transcription écrit", () => {
  it("ne retourne pas « un peu de zoom »", () => { expect(heardAs("un peu de zoom")).toBe("zoom"); expect(heardAs("de zoom")).toBe("dezoom"); });
});

describe("l'exécution", () => {
  const setup = () => {
    const b = fakeBoard(structuredClone(cards));
    let repeat: Repeat | null = null;
    const say = (text: string, turnAt: number | null = null) => {
      b.tick(1_000);
      const cmds = parseBoardCommands(text, { cards: b.cards(), clients });
      if (!cmds) return null;
      const out = runBoardCommands(cmds, { api: b.api, now: b.now(), turnAt, repeat });
      if (out.done && "repeat" in out) repeat = out.repeat;
      return out;
    };
    const of = (id: string) => b.cards().find((c) => c.id === id)!;
    return { b, say, of };
  };

  it("« zoom en horizontal », « encore », « annule » : la même carte, puis retour", () => {
    const { say, of } = setup();
    expect(say("zoom en horizontal")).toMatchObject({ done: true, note: "Élargie", ids: ["g"], undoable: true });
    expect(of("g")).toMatchObject({ w: 540, h: 300 });
    say("encore");
    expect(of("g")).toMatchObject({ w: 720, h: 300 });
    say("encore un peu");
    expect(of("g").w).toBe(820);
    say("annule");
    expect(of("g").w).toBe(720);
  });
  it("« encore » vise la carte de la commande, pas la nouvelle arrivée", () => {
    const { b, say, of } = setup();
    say("élargis les créas");
    b.add(card("n", "note", "Note", "2026-12-15T10:00:00Z", { x: 0, y: 2000 }));
    say("encore");
    expect(of("c").w).toBe(720);
    expect(of("n").w).toBe(400);
  });
  it("après une demande à Mo, « encore » et « annule » sont pour Mo ; « remets comme avant » reste pour le tableau", () => {
    const { b, say, of } = setup();
    say("élargis");
    const turnAt = b.now() + 500;
    expect(say("encore", turnAt)).toEqual({ done: false });
    expect(say("annule", turnAt)).toEqual({ done: false });
    expect(of("g").w).toBe(540);
    say("remets comme avant", turnAt);
    expect(of("g").w).toBe(400);
  });
  it("« annule » sans rien à annuler n'est pas pris", () => { expect(setup().say("annule")).toEqual({ done: false }); });
  it("« ferme » sans cible sûre demande laquelle et ne ferme rien ; nommée, elle part", () => {
    const { b, say } = setup();
    expect(say("ferme-la")).toEqual({ done: true, ask: ["g", "t", "c", "k"] });
    expect(b.cards()).toHaveLength(5);
    say("ferme le graphique");
    expect(b.cards().map((c) => c.id)).not.toContain("g");
    expect(say("annule")).toMatchObject({ note: "C'est annulé" });
    expect(b.cards().map((c) => c.id)).toContain("g");
  });
  it("une carte retirée trop longtemps ne revient pas, et Mo le dit", () => {
    const { b, say } = setup();
    say("ferme le graphique");
    b.tooLate();
    expect(say("annule")).toMatchObject({ note: "Trop tard : la carte est déjà retirée." });
  });
  it("deux ordres, une seule annulation ; le second vise la carte du premier", () => {
    const { say, of } = setup();
    say("élargis les créas et agrandis en vertical");
    expect(of("c")).toMatchObject({ w: 540, h: 400 });
    expect(of("g")).toMatchObject({ w: 400, h: 300 });
    say("annule");
    expect(of("c")).toMatchObject({ w: 400, h: 300 });
  });
  it("à la butée, c'est écrit", () => {
    const { b, say } = setup();
    b.patch("g", { w: MAX_SIZE.w });
    expect(say("élargis")).toMatchObject({ note: "C'est déjà le maximum.", undoable: false });
  });
  it("plein écran et menus passent par la même API", () => {
    const { b, say } = setup();
    say("plein écran"); expect(b.api.isFullscreen()).toBe(true);
    say("quitte le plein écran"); expect(b.api.isFullscreen()).toBe(false);
    say("cache les menus"); expect(b.api.rails()).toEqual({ left: false, right: false });
    say("annule"); expect(b.api.rails()).toEqual({ left: true, right: true });
  });
  it("le zoom dit son niveau", () => {
    const { b, say } = setup();
    expect(say("zoom à 80 %")).toMatchObject({ note: "Zoom 80 %" });
    expect(near(b.api.view().k, 0.8)).toBe(true);
    say("zoom à 220 %");
    expect(say("zoom")).toMatchObject({ note: "C'est déjà le zoom maximum." });
  });
});
