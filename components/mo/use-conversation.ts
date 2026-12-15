"use client";

/**
 * The conversation with Mo in the browser: plugs lib/mo/conversation.ts (the
 * behaviour, tested) to the real microphone. One getUserMedia for the whole
 * conversation, raw samples from an AudioWorklet (public/mo-mic-worklet.js),
 * each sentence sent as a WAV to POST /api/mo/stt (transcribed on our relay,
 * never by the browser's maker: no Web Speech here).
 *
 * The microphone opens on a gesture only. It is released when the tab is
 * hidden, when the page is left, at « Terminer » and after 15 minutes without
 * a sentence. What is remembered is that the conversation was used (the button
 * stands out), never an open microphone.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { micErrorText, type Voice } from "@/components/mo/use-voice";
import { CONVERSATION_OFF, Conversation, type ConversationPorts, type ConversationState, type MicHandle } from "@/lib/mo/conversation";
import { Downsampler } from "@/lib/mo/audio";

const SEEN_KEY = "mo:conversation-seen";
const USED_KEY = "mo:conversation-used";
const flag = (key: string) => { try { return localStorage.getItem(key) === "1"; } catch { return false; } };
const setFlag = (key: string) => { try { localStorage.setItem(key, "1"); } catch { /* this visit only */ } };

const NO_CONVERSATION = "La conversation continue n'est pas disponible dans ce navigateur : maintiens l'orbe ou espace pour parler.";

async function openMic({ onFrame, onLost }: Parameters<ConversationPorts["openMic"]>[0]): Promise<MicHandle> {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") throw new Error(NO_CONVERSATION);
  let stream: MediaStream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } }); }
  catch (e) { throw new Error(micErrorText(e)); }
  let ctx: AudioContext | null = null;
  const release = () => { stream.getTracks().forEach((t) => { t.onended = null; t.stop(); }); void ctx?.close().catch(() => undefined); };
  try {
    ctx = new AudioContext();
    await ctx.audioWorklet.addModule("/mo-mic-worklet.js");
    const node = new AudioWorkletNode(ctx, "mo-mic", { numberOfInputs: 1, numberOfOutputs: 0 });
    const down = new Downsampler(ctx.sampleRate);
    node.port.onmessage = (e: MessageEvent<Float32Array>) => onFrame(down.push(e.data));
    ctx.createMediaStreamSource(stream).connect(node);
    // A browser that keeps the sound blocked would leave « Je t'écoute » on screen for nothing.
    const started = ctx;
    await Promise.race([started.resume(), new Promise((r) => window.setTimeout(r, 1500))]);
    if (started.state !== "running") throw new Error("Le navigateur a bloqué le micro : clique de nouveau sur Conversation.");
    stream.getTracks().forEach((t) => { t.onended = onLost; });
    return { stop: () => { node.port.onmessage = null; node.disconnect(); release(); } };
  } catch (e) {
    release();
    throw e instanceof Error && /^Le navigateur/.test(e.message) ? e : new Error(NO_CONVERSATION);
  }
}

async function transcribe(wav: ArrayBuffer): Promise<string> {
  let res: Response;
  try { res = await fetch("/api/mo/stt", { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav, signal: AbortSignal.timeout(50_000) }); }
  catch { throw new Error("Je n'ai pas pu noter ta phrase : redis-la."); }
  const j = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
  if (!res.ok) throw new Error(j.error ?? `Erreur ${res.status}`);
  return j.text ?? "";
}

export interface UseConversation {
  state: ConversationState;
  /** A conversation is going on (listening, paused, or cut by a hidden tab). */
  active: boolean;
  supported: boolean;
  levelRef: MutableRefObject<number>;
  /** Throttled copy of the level, for the orb. */
  level: number;
  /** The conversation was used before: the button stands out. */
  used: boolean;
  /** The first-time explanation is on screen. */
  intro: boolean;
  dismissIntro: () => void;
  /** « Commencer » of the explanation. */
  start: () => void;
  /** The button, or C: opens (explains first the first time), or ends. */
  toggle: () => void;
  close: () => void;
  pause: () => void;
  resume: () => void;
  hold: () => void;
  letGo: () => void;
  /** « Conversation terminée » and the like leave with the next sentence. */
  clearNotice: () => void;
}

