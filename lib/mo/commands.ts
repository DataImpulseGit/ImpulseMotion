/**
 * The orders given to the board of Mo, said or typed (« zoom en horizontal »,
 * « agrandis en vertical », « range en colonne », « ferme-la », « encore »,
 * « annule ») understood in the browser, without a model nor the network, then
 * carried out through lib/mo/board-api.ts.
 *
 * The rule that keeps it from stealing a real request: EVERY word must be
 * accounted for. A sentence is taken apart piece by piece (verb, axis, amount,
 * card, courtesies); one word left over (« agrandis l'audience », « zoom sur
 * le CPA de la semaine dernière ») and it is not an order for the board: it
 * goes on its way, whole. Two orders in a sentence: both are understood, or
 * none is done. Pure, unit-tested.
 */

import { fold, isClientId, matchClientName, type IntentClient } from "@/lib/mo/intents";
import { PUSH_PX, readingOrder, shownCards, type Axis, type BoardApi, type Side, type Spot } from "@/lib/mo/board-api";
import { isFrame, type ArrangeLayout } from "@/lib/mo/frames";
import type { MoCard, MoCardType } from "@/lib/mo/model";

/** The cards an order names: one of `ids`, all of them, or (null) the one at hand. */
export interface CardRef { ids: string[] | null; all?: boolean }
export type BoardCommand =
  | { verb: "zoom"; factor: number }
  | { verb: "zoom_to"; k: number }
  /** Everything in view: whole, or across one axis. */
  | { verb: "fit"; axis: Axis }
  | { verb: "focus"; target: CardRef }
  | { verb: "resize"; axis: Axis; factor: number; target: CardRef }
  | { verb: "move_to"; spot: Spot; target: CardRef }
  /** In « pushes » (PUSH_PX on the screen). */
  | { verb: "move_by"; x: number; y: number; target: CardRef }
  | { verb: "arrange"; layout: ArrangeLayout }
  /** The visuals inside a card: so many side by side, or on so many lines. */
  | { verb: "grid"; by: { cols: number } | { rows: number } | "across"; target: CardRef }
  /** `target: null` = nothing selected any more. */
  | { verb: "select"; target: CardRef | null }
  | { verb: "close"; target: CardRef }
  | { verb: "rail"; side: Side; open: boolean }
  | { verb: "fullscreen"; on: boolean }
  /** `factor` = the amount said (« encore un peu »), null = the same again. */
  | { verb: "again"; factor: number | null }
  /** `sure` = it can only be about the board (« remets comme avant »). */
  | { verb: "undo"; sure: boolean };

export interface CommandContext { cards: MoCard[]; clients: IntentClient[] }

export const FACTOR = { zoom: 1.25, axis: 1.35, both: 1.3, little: 1.15, lots: 1.8, double: 2 } as const;

// ── What the transcription writes ────────────────────────────────────────────

/** Heard → meant. Order matters. */
const HEARD: Array<[RegExp, string]> = [
  [/\b(?:un (?:petit )?(?:peu|coup)|plus) de z(?:oo|ou|u)m\b/g, "zoom"],
  [/\bmoins de z(?:oo|ou|u)m\b/g, "dezoom"],
  [/\b(?:d|de|des|dez|the|dee) ?z(?:oo|ou|u)m(?:e|es|s|er|ez)?\b|\bdes (?:oms?|homes?)\b/g, "dezoom"],
  [/\bz(?:oo|ou|u)m(?:e|es|s|er|ez|ez)?\b/g, "zoom"],
  [/\belargi(?:s|t|e|r|es|ssez|sses?)?\b|\b(?:(?:et|est|eh|e|ai) )?largi(?:s|t|e|r|es)\b/g, "elargis"],
  [/\bagrandi(?:s|t|e|r|es|ssez|sses?)?\b|\b(?:(?:a|ah) )?grandi(?:s|t|r|e|es)?\b/g, "agrandis"],
  [/\bre ?tre(?:c|ss|s)i(?:s|t|r|e|es|ssez|sses?)?\b/g, "retrecis"],
  [/\bredui(?:s|t|re|sez|se|ts)\b/g, "reduis"],
  [/\bh?ori[zs]on ?t(?:al|ale|ales|aux|alement|alle|alles|o)\b/g, "horizontal"],
  [/\bverti ?(?:c|g)(?:al|ale|ales|aux|alement|alle|alles|o)\b/g, "vertical"],
  [/\ba (?:l |la )?(horizontal|vertical)\b/g, "$1"],
  [/\b(?:pleine?s?|plains?|plin|grands?) (?:et |les |d )?(?:ecrans?|ecrants?|e crans?|crans?)\b|\becran (?:plein|total)\b|\b(?:full|foul) ?(?:screen|ecran|scrine)\b/g, "pleinecran"],
  [/\bet tire(?:s|r|z)?\b/g, "etire"],
  [/\b(?:a|ah) longe(?:s|r|z)?\b/g, "allonge"],
  [/\brang(?:ez|eons|er|es)\b/g, "range"],
  [/\b(?:re ?)?(?:organis|ordonn|arrang|agenc)(?:ez|er|es?)\b|\b(?:re ?)?group(?:ez|er|es?)\b|\brassembl(?:ez|er|es?)\b/g, "range"],
  [/\b(?:les|des|la|ces|cette) cre(?:ants?|ats?|hats?|ars?)\b/g, "les creas"],
  [/\b(?:de|des) ?selection(?:ne|nes|ner|nez)?\b/g, "deselectionne"],
  [/\bselection(?:ne|nes|ner|nez|nee|ner)?\b/g, "selectionne"],
  [/\b(?:mettez|mettre|met)\b/g, "mets"],
  [/\b(?:sort|sortir|sortez)\b/g, "sors"],
  [/\b(affiche|montre|cache|masque|ouvre|ferme|enleve|retire|supprime|aligne|organise|empile|etire|etale|allonge|rallonge|rapproche|eloigne|recule|centre|recentre|cadre|recadre|deplace|decale|pousse|bouge|glisse|pose|place|quitte|annule|augmente|diminue|resserre|passe|remonte|double|active)(?:s|r|z)\b/g, "$1"],
];

