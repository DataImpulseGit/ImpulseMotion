/**
 * The conversation with Mo: one click opens the microphone, it stays open from
 * one sentence to the next. This file is the whole behaviour without the
 * browser: the microphone, the transcription and the clock are handed in
 * (`ConversationPorts`, plugged by components/mo/use-conversation.ts), so ten
 * sentences in a row, the pause or the hidden tab are tested as such.
 *
 *   off → opening → listening ⇄ hearing (the person talks)
 *                 → paused (the microphone is open, only « Mo, reprends » counts)
 *                 → cut (hidden tab: the microphone is released)
 *
 * What is understood is handed to the page (`onText`), which decides: an order,
 * a command, a question, or the queue when a turn is running.
 */

import { fold, isStopOrder } from "@/lib/mo/intents";
import { UtteranceCutter, encodeWav, type Utterance } from "@/lib/mo/audio";
import type { MoVia } from "@/lib/mo/consent";

// ── What is said ─────────────────────────────────────────────────────────────

/**
 * « Mo » as our transcription writes it. Measured with the recogniser of the
 * relay on three synthetic voices: « Mo, reprends » comes out « M. reprends »,
 * « Nous reprends », « Mo, pause » comes out « Nu pose ». Too short a word for
 * it, hence the list — read only inside a whole order, never in a request.
 */
const MO = "(?:mo|mot|mots|maux|moh|mho|m|no|nu|nous)";
const POLITE = "(?: (?:s il te plait|stp|merci|maintenant|un instant|un moment|deux secondes))*";
const PAUSE = new RegExp(`^(?:(?:ok|non|bon|hey|he|${MO}) )*(?:(?:mets toi |mets toi donc |fais (?:une )?|on fait (?:une )?)?(?:en )?pause|pose|attends (?:moi )?(?:une|deux|trois|cinq|dix|quelques) (?:minutes?|secondes?)|n ecoutes? plus|ne m ecoutes? plus|j ai un appel)(?: ${MO})?${POLITE}$`);
const RESUME_VERB = "(?:on reprend|on y retourne|reprends?|reprenez|repren|tu es la|t es la|tu m entends|ecoute moi|reviens)";
const RESUME = new RegExp(`(?:^|\\b)${MO} ${RESUME_VERB}(?: ${MO})?${POLITE}$|^(?:ok |bon )?reprends?(?: ${MO})?${POLITE}$`);
const RESUME_THEN = new RegExp(`^(?:(?:ok|bon|hey|he) )?${MO} (?:on reprend|reprends?) `);
const END = new RegExp(`^(?:(?:ok|bon|allez|${MO}) )*(?:(?:c est la )?fin de (?:la )?conversation|(?:termine|ferme|arrete|coupe|finis) la conversation|(?:coupe|ferme|eteins) (?:le|ton) micro|arrete d ecouter|c est (?:bon|tout) merci|merci(?: ${MO})? c est (?:bon|tout)|c est tout(?: pour (?:moi|aujourd hui))?|au revoir)(?: ${MO})?(?: merci)?$`);

export type VoiceOrder = { kind: "stop" | "pause" | "end" } | { kind: "resume"; /** What followed « Mo, reprends » in the same breath. */ rest: string };

/** An order about the conversation itself, or null. « Mets la campagne en pause » is not one. */
export function parseVoiceOrder(text: string): VoiceOrder | null {
  const t = fold(text);
  if (!t || t.length > 160) return null;
  if (RESUME.test(t)) return { kind: "resume", rest: "" };
  if (RESUME_THEN.test(t)) {
    const rest = text.replace(/^[^]*?\brepren\S*[\s,.!;:]*/i, "").trim();
    if (fold(rest).split(" ").length >= 2) return { kind: "resume", rest };
  }
  if (isStopOrder(text)) return { kind: "stop" };
  if (PAUSE.test(t)) return { kind: "pause" };
  if (END.test(t)) return { kind: "end" };
  return null;
}

