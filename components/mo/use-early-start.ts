"use client";

/**
 * The person is holding the key and speaking about their shared tab: what they
 * have said so far is sent ahead (lib/mo/pilot.ts) so Mo's first click follows
 * their last word. Fire and forget: a refusal or an error changes nothing, the
 * finished sentence leaves by the ordinary road as always.
 */

import { useEffect, useRef } from "react";
import { EarlyStart } from "@/lib/mo/pilot";
import { myChrome } from "@/lib/mo/my-chrome";

export function useEarlyStart(boardId: string | null, voice: { listening: boolean; interim: string }, free: boolean): void {
  const board = useRef(boardId);
  const early = useRef<EarlyStart | null>(null);
  useEffect(() => { board.current = boardId; }, [boardId]);
  useEffect(() => {
    early.current ??= new EarlyStart({
      post: (text) => { if (board.current) void fetch(`/api/mo/${board.current}/early`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: text }) }).catch(() => undefined); },
      later: (fn, ms) => { const t = window.setTimeout(fn, ms); return () => window.clearTimeout(t); },
    });
    early.current.hear(voice.interim, voice.listening && free && myChrome.sharing());
  }, [voice.interim, voice.listening, free]);
  useEffect(() => () => early.current?.reset(), []);
}