/** The sentence folded, its misheard words put right. */
export function heardAs(text: string): string {
  let t = fold(text.replace(/%/g, " pour cent "));
  for (const [re, to] of HEARD) t = t.replace(re, to);
  return t.replace(/\s+/g, " ").trim();
}

/** Courtesies and false starts in front of an order. */
const LEAD = /^(?:mo|mot|mots|maux|moh|m|nu|hey|he|eh|hello|salut|ok|okay|bon|ben|bah|alors|allez|allo|euh|heu|hum|oui|ouais|non|nan|attends|vas y|maintenant|puis|ensuite|et|donc|du coup|s il te plait|stp|est ce que tu (?:peux|pourrais)|est ce qu on peut|tu (?:peux|pourrais)|on peut|(?:peux|pourrais) tu|(?:j aimerais|je veux|je voudrais)(?: bien)?(?: que tu| qu on)?|il (?:faut|faudrait)(?: que tu| qu on)?|essaie de|essaye de)(?: |$)/;
const trimLead = (t: string) => { let s = t; while (LEAD.test(s)) s = s.replace(LEAD, "").trim(); return s; };

/**
 * A period, a figure, a budget, a fabrication, a spreadsheet: never an order
 * for the board, even when a card happens to carry the word in its title.
 */
const NOT_BOARD = /\b(?:hier|aujourd hui|semaines?|mois|trimestres?|annees?|jours?|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|periodes?|depuis|cpa|cpl|cpm|cpc|ctr|roas|leads?|depenses?|conversions?|achats?|ventes?|impressions?|clics?|resultats?|perfs?|performances?|couts?|prix|panier|trafic|sessions?|budgets?|encheres?|euros?|audiences?|ciblages?|placements?|adsets?|declin\w*|variantes?|variations?|versions?|formats?|refais|refaire|cree\w*|creer|gener\w*|fabriqu\w*|publi(?:e|es|er)|16 9|9 16|1 1|4 5|carre|portrait|paysage|story|stories|reels?|tableur|sheets?|excel|feuilles?|dashboards?|tableaux? de bord)\b/;

// ── Taking a sentence apart ──────────────────────────────────────────────────

/** Words that say nothing by themselves. « ne », « pas », « plus », « moins » are not among them. */
const FILLER = /\b(?:s il te plait|s il vous plait|stp|svp|merci|moi|toi|nous|donc|bien|juste|maintenant|un (?:petit )?coup|d un coup|voila|mo|la|le|les|l|en|de|du|des|d|sur|dans|vers|et|encore|ca|cela|celle|celui|celles|ceux|ci|cette|ce|ces|cet|mon|ma|mes|nos|notre|elle|un|une|c est|est|tout de suite)\b/g;

class Words {
  constructor(public s: string) {}
  /** Removes what matches; null when nothing does. */
  take(re: RegExp): RegExpExecArray | null {
    const m = new RegExp(re.source).exec(this.s);
    if (!m) return null;
    this.s = `${this.s.slice(0, m.index)} ${this.s.slice(m.index + m[0].length)}`.replace(/\s+/g, " ").trim();
    return m;
  }
  get rest(): string { return this.s.replace(FILLER, " ").replace(/\s+/g, " ").trim(); }
  get done(): boolean { return !this.rest; }
}

const ADJ = "(?:larges?|hautes?|hauts?|longs?|longues?|grande?s?|gros|grosses?|petite?s?|pres|loin)";
function takeAmount(w: Words): number | null {
  if (w.take(/\b(?:un (?:tout )?petit peu|un peu|legerement|un chouia|un poil)\b/)) return FACTOR.little;
  if (w.take(new RegExp(`\\b(?:deux|2) fois(?: plus(?! ${ADJ}\\b))?|\\bpar (?:deux|2)\\b|\\bx ?2\\b|\\bdu double\\b`))) return FACTOR.double;
  if (w.take(new RegExp(`\\b(?:beaucoup|enormement|vachement|nettement|carrement|vraiment|tres)\\b(?: plus(?! ${ADJ}\\b))?|\\bbien (?=(?:plus|moins)\\b)`))) return FACTOR.lots;
  return null;
}

const NOUNS: Array<[MoCardType, RegExp]> = [
  ["creatives", /\b(?:creas?|creatives?|visuels?|images?|pubs?)\b/],
  ["kpis", /\b(?:chiffres?|kpis?|indicateurs?)\b/],
  ["chart", /\b(?:graphiques?|graphes?|courbes?|diagrammes?|histogrammes?)\b/],
  ["table", /\b(?:tableaux?|tables?)\b/],
  ["note", /\b(?:notes?)\b/],
  ["file", /\b(?:fichiers?|documents?|briefs?)\b/],
  ["browser", /\b(?:navigateur|page web)\b/],
  ["monthly", /\b(?:monthly|mensuel)\b/],
  ["frame", /\b(?:cadres?)\b/],
];
const ORDINAL = /\b(?:(premiere)|(deuxieme|seconde)|(troisieme)|(quatrieme)|(cinquieme)|(derniere)) carte\b/;

