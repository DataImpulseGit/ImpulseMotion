/**
 * Which conversation of Mo a sentence belongs to, read from its words alone.
 *
 * Each tool belt (lib/mo/turn.ts) has its OWN relay session, and a resumed
 * session receives only the new message: an answer (« plutôt conversions »)
 * sent to another belt than the one that asked reaches somebody who never saw
 * the question. Two guards, both fed by the board's thread:
 *   - previousTurn + isReply: an answer or a short follow-up stays on the belt
 *     of the turn before; a complete request keeps the belt its words call for;
 *   - missedTurns: whatever was said on the board since a belt last answered
 *     travels with the message, so a wrong guess costs time, never the thread.
 * Pure, no database.
 */

import { readConsent, type ConsentAct } from "@/lib/mo/consent";
import { modelHistory, parseMoAnswer, type MoBelt, type MoChatMessage, type MoMessage } from "@/lib/mo/model";

const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[’]/g, "'").toLowerCase();

// ── The words ───────────────────────────────────────────────────────────────────────────────────────────
/** What Mo has tools of its own for, whatever the verb: créas, HQ, Drive, exports, reports, competitors… */
const ELSEWHERE = /\b(creas?|creatives?|creations?|hq|skills?|memoire de l'agence|drive|sheets?|slides|excel|tableur|notion|gmail|agenda|calendrier partage|magento|monthly|rapports?|recap|bilan|playbook|cockpit|concurrents?|ad library|bibliotheque publicitaire|fabrique|internet|chiffres|kpis?|insights?|ga4|python)\b|\b(genere|decline)\w*\b|\bfais(-| )(moi )?(un|le) (tableau|graphique|point|resume)\b/;
const PERIOD = /\b(hier|aujourd'hui|mois dernier|semaine derniere|cette semaine|ce mois|cette annee|\d+ derniers jours)\b/;
/** Figures and diagnoses: another tool, unless the sentence says to change something (« mets le ROAS cible à 4 »). */
const METRIC = /\b(roas|cpa|cpc|cpm|ctr|cpl|depenses?|depensee?s?|ventes|conversions|impressions|clics|chiffre d'affaires|ca|perfs?|performances?|performent|resultats?|combien|compare[rz]?|evolution|tendance|top \d*|classement|analyse[rz]?|en direct|temps reel|trafic|sessions?|frequence|google ads|tiktok|commandes?|entrepot)\b/;
/** Something to do in a page. */
const HANDLING = /\b(mets|met|mettre|change[rz]?|modifie[rz]?|corrige[rz]?|remplace[rz]?|choisi[srt]|choisir|selectionne[rz]?|coche[rz]?|decoche[rz]?|clique[rz]?|appuie|tape[rz]?|ecri[st]|ecrire|rempli[srt]|remplir|renseigne[rz]?|ajoute[rz]?|enleve[rz]?|retire[rz]?|vide|efface[rz]?|duplique[rz]?|cree[rz]?|renomme[rz]?|baisse[rz]?|augmente[rz]?|monte|remonte|descends?|defile|scrolle?|ouvre|ferme|va|reviens|retourne|passe|continue[rz]?|reprends?|recommence|cherche|filtre[rz]?|trie[rz]?)\b/;
const IN_TAB = /\b(onglet|(cette|la) page|(ce|le) champ|(ce|le) bouton|je te (rends|redonne|laisse) la main)\b/;
/** « Vise les conversions », « maximise les clics »: a setting, said with a word that is elsewhere a figure. */
const AIMING = /\b(vise[sz]?|maximise[sz]?|minimise[sz]?|privilegie[sz]?|optimise[sz]? (pour|sur))\b|^ciblez?\b/;
/** « La campagne trafic », « l'objectif ventes »: the word names an objective there, not a figure. */
const OBJECTIVE = /\b(campagnes?|ensembles?|annonces?|objectif|optimisation)( (de|pour|sur|le|la|les))* (ventes|conversions|trafic|clics|impressions|resultats|performances?)\b/g;
/** « Une création publicitaire », « la créa » : in the platforms' own forms, an annonce. */
const AD_CREATION = /\bcreations? publicitaires?\b/;
const THE_CREA = /\b(la|cette|une) (crea|creation)\b/;
const ASKING = /\b(quels?|quelles?|qu'est|qu'en|est-ce|comment|pourquoi|combien|qui|ou en)\b/;
const TELLING = /\b(montre|affiche|donne|dis|explique|fais|trouve|liste|resume|envoie|partage|publie|prepare|lance|compare|analyse|genere|decline|regarde|verifie|raconte)\w*\b/;
/** Subjects that make a complete request once they say whose they are (« la persona de Naturalia »). */
const SUBJECT = /\b(persona|strategie|historique|contexte|brief|objectifs)\b/;

const withoutObjective = (t: string) => (PERIOD.test(t) ? t : t.replace(OBJECTIVE, " "));
/** A request that stands by itself: a figure, a subject or a tool, with whose, when, or a question. */
function complete(t: string): boolean {
  const rest = withoutObjective(t);
  const topic = Math.min(...[METRIC, ELSEWHERE, SUBJECT].map((re) => rest.search(re)).filter((i) => i >= 0));
  if (topic === Infinity) return false;
  // Whose comes after the subject: « les ventes de Naturalia », not « pour les ventes ».
  return PERIOD.test(rest) || ASKING.test(rest) || /\?/.test(rest) || /\b(en direct|temps reel)\b|\s(de|du|des|chez|pour)\s|\sd'/.test(rest.slice(topic));
}

// ── The shared tab ──────────────────────────────────────────────────────────────────────────────────────
/** The sentence names the tab itself, or gives it back: nothing else counts then. */
export const namesTab = (message: string): boolean => IN_TAB.test(plain(message));
/**
 * A tab is shared and the person talks: an ordinary sentence is about that tab
 * (« change le texte principal », « descends un peu »). Only what plainly
 * belongs elsewhere keeps its fast belt. When unsure, the tab: its belt also
 * has Mo's own tools, whereas the others cannot see the tab at all.
 * `inTab`: the turn before was already about the tab.
 */
export function aboutSharedTab(message: string, inTab = false): boolean {
  const t = plain(message);
  if (ELSEWHERE.test(t)) return HANDLING.test(t) && (AD_CREATION.test(t) || (inTab && THE_CREA.test(t)));
  const rest = withoutObjective(t);
  return IN_TAB.test(t) || HANDLING.test(t) || AIMING.test(t) || !(METRIC.test(rest) || PERIOD.test(rest));
}

// ── The turn before ─────────────────────────────────────────────────────────────────────────────────────
export interface PreviousTurn {
  belt: MoBelt;
  /** Mo is waiting for something: it asked a question, or prepared something to agree to. */
  waiting: boolean;
  /** The chips of its question. */
  options: string[];
}
/** Past this, a short sentence starts something new (same delay as an agreement, lib/mo/consent.ts). */
const FRESH_MS = 30 * 60_000;
const AWAITS = /\?(?=\s|[»")*]|$)|\b(confirme[rsz]?|dis-moi|precise|indique|choisis|c'est pret|tout est pret|est prete?s?|clique toi-meme)\b/;

/** The last turn of the board, if it is recent. A turn without a belt was answered by Mo's own tools (quick path): « mo ». */
export function previousTurn(messages: MoMessage[], now = Date.now()): PreviousTurn | null {
  const thread = modelHistory(messages);
  const asked = thread.findLastIndex((m) => m.role === "user");
  if (asked < 0) return null;
  const answer = thread.slice(asked + 1).at(-1);
  if (!(now - Date.parse((answer ?? thread[asked]).at) < FRESH_MS)) return null;
  const ask = answer ? parseMoAnswer(answer.content).ask : undefined;
  return { belt: thread[asked].belt ?? "mo", waiting: !!ask || (!!answer && AWAITS.test(plain(said(answer)).slice(-400))), options: ask?.options ?? [] };
}

const ACTS: readonly ConsentAct[] = ["hq_write", "meta_publish", "factory_generate", "factory_publish"];
const CANCEL = /^((mo|non|oui|bon|euh|finalement),? )*(annule|laisse tomber|oublie|abandonne)\b/;
const YES_NO = /^((mo|euh|bon|alors),? )*(oui|ouais|ok|okay|d'accord|non|nan|pas)\b/;
/** « Et pour La Fourche ? », « plutôt conversions », « pourquoi ? »: says nothing without the turn before. */
const ELLIPTIC = /^((mo|euh|bon|ok|oui|non),? )*(et (pour|avec|sur|chez|en|si|sans|celui|celle|les autres)|plutot|pareil|idem|la meme|le meme|pourquoi(?=[ ?]*$)|comment ca|laquelle|lequel)\b/;
/** One of the things Mo just listed. */
const PICK = /\b(premiere?|deuxieme|second|seconde|troisieme|quatrieme|derniere?|les deux|les trois|tous|toutes|aucune?|celui|celle|ceux|l'une?|l'autre)\b/;

/** Is this an answer to, or the short continuation of, the turn before? */
export function isReply(message: string, before: PreviousTurn, opts: { tabShared?: boolean } = {}): boolean {
  const t = plain(message).trim().replace(/[.!\s]+$/, "");
  const words = t.split(/[\s,;:]+/).filter((w) => /[a-z0-9]/.test(w)).length;
  if (!words) return false;
  if (before.options.some((o) => plain(o).trim() === t)) return true;
  // An agreement that names its act, or a refusal, bears on what was prepared: only that session knows it.
  if ((words <= 5 && CANCEL.test(t)) || (/\b(confirme|publie|genere|enregistre|ecris|ajoute)/.test(t) && ACTS.some((act) => readConsent({ content: message, via: "text" }, act).ok))) return true;
  if (/^(oui|ouais|non|nan|ok|okay|d'accord)$/.test(t)) return true;
  if (complete(t)) return false;
  const ordering = HANDLING.test(t) || AIMING.test(t) || TELLING.test(t);
  if (!ordering && words <= 8 && ELLIPTIC.test(t)) return true;
  // « C'est bon », « vas-y »: an answer when Mo waits; otherwise the tab is being given back.
  if (before.waiting && (YES_NO.test(t) || /^(c'est (bon|ok|ca)|vas-y|allez-y|go|je valide|valide|parfait)\b/.test(t) || (words <= 6 && PICK.test(t)))) return true;
  const bare = !ordering && !ASKING.test(t) && words <= 6 && (!t.includes("?") || words <= 2);
  return bare && (before.waiting || (before.belt === "browser" && opts.tabShared === true && !ELSEWHERE.test(t)));
}

// ── What a belt did not see ─────────────────────────────────────────────────────────────────────────────
const MISSED_MAX = 8; const MISSED_CHARS = 1200;
/** What Mo said in a message of the thread, without its cards (the board's inventory travels apart). */
function said(m: MoChatMessage): string {
  if (m.role === "user") return m.content;
  const answer = parseMoAnswer(m.content);
  const prose = m.content.trim().startsWith("{") ? "" : m.content.replace(/```[\s\S]*?```/g, "").trim();
  return [prose || m.say || answer.say, answer.ask?.options.length ? `(choix proposés : ${answer.ask.options.join(" / ")})` : ""].filter(Boolean).join(" ");
}
/**
 * The exchanges of the board since this belt last answered (another belt, the
 * quick path), as a note for its resumed session; "" when it missed nothing. A
 * belt that never answered here has no session: the relay replays the history.
 */
export function missedTurns(messages: MoMessage[], belt: MoBelt): string {
  const thread = modelHistory(messages);
  const seen = thread.findLastIndex((m, i) => m.role === "user" && m.belt === belt && thread[i + 1]?.role === "assistant");
  if (seen < 0) return "";
  const missed = thread.slice(seen + 2).slice(-MISSED_MAX);
  if (!missed.length) return "";
  return `[Échangé sur ce tableau depuis ta dernière réponse ici, pour suivre la conversation :\n${missed.map((m) => `${m.role === "user" ? "La personne" : "Mo (toi)"} : ${said(m).slice(0, MISSED_CHARS)}`).join("\n")}]`;
}