const MUMBLE = new Set("euh heu hum hm hmm mm mmm mh mmh mhm ah oh eh hein ben bah beh pff pfff uh um uhh umm huh".split(" "));
/** What the transcription writes for a breath or a far voice: a few English words, alone. */
const NOISE = /^(?:the|yeah|yep|like|so|and|you|but|it|i|a|of|to|no no|thank you|thanks|bye|okay bye|you know|i m|oh yeah|all right|alright|right)$/;
/** Nothing was said: empty, one character, « euh », « hum ». */
export function isMumble(text: string): boolean {
  const t = fold(text);
  if (NOISE.test(t)) return true;
  return t.replace(/ /g, "").length <= 1 || t.split(" ").every((w) => MUMBLE.has(w));
}

/** The sentence stops on a word that calls for another one (« les créas de… »). */
export const endsHanging = (text: string): boolean => !/[?!]\s*$/.test(text) && /(?:^| )(?:et|de|du|des|pour|avec|sur|euh|heu|donc)$/.test(fold(text));
const withoutTrail = (text: string) => text.replace(/(?:[\s,.…]+(?:euh|heu|hum))+[\s,.…]*$/i, "").trim();

/** « Non, plutôt… », « non, je voulais… » : the running turn is on the wrong track. */
export function isCorrection(text: string): boolean {
  const t = fold(text).replace(new RegExp(`^${MO} `), "");
  return t.split(" ").length >= 3 && (/^(?:non|nan|en fait|attends)\b.*\b(?:plutot|je voulais|je veux|je parlais)\b/.test(t) || /^plutot\b/.test(t));
}

/** Mo's own voice caught by the microphone: the words heard are the words it was saying. */
export function isEcho(heard: string, said: string): boolean {
  const h = fold(heard).split(" ").filter((w) => w.length > 2);
  if (h.length < 3) return false;
  const s = new Set(fold(said).split(" "));
  return h.filter((w) => s.has(w)).length / h.length >= 0.75;
}

/**
 * The chip a spoken or typed answer points at (« Naturalia », « la deuxième »,
 * « 2 »), or null: the sentence is then something else. Only when one chip
 * matches; a long sentence is a new request.
 */
export function pickChip(text: string, labels: readonly string[]): number | null {
  const t = fold(text).replace(new RegExp(`^(?:${MO}|euh|alors|bah|pour|c est|plutot|oui) `), "");
  if (!t || t.split(" ").length > 6) return null;
  const all = labels.map((l) => fold(l));
  const same = all.findIndex((l) => l === t);
  if (same >= 0) return same;
  const nth = /^(?:la |le |numero |la numero )?(?:(\d{1,2})(?:e|er|ere|eme)?|(premiere?)|(deuxieme|seconde?)|(troisieme)|(quatrieme)|(cinquieme)|(derniere?))$/.exec(t);
  if (nth) { const i = nth[1] ? Number(nth[1]) - 1 : nth[7] ? labels.length - 1 : [2, 3, 4, 5, 6].findIndex((g) => nth[g]); return i >= 0 && i < labels.length ? i : null; }
  if (t.length < 3) return null;
  const near = all.flatMap((l, i) => (l && (` ${l} `.includes(` ${t} `) || ` ${t} `.includes(` ${l} `)) ? [i] : []));
  return near.length === 1 ? near[0] : null;
}

// ── Sentences said while a turn runs ─────────────────────────────────────────