type Said =
  /** Nothing named: « la », « la carte », or not a word. `pronoun` = something was said. */
  | { what: "hand"; pronoun: boolean }
  | { what: "cards"; ref: CardRef; types: MoCardType[]; /** The client's frame, when only the client is named. */ frame?: string }
  /** The whole board: « tout », « la vue », « l'écran ». */
  | { what: "view"; screen: boolean };

/** Who the rest of the sentence is about; null when a word is left that nothing on the board answers to. */
function readTarget(w: Words, ctx: CommandContext): Said | null {
  const pronoun = /\b(?:la|le|les|l|ca|celle|celui|carte|cartes)\b/.test(w.s);
  const shown = shownCards(ctx.cards);
  const nth = w.take(ORDINAL);
  if (nth) {
    if (!w.done) return null;
    const order = readingOrder(shown.filter((c) => !isFrame(c)));
    const i = nth[6] ? -1 : [1, 2, 3, 4, 5].findIndex((g) => nth[g]);
    // « La dernière » is the last one laid.
    const c = i < 0 ? order.reduce<MoCard | null>((m, x) => (!m || x.at >= m.at ? x : m), null) : order[i];
    return c ? { what: "cards", ref: { ids: [c.id] }, types: [] } : null;
  }
  const types = NOUNS.flatMap(([type, re]) => { let said = false; while (w.take(re)) said = true; return said ? [type] : []; });
  const every = !!w.take(/\btoutes?\b|\btous\b/);
  const whole = !types.length && !!w.take(/\b(?:tout|l ensemble|la vue|le plan de travail)\b/);
  const screen = !types.length && !!w.take(/\b(?:l )?ecran\b/);
  w.take(/\bcartes?\b/);
  if (w.done) {
    if (whole || screen || (every && !types.length)) return { what: "view", screen };
    if (!types.length) return { what: "hand", pronoun };
  } else if (whole || screen) return null;

  let frame: string | undefined;
  let pool = types.length ? shown.filter((c) => types.includes(c.type)) : shown;
  const rest = w.rest;
  if (rest) {
    const of = cardsOfClient(rest, pool, ctx) ?? cardsTitled(rest, pool);
    if (!of?.length) return null;
    // A client alone: its cards. Its frame is meant by « le cadre de… », or to look at it.
    if (!types.length) frame = of.find(isFrame)?.id;
    const inside = types.length ? of : of.filter((c) => !isFrame(c));
    pool = inside.length ? inside : of;
  }
  // « Les chiffres et les créas » : each one named must be there.
  if (!pool.length || types.some((t) => !pool.some((c) => c.type === t))) return null;
  return { what: "cards", ref: { ids: pool.map((c) => c.id), ...(every || types.length > 1 ? { all: true } : {}) }, types, ...(frame ? { frame } : {}) };
}

/** « (les créas) de Naturalia » : only a client that is on the screen, and nothing but its name. */
function cardsOfClient(rest: string, pool: MoCard[], ctx: CommandContext): MoCard[] | null {
  const here = new Map<string, IntentClient>();
  for (const c of pool) {
    if (!c.clientId) continue;
    const known = ctx.clients.find((x) => isClientId(x, c.clientId));
    const client = known ?? { id: c.clientId, name: c.clientName ?? "" };
    if (client.name) here.set(client.id, client);
  }
  const client = matchClientName(rest, [...here.values()]);
  if (!client) return null;
  const flat = rest.replace(/ /g, "").length;
  if (![client.name, ...(client.aliases ?? [])].some((n) => Math.abs(fold(n).replace(/ /g, "").length - flat) <= 3)) return null;
  // The name of another client is not a bad spelling of this one.
  const anyone = matchClientName(rest, ctx.clients);
  if (anyone && anyone.id !== client.id) return null;
  return pool.filter((c) => isClientId(client, c.clientId));
}

/** « Zoom sur les campagnes » : every word left is in the title. */
function cardsTitled(rest: string, pool: MoCard[]): MoCard[] {
  const words = rest.split(" ");
  if (words.length > 5 || !words.some((x) => x.length >= 4)) return [];
  const stem = (x: string) => x.replace(/s$/, "");
  return pool.filter((c) => { const title = new Set(fold(`${c.title} ${c.type === "creatives" || isFrame(c) ? "" : c.subtitle?.split("·")[0] ?? ""}`).split(" ").map(stem)); return words.every((x) => title.has(stem(x))); });
}

const HAND: CardRef = { ids: null };
const refOf = (s: Said): CardRef => (s.what === "cards" ? s.ref : HAND);
/** « Zoom sur Naturalia » shows its whole frame. */
const lookAt = (s: Said): BoardCommand => ({ verb: "focus", target: s.what === "cards" && s.frame ? { ids: [s.frame] } : refOf(s) });

