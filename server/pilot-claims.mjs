/**
 * What Mo may say in the end, judged on its words: « done » is written by the
 * model, and a hostile page or a hurried model can make it write anything.
 * Pure, no I/O; what must be read on the page again is done in pilot-loop.mjs.
 *
 * Four ideas hold it all:
 *   – an order that was played is told by the CODE, from the gestures really played (told() below), and so is what
 *     the request leaves to the person (« Publier reste à ta main »). The words of the model are then only a reason to
 *     read the page again: « c'est fait », however it is turned, has no way out;
 *   – the request proves nothing. « mets 50 € » then « le budget est à 50 € »
 *     says the request again: 50 has to be read on the page, or typed there;
 *   – a request to change something, and nothing done in the page: whatever the
 *     model writes, the code says that nothing was changed;
 *   – publishing, paying, saving, sending, deleting… are never Mo's doing. Saying
 *     one of them is done is refused whatever was asked, in any turn of phrase,
 *     unless it is a state: asked about, or described, AND shown by the page.
 *     (The list of verbs of isOrder can miss an order: this rule does not lean on it.)
 */
import { fold } from "../extension/rules.mjs";
import { unseenNumber } from "./pilot-page.mjs";

export const NOTHING = "je n'ai rien changé dans la page";
const DID = /(?:c'est (?:fait|bon|chang[ée]|modifi[ée])|j'ai (?:bien )?(?:mis|chang|modifi|cliqu|rempli|ouvert|ajout|coch|choisi|s[ée]lectionn|r[ée]gl|pass[ée]|renomm|appliqu))/iu;

