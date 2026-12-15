/**
 * « Crée la campagne »: does the person's last sentence ask for it? The one
 * proof that opens the final click of creation on ads.google.com (bridge.mjs
 * allowCreation, then extension/driver.mjs). Pure, no I/O.
 *
 * Read by the SERVER on the sentence the person said or typed, never on a word
 * of the model or of a page. The rule is closed: one clause must BE the order
 * (its verb at the head, the campaign right behind), and nothing in the whole
 * sentence may hold it back: a negation, a question, a condition, a later, a
 * quotation. In doubt there is no proof, and the person clicks.
 */
import { fold } from "../extension/rules.mjs";

/** Said before the order without changing it. */
const LEAD = "(?:(?:mo|oui|ok|okay|d'accord|parfait|super|nickel|top|bon|alors|allez|vas-y|c'est (?:bon|parfait|ok|tout bon)|maintenant|stp|svp|s'il te plait|euh|voila|donc|du coup) )*";
const ORDER = "(?:cree|crees|creez|creer|tu (?:peux|vas) (?:maintenant )?creer|il faut creer|je veux que tu crees|je te laisse creer)";
const THE = "(?:(?:moi )?(?:la|cette|ma|notre|une) (?:(?:nouvelle|premiere|deuxieme) )?campagne(?![a-z]))";
const COURTESY = "(?: (?:maintenant|tout de suite|stp|svp|s'il te plait|merci|mo|go))*";
const CLAUSE = new RegExp(`^${LEAD}(?:${ORDER} ${THE}.*|(?:cree|creez)[- ]la${COURTESY}|(?:clique|cliquez|appuie) sur (?:le bouton )?creer la campagne${COURTESY})$`);
/** « créé », « créée », « avons créé »: it was done, nobody asks. Read before the accents go. */
const PAST = /cré(?:é|ée|és|ées)(?!\p{L})/iu;
/** One of these anywhere: not now, not really, or not at all. */
const HOLDS = /(?<![a-z])(?:pas|ne|non|jamais|sans|rien|aucune?|attends?|attendez|attendre|stop|arrete[rz]?|annule[rz]?|oublie|plutot|sauf|mais|si|quand|lorsque|des que|une fois|apres|avant|d'abord|demain|bientot|plus tard|tout a l'heure|ce soir|lundi|brouillon|exemple|simule[rz]?|imagine|semblant|comme|comment|pourquoi|quel(?:le)?s?|combien|est-ce|facebook|meta|instagram|tiktok)(?![a-z])|(?<![a-z])n'|\?|["«»“”]/;

export function asksCreation(sentence) {
  const raw = String(sentence ?? "").normalize("NFC");
  if (raw.length > 600 || PAST.test(raw)) return false;
  const t = fold(raw);
  if (HOLDS.test(t)) return false;
  return t.split(/[.!,;]+| (?=(?:et|puis|ensuite) )/).map((c) => c.replace(/^ ?(?:(?:et|puis|ensuite) )*/, "").trim()).some((c) => CLAUSE.test(c));
}