const UNDO = /^(?:annule(?: (?:ca|tout ca))?|reviens|oups|non pas ca|pas ca)$/;
const UNDO_SURE = /^(?:annule (?:la derniere commande|le dernier changement|ce que tu viens de faire)|defais(?: ca)?|reviens en arriere|(?:retour|reviens) (?:en )?arriere|(?:remets?|remets (?:la|le|les|ca|tout)|c etait mieux|comme) (?:comme )?(?:c etait )?avant|comme avant)$/;
const AGAIN = /^(?:encore)(?: (?:une fois|un coup|encore))*$/;
const AGAIN_LESS = /^(?:encore )?un (?:tout )?(?:petit )?peu(?: plus)?$/;
const AGAIN_MORE = /^encore (?:beaucoup )?plus$/;
const FIT_ALL = /^(?:(?:re)?cadre(?: tout)?|(?:je veux )?(?:tout voir|voir tout|voir toutes les cartes)|(?:montre|affiche|fais voir)(?: moi)? (?:tout|toutes les cartes|l ensemble|tout le tableau)|(?:une )?vue (?:d ensemble|globale|generale)|dezoom (?:a fond|tout|au maximum|sur tout)|zoom sur (?:tout|l ensemble))$/;

const X_AXIS = /\b(?:horizontal|largeur|en large|les cotes|cotes|le cote|a droite|la droite)\b/;
const Y_AXIS = /\b(?:vertical|hauteur|le bas|en bas)\b/;
const HORIZ = /\b(?:en ligne|sur une (?:seule )?ligne|cote a cote|les unes a cote des autres|horizontal|de gauche a droite)\b/;
const VERT = /\b(?:en colonnes?|sur une (?:seule )?colonne|l une sous l autre|les unes sous les autres|les unes en dessous des autres|vertical|de haut en bas)\b/;

/** What grows or shrinks, and which way. `view` = the zoom, unless an axis is said. */
const SIZES: Array<[RegExp, { on: "view" | Axis | "stretch"; up: boolean; /** Means nothing without « la largeur », « la taille ». */ needs?: boolean }]> = [
  [/\bzoom arriere\b|\bdezoom(?: arriere)?\b|\brecule\b|\beloigne\b|\bprends du recul\b|\bplus loin\b|\btrop (?:grosse?s?|grande?s?|pres)\b/, { on: "view", up: false }],
  [/\bzoom(?: avant)?\b|\brapproche\b|\bplus pres\b|\btrop (?:petite?s?|loin)\b|\b(?:je|on) (?:ne |n y )?vois? (?:rien|pas bien)\b|\bon (?:ne |n y )?voit (?:rien|pas bien)\b/, { on: "view", up: true }],
  [/\bplus larges?\b|\belargis\b|\betale\b/, { on: "x", up: true }],
  [/\bmoins larges?\b|\bresserre\b/, { on: "x", up: false }],
  [/\bplus (?:hautes?|hauts?|longues?|longs?)\b|\brallonge\b|\ballonge\b/, { on: "y", up: true }],
  [/\bmoins (?:hautes?|hauts?|longues?|longs?)\b|\braccourcis?\b/, { on: "y", up: false }],
  [/\betire\b/, { on: "stretch", up: true }],
  [/\bagrandis(?: (?:la )?taille)?\b|\bplus (?:grande?s?|gros|grosses?)\b|\bgrossis\b|\baugmente (?:la )?taille\b/, { on: "both", up: true }],
  [/\breduis(?: (?:la )?taille)?\b|\bretrecis\b|\bplus petite?s?\b|\bmoins (?:grande?s?|gros|grosses?)\b|\brapetisse\b|\bdiminue (?:la )?taille\b/, { on: "both", up: false }],
  [/\baugmente\b|\bdouble\b/, { on: "both", up: true, needs: true }],
  [/\bdiminue\b/, { on: "both", up: false, needs: true }],
];

const WORD_LEVELS: Array<[RegExp, number]> = [[/\bcent cinquante\b/, 150], [/\bdeux cents?\b/, 200], [/\bcent\b/, 100], [/\bquatre vingt dix\b/, 90], [/\bquatre vingts?\b/, 80], [/\bsoixante quinze\b/, 75], [/\bsoixante dix\b/, 70], [/\bsoixante\b/, 60], [/\bcinquante\b/, 50], [/\bquarante\b/, 40], [/\btrente\b/, 30], [/\bvingt\b/, 20]];

function sizing(t: string, ctx: CommandContext): BoardCommand | null {
  const w = new Words(t);
  const level = /\bzoom\b/.test(t) ? zoomLevel(w) : null;
  if (level !== null) return w.take(/\bzoom\b/) && (w.take(/\b(?:mets|passe)\b/), w.done) ? { verb: "zoom_to", k: Math.min(220, Math.max(20, level)) / 100 } : null;

  const doubled = /\bdouble\b/.test(t);
  const amount = takeAmount(w) ?? (doubled ? FACTOR.double : null);
  const size = SIZES.find(([re]) => w.take(re))?.[1];
  if (!size) return null;
  // « Plus » left by « zoom plus », « agrandis plus » ; the verb that carries « plus large ».
  w.take(/\bplus\b(?= |$)/);
  w.take(/\b(?:fais|rends|mets|passe|laisse)\b/);
  const x = !!w.take(X_AXIS), y = !!w.take(Y_AXIS);
  if (x && y && size.on !== "view" && size.on !== "both") return null;
  const said: Axis | null = x && y ? "both" : x ? "x" : y ? "y" : null;
  if (size.needs && !said) return null;
  const over = /\b(?:sur|dessus)\b/.test(w.s);
  w.take(/\bdessus\b/);
  const about = readTarget(w, ctx);
  if (!about) return null;

  const cards = shownCards(ctx.cards).some((c) => !isFrame(c));
  const named = about.what === "cards";
  const by = (base: number) => { const f = amount ?? base; return size.up ? f : 1 / f; };
  const onView = (axis: Axis | null): BoardCommand => (axis && axis !== "both" && size.up ? { verb: "fit", axis } : { verb: "zoom", factor: by(FACTOR.zoom) });

  if (size.on === "view") {
    if (said) return about.what === "view" || (!named && !cards) ? onView(said) : { verb: "resize", axis: said, factor: by(said === "both" ? FACTOR.both : FACTOR.axis), target: refOf(about) };
    if (about.what === "view") return size.up ? { verb: "zoom", factor: by(FACTOR.zoom) } : { verb: "fit", axis: "both" };
    const card = named || over || (about.what === "hand" && about.pronoun);
    if (!card) return { verb: "zoom", factor: by(FACTOR.zoom) };
    if (!cards) return null;
    // « Dézoome les créas » : the card made smaller, the board stays.
    return size.up ? lookAt(about) : { verb: "resize", axis: "both", factor: by(FACTOR.both), target: refOf(about) };
  }
  const axis: Axis = said ?? (size.on === "stretch" ? "x" : size.on);
  const board = named && about.types.length === 1 && about.types[0] === "table" && /\b(?:le|mon) tableau$/.test(t);
  // « Agrandis le tableau » : the board itself, not a table.
  if (axis === "both" && size.up && (board || /\btableau$/.test(t) || (about.what === "view" && about.screen))) return { verb: "fullscreen", on: true };
  if (axis === "both" && !size.up && about.what === "view" && about.screen) return { verb: "fullscreen", on: false };
  if (about.what === "view" || (!named && !cards)) return onView(axis);
  return { verb: "resize", axis, factor: by(axis === "both" ? FACTOR.both : FACTOR.axis), target: refOf(about) };
}