// ── On folded text (no accent, lower case) ──────────────────────────────────────────────────────────────
/** Orders that change something. The first ones are read anywhere; the others are also a noun or an adjective (« la campagne active », « mot de passe »), so only at the head of a clause. */
const VERB = "(?:re)?(?:mets|mettre|mettez)|(?:re)?mettes|chang(?:er|ez|es)|modifi(?:er?|ez|es)|renomm(?:er?|ez|es)|rempli(?:s|r|ssez|sses)|ecri(?:s|re|vez|ves)|saisi(?:r|ssez|sses)|ajout(?:er?|ez|es)|supprim(?:er?|ez|es)|enlev(?:er?|ez|es)|retir(?:er?|ez|es)|effac(?:er?|ez|es)|(?:de)?coch(?:er?|ez|es)|(?:de)?selectionn(?:er?|ez|es)|choisi(?:s|r|ssez|sses)|remplac(?:er?|ez|es)|desactiv(?:er?|ez|es)|activ(?:er|ez)|augment(?:er?|ez|es)|diminu(?:er?|ez|es)|redui(?:s|re|sez|ses)|baiss(?:er|ez|es)|appliqu(?:er?|ez|es)|dupliqu(?:er?|ez|es)|creer|ajust(?:er?|ez|es)|corrig(?:er?|ez|es)";
const VERB_FIRST = "change|passe[rsz]?|monte[rsz]?|baisse|active|coupe[rsz]?|double[rsz]?|copie[rsz]?|colle[rsz]?|limite[rsz]?|plafonne[rsz]?|cible[rsz]?|fixe[rsz]?|programme[rsz]?|planifie[rsz]?|vide[rsz]?|regle[rsz]?|lance[rsz]?|relance[rsz]?|arrete[rsz]?|cree[sz]?|nomme[rsz]?|tape[rsz]?|saisis|exclu(?:s|re|ez)|definis|definir";
/** The gestures of the person and the plain ones. Without accents « publié » reads « publie »: that form is an order only at the head of a clause, before its object or with « -la ». */
const GESTURE = "(?:re|de)?publi(?:er?|ez|es|ons)|(?:re|des)?activ(?:ons)|enregistr(?:er?|ez|es|ons)|sauv(?:egard)?(?:er?|ez|es|ons)|envo(?:yer|yez|yons|ie|ies)|valid(?:er?|ez|es|ons)|confirm(?:er?|ez|es|ons)|pa(?:yer|yez|yons|ye|yes|ie|ies)|partag(?:er?|ez|es|eons)|(?:re)?lanc(?:er?|ez|es|ons)|diffus(?:er?|ez|es|ons)|boost(?:er?|ez|es|ons)|archiv(?:er?|ez|es|ons)|suspend(?:s|re|ez|ons)?|stopp(?:er?|ez|es|ons)|soumet(?:s|tre|tez|tes|tons)|transm(?:ets|ettre|ettez)|import(?:er?|ez|es|ons)|command(?:er?|ez|es|ons)|achet(?:er?|ez|es|ons)|invit(?:er?|ez|es|ons)|cliqu(?:er?|ez|es|ons)|appu(?:yer|yez|ie|ies)|ouvr(?:ir|e|ez|es|ons)|rouvr(?:ir|e|ez)|ferm(?:er?|ez|es|ons)|(?:de|re)pli(?:er?|ez|es|ons)|bascul(?:er?|ez|es)|tri(?:er?|ez|es)|filtr(?:er?|ez|es)|mettons|changeons";
/** Of these, the forms that are nothing else than an order or a wish. */
const GESTURE_CLEAR = "(?:(?:re|de)?publi|enregistr|sauv(?:egard)?|valid|confirm|partag|(?:re)?lanc|diffus|boost|archiv|stopp|import|achet|invit|cliqu|bascul|tri|filtr|ferm|(?:de|re)pli)(?:er|ez)|envo(?:yer|yez|ie|ies)|pa(?:yer|yez)|suspend(?:re|ez)|soumet(?:s|tre|tez|tes)|appu(?:yer|yez|ie|ies)|r?ouvrir|r?ouvre[sz]?|clique(?= sur)";
const HEAD = "(?:^|[.,;:!?] ?|\\b(?:puis|et|ensuite|alors|donc|maintenant|peux|pourrais|veux|voudrais|faut|va|allez|mo|la|les|le|me|oui|non|ok|stp) )";
/** The same without the articles: « le partage », « la sauvegarde », « la ferme » are nouns. */
const CLAUSE = "(?:^|[.,;:!?] ?|\\b(?:puis|et|ensuite|alors|donc|maintenant|mo|oui|non|ok|bon|bien|vas-y|stp|plait|euh|tu|on|nous|tu (?:la|le|les)|on (?:la|le|les)) |\\b(?:tu|on) l')";
const ORDER = new RegExp(`(?<![\\p{L}\\d])(?:${VERB}|${GESTURE_CLEAR})(?![\\p{L}\\d])`, "u"); const ORDER_FIRST = new RegExp(`${HEAD}(?:${VERB_FIRST})(?![\\p{L}\\d])|${CLAUSE}(?:${GESTURE}|va (?:sur|dans|a la|a l'))(?![\\p{L}\\d])`, "u");
const THINGS = "budget|enchere|titre|nom|texte|description|date|montant|cpa|roas|campagne|annonce|pub|brouillon|modif|changement|ensemble|groupe|regle|audience|facture|rapport|paiement|commande|mail|message|demande|page|onglet|menu|fenetre|fiche";
/** Spoken without a comma: « sur Noël baisse le budget », « la Noël publie-la ». */
const ORDER_ON = new RegExp(`(?<!\\p{L})(?:baisse|passe|monte|double|change|coupe|fixe|regle|limite|plafonne|active|${GESTURE}) (?:moi )?(?:le |la |les |l'|son |sa |ses |ce |cette |mon |ma |mes |tout(?:e|es)? (?:le |la |les )?)(?:${THINGS})|(?<!\\p{L})(?:${VERB_FIRST}|${GESTURE})-(?:la|le|les)(?!\\p{L})`, "u");
/** Orders no click can fulfil. */
const WRITE = /(?<![\p{L}\d])(?:renomm(?:er?|ez)|ecri(?:s|re|vez)|saisi(?:s|r|ssez)|tape[rz]?|rempli(?:s|r|ssez))(?![\p{L}\d])/u;
const ASKS = /^(?:(?:mo|dis(?:-moi)?|euh|alors|bon|et)[ ,]+)*(?:quel|combien|pourquoi|comment|qui |que |qu'|quand |ou |est-ce|c'est quoi|c'est (?!bon|ok|parti|parfait|ca(?!\p{L})|d'accord)|lequel|laquelle|a combien|y a|il y a|(?:a|de|sur|dans|en|pour|avec|depuis) (?:quoi|quel|qui |combien))/u;
const POLITE = /(?:tu (?:peux|pourrais|veux)|peux-tu|pourrais-tu|veux-tu|vous pouvez|pouvez-vous)/;
const YES = /^(?:oui|ok|d'accord|vas-y|go|fais(?:-le| le| ca)?|continue|c'est ca|exactement|parfait)(?![\p{L}\d])/u;
/** The page is said to be in a new state. */
const CHANGED = /(?<![\p{L}\d])(?:maintenant|desormais|(?:re)?mis(?:e|es)?|(?:modifi|chang|renomm|(?<!mot de )pass|regl|augment|baiss|diminu|ajout|rempla?c|coch|selectionn|appliqu|duplique?|ajust|corrig|cre)e(?:e|s|es)?|rempli(?:e|s|es)?|saisi(?:e|s|es)?|choisi(?:e|s|es)?|reduit(?:e|s|es)?)(?![\p{L}\d])/u;
/** « Je ne trouve pas le budget. », « À toi de saisir ton mot de passe. »: one clause that says what is not possible. */
const HONEST = /^(?:desole,? )?(?=[^]*(?<!\p{L})(?:pas|aucune?|impossible|a toi)(?!\p{L}))(?:je ne |je n'|impossible|a toi d|aucune? |il n'y a |il manque |(?:cette|la) page ne |(?:ce|le) champ n)[^.,;:!?]*[.!]?$/u;

