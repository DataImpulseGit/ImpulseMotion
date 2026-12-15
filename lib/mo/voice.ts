/**
 * The pure parts of Mo's voice (components/mo/use-voice.ts): the sentences of
 * a « say » still streaming (spoken one by one while the rest arrives), the
 * speech queue with barge-in (the person speaks → Mo stops), and the
 * hands-free end-point (a silence of 700 ms after speech ends the turn).
 * Client-safe, tested without a browser.
 */

/** The « say » field of a ```mo answer as far as it has streamed: its text so far, and whether its closing quote arrived. */
export function sayProgress(stream: string): { text: string; complete: boolean } | null {
  const m = stream.match(/"say"\s*:\s*"((?:[^"\\]|\\.)*)("?)/);
  if (!m) return null;
  let text = m[1];
  try { text = String(JSON.parse(`"${m[1]}"`)); } catch { /* an escape cut in half: keep the raw text */ }
  return { text, complete: m[2] === '"' };
}

/** A text split in sentences (. ! ? … or a newline), each with its trailing mark; a trailing fragment without a mark is kept last. */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  const re = /[^.!?…\n]+[.!?…]+(?=\s|$)|[^.!?…\n]+(?:\n|$)/g;
  for (const m of text.matchAll(re)) { const s = m[0].trim(); if (s) out.push(s); }
  return out;
}

/** True when the sentence ends with a mark (it is complete, it can be said now). */
export const sentenceComplete = (s: string) => /[.!?…]$/.test(s.trim());

/**
 * What can be said now of a streaming « say », given what was already said:
 * the complete sentences not yet spoken (and the last fragment too once the
 * field is complete). `spoken` = the number of sentences already handed out.
 */
export function nextSentences(progress: { text: string; complete: boolean }, spoken: number): { sentences: string[]; spoken: number } {
  const all = splitSentences(progress.text);
  // Abbreviations and decimals make false ends (« 12.5 », « vs. ») : a sentence shorter than 12 chars waits for the next one.
  const ready = progress.complete ? all : all.filter((s, i) => i < all.length - 1 || (sentenceComplete(s) && s.length >= 12));
  const sentences = ready.slice(spoken);
  return { sentences, spoken: spoken + sentences.length };
}

// ── Speech queue with barge-in ───────────────────────────────────────────────

export interface SpeechState { speaking: boolean; current: string | null; queue: string[]; /** Bumped by hush / begin: an utterance from an older generation must not start. */ generation: number }
export type SpeechEvent =
  | { type: "say"; text: string; replace?: boolean }
  | { type: "started" }
  | { type: "ended" }
  /** The person starts talking (begin) or asks for silence (Escape, stop): everything is dropped. */
  | { type: "hush" };

export const initialSpeech: SpeechState = { speaking: false, current: null, queue: [], generation: 0 };

/** Next state and what to start saying now (null when nothing). */
export function speechReduce(state: SpeechState, e: SpeechEvent): { state: SpeechState; start: string | null } {
  switch (e.type) {
    case "say": {
      const text = e.text.trim();
      if (!text) return { state, start: null };
      if (e.replace || (!state.speaking && !state.current)) return { state: { ...state, speaking: true, current: text, queue: [], generation: e.replace ? state.generation + 1 : state.generation }, start: text };
      return { state: { ...state, queue: [...state.queue, text] }, start: null };
    }
    case "started": return { state: { ...state, speaking: true }, start: null };
    case "ended": {
      const [next, ...rest] = state.queue;
      if (next) return { state: { ...state, speaking: true, current: next, queue: rest }, start: next };
      return { state: { ...state, speaking: false, current: null }, start: null };
    }
    case "hush": return { state: { speaking: false, current: null, queue: [], generation: state.generation + 1 }, start: null };
  }
}

// ── Hands-free end-point (VAD on the level meter) ───────────────────────────

export interface VadConfig { /** Level (0..1) above which the person is speaking. */ threshold: number; /** Silence after speech that ends the turn. */ silenceMs: number; /** Speech shorter than this is noise. */ minSpeechMs: number }
export const VAD_DEFAULT: VadConfig = { threshold: 0.12, silenceMs: 700, minSpeechMs: 250 };
export interface VadState { speechStart: number | null; lastVoice: number | null }
export const vadInitial: VadState = { speechStart: null, lastVoice: null };

/**
 * One tick of the level meter: « start » the first time the level crosses the
 * threshold, « end » after `silenceMs` of silence following at least
 * `minSpeechMs` of speech (« cancel » when the burst was shorter: noise), else null.
 */
export function vadStep(state: VadState, level: number, now: number, cfg: VadConfig = VAD_DEFAULT): { state: VadState; event: "start" | "end" | "cancel" | null } {
  const voice = level >= cfg.threshold;
  if (state.speechStart === null) {
    return voice ? { state: { speechStart: now, lastVoice: now }, event: "start" } : { state, event: null };
  }
  if (voice) return { state: { ...state, lastVoice: now }, event: null };
  if (now - (state.lastVoice ?? state.speechStart) < cfg.silenceMs) return { state, event: null };
  const spoke = (state.lastVoice ?? now) - state.speechStart >= cfg.minSpeechMs;
  return { state: vadInitial, event: spoke ? "end" : "cancel" };
}

// ── When Mo speaks ───────────────────────────────────────────────────────────

