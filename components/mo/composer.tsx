"use client";

/**
 * The composer of Mo: always visible at the bottom of the board. A text
 * input, the microphone (hold to talk, or click to start / click to stop),
 * send, one line of state (what Mo is doing, in Mo's words), and the chips
 * Mo offers when something is missing (« Pour quel client ? »), « Écouter »
 * and a 👎 on Mo's sentence (the turn is counted « mal compris », spec §6),
 * the sentences waiting for the end of the turn (« Ensuite : … »), and the
 * Conversation button (components/mo/use-conversation.ts): the microphone then
 * stays open from one sentence to the next, and the state line stays on screen
 * with a red dot for as long as it is open. Next to it, « Mains » turns the
 * camera on and off (components/mo/hands).
 * `/` focuses the input, Escape blurs it (the page decides the rest), ⏎ sends
 * — also while Mo works: the sentence waits its turn.
 * In full screen (`compact`) only the state, the orb and the buttons stay; the
 * input comes back with `/` and leaves once empty.
 */

import { waitedLabel } from "@/lib/mo/status";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { AudioLines, Ear, Hand, Loader2, Mic, MicOff, Pause, PenLine, Play, SendHorizontal, Square, ThumbsDown, Volume2, VolumeX, X, type LucideIcon } from "lucide-react";
import type { Voice } from "@/components/mo/use-voice";
import type { UseConversation } from "@/components/mo/use-conversation";
import type { UseHands } from "@/components/mo/hands/use-hands";
import { HANDS_ERRORS } from "@/lib/mo/hands";
import { conversationSign, type ConversationSign, type QueuedPhrase } from "@/lib/mo/conversation";

export interface ComposerChip { label: string; onPick: () => void; muted?: boolean }
export interface ComposerAsk { question: string; chips: ComposerChip[] }

export interface ComposerHandle {
  focus(): void;
  /** Puts a sentence in the input (cursor at the end) and focuses it. */
  setText(text: string): void;
}

interface Props {
  voice: Voice;
  conversation: UseConversation;
  /** « Mains »: the board moved by hand in front of the camera. */
  hands: Pick<UseHands, "camera" | "on" | "toggle">;
  /** Sentences said while Mo works, sent in order at the end of the turn. */
  queue: QueuedPhrase[];
  onDropQueued: (id: number) => void;
  /** « Écouter » : Mo's sentence out loud, on request. */
  onListen: (text: string) => void;
  /** The running turn: its state line and how to stop it. */
  running: { label: string; startedAt: number; onStop: () => void } | null;
  lastSaid: { you: string; mo: string | null } | null;
  error: string | null;
  ask: ComposerAsk | null;
  onSend: (text: string) => void;
  /** Escape pressed in the input (after the blur): the page deselects, etc. */
  onEscape?: () => void;
  /** The input took the focus (the page warms Mo). */
  onFocus?: () => void;
  /** A dictation starts from the microphone button (same). */
  onBegin?: () => void;
  /** 👎 on Mo's last sentence: Mo had not understood (measured). */
  onThumbsDown?: () => void;
  /** Full screen: the input hides until it is asked for. */
  compact?: boolean;
  className?: string;
}

const HOLD_MS = 350;
/** One state = one icon and one sentence, never the colour alone. */
const SIGN_ICON: Record<ConversationSign, LucideIcon> = { opening: Loader2, listening: Mic, hearing: Ear, writing: PenLine, working: Loader2, speaking: Volume2, paused: Pause, cut: MicOff, noisy: VolumeX };

