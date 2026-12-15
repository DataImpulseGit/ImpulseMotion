"use client";

/**
 * What one visual of a creatives card lets you do, shown on hover / focus:
 * Garder · Couper · Variations · Chiffres · FigCraft · PhotoCraft · Drive · Publier — and
 * the verdict badge (green kept, grey cut) once a verdict is given. Keyboard
 * on the selected card: G garder, X couper, D décliner, P publier (the hovered or focused
 * visual). The page runs the action (POST /api/mo/[id]/act).
 */

import { BarChart3, Check, CopyPlus, HardDrive, Loader2, PenTool, Scissors, Send, Wand2 } from "lucide-react";
import type { MoCreative } from "@/lib/mo/model";

export type CreativeAction = "keep" | "cut" | "variations" | "metrics" | "figcraft" | "photocraft" | "drive" | "publish";

export const ACTION_LABELS: Record<CreativeAction, string> = {
  keep: "Garder (G)", cut: "Couper (X)", variations: "Variations (D)", metrics: "Chiffres", figcraft: "FigCraft", photocraft: "PhotoCraft", drive: "Drive", publish: "Publier (P)",
};

const ICONS: Record<CreativeAction, typeof Check> = { keep: Check, cut: Scissors, variations: CopyPlus, metrics: BarChart3, figcraft: PenTool, photocraft: Wand2, drive: HardDrive, publish: Send };

/**
 * The actions that make sense for this visual: figures need a platform ad, publishing needs a file of ours, a variation
 * a picture. An ad of Meta's library is somebody else's: kept as a template or used as a start, never edited nor filed.
 */
export function actionsFor(item: Pick<MoCreative, "adId" | "assetId" | "link" | "image">): CreativeAction[] {
  const start: CreativeAction[] = item.image ? ["variations"] : [];
  if (item.adId?.startsWith("adlib:")) return ["keep", ...start];
  const platformAd = !!item.adId;
  const out: CreativeAction[] = ["keep", "cut", ...start];
  if (platformAd) out.push("metrics");
  out.push("figcraft", "photocraft", "drive");
  if (item.assetId) out.push("publish");
  return out;
}

/** A video is worked from its poster: said before the click. */
const labelOf = (a: CreativeAction, item: Pick<MoCreative, "video">) => (a === "variations" && item.video ? "Décliner l'image (D)" : ACTION_LABELS[a]);

/** The key pressed on the selected card → the action, or null. */
export function actionForKey(key: string): CreativeAction | null {
  const k = key.toLowerCase();
  return k === "g" ? "keep" : k === "x" ? "cut" : k === "d" ? "variations" : k === "p" ? "publish" : null;
}

export function CardActions({ item, busy, onAction }: { item: MoCreative; busy: CreativeAction | null; onAction: (action: CreativeAction) => void }) {
  const actions = actionsFor(item);
  return (
    <div data-card-actions className="absolute inset-x-1.5 bottom-1.5 flex flex-wrap items-center justify-center gap-0.5 rounded-xl border border-ui-line bg-ui-bg/90 backdrop-blur px-1 py-1 opacity-0 translate-y-1 transition-colors group-hover:opacity-100 group-hover:translate-y-0 group-focus-within:opacity-100 group-focus-within:translate-y-0 pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto">
      {actions.map((a) => {
        const Icon = ICONS[a];
        const active = (a === "keep" && item.verdict === "keep") || (a === "cut" && item.verdict === "cut");
        const tone = a === "keep" ? "hover:bg-emerald-500/25 hover:text-emerald-200" : a === "cut" ? "hover:bg-ui-raised hover:text-ui-fg" : a === "publish" || a === "variations" ? "hover:bg-ui-accent-soft hover:text-ui-accent-ink" : "hover:bg-ui-raised hover:text-ui-fg";
        return (
          <button key={a} type="button" data-action={a} title={labelOf(a, item)} aria-label={labelOf(a, item)} disabled={!!busy}
            onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onAction(a); }}
            className={`inline-flex items-center justify-center w-7 h-7 rounded-lg text-ui-fg2 transition-colors disabled:opacity-50 ${tone} ${active ? (a === "keep" ? "bg-emerald-500/25 text-emerald-200" : "bg-ui-raised text-ui-fg") : ""}`}>
            {busy === a ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Icon className="w-3.5 h-3.5" />}
          </button>
        );
      })}
    </div>
  );
}

/** Green « Gardée » / grey « Coupée » on the visual once judged. */
export function VerdictBadge({ verdict }: { verdict: MoCreative["verdict"] }) {
  if (!verdict) return null;
  return (
    <span data-verdict={verdict} className={`absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium shadow ${verdict === "keep" ? "bg-emerald-500/90 text-ui-fg" : "bg-ui-line-strong text-ui-fg"}`}>
      {verdict === "keep" ? <Check className="w-3 h-3" /> : <Scissors className="w-3 h-3" />} {verdict === "keep" ? "Gardée" : "Coupée"}
    </span>
  );
}