export function useConversation({ voice, onText, onSpeechStart, onQuiet }: { voice: Voice; onText: (text: string) => void; onSpeechStart: () => void; /** The person talked over Mo, which goes quiet. */ onQuiet: () => void }): UseConversation {
  const [state, setState] = useState<ConversationState>(CONVERSATION_OFF);
  const [level, setLevel] = useState(0);
  const [supported, setSupported] = useState(false);
  const [used, setUsed] = useState(false);
  const [intro, setIntro] = useState(false);
  const levelRef = useRef(0);
  const lastPush = useRef(0);
  const ports = useRef({ voice, onText, onSpeechStart, onQuiet });
  useEffect(() => { ports.current = { voice, onText, onSpeechStart, onQuiet }; }, [voice, onText, onSpeechStart, onQuiet]);

  const conv = useRef<Conversation | null>(null);
  useEffect(() => {
    const c = new Conversation({
      openMic, transcribe,
      onText: (t) => ports.current.onText(t),
      onState: (s) => { setState(s); if (s.micOpen) { setFlag(USED_KEY); setUsed(true); } },
      onLevel: (v) => { levelRef.current = v; const now = performance.now(); if (now - lastPush.current > 100 || v === 0) { lastPush.current = now; setLevel((l) => (Math.abs(l - v) > 0.02 ? v : l)); } },
      onSpeechStart: () => ports.current.onSpeechStart(),
      onBargeIn: () => { ports.current.onQuiet(); ports.current.voice.hush(); },
      isMoSpeaking: () => ports.current.voice.isSpeaking(),
      moSaid: () => ports.current.voice.lastSpoken(),
      now: () => Date.now(),
    });
    conv.current = c;
    queueMicrotask(() => { setSupported(!!navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode !== "undefined"); setUsed(flag(USED_KEY)); });
    const onVisibility = () => { if (document.hidden) { c.hide(); ports.current.voice.cancel(); ports.current.voice.hush(); } else c.show(); };
    const onLeave = () => c.close();
    const onBlur = () => c.letGo();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("blur", onBlur);
    const idle = window.setInterval(() => c.tick(), 30_000);
    return () => { window.clearInterval(idle); document.removeEventListener("visibilitychange", onVisibility); window.removeEventListener("pagehide", onLeave); window.removeEventListener("blur", onBlur); c.close(); conv.current = null; };
  }, []);

  const start = useCallback(() => {
    setFlag(SEEN_KEY); setIntro(false);
    ports.current.voice.cancel();
    if (conv.current?.state.phase === "cut") conv.current.resume(); else void conv.current?.open();
  }, []);
  const toggle = useCallback(() => {
    if (conv.current?.active) { conv.current.close("Conversation terminée."); return; }
    if (flag(SEEN_KEY)) start(); else setIntro((v) => !v);
  }, [start]);
  const dismissIntro = useCallback(() => setIntro(false), []);
  const close = useCallback(() => conv.current?.close("Conversation terminée."), []);
  const pause = useCallback(() => conv.current?.pause(), []);
  const resume = useCallback(() => conv.current?.resume(), []);
  const hold = useCallback(() => conv.current?.hold(), []);
  const letGo = useCallback(() => conv.current?.letGo(), []);

  const clearNotice = useCallback(() => conv.current?.clearNotice(), []);

  const active = state.phase !== "off";
  return useMemo(() => ({ state, active, supported, levelRef, level, used, intro, dismissIntro, start, toggle, close, pause, resume, hold, letGo, clearNotice }), [state, active, supported, level, used, intro, dismissIntro, start, toggle, close, pause, resume, hold, letGo, clearNotice]);
}
