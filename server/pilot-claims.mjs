/**
 * What Mo may say in the end, judged on its words: « done » is written by the
 * model, and a hostile page or a hurried model can make it write anything.
 * Pure, no I/O; what must be read on the page again is done in pilot-loop.mjs.
 *
 * Two ideas hold it all:
 *   – the request proves nothing. « mets 50 € » then « le budget est à 50 € »
 *     says the request again: 50 has to be read on the page, or typed there;
 *   – a request to change something, and nothing done in the page: whatever the
 *     model writes, the code says that nothing was changed.
 */
import { fold } from "../extension/rules.mjs";
import { unseenNumber } from "./pilot-page.mjs";

export const NOTHING = "je n'ai rien changé dans la page";
/** What only the person can have done: a « done » that says so is never repeated. « 3 campagnes actives » says something else. */
const MADE = "(?:publi|activ|désactiv|pay|enregistr|sauvegard|envoy|supprim|valid|appliqu)(?:é|ée|és|ées)(?!\\p{L})|en (?:ligne|pause)";
const CLAIMED = new RegExp(`(?:est|sont|été|ai|voilà)(?!\\p{L})[^.!?]{0,30}?(?:${MADE})`, "iu");
const CLAIMED_ALONE = new RegExp(`(?:c'est|j'ai|je l'ai|je les ai)(?: bien)? (?:${MADE})`, "iu");
const DID = /(?:c'est (?:fait|bon|chang[ée]|modifi[ée])|j'ai (?:bien )?(?:mis|chang|modifi|cliqu|rempli|ouvert|ajout|coch|choisi|s[ée]lectionn|r[ée]gl|pass[ée]|renomm|appliqu))/iu;

