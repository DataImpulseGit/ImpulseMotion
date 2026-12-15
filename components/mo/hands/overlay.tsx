"use client";

/**
 * The hands over the board: the cursors (their ring closes with the fingers),
 * the card aimed at or held, the line between two hands, one label. Nothing
 * here takes the mouse. Everything is written by ref at each picture.
 */

import { useEffect, useRef } from "react";
import type { HandsFrame } from "@/lib/mo/hands";
import type { HandsPlace, UseHands } from "@/components/mo/hands/use-hands";

interface Box { x: number; y: number; w: number; h: number }
/** « Pince pour saisir » is for the first times. */
const LEARN_KEY = "mo:mains-pinces", LEARN = 5;
const RING = 2 * Math.PI * 22;

export function HandsOverlay({ watch, place, boxOf }: { watch: UseHands["watch"]; place: HandsPlace; /** Where a card is in this layer, in px, as it is now. */ boxOf: (id: string) => Box | null }) {
  const root = useRef<HTMLDivElement>(null);
  const boxRef = useRef(boxOf);
  useEffect(() => { boxRef.current = boxOf; }, [boxOf]);
  useEffect(() => {
    const el = root.current; if (!el) return;
    const part = <T extends Element>(name: string) => el.querySelector<T>(`[data-part="${name}"]`)!;
    const hands = [0, 1].map((i) => { const g = part<SVGGElement>(`hand${i}`), fingers = g.querySelector("g")!; return { g, ring: g.querySelector("circle")!, fingers, line: g.querySelector("line")!, dots: fingers.querySelectorAll("circle") }; });
    const palm = part<SVGGElement>("palm"), arc = palm.querySelectorAll("circle")[1], link = part<SVGLineElement>("link"), halo = part<HTMLDivElement>("halo"), label = part<HTMLDivElement>("label");
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let pinched = LEARN; try { pinched = Number(localStorage.getItem(LEARN_KEY) ?? 0); } catch { /* shown no more */ }
    let held: string | null = null;
    const show = (e: SVGElement | HTMLElement, on: boolean) => { e.style.opacity = on ? "1" : "0"; };
    return watch((f: HandsFrame, where) => {
      if (where !== place) return;
      const cursors = [...f.cursors].sort((a, b) => Number(b.lead) - Number(a.lead));
      hands.forEach(({ g, ring, fingers, line, dots }, i) => {
        const c = cursors[i]; show(g, !!c); if (!c) return;
        const r = 7 + 11 * c.open, color = c.closed ? "var(--ui-accent)" : c.lead ? "var(--ui-accent-ink)" : "var(--ui-fg)", d = (c.closed ? 0 : c.open) * 14;
        g.setAttribute("transform", `translate(${c.x} ${c.y})`);
        ring.setAttribute("r", String(r)); ring.style.stroke = color; ring.style.fill = c.closed ? color : "transparent"; ring.style.strokeWidth = c.closed ? "4" : "2";
        fingers.setAttribute("transform", `rotate(${(c.angle * 180) / Math.PI})`);
        line.setAttribute("x1", String(-d)); line.setAttribute("x2", String(d)); line.style.stroke = color;
        dots.forEach((dot, n) => { dot.setAttribute("cx", String(n ? d : -d)); dot.style.fill = c.closed ? "var(--ui-on-accent)" : color; });
      });
      const two = f.status === "zoom" && cursors.length === 2 && cursors.every((c) => c.closed);
      show(link, two);
      if (two) { link.setAttribute("x1", String(cursors[0].x)); link.setAttribute("y1", String(cursors[0].y)); link.setAttribute("x2", String(cursors[1].x)); link.setAttribute("y2", String(cursors[1].y)); }

      const box = el.getBoundingClientRect();
      const hand = f.hands[0], at = cursors[0] ?? (hand ? { x: (hand.center.x / f.aspect) * box.width, y: hand.center.y * box.height } : null);
      // The first instants are not shown: an open hand passing by is not a palm held.
      const palming = f.palm > 0.2 && !!at;
      show(palm, palming && !still);
      if (palming) { palm.setAttribute("transform", `translate(${at.x} ${at.y})`); arc.style.strokeDashoffset = String(RING * (1 - f.palm)); }

      const id = f.held ?? f.aimed, b = id ? boxRef.current(id) : null;
      show(halo, !!b);
      if (b) { halo.style.transform = `translate(${b.x}px, ${b.y}px)`; halo.style.width = `${b.w}px`; halo.style.height = `${b.h}px`; halo.dataset.held = f.held ? "1" : "0"; }
      if (f.held && f.held !== held && pinched < LEARN) { pinched++; try { localStorage.setItem(LEARN_KEY, String(pinched)); } catch { /* this visit only */ } }
      held = f.held;
      const arrow = f.axis === "x" ? "↔ " : f.axis === "y" ? "↕ " : "";
      const text = palming && still ? String(Math.max(1, Math.ceil((1 - f.palm) * 3))) : f.label ? arrow + f.label : f.aimed && pinched < LEARN ? "Pince pour saisir" : "";
      show(label, !!text && !!at);
      if (text && at) {
        if (label.textContent !== text) label.textContent = text;
        // Zooming, it is written between the two hands.
        const x = two ? (cursors[0].x + cursors[1].x) / 2 : at.x, y = two ? (cursors[0].y + cursors[1].y) / 2 : at.y;
        label.style.transform = `translate(${Math.min(box.width - 80, Math.max(80, x))}px, ${Math.min(box.height - 30, y + 26)}px) translateX(-50%)`;
      }
    });
  }, [watch, place]);

  const fade = "opacity-0 transition-opacity duration-[120ms] motion-reduce:transition-none";
  return (
    <div ref={root} data-mo-hands aria-hidden className="absolute inset-0 overflow-hidden pointer-events-none">
      <div data-part="halo" className={`absolute left-0 top-0 rounded-xl ring-2 ring-ui-accent/40 data-[held='1']:ring-4 data-[held='1']:ring-ui-accent ${fade}`} />
      <svg className="absolute inset-0 w-full h-full">
        <line data-part="link" className={fade} stroke="var(--ui-fg)" strokeWidth={1.5} strokeDasharray="5 5" />
        {[0, 1].map((i) => (
          <g key={i} data-part={`hand${i}`} className={fade}>
            <circle r={18} />
            <g><line strokeWidth={1.5} /><circle r={4} /><circle r={4} /></g>
          </g>
        ))}
        <g data-part="palm" className={fade}>
          <circle r={22} fill="none" stroke="var(--ui-line-strong)" strokeWidth={4} />
          <circle r={22} fill="none" stroke="var(--ui-accent-ink)" strokeWidth={4} strokeLinecap="round" strokeDasharray={RING} transform="rotate(-90)" />
        </g>
      </svg>
      <div data-part="label" className={`absolute left-0 top-0 whitespace-nowrap rounded-full bg-ui-bg/95 px-2.5 py-1 text-[12px] font-medium tabular-nums text-ui-fg ${fade}`} />
    </div>
  );
}
