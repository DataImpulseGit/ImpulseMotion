/**
 * « Mon Chrome »: what Mo may do in the person's own tab. Pure, no dependency,
 * and ONE file for both ends: the extension applies it next to the page
 * (driver.mjs), the relay applies it again before sending anything
 * (server/bridge.mjs). Neither trusts the other, neither trusts the model.
 *
 * The principle: Mo prepares, the person commits. Anything that publishes, pays,
 * switches on or off, deletes, sends or saves is the person's click. A label
 * that cannot be read is refused: in doubt, it is the person who clicks.
 *
 * One exception, decided by the owner: the final « Créer la campagne » of Google
 * Ads, when the person's own last sentence asked for it (server/create-ask.mjs).
 * The right to it is given by the relay, kept by the extension for this tab, and
 * gone with the click (createsCampaign below).
 */

export const PROTOCOL = 1;
/** Nobody did anything for this long: the sharing ends (extension and relay). */
export const IDLE_MS = 20 * 60_000;
/** How long « crée la campagne » is worth, on both ends. */
export const CREATE_MS = 3 * 60_000;

// ── Sites ───────────────────────────────────────────────────────────────────────────────────────────────
/** Exact hosts. google.com as a whole would open Gmail and Drive: never a suffix match here. */
export const SITES = [
  { host: "adsmanager.facebook.com", name: "Meta Ads Manager" },
  { host: "business.facebook.com", name: "Meta Business" },
  { host: "www.facebook.com", path: /^\/(ads\/(library|manager|manage)|adsmanager)(\/|$)/, name: "Bibliothèque publicitaire Meta" },
  { host: "ads.google.com", name: "Google Ads" },
  { host: "analytics.google.com", name: "Google Analytics" },
  { host: "tagmanager.google.com", name: "Google Tag Manager" },
  { host: "merchants.google.com", name: "Merchant Center" },
  { host: "ads.tiktok.com", name: "TikTok Ads" },
  { host: "business.tiktok.com", name: "TikTok Business" },
];
const LOGIN_PATH = /log-?in|log-?out|sign-?in|sign-?up|checkpoint|two[_-]?(factor|step)|2fa|recover|password|re-?auth|oauth|\/sso/i;
const MONEY_PATH = /billing|payment|\/pay(\/|$)|invoice|facturation|wallet|recharge|checkout/i;
/** Who has access, and the keys of the programs (Meta « Utilisateurs système », Google Ads « Centre API », Analytics access…): nothing there is a campaign. */
const ADMIN_PATH = /system[-_]?users?\b|api-?center|account-?access|access[-_]?tokens?\b|(user|access)-?management|\/settings\/(people|partners?|requests?|security|apps?)\b|\/(members?|partners|developers?)(\/|$)|\/admin\/(.*\/)?users?\b/i;
const MAIL_PATH = /\/inbox|\/messages|messenger/i;