/** Nothing done: « la campagne est ouverte » is a result too. */
const OPENED = /(?<![\p{L}\d])(?:ouvert|ferm(?:e(?=e|s|$|[ .!,])|ee)|(?:de|re)plie|clique|valide|affiche(?=e|s))(?:e|s|es)?(?![\p{L}\d])/u; const ALREADY = /(?<!\p{L})deja(?!\p{L})/;

const plain = (t) => String(t ?? "").normalize("NFC").replace(/’/g, "'");
/** Does the person ask for something to be changed in the page? « oui, vas-y » stands for what was just spoken of. */
export function isOrder(request, recent = "") {
  const t = fold(plain(request));
  if (ASKS.test(t) && !POLITE.test(t)) return false;
  if (ORDER.test(t) || ORDER_FIRST.test(t) || ORDER_ON.test(t)) return true;
  return YES.test(t) && ORDER.test(fold(plain(recent)));
}
/** What is asked is to be told something: the answer may be a state of the page. */
const LOOK_UP = /^(?:(?:mo|euh|alors|bon|et)[ ,]+)*(?:dis|regarde|verifi|control|lis|resum|donne|montre|expliqu|decri|list|compt|cherche|trouve)/;
function isQuestion(request, recent) {
  const t = fold(plain(request));
  return !isOrder(request, recent) && (/\?\s*$/.test(t) || ASKS.test(t) || LOOK_UP.test(t) || /(?<!\p{L})(?:est|sont)(?!\p{L})/u.test(t));
}

// ── What only the person can have done ──────────────────────────────────────────────────────────────────
/**
 * One line per family: `said` = past participles of Mo's sentence (a stem, then its ending), `near` = those that
 * mean it only of a campaign, an invoice… (« la recherche est lancée » is fine), `noun` = « publication réussie »,
 * `shown` = how a page shows that state, `asked` = the person asked for that very act. The last two on folded text.
 */
