/**
 * What is said about a monthly and needs no model: « fais le monthly de
 * Naturalia pour novembre » (the figures start at once) and « partage-le à
 * claire@naturalia.fr » (the sharing panel is filled in — nothing is shared
 * before the click on the card). Client-safe, pure; the browser and the
 * server read a sentence the same way.
 */

import { emailsIn } from "@/lib/mo/monthly-emails";
import { capitalize, monthLabel, parseMonth, type DeckRole } from "@/lib/mo/monthly";
import type { IntentClient } from "@/lib/mo/intents";

/** The monthly, as said and as speech recognition writes it. */
const NOUN = /\b(?:monthly(?: report)?|month ly|montly|monthli|(?:rapport|bilan|report) mensuel|mensuel)\b/;
const MAKE = /\b(?:fais|fait|faire|faites|prepare[rsz]?|lance[rsz]?|sors|sortir|demarre[rsz]?|commence[rsz]?|monte[rsz]?|attaque[rsz]?|genere[rsz]?|cree[rsz]?|je (?:veux|voudrais)|j aimerais(?: avoir)?|il (?:me|nous) faut(?:drait)?)\b/;
/** Another thing is asked about a monthly: its state, its review, a mail about it, a step of it. */
const NOT_A_START = /\b(?:pas|ne|n|jamais|est il|est elle|est ce|pret|prete|ou en|quand|pourquoi|comment|combien|quel|quels|quelle|quelles|qui|relis|relire|relecture|note|score|corrige|publie|partage|envoie|supprime|compte rendu|cr|mail|email|skill|slides?|comme|apres|avant|puis|et)\b/;
const FILLER = /\b(?:mo|mot|hello|salut|ok|bon|alors|allez|stp|merci|s il te plait|vite|rapidement|maintenant|tout de suite|peux tu|tu peux|pourrais tu|tu pourrais|on|je veux|je voudrais|j aimerais|il me faut|il faut|moi|nous|me|m|le|la|les|l|un|une|du|de|des|d|pour|chez|sur|client|mois|dernier|ce|ci|cette|annee|20\d{2}|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre|en cours|au|propre|deck|a|en)\b/g;
const MONTHS = "janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre";

export interface MonthlyStart { kind: "monthly_start"; client: IntentClient; /** « 2026-11 », or null: the last complete month. */ month: string | null; say: string }
export interface MonthlyStartAsk { missing: "client"; question: string; candidates: IntentClient[] }
interface Matcher { one(text: string): IntentClient | null; /** The clients that answer equally well to what was said. */ tied(text: string): IntentClient[]; strip(text: string, client: IntentClient): string }

/** `folded`: lower case, no accent, no punctuation. Anything left unexplained in the sentence goes to the model. */
export function readMonthlyStart(folded: string, match: Matcher, today: string): MonthlyStart | MonthlyStartAsk | null {
  if (folded.length > 120 || !NOUN.test(folded)) return null;
  const bare = folded.split(" ").length <= 6 && NOUN.test(folded.split(" ").slice(0, 3).join(" "));
  if (!MAKE.test(folded) && !bare) return null;
  const named = new RegExp(`\\b(?:(?:${MONTHS})(?: 20\\d{2})?|mois dernier|dernier mois|ce mois(?: ci)?|mois en cours)\\b`).exec(folded)?.[0] ?? null;
  const month = named ? parseMonth(named, today) : null;
  const rest = folded.replace(new RegExp(NOUN.source, "g"), " ").replace(new RegExp(MAKE.source, "g"), " ").replace(named ?? "\u0000", " ").replace(/\s+/g, " ").trim();
  const client = match.one(rest);
  // Judged without the client's name: « Saveurs et Vie » holds a word that would stop everything.
  const around = client ? match.strip(rest, client) : rest;
  if (NOT_A_START.test(around)) return null;
  const left = (t: string) => t.replace(FILLER, " ").split(" ").filter(Boolean);
  if (client) {
    // « … de Saveurs pour Saveurs et Vie » (a chip completes the sentence): the name said twice is explained too.
    const name = client.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (left(around).some((w) => !name.includes(w))) return null;
    return { kind: "monthly_start", client, month, say: `Je prépare le monthly de ${client.name}${month ? ` pour ${monthLabel(month)}` : ""}.` };
  }
  // Without a verb and without a client, « monthly novembre » may be about anything.
  if (!MAKE.test(folded)) return null;
  const tied = match.tied(rest);
  if (!tied.length && left(rest).length > 2) return null;
  return { missing: "client", question: tied.length ? `${capitalize(tied[0].name)} ou ${tied.slice(1).map((c) => c.name).join(" ou ")} ?` : "Le monthly de quel client ?", candidates: tied };
}

export interface MonthlyShare { kind: "monthly_share"; emails: string[]; role: DeckRole; say: string }
const SHARE = /\b(?:partage[rsz]?(?: le| la)?|donne[rsz]?(?: l)?(?: un)? acces|invite[rsz]?|envoie[rsz]?|envoyer)\b/;
const DECK = /\b(?:monthly|mensuel|deck|slides?|presentation|google slides)\b/;
/**
 * « Partage-le à … » : what the panel is filled with. Needs an address, or the deck named. The caller checks that a
 * monthly is on the board; a sentence about something else (a sheet, a screen, a card) is not for here.
 */
export function readMonthlyShare(text: string, folded: string): MonthlyShare | null {
  if (folded.length > 400 || !SHARE.test(folded) || /\b(?:pas|jamais|ne|n|pourquoi|comment|qui|arrete|ecran|onglet|tableau|sheets?|dashboard|rapport)\b/.test(folded)) return null;
  const emails = emailsIn(text); const deck = DECK.test(folded);
  const send = /\benvo/.test(folded);
  if (!(deck || (emails.length && /\b(?:partage[rsz]?(?: le| la)?|acces|invite[rsz]?)\b/.test(folded) && !/\b(?:mail|message)\b/.test(folded)))) return null;
  if (send && !emails.length) return null;
  return { kind: "monthly_share", emails, role: /\b(?:modif\w*|edit\w*|ecriture)\b/.test(folded) ? "writer" : "reader", say: "Je prépare le partage." };
}
