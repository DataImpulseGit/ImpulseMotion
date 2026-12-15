/**
 * GET /api/mo/[id]/source/[cardId] — the picture a Variations card starts
 * from, when it came from Meta's library: our copy, since Meta's links die
 * within days. Staff only, on their own board; the file is the one written on
 * the card by the server, never asked by name.
 */

import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth-helpers";
import { relayFileBytes } from "@/lib/mo/filing";
import { loadBoard, parseMoCards } from "@/lib/mo/thread";
import { isVariationsCard } from "@/lib/mo/variations";

export const maxDuration = 30;

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; cardId: string }> }) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const { id, cardId } = await params;
  const board = await loadBoard(id, guard.session.userId);
  const card = board ? parseMoCards(board.cardsJson).find((c) => c.id === cardId) : null;
  const file = isVariationsCard(card) ? card.variations.source.file : undefined;
  const got = file ? await relayFileBytes(file) : null;
  if (!got || !/^image\/(png|jpeg|webp)$/.test(got.mimeType)) return NextResponse.json({ error: "introuvable" }, { status: 404 });
  return new Response(new Uint8Array(got.buf), { headers: { "Content-Type": got.mimeType, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
}