export interface QueuedPhrase { id: number; text: string; via: MoVia; /** When it was said (ms): it keeps this date when it leaves. */ at?: number }
export const QUEUE_MAX = 3;
/** In order, three at most: the fourth is refused (the page says so), never dropped in silence. A correction goes first. */
export function enqueuePhrase(queue: QueuedPhrase[], phrase: QueuedPhrase, first = false): { queue: QueuedPhrase[]; accepted: boolean } {
  if (first) return { queue: [phrase, ...queue].slice(0, QUEUE_MAX + 1), accepted: true };
  return queue.length >= QUEUE_MAX ? { queue, accepted: false } : { queue: [...queue, phrase], accepted: true };
}
/** What the person reads when they leave a page with sentences still waiting: they are not sent elsewhere, and not lost in silence. */
export const leftBehind = (queue: QueuedPhrase[]): string => {
  const said = queue.map((q) => `« ${q.text.length > 60 ? `${q.text.slice(0, 59)}…` : q.text} »`).join(", ");
  return queue.length > 1 ? `Tu as changé de page : ${said} n'ont pas été envoyées.` : `Tu as changé de page : ${said} n'a pas été envoyée.`;
};
export const dropPhrase = (queue: QueuedPhrase[], id: number) => queue.filter((q) => q.id !== id);

// ── The conversation ─────────────────────────────────────────────────────────

export const HANG_MS = 1_200;
export const IDLE_CLOSE_MS = 15 * 60_000;
export const REOPEN_MS = 10 * 60_000;

export type ConversationPhase = "off" | "opening" | "listening" | "hearing" | "paused" | "cut";
export interface ConversationState {
  phase: ConversationPhase;
  /** The microphone is really open (red dot), pause included. */
  micOpen: boolean;
  transcribing: boolean;
  noisy: boolean;
  /** The key or the orb is held. */
  held: boolean;
  notice: string | null;
  error: string | null;
}
export const CONVERSATION_OFF: ConversationState = { phase: "off", micOpen: false, transcribing: false, noisy: false, held: false, notice: null, error: null };

export interface MicHandle { stop(): void }
export interface ConversationPorts {
  /** One microphone, 16 kHz mono blocks. Rejects with a sentence the person can read. */
  openMic(cb: { onFrame: (pcm: Float32Array) => void; onLost: () => void }): Promise<MicHandle>;
  transcribe(wav: ArrayBuffer): Promise<string>;
  /** `silencedMo` = Mo was speaking and this very sentence made it quiet (a « stop » has then done its work; the next one is for the turn). */
  onText(text: string, silencedMo: boolean): void;
  onState(state: ConversationState): void;
  onLevel(level: number): void;
  /** The person starts talking (Mo can get ready). */
  onSpeechStart(): void;
  /** The person talks over Mo, or says « pause » under its voice: Mo goes quiet. */
  onBargeIn(): void;
  isMoSpeaking(): boolean;
  /** What Mo said last, to recognise its echo. */
  moSaid(): string;
  now(): number;
}

export class Conversation {
  private s: ConversationState = CONVERSATION_OFF;
  private mic: MicHandle | null = null;
  private cutter = new UtteranceCutter();
  /** Bumped when the microphone is released: a microphone that opens late is closed at once. */
  private micSession = 0;
  /** Bumped when the person ends the conversation: what is still being transcribed is dropped. */
  private talk = 0;
  private chain: Promise<void> = Promise.resolve();
  private waiting = 0;
  /** A sentence left hanging, waiting for its end. */
  private carry: { text: string; until: number } | null = null;
  private lastPhraseAt = 0;
  private hiddenAt: number | null = null;
  private pausedBeforeCut = false;
  /** The sentence being said made Mo quiet. */
  private silencing = false;

  constructor(private readonly ports: ConversationPorts) {}

  get state(): ConversationState { return this.s; }
  get active(): boolean { return this.s.phase !== "off"; }
  private set(patch: Partial<ConversationState>) {
    const next = { ...this.s, ...patch };
    if ((Object.keys(next) as Array<keyof ConversationState>).every((k) => next[k] === this.s[k])) return;
    this.s = next;
    this.ports.onState(next);
  }

