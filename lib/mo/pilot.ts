/**
 * The fast loop of « Mon Chrome », application side (server/pilot.mjs on the
 * relay). Pure, no network.
 *   - pilotRecent: the last exchanges that travel with a request about the
 *     shared tab, as plain sentences (no card, no inventory): the model of that
 *     loop reads a page and a few lines, nothing else;
 *   - EarlyStart: while the person speaks, the piece of sentence that has
 *     stopped changing is sent ahead, so the model thinks before the last word.
 *     The relay HOLDS all of it until the finished sentence comes by the
 *     ordinary road and says the same thing. No new audio, no new service: it
 *     reads the live transcript the page already has (components/mo/use-voice.ts);
 *     without one (conversation, other browsers), nothing is sent ahead.
 */

import type { MoVia } from "@/lib/mo/consent";
import { parseChromeOrder } from "@/lib/mo/my-chrome";
import { modelHistory, parseMoAnswer, type MoMessage } from "@/lib/mo/model";
import type { RelayPilot } from "@/lib/relay-chat";

const RECENT_MAX = 4; const RECENT_CHARS = 400;
export function pilotRecent(thread: MoMessage[]): RelayPilot["recent"] {
  return modelHistory(thread).slice(-RECENT_MAX).map((m) => ({ role: m.role, content: (m.role === "user" ? m.content : m.say || parseMoAnswer(m.content).say).slice(0, RECENT_CHARS) }));
}

/** Said or typed by the person, and known to be: a suggestion they clicked was written by Mo. */
export const saidOrTyped = (via: MoVia | undefined): boolean => via === "text" || via === "voice" || via === "conversation";

/**
 * What opens « Créer la campagne », sent with the turn: a sentence said or typed, that nothing the person said since
 * contradicts (`newer`, from the page), and its age. Anything missing or odd in what the page sends = not proof.
 */
export function creationProof(body: { waitedMs?: unknown; said?: unknown; newer?: unknown }, via: MoVia | undefined, elapsedMs = 0): Required<Pick<RelayPilot, "real" | "said" | "ageMs">> {
  const said = typeof body.said === "number" && Number.isFinite(body.said) ? body.said : 0;
  const waited = body.waitedMs === undefined ? 0 : typeof body.waitedMs === "number" && body.waitedMs >= 0 ? body.waitedMs : NaN;
  const real = saidOrTyped(via) && body.newer !== true && said > 0 && Number.isFinite(waited);
  return { real, said, ageMs: real ? waited + elapsedMs : 0 };
}

/** The page's memory of when the person last spoke, whatever became of that sentence: queued, refused by a full queue, dropped, an order to Mo. */
export class LastSentence {
  private at = 0;
  heard(at: number): void { if (at > this.at) this.at = at; }
  /** Something was said after that moment. */
  since(at: number): boolean { return this.at > at; }
}

export const EARLY_STABLE_MS = 300;
/** Pieces sent ahead for one sentence: past this, the person is telling a story, not giving an order. */
export const EARLY_MAX_POSTS = 3;
const MIN_WORDS = 3;
/** A sentence does not end there: « mets le budget à… » calls for what comes next. */
const UNFINISHED = /(?:^|[\s'’])(?:à|a|au|aux|de|du|des|d|le|la|les|l|un|une|et|ou|mais|puis|sur|dans|pour|par|avec|sans|en|que|qu|qui|si|mon|ma|mes|ton|ta|tes|ce|cet|cette|ces|je|tu|il|ne|n|mets?|change|clique|euh|heu)['’]?$/i;

export const worthStarting = (text: string): boolean => {
  const order = parseChromeOrder(text);
  return text.split(/\s+/).filter(Boolean).length >= MIN_WORDS && !UNFINISHED.test(text) && order !== "take" && order !== "stop";
};

export class EarlyStart {
  private last = ""; private posts = 0; private sent = ""; private cancelTimer: (() => void) | null = null;
  constructor(private readonly ports: { post: (text: string) => void; later: (fn: () => void, ms: number) => () => void }) {}
  /** Each state of the live transcript; `open` = being spoken, a tab shared, Mo free. */
  hear(interim: string, open: boolean): void {
    const text = interim.trim();
    if (!open) { this.reset(); return; }
    if (text === this.last) return;
    this.last = text;
    this.cancelTimer?.(); this.cancelTimer = null;
    if (!text || this.posts >= EARLY_MAX_POSTS || !worthStarting(text)) return;
    this.cancelTimer = this.ports.later(() => {
      this.cancelTimer = null;
      if (text === this.sent) return;
      this.sent = text; this.posts++;
      this.ports.post(text);
    }, EARLY_STABLE_MS);
  }
  reset(): void { this.cancelTimer?.(); this.cancelTimer = null; this.last = ""; this.sent = ""; this.posts = 0; }
}