export const Composer = forwardRef<ComposerHandle, Props>(function Composer({ voice, conversation, hands, queue, onDropQueued, onListen, running, lastSaid, error, ask, onSend, onEscape, onFocus, onBegin, onThumbsDown, compact = false, className }, ref) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [elapsed, setElapsed] = useState(0);
  /** The sentence the 👎 was given to (the button then shows « noté »). */
  const [downed, setDowned] = useState<string | null>(null);
  useEffect(() => { setDowned(null); }, [lastSaid?.mo]);
  /** Microphone pressed at (ms): a short press toggles, a long press is push-to-talk. */
  const pressedAt = useRef<number | null>(null);
  const toggled = useRef(false);
  const open = conversation.state.micOpen;
  /** The input asked for in full screen. A sentence being written is never hidden. */
  const [wanted, setWanted] = useState(false);
  const field = !compact || wanted || !!text;
  const reveal = useCallback(() => { setWanted(true); window.setTimeout(() => { const el = input.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 0); }, []);

  useImperativeHandle(ref, () => ({
    focus: reveal,
    setText: (t: string) => { setText(t); reveal(); },
  }), [reveal]);

  // Elapsed seconds of the running turn (shown after 3 s).
  useEffect(() => {
    if (!running) { setElapsed(0); return; }
    const started = running.startedAt;
    const tick = () => setElapsed(Math.round((Date.now() - started) / 1000));
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, [running]);

  // `/` anywhere (outside a field) focuses the composer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); reveal(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [reveal]);

  const submit = useCallback(() => {
    const t = text.trim();
    if (!t) return;
    onSend(t);
    setText("");
  }, [text, onSend]);

  // Microphone: hold = push-to-talk (release sends); a short click starts listening, the next click stops.
  const micDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    if (toggled.current) { toggled.current = false; pressedAt.current = null; voice.end(); return; }
    pressedAt.current = Date.now();
    onBegin?.();
    // In a conversation the microphone is already open: holding only marks what is for Mo.
    if (open) conversation.hold(); else voice.begin();
  }, [voice, conversation, open, onBegin]);
  const micUp = useCallback(() => {
    if (pressedAt.current === null) return;
    const held = Date.now() - pressedAt.current;
    pressedAt.current = null;
    if (open) conversation.letGo();
    else if (held >= HOLD_MS) voice.end();
    else toggled.current = true;
  }, [voice, conversation, open]);
  const micLeave = useCallback(() => { if (open) { if (pressedAt.current !== null) { pressedAt.current = null; conversation.letGo(); } return; } if (pressedAt.current !== null && voice.listening && Date.now() - pressedAt.current >= HOLD_MS) { pressedAt.current = null; voice.end(); } }, [voice, conversation, open]);
  useEffect(() => { if (!voice.listening) toggled.current = false; }, [voice.listening]);

  const working = running ? `${running.label}${waitedLabel(running.label, elapsed)}…` : null;
  const sign = conversationSign(conversation.state, { working, speaking: voice.speaking });
  const SignIcon = sign ? SIGN_ICON[sign.sign] : null;
  const status = running ? `${running.label}${waitedLabel(running.label, elapsed)}`
    : voice.listening ? (voice.interim || "Je t'écoute…")
    : voice.transcribing ? "je note ce que tu as dit"
    : null;
  const busy = !!running || voice.transcribing;

  return (
    <div className={`flex flex-col items-center pointer-events-none ${className ?? ""}`}>
      <div className="w-[min(92vw,44rem)] mb-2 space-y-1.5 text-center min-h-[1.25rem]">
        {lastSaid?.you && !voice.listening && <div className="text-[13px] text-ui-fg2 line-clamp-2"><span className="text-ui-muted">Toi ·</span> {lastSaid.you}</div>}
        {sign && SignIcon ? (
          <div data-mo-status={sign.sign} role="status" className={`pointer-events-auto inline-flex items-center gap-2 rounded-full border backdrop-blur pl-3 pr-1.5 py-1 text-[13px] max-w-full ${sign.sign === "paused" || sign.sign === "cut" || sign.sign === "noisy" ? "border-ui-line bg-ui-card text-ui-fg2" : "border-ui-accent bg-ui-accent-soft text-ui-accent-ink"}`}>
            {open && <span data-mo-mic-open className="w-2 h-2 rounded-full bg-ui-neg shrink-0" title="Micro ouvert" aria-label="Micro ouvert" />}
            <SignIcon className={`w-3.5 h-3.5 shrink-0 ${sign.sign === "working" || sign.sign === "opening" ? "animate-spin" : ""}`} />
            <span className="truncate">{sign.label}</span>
            {sign.sign === "cut" ? <button type="button" onClick={conversation.resume} className="rounded-full px-2 py-0.5 text-[12px] font-medium text-ui-accent-ink hover:bg-ui-raised">Rouvrir</button>
              : sign.sign === "paused" ? <button type="button" onClick={conversation.resume} className="rounded-full px-2 py-0.5 text-[12px] font-medium text-ui-accent-ink hover:bg-ui-raised inline-flex items-center gap-1"><Play className="w-3 h-3" />Reprendre</button>
              : sign.sign !== "opening" ? <button type="button" onClick={conversation.pause} className="rounded-full p-1 hover:bg-ui-raised" title="Pause : Mo n'écoute plus que « Mo, on reprend »" aria-label="Mettre la conversation en pause"><Pause className="w-3.5 h-3.5" /></button> : null}
            {sign.sign === "speaking" && <button type="button" onClick={() => voice.hush()} className="rounded-full px-2 py-0.5 text-[12px] hover:bg-ui-raised">stop</button>}
            <button type="button" data-mo-conversation-end onClick={conversation.close} className="rounded-full px-2 py-0.5 text-[12px] font-medium hover:bg-ui-raised" title="Terminer la conversation : le micro est libéré (C)">Terminer</button>
          </div>
        ) : status ? (
          <div data-mo-status className="inline-flex items-center gap-2 rounded-full border border-ui-accent bg-ui-accent-soft backdrop-blur px-3.5 py-1.5 text-[13px] text-ui-accent-ink max-w-full">
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
            <span className="truncate">{status}{busy ? "…" : ""}</span>
          </div>
        ) : null}
        {lastSaid?.mo && (conversation.active ? !voice.listening : !status) ? (
          <div data-mo-say className="text-[15px] text-ui-fg leading-snug pointer-events-auto">
            {voice.speaking ? <Volume2 className="w-3.5 h-3.5 text-ui-accent-ink inline -mt-0.5 mr-1" /> : <span className="text-ui-accent-ink">Mo ·</span>} {lastSaid.mo}
            {voice.speaking && !conversation.active && <button type="button" onClick={() => voice.hush()} className="ml-2 text-[11px] text-ui-fg2 hover:text-ui-fg align-middle">stop</button>}
            {!voice.speaking && !running && <button type="button" data-mo-listen onClick={() => onListen(lastSaid.mo!)} className="ml-2 inline-flex items-center gap-1 align-middle text-[11px] text-ui-muted hover:text-ui-fg" title="Écouter la réponse"><Volume2 className="w-3 h-3" />Écouter</button>}
            {onThumbsDown && (
              <button type="button" data-mo-thumbs-down onClick={() => { if (downed === lastSaid.mo) return; setDowned(lastSaid.mo); onThumbsDown(); }} disabled={downed === lastSaid.mo} className={`ml-2 inline-flex items-center gap-1 align-middle text-[11px] ${downed === lastSaid.mo ? "text-amber-300" : "text-ui-muted hover:text-amber-300"}`} title="Mo n'a pas compris : je le note pour améliorer Mo" aria-label="Mo n'a pas compris">
                <ThumbsDown className="w-3 h-3" />{downed === lastSaid.mo ? "noté" : null}
              </button>
            )}
          </div>
        ) : null}
        {error && <div data-mo-error className="text-[12px] text-ui-neg">{error}</div>}
        {!conversation.active && voice.error && !voice.listening && !running && <div data-mo-hint className="text-[12px] text-ui-fg2">{voice.error}</div>}
        {!conversation.active && conversation.state.notice && <div data-mo-notice className="text-[12px] text-ui-fg2">{conversation.state.notice}</div>}
        {queue.length > 0 && (
          <div data-mo-queue className="pointer-events-auto flex flex-wrap items-center justify-center gap-1.5 text-[12px] text-ui-fg2">
            <span>Ensuite :</span>
            {queue.map((q) => (
              <span key={q.id} className="inline-flex items-center gap-1 rounded-full border border-ui-line bg-ui-card pl-2.5 pr-1 py-0.5 max-w-[18rem]">
                <span className="truncate">« {q.text} »</span>
                <button type="button" onClick={() => onDropQueued(q.id)} className="rounded-full p-1 text-ui-muted hover:text-ui-fg hover:bg-ui-raised" title="Retirer cette phrase" aria-label={`Retirer « ${q.text} »`}><X className="w-3 h-3" /></button>
              </span>
            ))}
          </div>
        )}
        {conversation.intro && (
          <div data-mo-conversation-intro role="dialog" aria-label="Conversation avec Mo" className="pointer-events-auto mx-auto max-w-md rounded-xl border border-ui-line bg-ui-card px-4 py-3 text-left text-[13px] text-ui-fg shadow-xl">
            <p>Le micro reste ouvert jusqu&apos;à ce que tu l&apos;arrêtes. Ta voix est transcrite sur notre serveur, l&apos;audio est effacé aussitôt.</p>
            <div className="mt-2.5 flex items-center justify-end gap-2">
              <button type="button" onClick={conversation.dismissIntro} className="rounded-full px-3 py-1 text-[12px] text-ui-fg2 hover:text-ui-fg hover:bg-ui-raised">Plus tard</button>
              <button type="button" data-mo-conversation-start autoFocus onClick={conversation.start} className="rounded-full bg-ui-accent px-3 py-1 text-[12px] font-medium text-ui-on-accent hover:brightness-110">Commencer</button>
            </div>
          </div>
        )}
        {ask && !running && (
          <div data-mo-chips className="pointer-events-auto flex flex-wrap items-center justify-center gap-1.5 pt-1">
            <span className="text-[12px] text-ui-accent-ink mr-1">{ask.question}</span>
            {ask.chips.map((c) => (
              <button key={c.label} type="button" onClick={c.onPick} className={`rounded-full border px-3 py-1 text-[12px] transition-colors ${c.muted ? "border-ui-line bg-black/50 text-ui-fg2 hover:text-ui-fg hover:border-ui-line" : "border-ui-accent bg-ui-accent-soft text-ui-accent-ink hover:bg-ui-accent-soft hover:border-ui-accent"}`}>{c.label}</button>
            ))}
          </div>
        )}
      </div>
      <form
        className={`pointer-events-auto flex items-center gap-2 ${field ? "w-[min(92vw,44rem)]" : ""} rounded-full border border-ui-line bg-black/50 backdrop-blur-xl pl-1.5 pr-1.5 py-1.5 shadow-[0_10px_40px_-10px_rgba(124,58,237,0.5)] focus-within:border-ui-accent`}
        onSubmit={(e) => { e.preventDefault(); submit(); }}
      >
        {running ? (
          <button type="button" onClick={running.onStop} className="w-11 h-11 shrink-0 rounded-full inline-flex items-center justify-center text-ui-on-accent mo-orb-think bg-ui-accent" aria-label="Arrêter Mo" title="Arrêter Mo"><Square className="w-4 h-4" /></button>
        ) : (
          <button
            type="button"
            onPointerDown={micDown}
            onPointerUp={micUp}
            onPointerLeave={micLeave}
            onContextMenu={(e) => e.preventDefault()}
            className={`w-11 h-11 shrink-0 rounded-full inline-flex items-center justify-center text-white transition-transform ${voice.listening || conversation.state.held ? " bg-ui-accent" : voice.transcribing ? " mo-orb-think bg-ui-accent" : " hover:scale-105 bg-ui-accent"}`}
            style={voice.listening ? { transform: `scale(${1.05 + voice.level * 0.25})` } : open ? { transform: `scale(${1 + conversation.level * 0.2})` } : undefined}
            aria-label={voice.listening ? "Arrêter d'écouter" : "Parler à Mo"}
            title={voice.supported ? "Maintiens pour parler (ou la barre espace) · un clic pour parler sans maintenir" : "Reconnaissance vocale indisponible ici : écris à Mo"}
          >
            {voice.transcribing ? <Loader2 className="w-5 h-5 animate-spin" /> : <Mic className="w-5 h-5" />}
          </button>
        )}
        {field && <input
          ref={input}
          data-mo-input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={onFocus}
          onBlur={() => setWanted(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); input.current?.blur(); onEscape?.(); return; }
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
          }}
          placeholder={voice.listening ? "Je t'écoute…" : running ? "Mo travaille… écris la suite, elle partira après" : "Écris à Mo, ou maintiens espace pour parler"}
          className="flex-1 min-w-0 bg-transparent px-2 py-2 text-[14px] text-ui-fg placeholder:text-ui-muted focus:outline-none"
          autoComplete="off"
          spellCheck={false}
        />}
        {conversation.supported && (
          <button type="button" data-mo-conversation onClick={conversation.toggle} aria-pressed={conversation.active} className={`h-9 shrink-0 rounded-full inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 text-[12px] font-medium transition-colors ${conversation.active ? "bg-ui-accent text-ui-on-accent hover:brightness-110" : conversation.used ? "bg-ui-accent-soft text-ui-accent-ink ring-1 ring-ui-accent/40 hover:bg-ui-raised" : "text-ui-fg2 hover:text-ui-fg hover:bg-ui-raised"}`} title={conversation.active ? "Terminer la conversation (C)" : "Conversation : le micro reste ouvert, parle sans rien toucher (C)"} aria-label="Conversation">
            <AudioLines className="w-4 h-4" /><span className="hidden sm:inline">Conversation</span>
          </button>
        )}
        <button type="button" data-mo-hands-toggle onClick={hands.toggle} aria-pressed={hands.on} aria-label="Mains" className={`relative h-9 shrink-0 rounded-full inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 text-[12px] font-medium transition-colors ${hands.on ? "bg-ui-accent-soft text-ui-accent-ink hover:bg-ui-raised" : "text-ui-fg2 hover:text-ui-fg hover:bg-ui-raised"}`}
          title={hands.camera.phase === "starting" ? "Préparation des mains…" : hands.on ? "Mains actives · clic pour éteindre la caméra (Maj+M ou Échap)" : hands.camera.error ? HANDS_ERRORS[hands.camera.error].text : "Mains : piloter le tableau devant la caméra (Maj+M)"}>
          {hands.camera.phase === "starting" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Hand className="w-4 h-4" />}<span className="hidden sm:inline">Mains</span>
          {hands.camera.phase === "error" && <span className="absolute right-1 top-1 w-2 h-2 rounded-full bg-ui-warn" aria-hidden />}
        </button>
        {field ? <kbd className="hidden sm:inline text-[10px] text-ui-muted border border-ui-line rounded px-1 py-0.5 mr-1">/</kbd>
          : <button type="button" onClick={reveal} className="w-9 h-9 shrink-0 rounded-full inline-flex items-center justify-center text-ui-fg2 hover:text-ui-fg hover:bg-ui-raised" aria-label="Écrire à Mo" title="Écrire à Mo (/)"><PenLine className="w-4 h-4" /></button>}
        {field && <button type="submit" disabled={!text.trim()} className="w-9 h-9 shrink-0 rounded-full bg-ui-accent hover:brightness-110 disabled:opacity-30 inline-flex items-center justify-center text-ui-on-accent" aria-label="Envoyer" title="Envoyer (⏎ ou ⌘⏎)"><SendHorizontal className="w-4 h-4" /></button>}
      </form>
      {!compact && <div className="mt-1.5 text-[11px] text-ui-muted">{conversation.active ? "parle, un silence envoie · « Mo, mets-toi en pause » · Échap pour couper le micro" : voice.supported ? "espace ou l'orbe pour parler · C pour une conversation · / pour écrire" : "Reconnaissance vocale indisponible ici : utilise Chrome, ou écris à Mo"}</div>}
    </div>
  );
});