  /** On a gesture of the person only: the page never calls this by itself at load. */
  async open(opts: { paused?: boolean; notice?: string } = {}): Promise<void> {
    if (this.mic || this.s.phase === "opening") return;
    const session = ++this.micSession;
    this.hiddenAt = null;
    this.cutter = new UtteranceCutter();
    this.set({ phase: "opening", error: null, notice: null });
    let mic: MicHandle;
    try {
      mic = await this.ports.openMic({ onFrame: (pcm) => { if (session === this.micSession) this.frame(pcm); }, onLost: () => { if (session === this.micSession) this.close("Le micro a été débranché ou repris par une autre application."); } });
    } catch (e) {
      if (session === this.micSession) { this.set({ ...CONVERSATION_OFF, error: e instanceof Error ? e.message : "Micro indisponible." }); }
      return;
    }
    // Ended or hidden while the browser was asking for the permission.
    if (session !== this.micSession) { mic.stop(); return; }
    this.mic = mic;
    this.lastPhraseAt = this.ports.now();
    this.set({ phase: opts.paused ? "paused" : "listening", micOpen: true, notice: opts.notice ?? null });
  }

  /** The microphone is released, whatever the state; what is being transcribed is dropped. */
  close(notice: string | null = null): void {
    this.talk++;
    this.carry = null; this.hiddenAt = null;
    this.release();
    this.set({ ...CONVERSATION_OFF, notice });
  }
  private release() {
    this.micSession++;
    this.cutter.drop();
    this.mic?.stop();
    this.mic = null;
    this.ports.onLevel(0);
  }

  pause(): void { if (this.mic && this.s.phase !== "paused") { this.cutter.drop(); this.carry = null; this.set({ phase: "paused", notice: null, held: false }); } }
  resume(): void {
    if (this.s.phase === "cut") { void this.open(); return; }
    if (this.s.phase !== "paused") return;
    this.lastPhraseAt = this.ports.now();
    this.set({ phase: "listening", notice: null });
  }

  /** The tab is hidden: the microphone is released at once. A sentence already cut is still delivered. */
  hide(): void {
    if (this.s.phase === "off" || this.s.phase === "cut") return;
    this.pausedBeforeCut = this.s.phase === "paused";
    this.hiddenAt = this.ports.now();
    this.release();
    this.flush();
    this.set({ phase: "cut", micOpen: false, noisy: false, held: false, notice: null });
  }
  /** Back on the tab: soon enough, the conversation goes on; later, it waits for a click. */
  show(): void {
    if (this.s.phase !== "cut" || this.hiddenAt === null) return;
    if (this.ports.now() - this.hiddenAt >= REOPEN_MS) { this.hiddenAt = null; return; }
    void this.open(this.pausedBeforeCut ? { paused: true } : { notice: "Je t'écoute de nouveau" });
  }

  hold(): void { if (!this.mic) return; this.silencing = this.ports.isMoSpeaking(); this.cutter.hold(); this.set({ held: true, notice: null, error: null }); this.ports.onSpeechStart(); if (this.silencing) this.ports.onBargeIn(); }
  letGo(): void { if (!this.s.held) return; this.set({ held: false }); this.handle(this.cutter.release()); }
  clearNotice(): void { this.set({ notice: null, error: null }); }

  /** Called by the frames, and by a slow timer in case they stop coming. */
  tick(): void {
    if (this.mic && this.ports.now() - this.lastPhraseAt >= IDLE_CLOSE_MS) this.close("Conversation fermée : 15 minutes sans parler.");
  }

  private frame(pcm: Float32Array) {
    const { level, events } = this.cutter.push(pcm, this.ports.isMoSpeaking());
    this.ports.onLevel(level);
    this.handle(events);
    if (!this.mic) return;
    if (this.s.noisy !== this.cutter.noisy) this.set({ noisy: this.cutter.noisy });
    if (this.carry && !this.cutter.inSpeech && !this.waiting && this.ports.now() >= this.carry.until) this.flush();
    this.tick();
  }

  private handle(events: ReturnType<UtteranceCutter["release"]>) {
    for (const e of events) {
      const paused = this.s.phase === "paused";
      if (e.type === "start") { this.silencing = false; if (!paused) { this.set({ phase: "hearing", notice: null, error: null }); this.ports.onSpeechStart(); } }
      else if (e.type === "barge") { if (!paused) { this.silencing = true; this.ports.onBargeIn(); } }
      else {
        if (!paused && this.mic) this.set({ phase: "listening" });
        if (e.type === "utterance") this.hear(e.utterance);
      }
    }
  }

