"use client";

/**
 * The corner of the board that says what the camera does, in words: its
 * picture, the state, « Image traitée ici, jamais envoyée », and how to turn it
 * off. As long as the camera runs there is a dot on screen, even when it is
 * folded. It also says why it does not run, and offers to try again.
 */

import { useEffect, useRef, useState } from "react";
import { CircleHelp, Hand, Loader2, Lock, Minus, X } from "lucide-react";
import { HandsPicture } from "@/components/mo/hands/picture";
import type { UseHands } from "@/components/mo/hands/use-hands";
import { HANDS_ERRORS, HANDS_STATUS, LIGHT_TEXT, SLOW_TEXT, type HandsTone } from "@/lib/mo/hands";

const DOT: Record<HandsTone, string> = { muted: "bg-ui-muted", pos: "bg-ui-pos", accent: "bg-ui-accent", warn: "bg-ui-warn" };
/** A screen reader hears one change every two seconds at most. */
const SAY_MS = 2000;

export function HandsVignette({ hands, covered = 0, className }: { hands: UseHands; covered?: number; className?: string }) {
  const [small, setSmall] = useState(false);
  const { camera, status, trouble } = hands;
  const state = camera.phase === "starting" ? { text: "Préparation des mains…", tone: "muted" as const } : HANDS_STATUS[status];
  const style = covered ? { right: covered } : undefined;
  const spoken = useSpoken(camera.phase === "on" ? state.text : "");
  const button = "rounded-full p-1 text-ui-fg2 hover:text-ui-fg hover:bg-ui-raised focus-visible:outline-2 focus-visible:outline-ui-accent-ink";

  if (camera.phase === "error" || camera.phase === "cut") return <div data-mo-hands-vignette={camera.phase} style={style} className={`w-64 rounded-xl border border-ui-line bg-ui-bg/95 p-3 shadow-xl ${className ?? ""}`}><HandsTrouble hands={hands} onClose={hands.stop} /></div>;
  if (small) return (
    <button type="button" data-mo-hands-vignette="small" style={style} onClick={() => setSmall(false)} className={`inline-flex h-8 max-w-64 items-center gap-2 rounded-full border border-ui-line bg-ui-bg/95 px-3 text-[12px] text-ui-fg shadow-xl hover:bg-ui-raised ${className ?? ""}`} title="Revoir l'image de la caméra" aria-label={`Caméra allumée, ${state.text}. Revoir l'image`}>
      <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[state.tone]}`} /><Hand className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{state.text}</span>
    </button>
  );
  const note = trouble ? LIGHT_TEXT[trouble] : camera.slow ? SLOW_TEXT : null;
  return (
    <section data-mo-hands-vignette="open" style={style} aria-label="Caméra des mains" className={`w-48 overflow-hidden rounded-xl border border-ui-line bg-ui-bg/95 shadow-xl lg:w-52 ${className ?? ""}`}>
      <div className="flex items-center gap-1.5 py-1 pl-2.5 pr-1 text-[11px] text-ui-fg">
        {camera.phase === "starting" ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" /> : <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[state.tone]}`} />}
        <span className="min-w-0 flex-1 leading-tight">{state.text}</span>
        <button type="button" onClick={hands.openTutorial} disabled={camera.phase !== "on"} className={`${button} disabled:opacity-40`} title="Revoir le tuto" aria-label="Revoir le tuto"><CircleHelp className="h-3.5 w-3.5" /></button>
        <button type="button" onClick={() => setSmall(true)} className={button} title="Réduire" aria-label="Réduire l'image de la caméra"><Minus className="h-3.5 w-3.5" /></button>
        <button type="button" data-mo-hands-off onClick={hands.stop} className={button} title="Éteindre la caméra (Maj+M ou Échap)" aria-label="Éteindre la caméra"><X className="h-3.5 w-3.5" /></button>
      </div>
      <HandsPicture stream={camera.stream} watch={hands.watch} zone className="aspect-[4/3] w-full" />
      {note && <p className="px-2.5 pt-1.5 text-[11px] leading-snug text-ui-warn">{note}</p>}
      <p className="flex items-center gap-1.5 px-2.5 py-1.5 text-[10px] leading-tight text-ui-fg2"><Lock className="h-3 w-3 shrink-0" />Image traitée ici, jamais envoyée</p>
      <span className="sr-only" role="status" aria-live="polite">{spoken}</span>
    </section>
  );
}

/** Why the camera does not run, and what to do. Also shown inside the panel. */
export function HandsTrouble({ hands, onClose }: { hands: UseHands; onClose: () => void }) {
  const { camera } = hands;
  const error = camera.error ? HANDS_ERRORS[camera.error] : null;
  return (
    <div role="alert" className="text-[12px] leading-snug text-ui-fg">
      <p>{error ? error.text : "La caméra est éteinte : l'onglet a été quitté, ou aucune main ne s'est montrée depuis 5 minutes."}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {(!error || error.retry) && <button type="button" data-mo-hands-resume onClick={hands.start} className="rounded-full bg-ui-accent px-3 py-1 font-medium text-ui-on-accent hover:brightness-110">{error ? "Réessayer" : "Reprendre"}</button>}
        <button type="button" onClick={onClose} className="rounded-full px-3 py-1 text-ui-fg2 hover:bg-ui-raised hover:text-ui-fg">{error?.retry === false ? "Fermer" : "Continuer à la souris"}</button>
      </div>
    </div>
  );
}

/** The latest text, at most one every two seconds. */
function useSpoken(text: string): string {
  const [said, setSaid] = useState("");
  const at = useRef(0);
  useEffect(() => {
    const t = window.setTimeout(() => { at.current = Date.now(); setSaid(text); }, Math.max(300, SAY_MS - (Date.now() - at.current)));
    return () => window.clearTimeout(t);
  }, [text]);
  return said;
}