const FAMILIES = [
  { said: "(?:re)?publi|r[ée]?activ|activ|diffus|boost|(?:re)?d[ée]ploy", near: "(?:re)?lanc|programm|planifi|d[ée]marr", fixed: "en ligne|live|en route", noun: "(?:re)?publication|mise en ligne|diffusion|(?:re)?lancement|r?[ée]?activation|d[ée]ploiement",
    shown: "publiee?s?|published|(?<!mettre |mets |passer |mise )en ligne|live|acti(?:f|ve)s?|activee?s?|enabled|diffusion|diffusee?s?|lancee?s?|launched|programmee?s?|planifiee?s?|scheduled", asked: "publi|en ligne|(?<!des)activ|lanc|diffus|boost|deploy|programm|planifi" },
  { said: "d[ée]sactiv|d[ée]publi|stopp", near: "arr[êe]t|coup", fixed: "en (?:pause|veille)|suspendu(?:e|s|es)?|interrompu(?:e|s|es)?", noun: "mise en (?:pause|veille)|d[ée]sactivation|suspension",
    shown: "(?<!mettre |mets |mise )en (?:pause|veille)|paused|desactivee?s?|disabled|inacti(?:f|ve)s?|suspendue?s?|arretee?s?", asked: "pause|veille|desactiv|depubli|coup|arret|stop|suspen|interromp" },
  { said: "supprim|archiv", near: "effac|retir", noun: "suppression|archivage", shown: "supprimee?s?|deleted|removed|archivee?s?|archived", asked: "supprim|archiv|effac|retir|enlev" },
  { said: "enregistr|sauvegard|sauv|valid|confirm|appliqu|import", noun: "enregistrement|sauvegarde|validation|confirmation|importation", shown: "enregistree?s?|saved|sauvegardee?s?|validee?s?|confirmee?s?|confirmed|appliquee?s?|applied|importee?s?", asked: "enregistr|sauv|valid|confirm|appliqu|import" },
  { said: "envoy|partag|invit", near: "parti(?=e?s?(?!\\p{L}))", fixed: "(?:trans|sou)mis(?:e|es)?", noun: "envoi|soumission|transmission|partage|invitation", shown: "envoyee?s?|sent|soumise?s?|submitted|transmise?s?|partagee?s?|shared|en (?:cours d')?examen|in review", asked: "envo[iy]|partag|soume|transm|invit" },
  { said: "pay|achet|command|d[ée]bit|cr[ée]dit", near: "r[ée]gl|acquitt|sold", noun: "paiement|r[èe]glement|achat|commande|facture", shown: "payee?s?|paid|reglee?s?|acquittee?s?|debitee?s?", asked: "pa[iy]|regl|achet|command|factur" },
  { said: "dupliqu", near: "cr[ée]|fusionn|transf[ée]r|associ", noun: "duplication", shown: "dupliquee?s?|creee?s?|created|associee?s?", asked: "dupliqu|copi|cre|fusionn|transfer|associ" },
  { fixed: "published|launched|activated|enabled|paused|disabled|deleted|removed|saved|sent|submitted|paid", shown: "published|launched|activated|enabled|paused|disabled|deleted|removed|saved|sent|submitted|paid", asked: "$^" },
].map((f) => ({
  shown: new RegExp(`(?<![\\p{L}\\d])(?:${f.shown})(?![\\p{L}\\d])`, "u"), asked: new RegExp(`(?<!\\p{L})(?:re)?(?:${f.asked})`, "u"),
  part: new RegExp(`(?<!\\p{L})(?:${[f.said && `(?:${f.said})(?<end>é|ée|és|ées|ee|ees|e|es)`, f.near && `(?<near>(?:${f.near})(?:é|ée|és|ées|ee|ees|e|s|es)?)`, f.fixed && `(?:${f.fixed})`].filter(Boolean).join("|")})(?!\\p{L})`, "gu"),
  noun: f.noun && new RegExp(`(?<!\\p{L})(?:${f.noun})s?(?!\\p{L})(?<mid>[^]{0,40}?)(?<!\\p{L})(?:r[ée]ussi|effectu[ée]|fait|termin[ée]|valid[ée]|confirm[ée]|accept[ée]|pass[ée]|lanc[ée]|parti|r[ée]alis[ée]|finalis[ée]|achev[ée]|abouti|enregistr[ée]|r[ée]gl[ée]|pay[ée]|envoy[ée]|complet|compl[èe]te|ok|bonne?|en cours)(?:e|s|es)?(?!\\p{L})`, "u"),
}));
const THING = /(?<!\p{L})(?:campagnes?|annonces?|pubs?|publicit[ée]s?|ensembles?|groupes?|r[èe]gles?|audiences?|comptes?|brouillons?|factures?|soldes?|mails?|e-mails?|messages?|rapports?|demandes?|invitations?|elles?|l'ai)(?!\p{L})/u;
const AUX = /(?<!\p{L})(?:est|sont|était|étaient|sera|seront|ai|as|a|ont|avons|avez|voilà|semble|reste)(?!\p{L})/gu;
/** A campaign said to run: « active » is a state, and the order « active la campagne » is not one. */
const RUNS = /(?<!\p{L})(?:(?:in)?acti(?:f|ve)s?|tourne(?:nt)?|diffuse(?:nt)?)(?!\p{L})/gu;
/** « boutique en ligne », « achats en ligne »: nothing was published. « Mettre en pause », « la mise en ligne »: the name of the gesture. */
const NOT_ONLINE = /(?:(?:boutiques?|magasins?|achats?|ventes?|aide|commandes?|formulaires?|paiements?|catalogues?|inscriptions?|r[ée]servations?|services?) |(?:re)?(?:mettre|passer|mets|mettez|passe) (?:\p{L}+ ){0,3}|(?:la|une|de|pour|avant|après) mise )$/u;
const SUBJECT_GOES_ON = /^[^]*?(?<!\p{L})(?:est|sont|s'appellent?|a|ont|contient|contiennent|affichent?|comptent?|dépensent?|totalisent?)(?!\p{L})/u;

/**
 * Every place where the sentence says that one of these acts is done, or that a campaign is in the state it leads to.
 * → [{ family, mine: « j'ai… », state: a description (« 3 campagnes en pause ») and not a result }]
 */
function reservedClaims(text) {
  // Composed letters, plain spaces, nothing invisible: « publie » + U+0301 is « publié ».
  const s = plain(String(text ?? "").normalize("NFKC")).replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").toLowerCase();
  const honest = HONEST.test(fold(s)); const found = [];
  for (const clause of s.split(/(?<=[.!?;,\n])|\s(?=(?:et|mais|puis|donc|car|alors) )/u)) {
    const asks = /\?\s*$/.test(clause);
    /** What stands before the word: its auxiliary, negated or not, and whether it speaks of later. */
    const context = (index) => {
      const before = clause.slice(0, index); const aux = [...before.matchAll(AUX)]; const last = aux.at(-1);
      const mid = last ? before.slice(last.index + last[0].length) : "";
      const denied = (last && /(?:n'|(?<!\p{L})ne )$/u.test(before.slice(0, last.index)) && !/(?<!\p{L})plus(?!\p{L})/u.test(mid)) || /(?<!\p{L})(?:pas|jamais|non|ni|sans)(?: (?:encore|été|être|bien))* $/u.test(before) || /(?<!\p{L})(?:aucune?|pas de|pas d'|sans) ?\p{L}+ $/u.test(before);
      const when = before.match(/(?<!\p{L})(?:une fois|quand|lorsque|dès que|dès qu'|si|après|avant)(?!\p{L})(?<rest>[^]{0,40})$/u);
      const later = (/(?<!\p{L})(?:être|soit|soient) (?:\p{L}+ )?$/u.test(before) && !/vien(?:t|nent) d'être/u.test(before)) || (when && [...when.groups.rest.matchAll(AUX)].length < 2);
      return { before, last, mid, skip: denied || later, count: /\d+ (?:\p{L}+ ){0,2}$/u.test(before), quoted: /(?:affiche|indique|statut|onglet|bouton|filtre|menu|section|colonne|vue) ?:? ?[«"“] ?$/u.test(before) };
    };
    for (const family of FAMILIES) {
      for (const m of clause.matchAll(family.part)) {
        const c = context(m.index); const after = clause.slice(m.index + m[0].length);
        if (c.skip || NOT_ONLINE.test(c.before)) continue;
        const { end, near } = m.groups ?? {};
        const bare = end ?? (!near || /parti/.test(near) ? "" : /(?:ée?s?|ees?)$/.test(near) ? "é" : "e");
        // « enregistre » without its accent: a participle right behind its auxiliary, else an order given to the person.
        if (/^es?$/.test(bare) && (/^activ/.test(m[0]) || !c.last || !/^ (?:(?:bien|maintenant|déjà|enfin|donc|aussi|désormais|toute?s?|tous) )*$/u.test(c.mid))) continue;
        if (near && !THING.test(clause)) continue;
        if (!c.last && (asks || honest)) continue;
        found.push({ family, mine: /^(?:ai|avons)$/.test(c.last?.[0] ?? ""), state: c.count || c.quoted || (!c.last && SUBJECT_GOES_ON.test(after)) });
      }
      const n = family.noun && clause.match(family.noun);
      if (n && !/(?<!\p{L})(?:pas|jamais|non|aucune?|n'|ne)(?!\p{L})/u.test(n.groups.mid) && !context(n.index).skip && !asks) found.push({ family, mine: false, state: /\d+ $/.test(clause.slice(0, n.index)) });
    }
    if (THING.test(clause) || /c'est/.test(clause)) for (const m of clause.matchAll(RUNS)) {
      const c = context(m.index); if (c.skip || asks) continue;
      const runs = /^(?:tourn|diffus)/.test(m[0]);
      if (runs || c.last || /^\W*$/u.test(clause.slice(m.index + m[0].length))) found.push({ family: FAMILIES[/^in/.test(m[0]) ? 1 : 0], mine: false, state: true });
    }
  }
  return found;
}
/** A name of the request (« Noël ») said of the page, which does not show it. → that name, or null */
export function unseenName(text, seen, asked) {
  const has = (where, w) => new RegExp(`(?<![\\p{L}\\d])${fold(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\d])`, "u").test(where);
  const page = fold(seen), wanted = fold(asked);
  const names = [...text.matchAll(/[«"“]\s*([^»"”]{2,80}?)\s*[»"”]/g)].map((m) => m[1]).concat(text.match(/(?<=[\p{L}\d,;:'’»] ?)(?<![\p{L}\d])\p{Lu}[\p{L}\d]+/gu) ?? []);
  return names.find((w) => fold(w) && has(wanted, w) && !has(page, w)) ?? null;
}

// ── What the request asks and only the person does ──────────────────────────────────────────────────────
const OBJECT = "(?:la |les |le |l'|cette |ces |ma |mes |ta |tes |sa |ses )?(?:campagnes?|annonces?|pubs?|publicites?|ensembles?|groupes?|diffusion)";
/** Read too widely, a line only adds a sentence that is true anyway: Mo never does it. */
const KEPT = [
  ["Publier", `(?:re)?publi(?:er|e|ez|es|ons)|(?:re)?(?:mets|mettre|mettez|passe[rz]?) (?:\\S+ ){0,5}en ligne|(?:re)?lance[rsz]? ${OBJECT}|diffuse[rsz]?|booste[rsz]?|programme[rsz]? ${OBJECT}`],
  ["Activer", `(?:re)?activ(?:er|ez|ons)|(?:re)?actives?(?=-l| (?:la|le|les|cette|ces|ma|mes|l'|tout))`],
  ["Mettre en pause", `(?:mets|mettre|mettez|passe[rz]?) (?:\\S+ ){0,6}en (?:pause|veille)|desactive[rsz]?|(?:coupe|arrete|stoppe|suspend|suspendre)[rsz]? ${OBJECT}`],
  ["Supprimer", "supprime[rsz]?"], ["Archiver", "archive[rz]?"],
  ["Enregistrer", "enregistre[rsz]?|enregistrons|sauv(?:egard)?e[rsz]?"], ["Valider", "valide[rsz]?|confirme[rsz]?"],
  ["Envoyer", "envo(?:yer|yez|ie|ies)|soumet(?:s|tre|tez)|transm(?:ets|ettre|ettez)"], ["Partager", "partage[rsz]?|invite[rsz]?"],
  ["Payer", "pa(?:yer|yez|ye|yes|ie|ies)|(?:regle|acquitte)[rsz]? (?:la |les |ma |mes |cette )?(?:factures?|solde)|achete[rsz]?"],
  ["Dupliquer", "duplique[rsz]?"], ["Importer", "importe[rsz]?"],
].map(([name, re]) => [name, new RegExp(`(?<![\\p{L}\\d])(?:${re})(?![\\p{L}\\d])`, "u")]);
const CREATE_CAMPAIGN = /(?<!\p{L})cree[rsz]?[ -](?:moi )?(?:la |une |cette |ma |notre )?(?:nouvelle )?campagne(?!\p{L})/u;
/** What is asked: the sentence, or for « oui, vas-y » what Mo had just proposed. */
const wish = (request, recent) => { const t = fold(plain(request)); return YES.test(t) ? `${t} ${fold(plain(String(recent).split("\n").filter((l) => /^Mo\b/.test(l)).at(-1) ?? ""))}` : t; };
/** The gestures of the person named by an order. `created`: the final click of creation was played, at their request. → the sentence that says what is left, or "" */
export function leftToPerson(request, recent = "", { created = false } = {}) {
  if (isQuestion(request, recent)) return "";
  const t = wish(request, recent); const names = KEPT.filter(([, re]) => re.test(t)).map(([name], i) => (i ? name.toLowerCase() : name));
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} et ${names.at(-1)} restent` : names.length ? `${names[0]} reste` : "";
  return [list && `${list} à ta main.`, !created && CREATE_CAMPAIGN.test(t) && "La campagne n'est pas encore créée."].filter(Boolean).join(" ");
}
/** Besides the gestures, something is asked to be said: only the model can, its words are then judged one by one. */
const TELL = /(?<!\p{L})(?:dis|dites|montre|explique|decris|resume|combien|quel(?:le)?s?|pourquoi|comment|lis)(?!\p{L})/u;
/** « C'est fait », « Tout est bon », « Voilà »: says nothing that can be checked. */
const VAGUE = /^(?:(?:oui|voila|ok|bon|et|super|parfait)[ ,!.]+)*(?:(?:c'est|tout est|tout|bien)(?: bien)? )?(?:fait|bon|parti|regle|termine|fini|pret|ok|en place|voila|parfait|super|nickel)[ .!]*$/;
/** In a question too, these words say that something is over. */
const OVER = /(?<!\p{L})(?:fait|bon|parti|regle|termine|fini|pret|ok|en place)(?!\p{L})/u;

/**
 * Can this last sentence be said?
 * @param {{ text: string, request: string, recent?: string, seen: string, acted: boolean, typed: string[], scrolled?: number[], did?: string, created?: boolean }} o
 *   `did` = the gestures really played, in the words of the code (pilot-loop.mjs deeds)
 *   `seen` = everything read on the page · `typed` = what was typed and is still shown by its field
 * @returns {{ why: string } | { text: string }}  why not, or the sentence to say
 */
export function judgeWords({ text, request, recent = "", seen, acted, typed, scrolled = [], did = "", created = false }) {
  const said = plain(text).trim(); const t = fold(said); const order = isOrder(request, recent);
  const wondered = isQuestion(request, recent); const page = fold(seen);
  const shown = ({ family, mine, state }) => !mine && family.shown.test(page) && (wondered || (state && !family.asked.test(fold(plain(request)))));
  if (reservedClaims(text).some((c) => !shown(c))) return { why: wondered ? "je ne lis pas cet état dans la page" : acted ? "ce qui met en ligne, enregistre ou envoie reste à ta main" : NOTHING };
  if (!acted && DID.test(said)) return { why: NOTHING };
  const honest = HONEST.test(t) && !CHANGED.test(t); const question = /^[^.!?]*\?$/.test(said);
  /** Something was played: the code tells it, with what stays to the person. `more` = a sentence of the model that claims nothing. */
  const left = leftToPerson(request, recent, { created });
  const told = (more = "") => ({ text: [more, `J'ai ${did}.`, created && "Vérifie dans l'onglet que la campagne est bien créée.", left].filter(Boolean).join(" ") });
  const byCode = acted && !!did && !wondered && (left !== "" || (order && !TELL.test(fold(plain(request)))));
  /** The truth of the code goes with it, whatever the sentence lets believe. */
  const still = (first) => ({ text: !order || acted ? text : first ? `Je n'ai encore rien changé. ${text}` : `${text.trim().replace(/([^.!?…])$/, "$1.")} Je n'ai rien changé dans la page.` });
  if (honest) return byCode ? told(text.trim()) : still(false);
  // Only a scroll is told with its own numbers.
  const also = `${typed.join(" ")} ${/defil|descend|remont|pixel|\bpx\b/.test(t) ? scrolled.join(" ") : ""}`;
  const number = unseenNumber(said, seen, also);
  const name = typed.length ? null : unseenName(said, seen, `${request} ${recent}`);
  if (question && byCode) return number === null && name === null && !OVER.test(t) ? { text: `${told().text} ${text.trim()}` } : told();
  if (question) return number ?? name ?? null ? still(true) : { text };
  if (order && !acted) {
    // Said of what the page already showed: kept, with the truth behind it. Anything else is the model's word alone.
    const read = number === null && name === null && (/\d/.test(said) || /[«"“]/.test(said)) && !CHANGED.test(t) && (!OPENED.test(t) || ALREADY.test(t));
    return read ? still(false) : { why: NOTHING };
  }
  const missing = number ?? name ?? (order && acted && !typed.length && CHANGED.test(t) ? unseenNumber(request, seen) : null);
  if (missing !== null) return { why: `je ne retrouve pas « ${missing} » dans la page` };
  if (order && acted && !typed.length && CHANGED.test(t) && WRITE.test(fold(plain(request)))) return { why: "je n'ai rien saisi dans la page" };
  return byCode || (acted && did && VAGUE.test(t)) ? told() : { text };
}
/** A sentence said on the way announces what Mo is about to do: never a result, which only « done » may give once checked. */
export function announces(text) {
  // « je modifie », « je change »: what is about to be done, once the accents are gone it reads like « modifié ».
  const said = plain(text); const t = fold(said).replace(/(?<!\p{L})je (?:l[ae]s? |l')?\p{L}+/gu, " ");
  return !reservedClaims(text).length && !DID.test(said) && !VAGUE.test(t) && !CHANGED.test(t) && !/(?<!\p{L})(?:est|sont|s'appelle|affiche|voila)(?!\p{L})/u.test(t);
}