function zoomLevel(w: Words): number | null {
  const n = w.take(/\b(?:a )?(\d{1,3}) ?(?:pour ?cents?|pourcents?)\b/) ?? w.take(/\b(?:a|sur) (\d{2,3})\b/) ?? (/^zoom \d{2,3}$/.test(w.s) ? w.take(/\b(\d{2,3})\b/) : null);
  if (n) return Number(n[1]);
  for (const [re, v] of WORD_LEVELS) if (w.take(new RegExp(`(?:\\ba )?${re.source} ?(?:pour ?cents?|pourcents?)`))) return v;
  return null;
}

function rails(t: string): BoardCommand | null {
  const w = new Words(t);
  const open = !!w.take(/\b(?:affiche|montre|ouvre|rouvre|remets|reaffiche|fais (?:voir|apparaitre)|sors)\b/);
  const close = !!w.take(/\b(?:cache|ferme|enleve|masque|retire|replie|fais disparaitre)\b/);
  if (open === close) return null;
  const both = !!w.take(/\bles (?:deux )?(?:menus|cotes|panneaux)\b/);
  const left = !!w.take(/\b(?:menu|panneau|cote|liste) (?:de|des|a) (?:la )?(?:gauche|pages)\b/) || !!w.take(/\bles pages\b/);
  const right = !!w.take(/\b(?:menu|panneau|cote) (?:de|du|a) (?:la )?(?:droite|journal)\b/) || !!w.take(/\ble journal(?: du jour)?\b/);
  const menu = !!w.take(/\ble menu\b/);
  w.take(/\blateraux\b/);
  if (!w.done || !(both || left || right || menu)) return null;
  return { verb: "rail", side: both || ((left || menu) && right) ? "both" : right ? "right" : "left", open };
}

function fullscreen(t: string, ctx: CommandContext): BoardCommand | null {
  const normal = /^(?:(?:mets|passe|remets|reviens|retour)(?: toi)? )?(?:en |a l )?ecran normal$/.test(t);
  if (normal) return { verb: "fullscreen", on: false };
  if (!/\bpleinecran\b/.test(t)) return null;
  const w = new Words(t);
  w.take(/\b(?:le )?mode\b/);
  // « La » is a card (« mets-la en plein écran »), « le plein écran » is the mode.
  const card = /\b(?:mets|affiche|montre|passe|ouvre) (?:la|les|celle|cette)\b/.test(t);
  w.take(/\bpleinecran\b/);
  if (w.take(/\b(?:quitte|sors|enleve|arrete|ferme|coupe|annule|fin|desactive|retire|reviens|retour|plus)\b/)) return w.done ? { verb: "fullscreen", on: false } : null;
  w.take(/\b(?:mets|passe|affiche|montre|active|lance|ouvre|va|agrandis|bascule|fais|reste)\b/);
  const about = readTarget(w, ctx);
  if (!about) return null;
  const table = about.what === "cards" && about.types.join() === "table";
  if (card && about.what !== "view" && !table) return lookAt(about);
  return about.what === "cards" && !table ? lookAt(about) : { verb: "fullscreen", on: true };
}

function arranging(t: string): BoardCommand | null {
  const w = new Words(t);
  const tidy = !!w.take(/\brange\b|\baligne\b|\borganise\b|\b(?:mets|remets) de l ordre\b/);
  const stack = !!w.take(/\bempile\b/);
  const row = !!w.take(HORIZ), column = !!w.take(VERT) || stack;
  const together = !!w.take(/\b(?:tous? |toutes )?ensembles?\b|\bles (?:unes? )?(?:avec|contre) les autres\b/);
  w.take(/\ben grille\b|\bpar clients?\b/); w.take(/\b(?:mieux|proprement|correctement|autrement|comme il faut|a la suite)\b/);
  if (row && column) return null;
  const all = !!w.take(/\btoutes les cartes\b|\bles cartes\b|\btout\b|\b(?:le|mon) tableau\b/);
  // « Mets en ligne » is a publication: « mets » needs « les cartes », or « côte à côte ».
  const lay = !!w.take(/\b(?:mets|place|dispose|pose)\b/);
  if (lay && !(all && (column || (row && (/\bcote a cote\b/.test(t) || /\b(?:les cartes|horizontal)\b/.test(t))) || (together && !row)))) return null;
  if (!tidy && !stack && !lay && !/^(?:tout )?(?:en ligne|en colonnes?|cote a cote|en grille)$/.test(t)) return null;
  return w.done ? { verb: "arrange", layout: row ? "row" : column ? "column" : "grid" } : null;
}