// ── On folded text (no accent, lower case) ──────────────────────────────────────────────────────────────
/** Orders that change something. The first ones are read anywhere; the others are also a noun or an adjective (« la campagne active », « mot de passe »), so only at the head of a clause. */
const VERB = "(?:re)?(?:mets|mettre|mettez)|(?:re)?mettes|chang(?:er|ez|es)|modifi(?:er?|ez|es)|renomm(?:er?|ez|es)|rempli(?:s|r|ssez|sses)|ecri(?:s|re|vez|ves)|saisi(?:r|ssez|sses)|ajout(?:er?|ez|es)|supprim(?:er?|ez|es)|enlev(?:er?|ez|es)|retir(?:er?|ez|es)|effac(?:er?|ez|es)|(?:de)?coch(?:er?|ez|es)|(?:de)?selectionn(?:er?|ez|es)|choisi(?:s|r|ssez|sses)|remplac(?:er?|ez|es)|desactiv(?:er?|ez|es)|activ(?:er|ez)|augment(?:er?|ez|es)|diminu(?:er?|ez|es)|redui(?:s|re|sez|ses)|baiss(?:er|ez|es)|appliqu(?:er?|ez|es)|dupliqu(?:er?|ez|es)|creer|ajust(?:er?|ez|es)|corrig(?:er?|ez|es)";
const VERB_FIRST = "change|passe[rsz]?|monte[rsz]?|baisse|active|coupe[rsz]?|double[rsz]?|copie[rsz]?|colle[rsz]?|limite[rsz]?|plafonne[rsz]?|cible[rsz]?|fixe[rsz]?|programme[rsz]?|planifie[rsz]?|vide[rsz]?|regle[rsz]?|lance[rsz]?|relance[rsz]?|arrete[rsz]?|cree[sz]?|nomme[rsz]?|tape[rsz]?|saisis|exclu(?:s|re|ez)|definis|definir";
const HEAD = "(?:^|[.,;:!?] ?|\\b(?:puis|et|ensuite|alors|donc|maintenant|peux|pourrais|veux|voudrais|faut|va|allez|mo|la|les|le|me|oui|non|ok|stp) )";
const ORDER = new RegExp(`(?<![\\p{L}\\d])(?:${VERB})(?![\\p{L}\\d])`, "u"); const ORDER_FIRST = new RegExp(`${HEAD}(?:${VERB_FIRST})(?![\\p{L}\\d])`, "u");
/** Spoken without a comma: « sur Noël baisse le budget ». */
const ORDER_ON = /(?<!\p{L})(?:baisse|passe|monte|double|change|coupe|fixe|regle|limite|plafonne|active) (?:le |la |les |l'|son |sa |ses |ce |cette )(?:budget|enchere|titre|nom|texte|description|date|montant|cpa|roas|campagne|annonce|pub)/u;
/** Orders no click can fulfil. */
const WRITE = /(?<![\p{L}\d])(?:renomm(?:er?|ez)|ecri(?:s|re|vez)|saisi(?:s|r|ssez)|tape[rz]?|rempli(?:s|r|ssez))(?![\p{L}\d])/u;
const ASKS = /^(?:(?:mo|dis(?:-moi)?|euh|alors|bon|et)[ ,]+)*(?:quel|combien|pourquoi|comment|qui |que |qu'|quand |ou |est-ce|c'est quoi|c'est |lequel|laquelle|a combien|y a|il y a)/;
const POLITE = /(?:tu (?:peux|pourrais|veux)|peux-tu|pourrais-tu|veux-tu|vous pouvez|pouvez-vous)/;
const YES = /^(?:oui|ok|d'accord|vas-y|go|fais(?:-le| le| ca)?|continue|c'est ca|exactement|parfait)(?![\p{L}\d])/u;
/** The page is said to be in a new state. */
const CHANGED = /(?<![\p{L}\d])(?:maintenant|desormais|(?:re)?mis(?:e|es)?|(?:modifi|chang|renomm|(?<!mot de )pass|regl|augment|baiss|diminu|ajout|rempla?c|coch|selectionn|appliqu|duplique?|ajust|corrig|cre)e(?:e|s|es)?|rempli(?:e|s|es)?|saisi(?:e|s|es)?|choisi(?:e|s|es)?|reduit(?:e|s|es)?)(?![\p{L}\d])/u;
/** « Je ne trouve pas le budget. », « À toi de saisir ton mot de passe. »: one clause that says what is not possible. */
const HONEST = /^(?:desole,? )?(?=[^]*(?<!\p{L})(?:pas|aucune?|impossible|a toi)(?!\p{L}))(?:je ne |je n'|impossible|a toi d|aucune? |il n'y a |il manque |(?:cette|la) page ne |(?:ce|le) champ n)[^.,;:!?]*[.!]?$/u;

const plain = (t) => String(t ?? "").replace(/’/g, "'");
/** Does the person ask for something to be changed in the page? « oui, vas-y » stands for what was just spoken of. */
export function isOrder(request, recent = "") {
  const t = fold(plain(request));
  if (ASKS.test(t) && !POLITE.test(t)) return false;
  if (ORDER.test(t) || ORDER_FIRST.test(t) || ORDER_ON.test(t)) return true;
  return YES.test(t) && ORDER.test(fold(plain(recent)));
}
/** A name of the request (« Noël ») said of the page, which does not show it. → that name, or null */
export function unseenName(text, seen, asked) {
  const has = (where, w) => new RegExp(`(?<![\\p{L}\\d])${fold(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\d])`, "u").test(where);
  const page = fold(seen), wanted = fold(asked);
  const names = [...text.matchAll(/[«"“]\s*([^»"”]{2,80}?)\s*[»"”]/g)].map((m) => m[1]).concat(text.match(/(?<=[\p{L}\d,;:'’»] ?)(?<![\p{L}\d])\p{Lu}[\p{L}\d]+/gu) ?? []);
  return names.find((w) => fold(w) && has(wanted, w) && !has(page, w)) ?? null;
}

/**
 * Can this last sentence be said?
 * @param {{ text: string, request: string, recent?: string, seen: string, acted: boolean, typed: string[], scrolled?: number[] }} o
 *   `seen` = everything read on the page · `typed` = what was typed and is still shown by its field
 * @returns {{ why: string } | { text: string }}  why not, or the sentence to say
 */
export function judgeWords({ text, request, recent = "", seen, acted, typed, scrolled = [] }) {
  const said = plain(text).trim(); const t = fold(said); const order = isOrder(request, recent);
  const claim = (acted ? CLAIMED : CLAIMED_ALONE).exec(said);
  if (claim && !/(?:^|[^\p{L}])(?:pas|jamais|rien|aucune?)(?!\p{L})/iu.test(claim[0])) return { why: "ce qui met en ligne, enregistre ou envoie reste à ta main" };
  if (!acted && DID.test(said)) return { why: NOTHING };
  const honest = HONEST.test(t) && !CHANGED.test(t); const question = /^[^.!?]*\?$/.test(said);
  /** The truth of the code goes with it, whatever the sentence lets believe. */
  const still = (first) => ({ text: !order || acted ? text : first ? `Je n'ai encore rien changé. ${text}` : `${text.trim().replace(/([^.!?…])$/, "$1.")} Je n'ai rien changé dans la page.` });
  if (honest) return still(false);
  // Only a scroll is told with its own numbers.
  const also = `${typed.join(" ")} ${/defil|descend|remont|pixel|\bpx\b/.test(t) ? scrolled.join(" ") : ""}`;
  const number = unseenNumber(said, seen, also);
  const name = typed.length ? null : unseenName(said, seen, `${request} ${recent}`);
  if (question) return number ?? name ?? null ? still(true) : { text };
  if (order && !acted) {
    // Said of what the page already showed: kept, with the truth behind it. Anything else is the model's word alone.
    const read = number === null && name === null && (/\d/.test(said) || /[«"“]/.test(said)) && !CHANGED.test(t);
    return read ? still(false) : { why: NOTHING };
  }
  const missing = number ?? name ?? (order && acted && !typed.length && CHANGED.test(t) ? unseenNumber(request, seen) : null);
  if (missing !== null) return { why: `je ne retrouve pas « ${missing} » dans la page` };
  if (order && acted && !typed.length && CHANGED.test(t) && WRITE.test(fold(plain(request)))) return { why: "je n'ai rien saisi dans la page" };
  return { text };
}
/** A sentence said on the way announces what Mo is about to do: never a result, which only « done » may give once checked. */
export function announces(text) {
  // « je modifie », « je change »: what is about to be done, once the accents are gone it reads like « modifié ».
  const said = plain(text); const t = fold(said).replace(/(?<!\p{L})je (?:l[ae]s? |l')?\p{L}+/gu, " ");
  return !CLAIMED.test(said) && !CLAIMED_ALONE.test(said) && !DID.test(said) && !CHANGED.test(t) && !/(?<!\p{L})(?:est|sont|s'appelle|affiche|voila)(?!\p{L})/u.test(t);
}
