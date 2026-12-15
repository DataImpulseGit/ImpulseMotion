"use client";

/** What « Mains » adds over the board of Mo's page, while the camera runs (or says why it does not): the cursors and the corner with the camera. */

import { useCallback, type RefObject } from "react";
import { HandsOverlay } from "@/components/mo/hands/overlay";
import { HandsVignette } from "@/components/mo/hands/vignette";
import type { UseHands } from "@/components/mo/hands/use-hands";

export function HandsLayer({ hands, stageRef, covered }: { hands: UseHands; stageRef: RefObject<HTMLDivElement | null>; /** Px of the right edge hidden under an open menu: the dot of the camera is never hidden. */ covered: number }) {
  // Read from the page itself: the card is where it is drawn, gesture, glide and fold included.
  const boxOf = useCallback((id: string) => {
    const stage = stageRef.current, key = CSS.escape(id);
    const el = stage?.querySelector(`[data-card][data-card-id="${key}"], [data-frame][data-card-id="${key}"]`);
    if (!stage || !el) return null;
    const a = stage.getBoundingClientRect(), b = el.getBoundingClientRect();
    return { x: b.left - a.left, y: b.top - a.top, w: b.width, h: b.height };
  }, [stageRef]);
  if (hands.panel || hands.camera.phase === "off") return null;
  return (
    <>
      {hands.camera.phase === "on" && <HandsOverlay watch={hands.watch} place="board" boxOf={boxOf} />}
      {/* Above the zoom buttons (components/mo/board.tsx), which step up on a narrow window. */}
      <HandsVignette hands={hands} covered={covered} className="absolute z-20 right-5 bottom-36 min-[1640px]:bottom-16" />
    </>
  );
}