const COUNT: Record<string, number> = { un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6 };
const N = "(un|une|deux|trois|quatre|cinq|six|[1-6])";
const nOf = (s: string) => COUNT[s] ?? Number(s);
/** « Les créas deux par deux », « les visuels sur deux lignes », « les créas en horizontal » : inside the card. Needs the visuals named, or the only card of them when « deux par deux » is all that is said. */
function gridding(t: string, ctx: CommandContext): BoardCommand | null {
  const w = new Words(t);
  const pairs = w.take(new RegExp(`\\b${N} (?:par|a) ${N}\\b`)) ?? w.take(new RegExp(`\\bpar ${N}\\b`));
  const cols = w.take(new RegExp(`\\b(?:sur|en) ${N} colonnes?\\b`)), rows = w.take(new RegExp(`\\b(?:sur|en) ${N} (?:lignes?|rangees?)\\b`));
  const across = !!w.take(HORIZ), down = !!w.take(VERT);
  if (!pairs && !cols && !rows && !across && !down) return null;
  if ((across && down) || (cols && rows)) return null;
  const verb = !!w.take(/\b(?:mets|range|aligne|place|dispose|pose|affiche|montre|presente)\b/);
  w.take(/\b(?:plutot|genre|style|comme|a l interieur|interieur|dedans|stp)\b/);
  const named = /\b(?:creas?|creatives?|visuels?|images?|pubs?)\b/.test(w.s);
  const about = readTarget(w, ctx);
  if (!about) return null;
  const visuals = shownCards(ctx.cards).filter((c) => c.type === "creatives");
  let target: CardRef;
  if (about.what === "cards") { if (!named || about.types.some((x) => x !== "creatives")) return null; target = about.ref; }
  // « Deux par deux » alone: the visuals, when one card only holds some.
  else if (about.what === "hand" && (pairs || cols || rows) && visuals.length === 1) target = { ids: [visuals[0].id] };
  else return null;
  if (!verb && !pairs && !cols && !rows) return null;
  const n = pairs ? nOf(pairs[1]) : 0;
  return { verb: "grid", by: rows ? { rows: nOf(rows[1]) } : cols ? { cols: nOf(cols[1]) } : pairs ? (across ? { rows: n } : { cols: n }) : down ? { cols: 1 } : "across", target };
}

function moving(t: string, ctx: CommandContext): BoardCommand | null {
  const w = new Words(t);
  const verb = w.take(/\b(mets|place|pose|deplace|decale|pousse|bouge|glisse|ramene|remonte|descends)\b/)?.[1];
  if (!verb) return null;
  const amount = takeAmount(w);
  const more = /\bplus (?:(?:a|vers) (?:la )?(?:gauche|droite)|en (?:haut|bas)|haut|bas)\b/.test(w.s) || !!w.take(/\bplus\b(?! (?:a|vers|en|haut|bas)\b)/);
  const left = !!w.take(/\b(?:plus )?(?:a|vers|sur|de)?(?: la)? ?gauche\b/), right = !!w.take(/\b(?:plus )?(?:a|vers|sur)?(?: la)? ?droite\b/);
  const up = !!w.take(/\b(?:tout |plus )?(?:en |vers le |plus )?haut\b/) || verb === "remonte", down = !!w.take(/\b(?:tout |plus )?(?:en |vers le |plus )?bas\b/) || verb === "descends";
  const middle = !!w.take(/\b(?:au|vers le) (?:milieu|centre)\b/);
  if ((left && right) || (up && down) || !(left || right || up || down || middle)) return null;
  const spoken = /\b(?:la|le|les|ca|carte|cartes|celle|celui)\b/.test(w.s);
  const about = readTarget(w, ctx);
  if (!about || about.what === "view") return null;
  // « Remonte », « descends » alone: the view, not a card.
  if ((verb === "remonte" || verb === "descends") && about.what === "hand" && !spoken) return null;
  const target = refOf(about);
  if (middle) return { verb: "move_to", spot: { x: left ? "start" : right ? "end" : "center", y: up ? "start" : down ? "end" : "center" }, target };
  if ((verb === "mets" || verb === "place" || verb === "pose" || verb === "ramene") && !more && amount === null) return { verb: "move_to", spot: { ...(left ? { x: "start" } : right ? { x: "end" } : {}), ...(up ? { y: "start" } : down ? { y: "end" } : {}) }, target };
  const step = amount === null ? 1 : amount === FACTOR.little ? 0.4 : 2;
  return { verb: "move_by", x: left ? -step : right ? step : 0, y: up ? -step : down ? step : 0, target };
}

