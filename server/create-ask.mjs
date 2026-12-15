/**
 * « Crée la campagne »: does the person's last sentence ask for it? The one
 * proof that opens the final click of creation on ads.google.com (bridge.mjs
 * allowCreation, then extension/driver.mjs). Pure, no I/O.
 *
 * Read by the SERVER on the sentence the person said or typed, never on a word
 * of the model or of a page.
 *
 * Closed grammar: the WHOLE sentence must be the order, from its first word to
 * its last. There is no list of words that hold it back, and none to extend:
 * whatever is not written below (a condition, a date, « moi-même », « jusqu'au
 * dernier écran », somebody quoted, a name) is simply not the order, and the
 * person clicks. The infinitive alone (« créer la campagne, c'est moi ») is
 * not an order either.
 */
import { fold } from "../extension/rules.mjs";

const POLITE = "(?:stp|svp|s'il te plait|s'il vous plait)";
/** Said before the order without changing it. */
const LEAD = `(?:(?:mo|oui|ok|okay|d'accord|parfait|super|nickel|top|bon|alors|allez|vas-y|c'est (?:bon|parfait|ok|tout bon)|maintenant|euh|voila|donc|du coup|${POLITE}) )*`;
/** An amount is written with its currency: « à 18h », « à 50 » are something else. */
const AMOUNT = "\\d{1,3}(?:[ .]?\\d{3})*(?:[.,]\\d{1,2})? ?(?:€|euros?)(?: par jour| ?/ ?jour)?";
/** The one thing that may be asked in the same breath. */
const BUDGET_FIRST = `(?:(?:mets|passe|fixe) le budget (?:quotidien )?a ${AMOUNT.replace("(?:€|euros?)", "(?:€|euros?)?")} (?:et |puis |et puis )(?:maintenant )?)?`;
const KIND = "(?: (?:search|display|shopping|video|youtube|pmax|performance max|demand gen))?";
const THE = `(?:la|cette|ma|notre|une) (?:nouvelle )?campagne${KIND}(?: (?:a|avec un budget de) ${AMOUNT})?`;
const ORDER = `(?:(?:cree|creez)(?:[- ]moi)? ${THE}|(?:cree|creez)-la|tu peux (?:maintenant )?creer ${THE}|(?:clique|cliquez|appuie) sur (?:le bouton )?creer la campagne)`;
const COURTESY = `(?: (?:maintenant|tout de suite|merci|mo|go|${POLITE}))*`;
const ASKS = new RegExp(`^${LEAD}${BUDGET_FIRST}${ORDER}${COURTESY}$`);
/** « créé », « créée »: it was done, nobody asks. Read before the accents go. */
const PAST = /cré(?:é|ée|és|ées)(?!\p{L})/iu;

export function asksCreation(sentence) {
  const raw = String(sentence ?? "").normalize("NFC");
  if (raw.length > 200 || PAST.test(raw)) return false;
  // A comma, a full stop, an exclamation mark between two words is a pause. A question mark, quotes, a colon stay: nothing above has one.
  return ASKS.test(fold(raw).replace(/[.,;!…]+(?=\s|$)/g, " ").replace(/\s+/g, " ").trim());
}