/** → { ok: true, name } or { ok: false, why: "site" | "login" | "money" | "admin" | "mail" } */
export function siteVerdict(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { return { ok: false, why: "site" }; }
  if (u.protocol !== "https:" || u.port || u.username || u.password) return { ok: false, why: "site" };
  const site = SITES.find((s) => s.host === u.hostname && (!s.path || s.path.test(u.pathname)));
  if (!site) return { ok: false, why: "site" };
  let where = u.pathname + u.hash;
  try { where = decodeURIComponent(where); } catch { /* kept as written */ }
  if (LOGIN_PATH.test(where)) return { ok: false, why: "login" };
  if (MONEY_PATH.test(where)) return { ok: false, why: "money" };
  if (ADMIN_PATH.test(where)) return { ok: false, why: "admin" };
  if (MAIL_PATH.test(where)) return { ok: false, why: "mail" };
  return { ok: true, name: site.name };
}
/** A frame inside an allowed page: on the list itself, or a blank frame written by its allowed parent. */
export const frameAllowed = (url, parentOk) => (/^about:(blank|srcdoc)$/.test(String(url || "")) ? parentOk === true : siteVerdict(url).ok);
/** The address as it may be shown, sent or logged: no query, no fragment (they carry identifiers). */
export function plainUrl(raw) {
  try { const u = new URL(String(raw)); return u.protocol === "https:" ? `${u.origin}${u.pathname}`.slice(0, 200) : ""; } catch { return ""; }
}
export const SITE_REFUSAL = {
  site: "Cette page n'est pas dans la liste de l'agence (Meta Ads, Google Ads, Analytics, Tag Manager, Merchant Center, TikTok Ads) : Mo n'y voit rien et n'y fait rien.",
  login: "Page de connexion : c'est à la personne de se connecter. Mo n'y voit rien et n'y fait rien.",
  money: "Page de facturation ou de paiement : réservée à la personne. Mo n'y voit rien et n'y fait rien.",
  admin: "Page des accès, des partenaires ou des clés d'API : réservée à la personne. Mo n'y voit rien et n'y fait rien.",
  mail: "Page de messagerie : Mo n'y voit rien et n'y fait rien.",
};
/** For the server's browser, which has its own list of sites: is this one of the pages of access and keys? */
export const adminPage = (raw) => { try { const u = new URL(String(raw)); return ADMIN_PATH.test(decodeURIComponent(u.pathname + u.hash)); } catch { return false; } };
/** What the model asked to open → an allowed https address, else null. */
export function openAddress(raw) {
  const t = String(raw || "").trim().slice(0, 2000);
  if (!t) return null;
  const url = /^https?:\/\//i.test(t) ? t.replace(/^http:/i, "https:") : `https://${t}`;
  return siteVerdict(url).ok ? url : null;
}

