/**
 * The microphone of a conversation, as numbers: samples in, one recording per
 * sentence out. The microphone stays open for the whole conversation, so the
 * cut is made here and not by restarting a recorder: a MediaRecorder chunk
 * without its header cannot be read alone, and restarting one loses the first
 * syllable. Raw samples (16 kHz mono) have neither problem: the half second
 * before the voice is kept in a rolling buffer, and each sentence leaves as a
 * complete WAV file. Time is counted in samples, so nothing depends on the
 * display (requestAnimationFrame stops when the page is not painted).
 * Pure, client-safe, tested without a browser (lib/__tests__/mo-conversation.test.ts).
 */

import { vadInitial, vadStep, type VadState } from "@/lib/mo/voice";

export const SPEECH_RATE = 16_000;

/** Samples of the sound card (48 kHz, 44.1 kHz…) → 16 kHz, by averaging; keeps its place from one block to the next. */
export class Downsampler {
  private readonly step: number;
  private acc = 0;
  private weight = 0;
  constructor(from: number, to = SPEECH_RATE) { this.step = from / to; }
  push(input: Float32Array): Float32Array {
    if (this.step === 1) return input;
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
      let left = 1;
      // One input sample may close an output sample and start the next one.
      while (this.weight + left >= this.step - 1e-9) {
        const take = this.step - this.weight;
        out.push((this.acc + input[i] * take) / this.step);
        left -= take; this.acc = 0; this.weight = 0;
      }
      if (left > 1e-9) { this.acc += input[i] * left; this.weight += left; }
    }
    return Float32Array.from(out);
  }
}

