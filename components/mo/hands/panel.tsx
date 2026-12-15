"use client";

/**
 * The welcome before the first camera, then the tutorial: five steps done with
 * the real gestures on a small board of its own (lib/mo/hands-tutorial.ts).
 * While it is open the keys stay in it — none reaches the true board nor a
 * selected card, which hears them first (lib/mo/board-keys.ts) — except Escape,
 * which the page handles (one press, one level).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Hand, Loader2, Lock, X } from "lucide-react";
import { HandsOverlay } from "@/components/mo/hands/overlay";
import { HandsPicture } from "@/components/mo/hands/picture";
import { HandsTrouble } from "@/components/mo/hands/vignette";
import type { UseHands } from "@/components/mo/hands/use-hands";
import { holdBoardKeys } from "@/lib/mo/board-keys";
import { HANDS_STATUS, LIGHT_TEXT } from "@/lib/mo/hands";
import { TARGET, TUTORIAL_STEPS, type HandsTutorial } from "@/lib/mo/hands-tutorial";

const MAIN = "rounded-full bg-ui-accent px-4 py-1.5 text-[13px] font-medium text-ui-on-accent hover:brightness-110 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-accent-ink";
const QUIET = "rounded-full px-3 py-1.5 text-[13px] text-ui-fg2 hover:bg-ui-raised hover:text-ui-fg focus-visible:outline-2 focus-visible:outline-ui-accent-ink";

export function HandsPanel({ hands }: { hands: UseHands }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const giveBack = holdBoardKeys();
    const keys = (e: KeyboardEvent) => {
      if (e.key === "Escape") return;
      // Heard here before the shortcuts of the page, which do not see it. What the key does to a focused button still happens.
      e.stopPropagation();
      if (e.key !== "Tab" || e.type !== "keydown" || !box.current) return;
      const all = [...box.current.querySelectorAll<HTMLElement>("button:not(:disabled)")], i = all.indexOf(document.activeElement as HTMLElement);
      if (!all.length) return;
      if (i < 0 || (e.shiftKey ? i === 0 : i === all.length - 1)) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0].focus(); }
    };
    window.addEventListener("keydown", keys, true); window.addEventListener("keyup", keys, true);
    return () => { giveBack(); window.removeEventListener("keydown", keys, true); window.removeEventListener("keyup", keys, true); if (before?.isConnected) before.focus(); };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4">
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="mo-hands-title" data-mo-hands-panel={hands.panel} className={`w-full ${hands.panel === "tutorial" ? "max-w-[760px]" : "max-w-[520px]"} rounded-2xl border border-ui-line bg-ui-card text-ui-fg shadow-2xl`}>
        {hands.panel === "tutorial" && hands.tutorial ? <Tutorial key="tutorial" hands={hands} tutorial={hands.tutorial} /> : <Welcome hands={hands} />}
      </div>
    </div>
  );
}

function Welcome({ hands }: { hands: UseHands }) {
  const starting = hands.camera.phase === "starting";
  return (
    <div className="mx-auto max-w-md px-6 py-8 text-center">
      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-ui-accent-soft text-ui-accent-ink"><Hand className="h-6 w-6" /></span>
      <h2 id="mo-hands-title" className="mt-4 text-xl font-medium">Pilote Mo avec tes mains</h2>
      <p className="mt-2 text-[14px] leading-relaxed text-ui-fg2">Mo regarde tes mains par la caméra pour déplacer, zoomer et étirer. L&apos;image est traitée dans ton navigateur, ni envoyée, ni enregistrée. Aucun geste ne publie, ne supprime ni ne dépense.</p>
      {hands.camera.phase === "error" || hands.camera.phase === "cut" ? <div className="mt-5 rounded-xl border border-ui-line bg-ui-raised p-3 text-left"><HandsTrouble hands={hands} onClose={hands.closePanel} /></div> : (
        <div className="mt-6 flex flex-col items-center gap-2">
          <button type="button" autoFocus data-mo-hands-start onClick={hands.start} disabled={starting} className={`${MAIN} inline-flex items-center gap-2`}>{starting && <Loader2 className="h-4 w-4 animate-spin" />}{starting ? "Préparation…" : "Activer la caméra"}</button>
          <button type="button" onClick={hands.closePanel} className={QUIET}>Pas maintenant</button>
          <p className="mt-1 min-h-4 text-[12px] text-ui-muted" role="status">{starting ? "Accepte la caméra si ton navigateur le demande. La première fois, 23 Mo se chargent." : ""}</p>
        </div>
      )}
    </div>
  );
}

interface Shown { step: number; passed: boolean; wide: boolean; tall: boolean; hint: string | null; late: boolean }
const same = (a: Shown, b: Shown) => (Object.keys(a) as Array<keyof Shown>).every((k) => a[k] === b[k]);

function Tutorial({ hands, tutorial }: { hands: UseHands; tutorial: HandsTutorial }) {
  const read = useCallback((): Shown => { const t = performance.now(); return { step: tutorial.step, passed: tutorial.passed, wide: tutorial.wide, tall: tutorial.tall, hint: tutorial.hint(t), late: tutorial.late(t) }; }, [tutorial]);
  const [s, setS] = useState<Shown>(read);
  // Five looks a second are enough for the words; the small board is drawn at each picture.
  useEffect(() => {
    const look = () => { tutorial.tick(performance.now()); const next = read(); setS((was) => (same(was, next) ? was : next)); };
    const t = window.setInterval(look, 200);
    return () => window.clearInterval(t);
  }, [tutorial, read]);
  const skip = () => { tutorial.skip(performance.now()); setS(read()); };

  const step = TUTORIAL_STEPS[s.step];
  if (!step) return (
    <div className="px-6 py-10 text-center">
      <h2 id="mo-hands-title" className="text-xl font-medium">C&apos;est à toi</h2>
      <p className="mx-auto mt-2 max-w-sm text-[14px] leading-relaxed text-ui-fg2">Montre ta paume pour prendre la main. La souris et le clavier la reprennent quand tu veux. Échap éteint la caméra.</p>
      <button type="button" autoFocus onClick={hands.closePanel} className={`${MAIN} mt-6`}>Commencer</button>
    </div>
  );
  const stopped = hands.camera.phase === "error" || hands.camera.phase === "cut";
  const two = step.id === "zoom" || step.id === "stretch";
  return (
    <div className="flex flex-col gap-4 p-5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1" role="status">
          <h2 id="mo-hands-title" className="text-lg font-medium">{step.title}</h2>
          <p className="mt-0.5 text-[14px] text-ui-fg2">{step.text}</p>
        </div>
        <button type="button" onClick={hands.closePanel} className={`${QUIET} inline-flex shrink-0 items-center gap-1.5`}><X className="h-3.5 w-3.5" />Quitter le tuto</button>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {stopped ? <div className="flex aspect-[4/3] items-center rounded-xl border border-ui-line bg-ui-raised p-4"><HandsTrouble hands={hands} onClose={hands.closePanel} /></div> : (
          <div className="relative">
            <HandsPicture stream={hands.camera.stream} watch={hands.watch} className="aspect-[4/3] w-full rounded-xl border border-ui-line" />
            <span className="absolute inset-x-2 top-2 flex justify-center text-[12px] text-ui-fg"><span className="rounded-full bg-ui-bg/85 px-2.5 py-1">{HANDS_STATUS[hands.status].text}</span></span>
            <span className="absolute inset-x-2 bottom-2 flex justify-center text-[11px] text-ui-fg2"><span className="inline-flex items-center gap-1.5 rounded-full bg-ui-bg/85 px-2.5 py-1"><Lock className="h-3 w-3" />Image traitée ici, jamais envoyée</span></span>
          </div>
        )}
        <MiniBoard hands={hands} tutorial={tutorial} target={step.id === "move"} />
      </div>
      <p className="min-h-10 text-center text-[13px] leading-snug" role="status">
        {s.passed ? <span className="inline-flex items-center gap-1.5 font-medium text-ui-pos"><Check className="h-4 w-4" />Bien.</span>
          : hands.trouble ? <span className="text-ui-warn">{LIGHT_TEXT[hands.trouble]}</span>
          : s.hint ? <span className="text-ui-accent-ink">{s.hint}</span>
          : step.id === "stretch" ? <span className="text-ui-fg2">{s.wide ? "✓" : "○"} Plus large · {s.tall ? "✓" : "○"} Plus haute</span> : null}
        {two && s.late && !s.passed && <span className="block text-ui-fg2">Une seule main ? Passe, et dis à Mo : « zoome », « élargis la carte ».</span>}
      </p>
      <div className="flex items-center justify-between gap-3">
        <ol className="flex items-center gap-1.5" aria-label={`Étape ${s.step + 1} sur ${TUTORIAL_STEPS.length}`}>
          {TUTORIAL_STEPS.map((x, i) => <li key={x.id} className={`h-2 rounded-full ${i === s.step ? "w-5 bg-ui-accent" : i < s.step ? "w-2 bg-ui-pos" : "w-2 bg-ui-line-strong"}`} />)}
        </ol>
        <button type="button" autoFocus onClick={skip} disabled={s.passed} className={s.late ? MAIN : QUIET}>Passer cette étape</button>
      </div>
    </div>
  );
}

/** The board to try on: one card, one frame, drawn from the tutorial at each picture. */
function MiniBoard({ hands, tutorial, target }: { hands: UseHands; tutorial: HandsTutorial; target: boolean }) {
  const world = useRef<HTMLDivElement>(null), card = useRef<HTMLDivElement>(null);
  const { watch, miniRef } = hands;
  useEffect(() => {
    const draw = () => {
      const v = tutorial.view(), c = tutorial.card;
      if (world.current) world.current.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.k})`;
      if (card.current) { card.current.style.transform = `translate(${c.x}px, ${c.y}px)`; card.current.style.width = `${c.w}px`; card.current.style.height = `${c.h}px`; }
    };
    draw();
    return watch(draw);
  }, [watch, tutorial]);
  const boxOf = useCallback(() => { const v = tutorial.view(), c = tutorial.card; return { x: c.x * v.k + v.x, y: c.y * v.k + v.y, w: c.w * v.k, h: c.h * v.k }; }, [tutorial]);
  return (
    <div ref={miniRef} aria-label="Tableau d'essai" className="relative aspect-[4/3] w-full overflow-hidden rounded-xl border border-ui-line bg-ui-sunken">
      <div ref={world} className="absolute left-0 top-0 origin-top-left">
        {target && <div className="absolute rounded-2xl border-4 border-dashed border-ui-accent bg-ui-accent-soft" style={{ left: TARGET.x, top: TARGET.y, width: TARGET.w, height: TARGET.h }} />}
        <div ref={card} className="absolute left-0 top-0 rounded-xl border border-ui-line-strong bg-ui-raised p-5 text-ui-fg shadow-lg">
          <div className="text-[24px] font-medium">Carte d&apos;essai</div>
          <div className="mt-3 h-3 w-3/4 rounded-full bg-ui-line-strong" /><div className="mt-2.5 h-3 w-1/2 rounded-full bg-ui-line-strong" />
        </div>
      </div>
      <HandsOverlay watch={watch} place="tutorial" boxOf={boxOf} />
    </div>
  );
}
