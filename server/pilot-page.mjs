/**
 * What the model of the fast loop reads of the page, and what « c'est fait » is
 * checked against. Pure, no I/O.
 *
 * Each element keeps ONE number for as long as it is in the page (the extension
 * gives it a lasting key), so the whole relevé goes once and only what changed
 * goes after. Everything that comes from the page is put on one line, without
 * quotes or line breaks: a label can look like an order, never like a line of ours.
 */
import { fold } from "../extension/rules.mjs";

const flat = (t, max) => String(t ?? "").replace(/[\s\u0085\u2028\u2029]+/g, " ").replace(/["“”„«»`]/g, "'").trim().slice(0, max);
const lineOf = (n, e) => `#${n} ${flat(e.role, 30)} « ${flat(e.name, 90)} »${e.row && fold(e.row) !== fold(e.name) ? ` [ligne ${flat(e.row, 60)}]` : ""}${e.value ? ` = « ${flat(e.value, 90)} »` : ""}${e.disabled ? " (inactif)" : ""}`;

export class PageText {
  constructor() { this.numbers = new Map(); this.byNumber = new Map(); this.next = 1; this.sent = new Map(); this.sentText = ""; this.sentUrl = ""; this.seen = ""; }
  /** A new relevé takes the place of the former: only its elements can be aimed at. */
  take(look) {
    this.look = look; this.byNumber = new Map();
    for (const e of look.elements) {
      let n = this.numbers.get(e.key);
      if (!n) { n = this.next++; this.numbers.set(e.key, n); }
      this.byNumber.set(n, e);
    }
    this.seen = `${this.seen} ${look.text} ${look.scrollY ?? ""} ${look.height ?? ""} ${look.elements.map((e) => `${e.name} ${e.value ?? ""} ${e.row ?? ""}`).join(" ")}`.slice(-40_000);
  }
  get(n) { return this.byNumber.get(n) ?? null; }
  byKey(key) { return this.look?.elements.find((e) => e.key === key) ?? null; }
  /** A new request: what was seen before no longer proves anything, and the relevé goes whole. */
  restart() { this.whole(); this.seen = ""; }
  /** What is on screen, to tell whether it moved between two relevés. */
  mark() { return this.look ? JSON.stringify([this.look.url, this.look.text, this.look.scrollY, this.look.elements.map((e) => [e.key, e.name, e.value])]) : ""; }
  /** Somebody reads who saw nothing yet (new session, stronger model): the relevé goes whole, what was seen still counts. */
  whole() { this.sent = new Map(); this.sentText = ""; this.sentUrl = ""; }

  /** The whole relevé the first time, then the differences; whole again when most of it is new. */
  render() {
    const lines = new Map(Array.from(this.byNumber, ([n, e]) => [n, lineOf(n, e)]));
    const { url, text, scrollY = 0, height = 0, note = "" } = this.look;
    const changed = Array.from(lines).filter(([n, l]) => this.sent.get(n) !== l); const gone = Array.from(this.sent.keys()).filter((n) => !lines.has(n));
    const whole = !this.sent.size || url !== this.sentUrl || changed.length > lines.size * 0.6;
    const body = flat(text, whole ? 1200 : 700);
    const out = [`Page : ${flat(url, 200)}${height ? ` (défilement ${scrollY} sur ${height})` : ""}`];
    if (note) out.push(flat(note, 300));
    if (whole || body !== flat(this.sentText, 700)) out.push(`Texte : ${body}`);
    if (whole) out.push("Éléments :", ...(lines.size ? lines.values() : ["(aucun élément lisible)"]));
    else if (changed.length || gone.length) { if (changed.length) out.push("Nouveau ou changé :", ...changed.map(([, l]) => l)); if (gone.length) out.push(`Disparus : ${gone.map((n) => `#${n}`).join(" ")}`); } else out.push("Éléments : rien n'a changé.");
    this.sent = lines; this.sentText = text; this.sentUrl = url;
    return out.join("\n");
  }
}

/** « 1 234,50 € » → 1234.5; null when it is not just a number and its unit. A text with words is compared as a text. */
export function amountOf(t) {
  const s = String(t ?? "").replace(/[\s\u00a0\u202f'’]/g, "").replace(/^(€|\$|£|EUR|USD|GBP|CHF)|(€|\$|£|%|EUR|USD|GBP|CHF)$/gi, "");
  if (!/^[+-]?\d[\d.,]*$/.test(s)) return null;
  const last = Math.max(s.lastIndexOf(","), s.lastIndexOf(".")); const decimals = last < 0 ? 0 : s.length - last - 1;
  const both = s.includes(",") && s.includes("."); const several = (s.match(/[.,]/g) ?? []).length > 1;
  // « 1,500 »: thousands or decimals, the page alone knows. Read as neither, so it never passes for another amount.
  if (last >= 0 && decimals === 3 && !both && !several) return null;
  const whole = last < 0 || (several && !both) ? s.replace(/[.,]/g, "") : `${s.slice(0, last).replace(/[.,]/g, "")}.${s.slice(last + 1)}`;
  const n = Number(whole);
  return Number.isFinite(n) ? n : null;
}
/** The field shows what was typed, as a person would judge it: same words, or the same amount written its own way. */
export function sameValue(shown, typed) {
  const a = fold(shown), b = fold(typed);
  if (a === b) return true;
  const x = amountOf(shown), y = amountOf(typed);
  if (x !== null && y !== null) return x === y;
  // The relevé cuts a long value.
  return a.length >= 60 && b.startsWith(a);
}
/** Every number of `text` was read on the page (or is in `also`, what was typed there), however each writes it. → the first one that was not, or null */
export function unseenNumber(text, seen, also = "") {
  const digits = (t) => new Set((String(t).replace(/(\d)[\s\u00a0\u202f](?=\d{3}(?!\d))/g, "$1").match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => String(amountOf(n) ?? n)));
  const known = new Set([...digits(seen), ...digits(also)]);
  for (const n of digits(text)) if (!known.has(n)) return n;
  return null;
}

/**
 * Words that change nothing to a request, taken out only where they cannot be a name: at the very head, or at the
 * very end behind a comma. « sur la campagne Merci » is a campaign, and so may be « sur la campagne, merci »: behind
 * a word that calls for a name they stay, the early turn is thrown away and the request starts again.
 */
const COURTESY = "(?:s'il (?:te|vous) plait|stp|svp|merci(?: bien| beaucoup)?)";
const HEAD = new RegExp(`^(?:(?:mo|euh+|heu+|s'il (?:te|vous) plait|stp|svp)(?![\\p{L}\\d'-])[\\s,.!…]*)+`, "u"); const TAIL = new RegExp(`(?<before>[\\p{L}\\d€%$£]+)["»)]*\\s*,\\s*${COURTESY}[\\s.!…]*$`, "u");
const CALLS_NAME = /^(?:campagnes?|annonces?|pubs?|publicites?|ensembles?|groupes?|audiences?|comptes?|clients?|marques?|produits?|titres?|noms?|textes?|descriptions?|libelles?|mots?|cles?|onglets?|pages?|fichiers?|en|sur|dans|par|pour|avec|a|de|du|des|d|le|la|les|l|un|une|et|ou|appelle[ers]?|nommee?s?|nomme[rz]?|renomme[rz]?|ecri[st]|tape[rz]?)$/;
const courtesy = (t) => { const s = t.replace(HEAD, ""); const m = TAIL.exec(s); return m && !CALLS_NAME.test(m.groups.before) ? s.slice(0, m.index + m.groups.before.length) : s; };
/** « 1,5 » and « 1.5 » are one amount; « 1,500 » and « 1.500 » may not be, they stay as written. */
const numeral = (w) => (/\d/.test(w) ? `${amountOf(w) === null ? w : w.replace(/,/g, ".")}=${amountOf(w)}` : w);
/** « - 10 % » is « -10 % », and neither is « 10 % ». */
const tokens = (t) => courtesy(fold(String(t ?? "").slice(0, 2000))).replace(/([+-])\s+(?=\d)/g, "$1").replace(/€/g, " euros ").replace(/%/g, " pourcent ").match(/[+-]?\d+(?:[.,]\d+)*|\p{L}+|[^\s\p{L}\d.,;:!…"'’«»()-]/gu)?.map(numeral) ?? [];
/**
 * The sentence heard in the end asks for exactly what was started early: same
 * words, same order, punctuation aside and courtesy where it can be nothing else. An amount, a name, a « pas »,
 * a question mark, one word more: not the same. In doubt, not the same.
 */
export function sameRequest(early, final) {
  const a = tokens(early), b = tokens(final);
  return a.length > 0 && a.length === b.length && a.every((w, i) => w === b[i]);
}