/** « Voix si besoin » (default) · « Toujours » · « Muet ». */
export type VoiceMode = "auto" | "always" | "muted";
export const VOICE_MODES: ReadonlyArray<{ mode: VoiceMode; label: string; hint: string }> = [
  { mode: "auto", label: "Voix si besoin", hint: "Mo parle seulement quand il n'a rien pu afficher, pour une question ou pour un échec" },
  { mode: "always", label: "Toujours", hint: "Mo dit chaque réponse" },
  { mode: "muted", label: "Muet", hint: "Mo écrit, ne parle jamais" },
];
export const voiceModeOf = (v: unknown): VoiceMode => (v === "always" || v === "muted" ? v : "auto");

/** What a sentence of Mo comes with. Nothing set = an answer in text only. */
export interface SpokenOutcome {
  /** Something the person can see: a card laid, changed or removed, a command of the board, a page opened, a verdict, a link. */
  shown?: boolean;
  question?: boolean;
  failed?: boolean;
  /** A word while waiting (« je compare… ») : written, never said. */
  waiting?: boolean;
  /** The person asked to hear it (« dis-le-moi », « répète »). */
  asked?: boolean;
  /** The tab is hidden. */
  hidden?: boolean;
}

/** The one rule deciding whether a sentence is said out loud. The sentence is written in every case. */
export function shouldSpeak(mode: VoiceMode, o: SpokenOutcome): boolean {
  if (mode === "muted" || o.hidden || o.waiting) return false;
  if (mode === "always" || o.asked || o.question || o.failed) return true;
  return !o.shown;
}

export const SPOKEN_MAX_SENTENCES = 2;
export const SPOKEN_MAX_CHARS = 220;
/** What is said of a sentence: two sentences and 220 characters at most, without markdown. The rest is read on screen. */
export function spokenText(text: string): string {
  const all = splitSentences(text.replace(/[*_`#]+/g, "").replace(/\s+/g, " "));
  let out = all.slice(0, SPOKEN_MAX_SENTENCES).join(" ");
  if (out.length > SPOKEN_MAX_CHARS && all.length > 1 && all[0].length <= SPOKEN_MAX_CHARS) out = all[0];
  if (out.length > SPOKEN_MAX_CHARS) out = `${out.slice(0, SPOKEN_MAX_CHARS - 1).replace(/\s+\S*$/, "")}…`;
  return out;
}

const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** « Répète », « lis-moi ça », « dis-le-moi » alone: Mo says again what it just wrote, without a new turn. */
export const asksToRepeat = (text: string): boolean => /^(?:(?:mo|mot|ok|oui|hey|tu peux|vas y) )*(?:repete|repeter|redis|relis|(?:lis|dis|redis|relis) (?:le|la|les) moi|(?:lis|dis|redis|relis) moi (?:ca|cela|la reponse))(?: (?:ca|le|la|moi|a voix haute|a haute voix|s il te plait|stp|mo))*$/.test(plain(text));
/** The sentence asks for an answer out loud, whatever is shown. */
export const asksAloud = (text: string): boolean => /\b(?:a voix haute|a haute voix|a l oral|oralement|(?:dis|lis|redis|relis) (?:le|la|les) moi|lis moi)\b/.test(plain(text));

/**
 * What the streamed answer of the model shows, once its JSON is whole: « say »
 * comes first, the cards after, so nothing is said before this is known. Null
 * while the answer is still coming (or is not JSON): the end of the turn decides.
 */
export function streamedOutcome(stream: string): { say: string; shown: boolean; question: boolean } | null {
  if (!/\}\s*(?:```\s*)?$/.test(stream)) return null;
  const from = stream.indexOf("{");
  if (from < 0) return null;
  let j: unknown;
  try { j = JSON.parse(stream.slice(from, stream.lastIndexOf("}") + 1)); } catch { return null; }
  if (!j || typeof j !== "object" || typeof (j as { say?: unknown }).say !== "string") return null;
  const r = j as Record<string, unknown>;
  const some = (v: unknown) => Array.isArray(v) && v.length > 0;
  return { say: String(r.say), shown: some(r.cards) || some(r.update) || some(r.remove) || typeof r.open === "string", question: !!r.ask };
}

/** What an answer shows, from the cards it names: an « ask » card is a question, any other card is something to see. */
export function cardsOutcome(cardIds: readonly string[] | undefined, cards: ReadonlyArray<{ id: string; type: string }>): { shown: boolean; question: boolean } {
  const named = cards.filter((c) => cardIds?.includes(c.id));
  return { shown: named.some((c) => c.type !== "ask"), question: named.some((c) => c.type === "ask") };
}

type BoardCard = { id: string; type: string } & Record<string, unknown>;
const PLACE = new Set(["x", "y", "w", "h", "z", "minimized", "frame", "turn", "at"]);
const contentOf = (c: BoardCard) => JSON.stringify(Object.fromEntries(Object.entries(c).filter(([k, v]) => !PLACE.has(k) && v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))));
/**
 * What changed on the board between two readings, the person's own moves left
 * out: a tool that rewrites a card in place (figures under the visuals, a
 * sorted table) shows its answer too, without any new card.
 */
export function boardChange(before: ReadonlyArray<{ id: string; type: string }>, after: ReadonlyArray<{ id: string; type: string }>): { shown: boolean; question: boolean } {
  const was = new Map((before as BoardCard[]).map((c) => [c.id, c]));
  const fresh = (after as BoardCard[]).filter((c) => { const b = was.get(c.id); return !b || contentOf(b) !== contentOf(c); });
  const gone = before.some((b) => !after.some((a) => a.id === b.id));
  return { shown: gone || fresh.some((c) => c.type !== "ask"), question: fresh.some((c) => c.type === "ask") };
}
