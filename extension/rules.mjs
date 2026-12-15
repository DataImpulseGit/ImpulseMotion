/**
 * « Mon Chrome »: what Mo may do in the person's own tab. Pure, no dependency,
 * and ONE file for both ends: the extension applies it next to the page
 * (driver.mjs), the relay applies it again before sending anything
 * (server/bridge.mjs). Neither trusts the other, neither trusts the model.
 *
 * The principle: Mo prepares, the person commits. Anything that publishes, pays,
 * switches on or off, deletes, sends or saves is the person's click. A label
 * that cannot be read is refused: in doubt, it is the person who clicks.
 */

export const PROTOCOL = 1;
/** Nobody did anything for this long: the sharing ends (extension and relay). */
export const IDLE_MS = 20 * 60_000;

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
const MAIL_PATH = /\/inbox|\/messages|messenger/i;

/** → { ok: true, name } or { ok: false, why: "site" | "login" | "money" | "mail" } */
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
  mail: "Page de messagerie : Mo n'y voit rien et n'y fait rien.",
};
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
  ["status", /\b(re|des)?activer\b|\b(re|de)?activate\b|\b(en|dis)abled?\b|\b(rendre|passer) (en |a )?(in)?acti(f|ve)s?\b|\bmake( (it|this|them|all|ads?|campaigns?))? (in)?active\b|\b(turn|switch) (on|off)\b|\b(mettre|mets) en (pause|veille)\b|\b(un)?pause\b|\bpauser\b|\bpaused\b|\breprendre\b|\bcouper\b|\barreter\b|\bstop(per)?\b|\beteindre\b|\ballumer\b|\bsuspend(re)?\b|\binterrompre\b|\bdemarrer\b|^start( (now|campaign|ads?))?$|^(des)?activee?s?$|^en (pause|veille)$|^(on|off)$/],
  ["delete", /\bsupprim\w*|\bsuppression\b|\bdelete\b|\bremove\b|\bretirer\b|\beffacer\b|\barchiver?\b|\bdiscard\b|\babandonner\b|\b(ignorer|annuler) (les|mes|toutes les) modifications\b/],
  ["send", /\benvoyer\b|\bsend\b|\bsubmit\b|\bsoumettre\b|\btransmettre\b|\binviter?\b|\bpartager\b|^share\b|\bshare (with|access|link)\b|\b(donner|accorder) (l'|un )?acces\b|\bgrant access\b|\badd people\b|\bajouter (des|une) personnes?\b/],
  ["save", /\benregistrer\b|\bsav(e|ing)\b|\bsauv(er|egarder)\b|\bvalider\b|\bvalidate\b|\bconfirm(er)?\b|\bmettre a jour\b|^update\b|\bimport(er)?\b|^coller\b|^paste\b|\baccept(er|e)?\b|\b(i )?agree\b/],
  ["account", /\b(se )?(de)?connecter\b|\blog ?(in|out)\b|\bsign ?(in|out|up)\b/],
];
const APPLY = /\bappliquer\b|\bapply\b/;
/** « Appliquer » closes a date picker or a filter; anywhere else it applies a recommendation or a change. */
const APPLY_VIEW = /\b(dates?|calendrier|calendar|periode|period|filtres?|filters?|colonnes?|columns?|derniers? jours|last \d+ days|comparer|compare)\b/;
const APPLY_RISK = /recommand|recommend|budget|encher|\bbid|\btou(t|s|tes)\b|\ball\b|optimi/;
const ACK = /^(ok|okay|oui|yes|d'accord|compris|got it|terminer|termine|done|finish|finaliser)$/;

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

/** The reason a label is the person's click ("publish", "pay", …), or null. `near` = the text of the dialog or menu around it. */
export function reservedLabel(label, near = "") {
  if (imitated(label)) return "imitated";
  // « Resume » starts a campaign again, « Résumé » is a tab: told apart before the accents go.
  if (/\bresume\b/i.test(String(label ?? "").normalize("NFC")) && !/é/i.test(String(label ?? "").normalize("NFC"))) return "status";
  const said = readings(label);
  for (const [why, re] of RESERVED) if (said.some((t) => re.test(t))) return why;
  const around = fold(near); const about = readings(near);
  for (const t of said) {
    if (APPLY.test(t) && (APPLY_RISK.test(t) || APPLY_RISK.test(around) || !APPLY_VIEW.test(around))) return "apply";
    if (ACK.test(t) && (!around || imitated(near) || about.some((a) => RESERVED.some(([, re]) => re.test(a)) || APPLY.test(a)))) return "ack";
  }
  return null;
}

// ── Fields nobody but the person fills ──────────────────────────────────────────────────────────────────
/** Read on the folded label / name / id / autocomplete of a field. Given as a source to the page script, so both use the same. */
export const SECRET_SOURCE = "mots? de passe|pass ?-?_?(word|code|phrase|wd)|\\b(current|new)-password\\b|one-?_? ?time|\\botp\\b|\\b2fa\\b|\\btotp\\b|code[ _-](de |d')?(verification|securite|confirmation|connexion|authentification|validation|a \\d)|(verification|security|confirmation|login|auth\\w*|sms)[ _-]code|\\bcv[vc]2?\\b|\\bcsc\\b|cryptogramme|\\bcc-\\w+|(numero de|n° de)? ?carte (bancaire|de credit)|numero de carte|(card|credit)[ _-]?(number|num|no)\\b|\\biban\\b|api[ _-]?key|cle (api|secrete)|(client|app) secret|secret key";
const SECRET = new RegExp(SECRET_SOURCE);
export const isSecret = (el) => !!el && (el.secret === true || /^input:password/.test(String(el.role || "")) || ((el.kind === "field" || el.kind === "search" || el.kind === "combo") && (el.labels || []).some((l) => SECRET.test(fold(l)))));

// ── Verdicts ────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The element, as page.mjs describes it:
 * { role, name, labels: string[], kind, secret?, disabled?, near?, submit?, active?, own? }
 *   kind: field (text), search, combo (field with a list), select, option, button, link, tab, checkbox, radio, switch, slider, file, frame, none
 */
const no = (code, message, label = "") => ({ ok: false, code, message, label: String(label || "").slice(0, 90) });
const YES = { ok: true };
const REASON = {
  publish: "met quelque chose en ligne", pay: "engage un paiement", status: "active ou coupe quelque chose", delete: "supprime quelque chose", send: "envoie ou partage quelque chose",
  save: "enregistre ou valide", apply: "applique un changement", ack: "valide une fenêtre qui engage", account: "touche à la connexion du compte",
  imitated: "contient une lettre d'un autre alphabet, son sens n'est pas sûr",
};
const reserved = (label, why) => no("reserved", `« ${String(label).slice(0, 90)} » ${REASON[why]} : ce clic est réservé à la personne. Dis-lui que c'est prêt et demande-lui de cliquer elle-même dans son onglet, puis « Rendre la main à Mo ».`, label);
const SECRET_MESSAGE = "Mot de passe, code, clé ou carte bancaire : ce champ se remplit par la personne, jamais par toi.";

export function judgeClick(el) {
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
  for (const l of labels) { const why = reservedLabel(l, el.near); if (why) return reserved(l, why); }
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