// ── Labels ──────────────────────────────────────────────────────────────────────────────────────────────
/** Letters that stay themselves once the accents are gone, brought back to the one they are read as. */
const READ_AS = { "ı": "i", "ȷ": "j", "ł": "l", "ø": "o", "đ": "d", "ð": "d", "ħ": "h", "ŧ": "t", "ɑ": "a", "ɡ": "g", "ß": "ss", "æ": "ae", "œ": "oe", "þ": "th", "ʼ": "'" };
/** Lower case, no accent, no invisible character, plain quotes and spaces; « pause_circle » reads as two words. */
export function fold(s) {
  return String(s ?? "").normalize("NFKD").replace(/[\p{M}\p{Cf}\u115f\u1160\u2800]/gu, "").replace(/[’‘`´]/g, "'").toLowerCase().replace(/[ıȷłøđðħŧɑɡßæœþʼ]/g, (c) => READ_AS[c]).replace(/[\s_]+/g, " ").trim();
}
/**
 * A letter drawn like one of ours without being it (Cyrillic, Greek, small
 * capitals…): the label cannot be trusted, it is left to the person. Scripts
 * nobody takes for Latin (Chinese, Arabic…) are not concerned.
 */
export const imitated = (label) => /(?![a-z])[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Georgian}\p{Script=Cherokee}\p{Script=Coptic}\p{Script=Lisu}\p{Script=Deseret}\p{Script=Canadian_Aboriginal}]/u.test(fold(label));
/** A label made of letters somebody can read: not empty, not an icon font, no imitated letter. */
export const readable = (label) => /[a-z0-9]/.test(fold(label)) && !imitated(label);

const RESERVED = [
  ["publish", /\b(re|de)?publier\b|\b(re|un)?publish\b|\b(re)?(mettre|passer) en ligne\b|\b(mets|mise) en ligne\b|\b(re)?(deployer|deploy)\b|\b(go|set|push|make|take|put)( (it|this|them|all|ads?|campaigns?))? live\b|\b(re)?launch\b|\b(re)?lancer\b|\b(re)?diffuser\b|\bboost(er)?\b|\bpromouvoir\b|\bpromote\b|^(programmer|planifier|schedule)\b|\bpost(er)? (it )?(now|maintenant)\b|^post(er)?$/],
  ["pay", /\bpay(er)?\b|\b(paiements?|payments?)\b|\bregler (la|ma|une|les|mes) factures?\b|\bregler \d|\bfinaliser (la |ma |votre |l')?(commande|achat)\b|\bdeposer (des |les |de l')?(fonds|argent)\b|\bdeposit\b|\bregler( (le|mon|votre) (solde|montant|total))?( maintenant)?$|\bcommander\b|\bpasser (la |une |votre |ma )?commande\b|\bplace (an? |the |your )?order\b|\border now\b|\bcheck ?out\b|\bacheter\b|\bbuy\b|\bpurchase now\b|\bsouscrire\b|\bs'abonner\b|\bsubscribe\b|\bupgrade\b|\btop up\b|\brecharger\b|\bcrediter\b|\b(ajouter|add)\b.{0,24}\b(carte|card|fonds|funds|credits?)\b/],
  ["status", /\b(re|des)?activer\b|\b(re|de)?activate\b|\b(en|dis)abled?\b|\b(rendre|passer) (en |a )?(in)?acti(f|ve)s?\b|\bmake( (it|this|them|all|ads?|campaigns?))? (in)?active\b|\b(turn|switch) (on|off)\b|\b(mettre|mets) en (pause|veille)\b|\b(un)?pause\b|\bpauser\b|\bpaused\b|\breprendre\b|\bcouper\b|\barreter\b|\bstop(per)?\b|\beteindre\b|\ballumer\b|\bsuspend(re)?\b|\binterrompre\b|\bdemarrer\b|^start( (now|campaign|ads?))?$|^(des)?activee?s?$|^(mise )?en (pause|veille)$|^suspendue?s?$|^(on|off)$/],
  ["delete", /\bsupprim\w*|\bsuppression\b|\bdelete\b|\bremove\b|\bretirer\b|\beffacer\b|\barchiver?\b|\bdiscard\b|\babandonner\b|\b(ignorer|annuler) (les|mes|toutes les) modifications\b/],
  ["send", /\benvoyer\b|\bsend\b|\bsubmit\b|\bsoumettre\b|\btransmettre\b|\binviter?\b|\bpartager\b|^share\b|\bshare (with|access|link)\b|\b(donner|accorder) (l'|un )?acces\b|\bgrant access\b|\badd people\b|\bajouter (des|une) personnes?\b/],
  ["save", /\benregistrer\b|\bsav(e|ing)\b|\bsauv(er|egarder)\b|\bvalider\b|\bvalidate\b|\bconfirm(er)?\b|\bmettre a jour\b|^update\b|\bimport(er)?\b|^coller\b|^paste\b|\baccept(er|e)?\b|\b(i )?agree\b/],
  ["copy", /\b(dupliquer|duplicate)\b/],
  ["link", /\b(associer|dissocier|delier|relier|rattacher|detacher|unlink|fusionner)\b|^lier\b|^merge\b|^link( (an?|the|your|this|to|accounts?|propert(y|ies)|assets?)\b.*)?$/],
  ["run", /\b(executer|retablir|restaurer)\b|^run( (now|this|the|all|it|scripts?|rules?|import|experiments?)\b.*)?$|^(undo|revert|restore)\b|\bdefinir comme\b|^(set|make) (it |this )?(as )?(the )?(default|latest|live)\b|^set as\b/],
  ["access", /\b(attribuer|assigner|approuver|autoriser|transferer)\b|^(assign|approve|allow|authori[sz]e|transfer)\b|\bdemander? (l'|un |des |les )?acces\b|\brequest access\b|\b(ajouter|add)\b.{0,24}\b(partenaires?|partners?|utilisateurs?|users?|membres?|members?|administrateurs?|admins?|people|person)\b/],
  ["token", /\b(re)?(generer|generate|creer|create|copier|copy|afficher|show|reveler|reveal|voir|telecharger|download)\b.{0,24}(\b(jetons?|tokens?|secrets?)\b|\bcles? (d'api|api|d'acces|secretes?|privees?)\b|\b(api|access|secret|private|developer) keys?\b)|\b(re)?(generer|generate|copier|copy) ((la|une|the|an?|nouvelle|new) )*(cles?|keys?)$/],
  ["account", /\b(se )?(de)?connecter\b|\blog ?(in|out)\b|\bsign ?(in|out|up)\b/],
];
const APPLY = /\bappliquer\b|\bapply\b/;
/** « Appliquer » closes a date picker or a filter; anywhere else it applies a recommendation or a change. */
const APPLY_VIEW = /\b(dates?|calendrier|calendar|periode|period|filtres?|filters?|colonnes?|columns?|derniers? jours|last \d+ days|comparer|compare)\b/;
const APPLY_RISK = /recommand|recommend|budget|encher|\bbid|\btou(t|s|tes)\b|\ball\b|optimi/;
const ACK = /^(ok|okay|d'accord|compris|got it|terminer|termine|done|finish|finaliser)$|^(oui|yes)\b/;
/** Words that go on with whatever the window around them says. */
const GO_ON = /^(continuer|continue|suivant|next|proceder|proceed|poursuivre)\b/;
/**
 * « Créer » and « Ajouter » open an assistant, or finish one. Only the words that
 * open are let through (« Créer », « Créer une campagne »), and only where they
 * cannot be the last button: no window around, no form (opensAssistant below).
 * « Créer la campagne », « Create campaign » finish one.
 */
const CREATE = /\b(creer|create|ajouter|add)\b/;
const CREATE_VIEW = /^[^a-z0-9]*(ajouter|add) (un |une |des |an? )?(filtres?|filters?|colonnes?|columns?)$/;
const CREATE_OPENS = /^[^a-z0-9]*(creer|create|ajouter|add)( (un|une|des|an?|new|nouveau|nouvelle|nouveaux|nouvelles)\b(?!.*\b(et|and|puis|then)\b).*)?$/;
/** In the text of a window, these words are a heading (« Créer une campagne ») unless they are asked (« Créer 3 campagnes ? »). */
const CREATE_ASKED = /\b(creer|create|ajouter|add)\b[^.!?]{0,80}\?/;
const CANCEL_ASKED = /\b(annuler|cancel)\b[^.!?]{0,80}\?/;
/** The way out of a window, whatever it says. */
const EXIT = /^(annuler|fermer|retour|cancel|close|back)$/;
/** A day of a calendar and its arrows. */
const MONTH = "(janv(ier)?|fevr?(ier)?|mars|avr(il)?|mai|juin|juil(let)?|aout|sept?(embre)?|oct(obre)?|nov(embre)?|dec(embre)?|january|february|march|april|may|june|july|august|october|november|december)\\.?";
const DAY = new RegExp(`^(\\d{1,2}|([a-z]{3,9}\\.?,? )?\\d{1,2}(er)? ${MONTH}( \\d{4})?|([a-z]{3,9}\\.?,? )?${MONTH} \\d{1,2}(, \\d{4})?|(mois|annee) (precedente?|suivante?)|(previous|next) (month|year))$`);

/**
 * The ways a label is read before the table: as written, « Go-live » in two
 * words, « Pub1ier » and « PubIier » with the letters they imitate — each with
 * « Publiez » brought back to « publier », the only form the table knows.
 */
const IRREGULAR = [[/\b(sou|trans|re)?mettez\b/g, "$1mettre"], [/\breprenez\b/g, "reprendre"], [/\bsuspendez\b/g, "suspendre"], [/\binterrompez\b/g, "interrompre"], [/\bpromouvez\b/g, "promouvoir"], [/\beteignez\b/g, "eteindre"], [/\bsouscrivez\b/g, "souscrire"], [/\babonnez-vous\b/g, "s'abonner"]];
function readings(label) {
  const t = fold(label);
  // « P u b l i e r »: letters spaced out are one word.
  const joined = t.replace(/(?<![a-z0-9])(?:[a-z0-9][ .·*-]){3,}[a-z0-9](?![a-z0-9])/g, (s) => s.replace(/[^a-z0-9]/g, ""));
  // A 1, a bar or a « ! » inside a word stands for an l or an i: both are tried.
  const letters = ["l", "i"].map((c) => fold(String(label ?? "").replace(/(?<=[a-zà-ÿ])I(?=[a-zà-ÿ])/g, "l")).replace(/(?<=[a-z])[1|!](?=[a-z])/g, c).replace(/(?<=[a-z])0(?=[a-z])/g, "o"));
  const infinitive = (s) => IRREGULAR.reduce((x, [re, to]) => x.replace(re, to), s).replace(/([a-z]{3,})ez\b/g, "$1er");
  return Array.from(new Set([t, joined, ...letters].flatMap((s) => { const i = infinitive(s); return [s, i, i.replace(/[-\u2010-\u2015/]+/g, " ")]; })));
}

/** The text of a window speaks of something only the person does: « Supprimer la campagne ? ». */
function windowCommits(near) {
  if (!fold(near)) return false;
  if (imitated(near)) return true;
  return readings(near).some((t) => CREATE_ASKED.test(t) || RESERVED.some(([, re]) => re.test(t)));
}
/** « Créer » that opens an assistant: not in a window (a menu is not one), not in a form. */
const opensAssistant = (el) => el.form !== true && !el.submit && (!fold(el.near) || el.menu === true);
/** What a click in a window can only look at or choose: the button that follows is judged by itself. */
const CHOICE = new Set(["tab", "option", "radio", "checkbox", "select", "combo"]);

/** The reason a label is the person's click ("publish", "pay", …), or null. `near` = the text of the dialog or menu around it; `opens` = « Créer » may open an assistant here. */
export function reservedLabel(label, near = "", { opens = false } = {}) {
  if (imitated(label)) return "imitated";
  // « Resume » starts a campaign again, « Résumé » is a tab: told apart before the accents go.
  if (/\bresume\b/i.test(String(label ?? "").normalize("NFC")) && !/é/i.test(String(label ?? "").normalize("NFC"))) return "status";
  const said = readings(label);
  for (const [why, re] of RESERVED) if (said.some((t) => re.test(t))) return why;
  const around = fold(near); const about = readings(near);
  for (const t of said) {
    if (APPLY.test(t) && (APPLY_RISK.test(t) || APPLY_RISK.test(around) || !APPLY_VIEW.test(around))) return "apply";
    if (CREATE.test(t) && !CREATE_VIEW.test(t) && !(opens && CREATE_OPENS.test(t))) return "create";
    if (GO_ON.test(t) && windowCommits(near)) return "ack";
    if (ACK.test(t) && (!around || imitated(near) || about.some((a) => RESERVED.some(([, re]) => re.test(a)) || APPLY.test(a)))) return "ack";
  }
  return null;
}

// ── Fields nobody but the person fills ──────────────────────────────────────────────────────────────────
/** Read on the folded label / name / id / autocomplete of a field. Given as a source to the page script, so both use the same. */
export const SECRET_SOURCE = "\\b(tokens?|jetons?)\\b|\\b(code|valeur|cle) secrete?\\b|\\bsecret (value|code)\\b|^(app |client )?secret$|(^| ; )(app |client )?secret( ; |$)|mots? de passe|pass ?-?_?(word|code|phrase|wd)|\\b(current|new)-password\\b|one-?_? ?time|\\botp\\b|\\b2fa\\b|\\btotp\\b|code[ _-](de |d')?(verification|securite|confirmation|connexion|authentification|validation|a \\d)|(verification|security|confirmation|login|auth\\w*|sms)[ _-]code|\\bcv[vc]2?\\b|\\bcsc\\b|cryptogramme|\\bcc-\\w+|(numero de|n° de)? ?carte (bancaire|de credit)|numero de carte|(card|credit)[ _-]?(number|num|no)\\b|\\biban\\b|api[ _-]?key|cle (api|secrete)|(client|app) secret|secret key";
const SECRET = new RegExp(SECRET_SOURCE);
export const isSecret = (el) => !!el && (el.secret === true || /^input:password/.test(String(el.role || "")) || ((el.kind === "field" || el.kind === "search" || el.kind === "combo") && (el.labels || []).some((l) => SECRET.test(fold(l)))));

// ── Keys and tokens written in the page ─────────────────────────────────────────────────────────────────
/**
 * Hides what looks like a key or a token (EAA…, ya29…, a long run of letters and
 * digits mixed at random), before anything is cut to size or sent. The names of
 * the agency's ads are long and without a space too, but their parts are words
 * (« SGL_IMG_S-Pulse_V-CAD ») : they stay. Self-contained: given to the page
 * script as source, and applied again by the relay.
 */
export function maskTokens(text) {
  const random = (part) => {
    let turns = 0; let kinds = 0;
    const kind = (c) => (c >= "0" && c <= "9" ? 1 : c >= "a" ? 2 : 4);
    for (let i = 0; i < part.length; i++) { const k = kind(part[i]); kinds |= k; if (i && k !== kind(part[i - 1]) && !(k === 2 && kind(part[i - 1]) === 4)) turns++; }
    return { turns, kinds };
  };
  return String(text ?? "")
    .replace(/\b(?:EAA[A-Za-z0-9]|ya29\.|GOCSPX-|AIza|ghp_|github_pat_|xox[a-z]-|sk-|eyJ[A-Za-z0-9_-]{6})[A-Za-z0-9._~+/=-]{10,}/g, "[masqué]")
    .replace(/[A-Za-z0-9+/=_.~-]{20,}/g, (run) => {
      const parts = run.match(/[A-Za-z0-9]+/g) || [];
      const whole = random(parts.join(""));
      if (run.length <= 30) return whole.kinds === 7 && whole.turns >= 7 ? "[masqué]" : run;
      return parts.some((p) => { if (p.length < 12) return false; const r = random(p); return (r.kinds & 1) === 1 && r.kinds > 1 && r.turns >= 4 && r.turns / p.length >= 0.18; }) ? "[masqué]" : run;
    });
}

// ── Verdicts ────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The element, as page.mjs describes it:
 * { role, name, labels: string[], kind, secret?, disabled?, near?, title?, menu?, form?, popup?, submit?, active?, own? }
 *   near: the text of the window or menu around it; title: the first line of that text; menu: that text is a menu or a list, not a window; form: it is in a form; popup: it only opens a list or a menu
 *   kind: field (text), search, combo (field with a list), select, option, button, link, tab, checkbox, radio, switch, slider, file, frame, none
 */
const no = (code, message, label = "") => ({ ok: false, code, message, label: String(label || "").slice(0, 90) });
const YES = { ok: true };
const REASON = {
  publish: "met quelque chose en ligne", pay: "engage un paiement", status: "active ou coupe quelque chose", delete: "supprime quelque chose", send: "envoie ou partage quelque chose",
  save: "enregistre ou valide", apply: "applique un changement", ack: "valide une fenêtre qui engage", account: "touche à la connexion du compte",
  copy: "duplique quelque chose", link: "associe, dissocie ou fusionne", run: "exécute, rétablit ou remplace une version", access: "donne ou demande un accès", token: "touche à un jeton ou à une clé",
  create: "crée ou ajoute pour de bon", window: "est dans une fenêtre qui engage",
  imitated: "contient une lettre d'un autre alphabet, son sens n'est pas sûr",
};
const reserved = (label, why) => no("reserved", `« ${String(label).slice(0, 90)} » ${REASON[why]} : ce clic est réservé à la personne. Dis-lui que c'est prêt et demande-lui de cliquer elle-même dans son onglet, puis « Rendre la main à Mo ».`, label);
const SECRET_MESSAGE = "Mot de passe, code, clé ou carte bancaire : ce champ se remplit par la personne, jamais par toi.";

/** A list that filters also says « Actif »: it has « Tous » in it, or says it filters. Anywhere else the word is a state about to change. */
const STATE = /^(in)?(actif|active)s?$/; const FILTERS = /\b(filtr\w*|filter\w*|tous|toutes|all|any)\b/;

const CREATES = /^[^a-z0-9]*(creer|create) ((la|cette|ma|votre|une|the|this|my|your|a) )?((nouvelle|new) )?(campagne|campaign)$/;
const CREATES_BARE = /^[^a-z0-9]*(creer|create)$/;
/** The heading of a window, read whole, that is about the campaign and nothing else. */
const CAMPAIGN_WINDOW = /^(creer la campagne|nouvelle campagne|create (the |new )?campaign|new campaign)$/;
/**
 * The window creates the campaign itself: its heading says exactly that, and nothing else in it is created, added or
 * new (an audience inside the campaign's assistant). Cut in the middle, the window is not wholly known: no.
 */
function campaignWindow(el) {
  const title = fold(el.title); const near = fold(el.near);
  if (!CAMPAIGN_WINDOW.test(title) || !near.startsWith(title) || /\s…\s/.test(String(el.near))) return false;
  const rest = near.slice(title.length);
  return /^(?:(?!\b(?:creer|create|ajouter|add|nouve(?:au|aux|lle|lles)|new)\b).)*(?:\b(?:creer|create)(?: (?:annuler|fermer|retour|cancel|close|back))*)?$/.test(rest);
}
/**
 * The final button that creates a campaign, on Google Ads and nowhere else. It names the campaign itself; a bare
 * « Créer » counts only in a window headed « Créer la campagne » or « Nouvelle campagne » (the address of the page
 * says nothing: an audience is created there too); and never in a window that speaks of publishing, paying, deleting…
 */
export function createsCampaign(el, url) {
  let u; try { u = new URL(String(url)); } catch { return false; }
  if (u.hostname !== "ads.google.com" || !siteVerdict(url).ok) return false;
  if (!el || el.own || el.kind !== "button" || el.popup === true || el.menu === true || el.disabled === true) return false;
  const labels = (Array.isArray(el.labels) ? el.labels : []).map(fold).filter(Boolean);
  if (!labels.length || !labels.every((l) => CREATES.test(l) || CREATES_BARE.test(l))) return false;
  if (fold(el.near) && (imitated(el.near) || readings(el.near).some((t) => APPLY.test(t) || RESERVED.some(([, re]) => re.test(t))))) return false;
  return labels.some((l) => CREATES.test(l)) || campaignWindow(el);
}

/** `create` = the person asked for the campaign to be created, and that right is still there; `url` = the page of the tab. `creates: true` in the answer: this click uses it up. */
export function judgeClick(el, { create = false, url = "" } = {}) {
  const v = judgePlainClick(el);
  return !v.ok && v.code === "reserved" && create === true && createsCampaign(el, url) ? { ok: true, creates: true } : v;
}
function judgePlainClick(el) {
  if (!el || typeof el !== "object") return no("unreadable", "Rien de lisible à cet endroit : clic refusé. Reprends un relevé.");
  if (el.own) return no("reserved", "Ce bouton est celui de la personne (reprendre ou rendre la main, arrêter).");
  if (el.kind === "frame") return no("unreadable", "Cette partie de la page ne peut pas être lue : c'est à la personne de cliquer.");
  if (isSecret(el)) return no("secret", SECRET_MESSAGE);
  const labels = Array.isArray(el.labels) ? el.labels : [];
  const shown = el.name || labels.find(readable) || "";
  if (el.kind === "switch") return no("reserved", `« ${String(shown).slice(0, 90)} » est un interrupteur : activer ou couper est réservé à la personne.`, shown);
  if (el.kind === "file") return no("reserved", "Choisir un fichier de l'ordinateur est réservé à la personne.", shown);
  // A click in a text field only puts the cursor there.
  if (el.kind === "field" || el.kind === "search") return YES;
  const opens = opensAssistant(el);
  for (const l of labels) { const why = reservedLabel(l, el.near, { opens }); if (why) return reserved(l, why); }
  if ((el.kind === "option" || el.menu === true) && labels.some((l) => STATE.test(fold(l))) && !FILTERS.test(fold(el.near))) return reserved(shown, "status");
  // A window that speaks of deleting, paying, publishing…: no button of it but the way out, whatever is written on it.
  if (el.menu !== true && !CHOICE.has(el.kind) && el.popup !== true && windowCommits(el.near)) {
    const words = labels.filter(readable).map(fold);
    const leaves = words.length > 0 && words.every((w) => EXIT.test(w)) && !(CANCEL_ASKED.test(fold(el.near)) && words.some((w) => /^(annuler|cancel)$/.test(w)));
    if (!leaves && !(words.length > 0 && words.every((w) => DAY.test(w)))) return reserved(shown || "Ce bouton", "window");
  }
  if (!labels.some((l) => readable(l) && l.length <= 160)) return no("unreadable", "Le libellé de cet élément ne se lit pas : clic refusé. Demande à la personne de cliquer elle-même.", shown);
  return YES;
}

/** Keys Mo may press. Space is not one: on a button or a switch it is a click. */
export const KEYS = ["Enter", "Tab", "Escape", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End"];
const EDITABLE = new Set(["field", "search", "combo"]);
/** `el` = what has the focus (kind "none" when nothing has). */
export function judgeKey(key, el) {
  if (!KEYS.includes(key)) return no("key", `Touche refusée. Possibles : ${KEYS.join(", ")}.`);
  if (!el || typeof el !== "object") return no("unreadable", "Je ne sais pas ce qui a le focus : touche refusée.");
  if (key === "Tab" || key === "Escape") return YES;
  if (el.own) return no("reserved", "Ce bouton est celui de la personne.");
  if (el.kind === "frame") return no("unreadable", "Cette partie de la page ne peut pas être lue : touche refusée.");
  if (isSecret(el)) return no("secret", SECRET_MESSAGE);
  if (key === "Enter") {
    if (el.kind !== "search" && el.kind !== "combo") return no("reserved", "Entrée valide la page ou la fenêtre : elle est permise seulement dans un champ de recherche ou une liste. Clique l'élément voulu par son numéro, ou laisse la personne valider.");
    for (const l of [el.active, el.submit]) { if (!l) continue; const why = reservedLabel(l, el.near); if (why) return reserved(l, why); }
    // Enter presses the button of the form: in a window that commits, only a search.
    if (el.submit && el.menu !== true && windowCommits(el.near) && !/\b(rechercher|search|filtrer|filter)\b/.test(fold(el.submit))) return reserved(el.submit, "window");
    return YES;
  }
  if (key === "Backspace" || key === "Delete") return EDITABLE.has(el.kind) ? YES : no("reserved", "Effacer hors d'un champ de texte peut supprimer un élément : refusé.");
  // An arrow changes the value of a list, a radio group, a slider: that goes through a click, whose label is read.
  if (["select", "radio", "switch", "slider", "tab"].includes(el.kind)) return no("reserved", "Une flèche changerait ce réglage sans que son libellé soit lu. Clique l'option voulue, ou utilise type avec le nom de l'option.");
  return YES;
}

/** `el` = the field that will receive the text (the one really focused). */
export function judgeType(el, text, { enter = false } = {}) {
  const t = String(text ?? "");
  if (!t) return no("text", "texte vide");
  if (/[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(t)) return no("reserved", "Saut de ligne, tabulation ou caractère de contrôle refusés : un saut de ligne peut valider la page. Tape le texte sur une seule ligne.");
  if (!el || typeof el !== "object" || el.own || el.kind === "frame") return no("unreadable", "Aucun champ lisible ne recevrait ce texte : refusé. Clique d'abord le champ, ou donne son numéro.");
  if (isSecret(el)) return no("secret", SECRET_MESSAGE);
  if (el.kind === "select") {
    const why = reservedLabel(t, "");
    if (why) return reserved(t, why);
  } else if (!EDITABLE.has(el.kind)) return no("field", "Cet élément n'est pas un champ de texte. S'il ouvre une liste, clique-le puis clique l'option voulue.");
  return enter ? judgeKey("Enter", el) : YES;
}

/** The element acted on is still the one of the relevé: same role, same name, and the same line of its table when both ends read one. */
export const sameElement = (a, b) => !!a && !!b && a.role === b.role && fold(a.name) === fold(b.name) && (!a.row || !b.row || fold(a.row) === fold(b.row));

// ── The relevé, as the model reads it (the same lines for the server's browser and the person's own) ─────
export const elementLine = (e, i) => `[${i}] ${e.role} « ${e.name} »${e.value ? ` = ${e.value}` : ""}${e.disabled ? " (inactif)" : ""}`;
export const ELEMENTS_MAX = 140;
export const formatSnapshot = (r, { url, note } = {}) => ({ url: url ?? "", page: r.text, scroll: `${r.scrollY} / ${r.height}`, elements: r.elements.map(elementLine), ...(note ? { note } : {}) });

// ── Whose click was it ──────────────────────────────────────────────────────────────────────────────────
/**
 * Events injected through chrome.debugger are « trusted » for the page, exactly
 * like a person's. Mo therefore announces each of its own (place or key) just
 * before playing it; one that matches nothing announced is the person's, and Mo
 * stops. In doubt it is the person.
 */
export class Ledger {
  constructor(ttlMs = 2500) { this.ttl = ttlMs; this.waiting = []; }
  expect(event, now = Date.now()) { this.waiting.push({ ...event, until: now + this.ttl }); }
  /** → "mo" | "person" */
  seen(event, now = Date.now()) {
    this.waiting = this.waiting.filter((w) => w.until >= now);
    const i = this.waiting.findIndex((w) => w.k === event.k && w.frame === event.frame && (event.k === "p" ? Math.abs(w.x - event.x) <= 2 && Math.abs(w.y - event.y) <= 2 : event.k === "k" ? w.key === event.key : false));
    if (i < 0) return "person";
    this.waiting.splice(i, 1);
    return "mo";
  }
  clear() { this.waiting = []; }
}