  /** One sentence at a time, in the order they were said. */
  private hear(u: Utterance) {
    const talk = this.talk;
    const wav = encodeWav(u.pcm);
    const said = this.ports.moSaid();
    const silencedMo = this.silencing;
    this.waiting++;
    if (this.s.phase !== "paused" || u.held) this.set({ transcribing: true });
    this.chain = this.chain.then(async () => {
      let text = "";
      let failure: string | null = null;
      try { text = (await this.ports.transcribe(wav)).trim(); } catch (e) { failure = e instanceof Error ? e.message : "Transcription impossible."; }
      this.waiting--;
      if (talk !== this.talk) return;
      if (!this.waiting) this.set({ transcribing: false });
      if (failure) { if (this.s.phase !== "paused" || u.held) this.set({ error: failure }); return; }
      this.understand(text, u, said, silencedMo);
    });
  }

  private understand(text: string, u: Utterance, said: string, silencedMo: boolean) {
    if (isMumble(text)) return;
    const order = parseVoiceOrder(text);
    if (this.s.phase === "paused") {
      if (order?.kind === "resume") { this.resume(); if (order.rest) this.deliver(order.rest); return; }
      // Anything else said during the pause is forgotten here: not shown, not sent, not logged.
      if (!u.held) return;
    }
    if (!order && (u.underMo || (u.overMo && isEcho(text, said)))) return;
    // Said too briefly to cut Mo by its length (« Mo, pause »): the order does it.
    if ((order?.kind === "pause" || order?.kind === "end") && this.ports.isMoSpeaking()) this.ports.onBargeIn();
    if (order?.kind === "pause") { this.pausedBeforeCut = true; this.pause(); return; }
    if (order?.kind === "end") { this.close("Conversation terminée."); return; }
    if (order?.kind === "stop") { this.carry = null; this.deliver(text, silencedMo); return; }
    const whole = this.carry ? `${withoutTrail(this.carry.text)} ${text}` : text;
    this.carry = null;
    if (this.mic && (u.forced || (!u.held && endsHanging(whole)))) { this.carry = { text: whole, until: this.ports.now() + HANG_MS }; return; }
    this.deliver(whole, silencedMo);
  }
  private flush() { const c = this.carry; this.carry = null; const t = c ? withoutTrail(c.text) : ""; if (t && !isMumble(t)) this.deliver(t); }
  private deliver(text: string, silencedMo = false) { this.lastPhraseAt = this.ports.now(); this.ports.onText(text, silencedMo); }
}

// ── What the person reads ────────────────────────────────────────────────────

export type ConversationSign = "listening" | "hearing" | "writing" | "working" | "speaking" | "paused" | "cut" | "noisy" | "opening";
/** The state line above the input: one state = one icon and one sentence. */
export function conversationSign(s: ConversationState, o: { working: string | null; speaking: boolean }): { sign: ConversationSign; label: string } | null {
  if (s.phase === "off") return null;
  if (s.phase === "opening") return { sign: "opening", label: "J'ouvre le micro…" };
  if (s.phase === "cut") return { sign: "cut", label: "Micro coupé" };
  if (s.held || s.phase === "hearing") return { sign: "hearing", label: "Je t'entends…" };
  if (s.phase === "paused") return { sign: "paused", label: "En pause · dis « Mo, on reprend »" };
  if (o.working) return { sign: "working", label: o.working };
  if (s.transcribing) return { sign: "writing", label: "je note ce que tu as dit…" };
  if (o.speaking) return { sign: "speaking", label: "Mo parle · coupe-moi quand tu veux" };
  if (s.noisy) return { sign: "noisy", label: "Trop de bruit · maintiens espace pour parler" };
  return { sign: "listening", label: s.notice ?? "Je t'écoute" };
}