function selecting(t: string, ctx: CommandContext): BoardCommand | null {
  const w = new Words(t);
  if (w.take(/\bdeselectionne\b/) || w.take(/\b(?:enleve|annule|retire) la selectionne\b/)) { w.take(/\btout(?:es)?\b/); w.take(/\bcartes?\b/); return w.done ? { verb: "select", target: null } : null; }
  if (!w.take(/\bselectionne\b/)) return null;
  const about = readTarget(w, ctx);
  if (!about) return null;
  if (about.what === "view") return { verb: "select", target: { ids: shownCards(ctx.cards).filter((c) => !isFrame(c)).map((c) => c.id), all: true } };
  return { verb: "select", target: about.what === "cards" ? { ...about.ref, all: true } : HAND };
}

function closing(t: string, ctx: CommandContext): BoardCommand | null {
  const w = new Words(t);
  if (!w.take(/\b(?:ferme|enleve|retire|supprime)\b/)) {
    // « Vire la dernière » is a verdict on a visual: only « vire la carte », « vire ce tableau ».
    if (!/\bvire (?:la|cette|ce|le) (?:carte|tableau|graphique|note)\b/.test(t)) return null;
    w.take(/\bvire\b/);
  }
  const card = /\bcartes?\b/.test(t);
  // Ads are closed on the platforms, not here: « retire la pub », « enlève l'image » are not about a card.
  if (!card && /\b(?:pubs?|images?|chiffres?)\b/.test(t)) return null;
  const about = readTarget(w, ctx);
  if (!about || about.what === "view" || (about.what === "hand" && !about.pronoun && t !== "ferme")) return null;
  // A title alone (« retire la campagne ») is too little to close something.
  if (about.what === "cards" && !about.types.length && !card) return null;
  return { verb: "close", target: refOf(about) };
}

function focusing(t: string, ctx: CommandContext): BoardCommand | null {
  const w = new Words(t);
  const big = !!w.take(/\b(?:en (?:tres )?(?:gros|grand)|de (?:plus )?pres)\b/);
  if (big ? !w.take(/\b(?:montre|affiche|mets|fais voir|regarde|ouvre)\b/) : !w.take(/\b(?:mets|remets|fais) (?:moi )?(?:(?:le|la|un) )*focus\b|\b(?:re)?centre\b|\bcadre\b(?= (?:la|les|sur|cette|le)\b)|\bfocus\b|\bzoom (?:la )?dessus\b/)) return null;
  w.take(/\bdessus\b/);
  const about = readTarget(w, ctx);
  if (!about || about.what === "view") return null;
  return lookAt(about);
}

/** One order, every word of it understood; null otherwise. */
function clause(raw: string, ctx: CommandContext): BoardCommand | null {
  const t = trimLead(raw).replace(/(?: (?:s il te plait|s il vous plait|stp|svp|merci|mo|maintenant|pour moi))+$/, "");
  if (!t || t.split(" ").length > 12) return null;
  if (UNDO_SURE.test(t)) return { verb: "undo", sure: true };
  if (UNDO.test(t) || UNDO.test(raw)) return { verb: "undo", sure: false };
  if (AGAIN.test(t) || AGAIN_MORE.test(t)) return { verb: "again", factor: AGAIN_MORE.test(t) && /beaucoup/.test(t) ? FACTOR.lots : null };
  if (AGAIN_LESS.test(t)) return { verb: "again", factor: FACTOR.little };
  if (FIT_ALL.test(t)) return { verb: "fit", axis: "both" };
  return rails(t) ?? fullscreen(t, ctx) ?? selecting(t, ctx) ?? gridding(t, ctx) ?? arranging(t) ?? focusing(t, ctx) ?? moving(t, ctx) ?? sizing(t, ctx) ?? closing(t, ctx);
}

const LINK = / (?:et puis|et ensuite|et apres|puis|ensuite|apres|et) /;
const chained = (parts: string[], ctx: CommandContext): BoardCommand[] | null => {
  const said = parts.map((p) => p.trim()).filter((p) => trimLead(p));
  if (said.length < 2 || said.length > 4) return null;
  const all = said.map((p) => clause(p, ctx));
  return all.every((c) => c !== null) ? (all as BoardCommand[]) : null;
};

/**
 * The orders in a sentence, or null when it is not (entirely) for the board.
 * Two orders linked by « et », « puis » or a comma: all of them, or null.
 */
export function parseBoardCommands(text: string, ctx: CommandContext): BoardCommand[] | null {
  if (text.length > 160) return null;
  const t = heardAs(text);
  if (!t || NOT_BOARD.test(t)) return null;
  const one = clause(t, ctx);
  if (one) return [one];
  return chained(t.split(LINK), ctx) ?? (/[,.;:!?]\s/.test(text) ? chained(text.split(/[,.;:!?]+(?:\s|$)/).flatMap((p) => heardAs(p).split(LINK)), ctx) : null);
}

// ── Carrying them out ────────────────────────────────────────────────────────

/** What can be done again (« encore »), on which cards. */
export interface Repeat { command: Extract<BoardCommand, { verb: "zoom" | "resize" | "move_by" }>; ids: string[]; at: number }
export const AGAIN_MS = 60_000;

export interface CommandRun {
  api: BoardApi;
  now: number;
  /** When the last request to Mo left: « annule » or « encore » said after it is about that request. */
  turnAt: number | null;
  /** What « encore » repeats. */
  repeat: Repeat | null;
}
export type CommandOutcome =
  /** Not for the board after all: the sentence goes on its way. */
  | { done: false }
  | { done: true; /** Written, never said out loud. */ note: string | null; /** The cards acted on, to light up. */ ids: string[]; /** « Annuler » makes sense. */ undoable: boolean; repeat: Repeat | null }
  /** Closing without a sure target: nothing is done, the person says which. */
  | { done: true; ask: string[] };

