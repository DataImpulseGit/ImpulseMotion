/**
 * The orders of the fast loop (server/pilot-loop.mjs), one per line, read while
 * the model is still writing: a line counts the moment its newline arrives.
 *
 *   click #12 · type #7 "50" · press Enter · scroll 0 600 · wait 300 · open "ads.google.com/aw/campaigns"
 *   say "…" · done "…" · image (see the screen next time) · tools "…" (not a job for this page)
 *
 * Nothing but the model's own text is ever read here, and reading grants
 * nothing: each order still goes through the table of refusals on both sides
 * (extension/rules.mjs). Pure, no I/O.
 *
 * The line grammar, the incremental reader and their lenience (bullets, code
 * fences, smart quotes, `click(#12)`) are ported to JavaScript from Freefall,
 * src/freefall/commands.py — https://github.com/walidboulanouar/freefall
 *   MIT License, Copyright (c) 2026 Freefall contributors
 *   Full notice: server/third-party/freefall-LICENSE
 */
import { KEYS } from "../extension/rules.mjs";

export const MAX_ORDERS = 6;
export const WAIT_MAX_MS = 3000;
const TEXT_MAX = 2000; const SAY_MAX = 300; const LINE_MAX = 4000;
const VERBS = new Set(["click", "type", "press", "scroll", "wait", "open", "say", "done", "image", "tools"]);
const ALIASES = { tap: "click", select: "click", write: "type", fill: "type", key: "press", keypress: "press", sleep: "wait", goto: "open", finish: "done", screenshot: "image" };
const KEY_ALIASES = { return: "Enter", esc: "Escape", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", del: "Delete" };
const keyOf = (t) => KEYS.find((k) => k.toLowerCase() === t.toLowerCase()) ?? KEY_ALIASES[t.toLowerCase()] ?? null;

const CLOSES = { '"': '"”', "'": "'’", "“": '”"', "„": '”"', "‘": "’'", "«": "»" };
/** → the text between its quotes, escapes read; null when the quotes do not close. One met inside (« la campagne "Noël" ») is text: only the last character closes. */
function quoted(s) {
  const t = s.trim(); const ends = Object.hasOwn(CLOSES, t[0] ?? "") ? CLOSES[t[0]] : null;
  if (!ends || t.length < 2) return null;
  let out = "";
  for (let i = 1; i < t.length; i++) {
    if (t[i] === "\\" && i + 1 < t.length) { const n = t[++i]; out += n === "n" ? "\n" : n === "t" ? "\t" : n === '"' || n === "'" || n === "\\" ? n : `\\${n}`; continue; }
    if (i === t.length - 1) return ends.includes(t[i]) ? (t[0] === "«" ? out.trim() : out) : null;
    out += t[i];
  }
  return null;
}
const strip = (line) => {
  let s = line.trim().replace(/^(?:[-*•>]+\s+|\d+[.)]\s+|`+)/, "").replace(/`+$/, "").trim();
  const call = /^([A-Za-z_]+)\((.*)\)\s*;?$/.exec(s);
  if (call) s = `${call[1]} ${call[2]}`;
  return s;
};

/**
 * One line → { verb, … } · { rejected: reason } · null (blank, prose).
 * The word before something shaped like an argument (#4, a text, a number) is
 * meant as an order: unknown, it is refused, not taken for a sentence.
 */
export function parseLine(line) {
  if (line.length > LINE_MAX) return { rejected: "ligne trop longue" };
  const s = strip(line);
  const m = /^([A-Za-z_]+)(?![\p{L}'])\s*:?\s*([^]*)$/u.exec(s);
  if (!m) return null;
  const said = m[1].toLowerCase(); const verb = Object.hasOwn(ALIASES, said) ? ALIASES[said] : said; const rest = m[2].trim();
  if (!VERBS.has(verb)) return /^(#\d+\b|["'“„«]|-?\d+([\s,]+-?\d+)*$)/.test(rest) ? { rejected: `ordre inconnu : ${said.slice(0, 20)}` } : null;
  const prose = /^[A-Z]/.test(m[1]) && !/^[#"'“„«\d-]/.test(rest) && verb !== "press";
  if (prose && rest) return null;
  const bad = (reason) => ({ rejected: reason });
  switch (verb) {
    case "click": {
      const t = /^#(\d{1,6})$/.exec(rest);
      return t ? { verb, n: Number(t[1]) } : bad("click demande un seul numéro : click #12");
    }
    case "type": {
      const t = /^#(\d{1,6})\s*[:,=]?\s*([^]*)$/.exec(rest);
      if (!t) return bad('type demande un numéro et un texte : type #7 "50"');
      const text = quoted(t[2]);
      if (text === null) return bad('le texte de type va entre guillemets fermés : type #7 "50"');
      return text && text.length <= TEXT_MAX ? { verb, n: Number(t[1]), text } : bad("texte vide ou trop long");
    }
    case "press": {
      const key = keyOf(rest.replace(/^["']|["']$/g, ""));
      return key ? { verb, key } : /^[A-Z]/.test(m[1]) && /\s/.test(rest) ? null : bad(`touche inconnue. Possibles : ${KEYS.join(", ")}`);
    }
    case "scroll": {
      const n = rest.split(/[\s,]+/).filter(Boolean);
      if (!n.length || n.length > 2 || n.some((v) => !/^-?\d{1,5}$/.test(v))) return bad("scroll demande DX DY : scroll 0 600");
      return { verb, dx: n.length === 2 ? Number(n[0]) : 0, dy: Number(n.at(-1)) };
    }
    case "wait": return /^\d{1,5}$/.test(rest) ? { verb, ms: Math.min(WAIT_MAX_MS, Number(rest)) } : bad("wait demande des millisecondes : wait 300");
    case "open": { const url = quoted(rest) ?? (/^\S+$/.test(rest) ? rest : null); return url ? { verb, url } : bad('open demande une adresse : open "ads.google.com"'); }
    case "image": return rest ? null : { verb };
    default: {
      const text = quoted(rest);
      if (text === null) return rest && !/^["'“„«‘]/.test(rest) ? null : bad(`${verb} demande un texte entre guillemets fermés`);
      return { verb, text: text.replace(/\s+/g, " ").trim().slice(0, SAY_MAX) };
    }
  }
}

/** Fed with the text as it streams; gives back each order as soon as its line is whole. */
export class LineReader {
  constructor({ max = MAX_ORDERS } = {}) { this.max = max; this.buffer = ""; this.count = 0; this.over = false; this.dropped = 0; this.prose = 0; }
  /** @param {string} chunk → orders and refusals, in order */
  feed(chunk) {
    this.buffer += chunk;
    const lines = this.buffer.split(/\r?\n/);
    this.buffer = lines.pop() ?? "";
    // A « \r » cut from its « \n » stays with the rest.
    return lines.flatMap((l) => this.line(l));
  }
  /** The message ended by itself: its last line counts, if it is whole. A message cut short must not come here. */
  flush() { const l = this.buffer; this.buffer = ""; return l.trim() ? this.line(l) : []; }
  line(raw) {
    if (!raw.trim()) return [];
    const text = raw.trim().startsWith("```") ? raw.trim().replace(/^`+[a-z]*(?=\s*$)|^`+/i, "") : raw;
    const p = text.trim() ? parseLine(text) : null;
    if (!p) { if (text.trim()) this.prose++; return []; }
    // After a refused line or a « done », the rest was written for a situation that does not exist.
    if (this.over || this.count >= this.max) { this.dropped++; return []; }
    this.count++;
    if (p.rejected || p.verb === "done" || p.verb === "tools") this.over = true;
    return [p];
  }
}
