"use client";

/** What the camera sees, in a mirror and darkened, with the hands drawn over it. The video plays the stream in place; the drawing is written at each picture, without React. */

import { useEffect, useRef } from "react";
import type { HandsFrame, HandRead } from "@/lib/mo/hands";
import type { UseHands } from "@/components/mo/hands/use-hands";

const BONES = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [5, 9, 10, 11, 12], [9, 13, 14, 15, 16], [13, 17, 18, 19, 20], [0, 17]];

export function HandsPicture({ stream, watch, zone = false, className }: { stream: MediaStream | null; watch: UseHands["watch"]; /** The dotted working zone. */ zone?: boolean; className?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const v = video.current; if (!v) return;
    v.srcObject = stream;
    if (stream) void v.play().catch(() => undefined);
    return () => { v.srcObject = null; };
  }, [stream]);
  useEffect(() => {
    const el = canvas.current, ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const css = getComputedStyle(el), lead = css.getPropertyValue("--ui-accent-ink"), other = css.getPropertyValue("--ui-fg"), faint = css.getPropertyValue("--ui-muted");
    const stop = watch((f) => paint(ctx, el, f, zone, { lead, other, faint }));
    return () => { stop(); ctx.clearRect(0, 0, el.width, el.height); };
  }, [watch, zone]);
  return (
    <div className={`relative overflow-hidden bg-ui-sunken ${className ?? ""}`}>
      <video ref={video} muted playsInline aria-hidden className="absolute inset-0 w-full h-full object-cover -scale-x-100 brightness-[0.55]" />
      <canvas ref={canvas} aria-hidden className="absolute inset-0 w-full h-full" />
    </div>
  );
}

function paint(ctx: CanvasRenderingContext2D, el: HTMLCanvasElement, f: HandsFrame, zone: boolean, ink: { lead: string; other: string; faint: string }) {
  const dpr = window.devicePixelRatio || 1, w = el.clientWidth, h = el.clientHeight;
  if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) { el.width = Math.round(w * dpr); el.height = Math.round(h * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  // Same crop as the video (object-cover).
  const s = Math.max(w / f.aspect, h), ox = (w - f.aspect * s) / 2, oy = (h - s) / 2;
  if (zone && f.zone) { ctx.setLineDash([4, 4]); ctx.lineWidth = 1; ctx.strokeStyle = ink.faint; ctx.strokeRect(ox + f.zone.x * s, oy + f.zone.y * s, f.zone.w * s, f.zone.h * s); ctx.setLineDash([]); }
  const thick = Math.max(1.5, w / 160);
  const draw = (hand: HandRead, color: string) => {
    ctx.strokeStyle = ctx.fillStyle = color; ctx.lineWidth = thick; ctx.lineJoin = ctx.lineCap = "round";
    ctx.beginPath();
    for (const bone of BONES) bone.forEach((i, n) => { const p = hand.points[i]; ctx[n ? "lineTo" : "moveTo"](ox + p.x * s, oy + p.y * s); });
    ctx.stroke();
    for (const i of [4, 8]) { const p = hand.points[i]; ctx.beginPath(); ctx.arc(ox + p.x * s, oy + p.y * s, thick * 2, 0, Math.PI * 2); ctx.fill(); }
  };
  f.hands.forEach((hand, i) => draw(hand, i ? ink.other : ink.lead));
  if (f.palm > 0 && f.hands[0]) { const p = f.hands[0].center; ctx.strokeStyle = ink.other; ctx.lineWidth = thick * 1.5; ctx.beginPath(); ctx.arc(ox + p.x * s, oy + p.y * s, f.hands[0].size * s * 0.7, -Math.PI / 2, -Math.PI / 2 + f.palm * Math.PI * 2); ctx.stroke(); }
}