const SIZE_NOTE: Record<Axis, [string, string]> = { x: ["Élargie", "Rétrécie"], y: ["Allongée", "Raccourcie"], both: ["Agrandie", "Réduite"] };
const percent = (api: BoardApi) => `Zoom ${Math.round(api.view().k * 100)} %`;

/** Runs the orders of one sentence, in order, as one step for « Annuler ». Who each one is about is settled before anything moves. */
export function runBoardCommands(commands: BoardCommand[], run: CommandRun): CommandOutcome {
  const { api, now, turnAt } = run;
  const freshest = (at: number | null) => at !== null && (turnAt === null || at >= turnAt);
  const steps: Array<{ c: BoardCommand; ids: string[] }> = [];
  let before: string[] | null = null;
  for (const said of commands) {
    let c = said, ids: string[] = [];
    if (c.verb === "undo") { if (!c.sure && !freshest(api.changedAt())) return { done: false }; }
    else if (c.verb === "again") {
      const r = run.repeat;
      if (!r || now - r.at > AGAIN_MS || !freshest(r.at)) return { done: false };
      const alive = r.ids.filter((id) => api.cards().some((x) => x.id === id));
      if (r.ids.length && !alive.length) return { done: false };
      const f = c.factor;
      c = f === null || r.command.verb === "move_by" ? r.command : { ...r.command, factor: r.command.factor >= 1 ? f : 1 / f };
      ids = alive;
    } else if ("target" in c && c.target) {
      const { ids: among, all } = c.target;
      ids = all && among ? among
        // « Élargis les créas et ferme-la » : the second order is about the card of the first.
        : !among && before ? before
        : api.target({ ...(among ? { among } : {}), strict: c.verb === "close" });
      if (!ids.length) {
        if (c.verb !== "close") return { done: false };
        const pool = shownCards(api.cards()).filter((x) => (among ? among.includes(x.id) : !isFrame(x)));
        if (!pool.length) return { done: false };
        return { done: true, ask: [...pool].sort((a, b) => (a.at < b.at ? 1 : -1)).map((x) => x.id) };
      }
      before = ids;
    }
    steps.push({ c, ids });
  }

  let note: string | null = null, undoable = false, repeat: Repeat | null = run.repeat;
  const lit: string[] = [];
  const act = () => {
    for (const { c, ids } of steps) {
      switch (c.verb) {
        case "zoom": note = api.zoomBy(c.factor) ? percent(api) : c.factor > 1 ? "C'est déjà le zoom maximum." : "C'est déjà le zoom minimum."; repeat = { command: c, ids: [], at: now }; break;
        case "zoom_to": api.zoomTo(c.k); note = percent(api); break;
        case "fit": if (c.axis === "both") api.fitAll(); else api.fitAcross(c.axis); note = "Tout est à l'écran"; break;
        case "focus": api.focus(ids); lit.push(...ids); break;
        case "resize": {
          const limit = api.resize(ids, c.axis, { factor: c.factor });
          note = limit === "max" ? "C'est déjà le maximum." : limit === "min" ? "C'est déjà le minimum." : plural(SIZE_NOTE[c.axis][c.factor >= 1 ? 0 : 1], ids.length);
          undoable ||= !limit; lit.push(...ids); repeat = { command: c, ids, at: now }; break;
        }
        case "move_to": { const went = api.moveTo(ids, c.spot); note = went ? plural("Déplacée", ids.length) : "Elle y est déjà."; undoable ||= went; } lit.push(...ids); break;
        case "move_by": { const k = api.view().k; api.move(ids, (c.x * PUSH_PX) / k, (c.y * PUSH_PX) / k); note = plural("Déplacée", ids.length); undoable = true; lit.push(...ids); repeat = { command: c, ids, at: now }; break; }
        case "arrange": api.arrange(c.layout); note = c.layout === "row" ? "Rangé en ligne" : c.layout === "column" ? "Rangé en colonne" : "Rangé"; undoable = true; break;
        case "grid": {
          // « En horizontal » : one line, two when they are many.
          const most = Math.max(0, ...api.cards().filter((x) => ids.includes(x.id)).map((x) => (x.type === "creatives" ? x.items.length : 0)));
          const went = api.setCols(ids, c.by === "across" ? { rows: most > 6 ? 2 : 1 } : c.by); note = went ? "Créas réorganisées" : "C'est déjà comme ça."; undoable ||= went; lit.push(...ids); break;
        }
        case "select": api.select(ids); note = ids.length ? `${ids.length} carte${ids.length > 1 ? "s" : ""} sélectionnée${ids.length > 1 ? "s" : ""}` : "Plus rien n'est sélectionné"; break;
        // The page shows its own « Carte retirée · Annuler ».
        case "close": api.close(ids); note = null; break;
        case "rail": api.setRail(c.side, c.open); note = null; break;
        case "fullscreen": api.setFullscreen(c.on); note = null; break;
        case "undo": { const r = api.undo(); note = r === "done" ? "C'est annulé" : r === "late" ? "Trop tard : la carte est déjà retirée." : "Rien à annuler sur le tableau."; undoable = false; break; }
        case "again": break;
      }
      if (ids.length && c.verb !== "close") api.remember(ids);
    }
  };
  // « Annule » must see the step before it, not the one being written.
  if (steps.some((s) => s.c.verb === "undo")) act(); else api.together(act);
  return { done: true, note, ids: lit, undoable, repeat };
}
const plural = (s: string, n: number) => (n > 1 ? `${s}s` : s);
