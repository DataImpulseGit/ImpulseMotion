"use client";

/**
 * The only door to Mo's voice on the board and in the dock: every sentence
 * goes through `tell`, which asks lib/mo/voice.ts `shouldSpeak` — the sentence
 * is always written, it is said only when nothing could be shown (default), or
 * always, or never, as the person chose. « Écouter » (`listen`) is the one
 * exception: a click on that button is the request itself.
 *
 * The streamed answer of the model comes in three steps: `begin`, `stream`
 * (written live; said only once it is known that nothing is shown), `end`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Voice } from "@/components/mo/use-voice";
import { SPOKEN_MAX_SENTENCES, nextSentences, sayProgress, shouldSpeak, spokenText, streamedOutcome, voiceModeOf, type SpokenOutcome, type VoiceMode } from "@/lib/mo/voice";

const MODE_KEY = "mo:voice-mode";
/** Without storage (private window), the choice lives in this tab. */
let memory: VoiceMode | null = null;
/** Read at each sentence: the choice made on the board also holds in the dock of the other pages. */
function readMode(): VoiceMode {
  try { return voiceModeOf(localStorage.getItem(MODE_KEY) ?? memory); } catch { return voiceModeOf(memory); }
}

export interface SpeakPolicy {
  mode: VoiceMode;
  setMode: (mode: VoiceMode) => void;
  /** The voice hook, once it exists (it is created after the functions that make Mo talk). */
  bind: (voice: Pick<Voice, "speak" | "say" | "hush">) => void;
  /** Says a sentence if the rule allows it; true when it was said. `after` queues it behind what is being said. */
  tell: (text: string, outcome?: SpokenOutcome, after?: boolean) => boolean;
  /** « Écouter » : the whole sentence, whatever the mode. */
  listen: (text: string) => void;
  /** A new answer of the model starts. `asked` = the person wants to hear it. */
  begin: (asked?: boolean) => void;
  /** The answer so far. Returns what to write of it (whole sentences), null when there is nothing new. `sure` = no tool may have shown something meanwhile. */
  stream: (text: string, sure: boolean) => string | null;
  /** The answer is stored and what it showed is known. */
  end: (say: string, outcome: SpokenOutcome) => void;
}

export function useSpeakPolicy(): SpeakPolicy {
  const [mode, setModeState] = useState<VoiceMode>("auto");
  const voice = useRef<Pick<Voice, "speak" | "say" | "hush"> | null>(null);
  /** The answer being streamed: sentences written, whether it was (or is being) said. */
  const answer = useRef({ written: "", count: 0, said: 0, done: false, asked: false });

  useEffect(() => {
    queueMicrotask(() => setModeState(readMode()));
    const onStorage = (e: StorageEvent) => { if (e.key === MODE_KEY) setModeState(readMode()); };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const bind = useCallback((v: Pick<Voice, "speak" | "say" | "hush">) => { voice.current = v; }, []);
  const setMode = useCallback((m: VoiceMode) => {
    memory = m;
    try { localStorage.setItem(MODE_KEY, m); } catch { /* this tab only */ }
    setModeState(m);
    if (m === "muted") voice.current?.hush();
  }, []);

  const tell = useCallback((text: string, outcome: SpokenOutcome = {}, after = false): boolean => {
    const said = spokenText(text);
    if (!said || !shouldSpeak(readMode(), { ...outcome, hidden: outcome.hidden ?? document.hidden })) return false;
    if (after) voice.current?.say(said); else voice.current?.speak(said);
    return true;
  }, []);
  const listen = useCallback((text: string) => voice.current?.speak(text), []);

  const begin = useCallback((asked = false) => { answer.current = { written: "", count: 0, said: 0, done: false, asked }; }, []);
  const stream = useCallback((text: string, sure: boolean): string | null => {
    const a = answer.current;
    const progress = sayProgress(text);
    let written: string | null = null;
    if (progress?.text.trim()) {
      const { sentences, spoken } = nextSentences(progress, a.count);
      a.count = spoken;
      if (sentences.length) {
        a.written = `${a.written ? `${a.written} ` : ""}${sentences.join(" ")}`;
        written = a.written;
        // Always out loud: no need to wait for what will be shown.
        const left = SPOKEN_MAX_SENTENCES - a.said;
        if (readMode() === "always" && left > 0 && tell(sentences.slice(0, left).join(" "), {}, true)) { a.said += sentences.length; a.done = true; }
      }
    }
    if (!a.done && sure) {
      const o = streamedOutcome(text);
      if (o?.say && tell(o.say, { shown: o.shown, question: o.question, asked: a.asked })) a.done = true;
    }
    return written;
  }, [tell]);
  const end = useCallback((say: string, outcome: SpokenOutcome) => {
    const a = answer.current;
    if (!a.done && say) tell(say, { asked: a.asked, ...outcome });
    a.done = true;
  }, [tell]);

  return useMemo(() => ({ mode, setMode, bind, tell, listen, begin, stream, end }), [mode, setMode, bind, tell, listen, begin, stream, end]);
}