/** A complete 16-bit mono WAV file. */
export function encodeWav(pcm: Float32Array, rate = SPEECH_RATE): ArrayBuffer {
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const ascii = (at: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  ascii(0, "RIFF"); v.setUint32(4, 36 + pcm.length * 2, true); ascii(8, "WAVE");
  ascii(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  ascii(36, "data"); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) { const s = Math.max(-1, Math.min(1, pcm[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return buf;
}

/** 0..1, same scale as the push-to-talk meter (components/mo/use-voice.ts). */
export function levelOf(pcm: Float32Array): number {
  if (!pcm.length) return 0;
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
  return Math.min(1, Math.sqrt(sum / pcm.length) * 6);
}

/** Starting points, not measured on a real desk yet. */
export const CUT = {
  /** Kept before the voice (at least 400 ms are required). */
  preRollMs: 500,
  /** Silence that ends a sentence. */
  silenceMs: 650,
  /** Shorter than this is a knock, a cough. « Stop » and « oui » are about 200 ms. */
  minSpeechMs: 180,
  /** Voice needed to cut Mo. */
  bargeMs: 400,
  threshold: 0.12,
  /** The threshold follows the room: this many times its background noise… */
  noiseFactor: 2.5,
  noiseWindowMs: 3_000,
  maxThreshold: 0.8,
  /** …and above this noise for this long, the room is too loud. */
  noisyLevel: 0.35,
  noisyMs: 5_000,
  /** The relay reads 60 s at most: a longer speech leaves in pieces, glued back by the text. */
  maxMs: 50_000,
} as const;

export interface Utterance {
  pcm: Float32Array;
  /** Sound kept before the voice was detected. */
  preRollMs: number;
  voiceMs: number;
  /** Cut for its length, the person is still talking. */
  forced: boolean;
  /** Said with the key or the orb held: meant for Mo, whatever the mode. */
  held: boolean;
  /** Said over Mo's voice without being long enough to cut it: only an order (« stop ») counts. */
  underMo: boolean;
  /** Started while Mo was speaking (it may be Mo's own voice). */
  overMo: boolean;
}
export type CutEvent = { type: "start" } | { type: "barge" } | { type: "cancel" } | { type: "utterance"; utterance: Utterance };

/** Cuts the open microphone into sentences. */
export class UtteranceCutter {
  private samples = 0;
  private ring: Float32Array[] = [];
  private ringSamples = 0;
  private parts: Float32Array[] | null = null;
  private partSamples = 0;
  private preRoll = 0;
  private vad: VadState = vadInitial;
  private holding = false;
  private holdStart = 0;
  private overMo = false;
  private barged = false;
  private levels: Array<{ t: number; level: number }> = [];
  private loudSince: number | null = null;
  /** Background noise of the room (0..1), from its quietest moments. */
  noise = 0;
  noisy = false;

  private get now() { return (this.samples / SPEECH_RATE) * 1000; }
  get inSpeech() { return this.parts !== null; }
  get threshold() { return Math.min(CUT.maxThreshold, Math.max(CUT.threshold, this.noise * CUT.noiseFactor)); }

  push(pcm: Float32Array, moSpeaking: boolean): { level: number; events: CutEvent[] } {
    const events: CutEvent[] = [];
    const level = levelOf(pcm);
    this.samples += pcm.length;
    this.listenToRoom(level);

    if (this.parts) { this.parts.push(pcm); this.partSamples += pcm.length; }
    if (this.holding) {
      if (this.partMs() >= CUT.maxMs) { events.push({ type: "utterance", utterance: this.take(this.now - this.holdStart, { forced: true, held: true }) }); this.open(0); }
      this.remember(pcm);
      return { level, events };
    }

    // While Mo speaks the bar is twice as high: its own voice, back through the loudspeakers, must not count.
    const threshold = Math.min(CUT.maxThreshold, this.threshold * (moSpeaking ? 2 : 1));
    const before = this.vad;
    const r = vadStep(before, level, this.now, { threshold, silenceMs: CUT.silenceMs, minSpeechMs: CUT.minSpeechMs });
    this.vad = r.state;
    if (r.event === "start") {
      this.open(pcm.length, pcm);
      this.overMo = moSpeaking; this.barged = false;
      events.push({ type: "start" });
    } else if (r.event === "cancel") {
      this.drop();
      events.push({ type: "cancel" });
    } else if (r.event === "end") {
      events.push({ type: "utterance", utterance: this.take((before.lastVoice ?? this.now) - (before.speechStart ?? this.now), { forced: false, held: false }) });
    } else if (this.parts && r.state.speechStart !== null && r.state.lastVoice !== null) {
      const voiced = r.state.lastVoice - r.state.speechStart;
      // Long enough to be meant, even when Mo finished by itself meanwhile.
      if (this.overMo && !this.barged && voiced >= CUT.bargeMs) { this.barged = true; if (moSpeaking) events.push({ type: "barge" }); }
      if (this.partMs() >= CUT.maxMs) {
        events.push({ type: "utterance", utterance: this.take(voiced, { forced: true, held: false }) });
        this.open(0);
        this.vad = { speechStart: this.now, lastVoice: this.now };
      }
    }
    this.remember(pcm);
    return { level, events };
  }

  /** Key or orb down: everything from here (and the half second before) is for Mo. */
  hold(): void {
    if (this.holding) return;
    this.holding = true; this.holdStart = this.now; this.vad = vadInitial; this.overMo = false; this.barged = false;
    if (!this.parts) this.open(0);
  }
  /** Key or orb up: the sentence leaves at once. */
  release(): CutEvent[] {
    if (!this.holding) return [];
    this.holding = false;
    const ms = this.now - this.holdStart;
    if (ms < CUT.minSpeechMs) { this.drop(); return [{ type: "cancel" }]; }
    return [{ type: "utterance", utterance: this.take(ms, { forced: false, held: true }) }];
  }
  /** The sentence being said is dropped (the room is still listened to). */
  drop(): void { this.parts = null; this.partSamples = 0; this.vad = vadInitial; this.holding = false; }

  private partMs() { return (this.partSamples / SPEECH_RATE) * 1000; }
  private open(includes: number, current?: Float32Array) {
    this.parts = [...this.ring, ...(current ? [current] : [])];
    this.preRoll = this.ringSamples;
    this.partSamples = this.ringSamples + includes;
  }
  private take(voiceMs: number, kind: { forced: boolean; held: boolean }): Utterance {
    const pcm = new Float32Array(this.partSamples);
    let at = 0;
    for (const p of this.parts ?? []) { pcm.set(p, at); at += p.length; }
    const u: Utterance = { pcm, preRollMs: (this.preRoll / SPEECH_RATE) * 1000, voiceMs, ...kind, underMo: this.overMo && !this.barged && !kind.held, overMo: this.overMo };
    // A piece cut for its length: the next one starts where it stopped, nothing twice.
    if (kind.forced) { this.ring = []; this.ringSamples = 0; }
    this.parts = null; this.partSamples = 0;
    return u;
  }
  private remember(pcm: Float32Array) {
    this.ring.push(pcm); this.ringSamples += pcm.length;
    const keep = (CUT.preRollMs / 1000) * SPEECH_RATE;
    while (this.ring.length > 1 && this.ringSamples - this.ring[0].length >= keep) this.ringSamples -= this.ring.shift()!.length;
  }
  /** The quietest tenth of the last 3 s: speech has gaps, a fan has none. A noise that starts and stays raises the bar by itself. */
  private listenToRoom(level: number) {
    const t = this.now;
    this.levels.push({ t, level });
    while (this.levels.length && t - this.levels[0].t > CUT.noiseWindowMs) this.levels.shift();
    if (t - this.levels[0].t >= 500) { const s = this.levels.map((l) => l.level).sort((a, b) => a - b); this.noise = s[Math.floor(s.length * 0.1)]; }
    if (this.noise >= CUT.noisyLevel) { this.loudSince ??= t; if (t - this.loudSince >= CUT.noisyMs) this.noisy = true; }
    else { this.loudSince = null; this.noisy = false; }
  }
}
