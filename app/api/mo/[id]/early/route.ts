/**
 * POST /api/mo/[id]/early { message } → { started } — the person is still
 * speaking, a tab of their Chrome is shared: the relay's fast loop starts
 * thinking on what they have said so far and HOLDS every action
 * (server/pilot.mjs). Nothing is written on the board, nothing is played: only
 * the finished sentence, sent to /api/mo/[id]/chat like any other, can release
 * it, and only if it asks for the same thing. Same owner and belt checks as
 * that route.
 *
 * { newer: true, said } → they said something else while Mo works: nothing is
 * started, and « crée la campagne » said before no longer opens that click.
 */

import { NextRequest, NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth-helpers";
import { relayEarly } from "@/lib/relay-chat";
import { previousTurn } from "@/lib/mo/belt-choice";
import { pilotRecent } from "@/lib/mo/pilot";
import { loadBoard, parseMoMessages } from "@/lib/mo/thread";
import { moBeltFor, moBrowserOpen } from "@/lib/mo/turn";

export const maxDuration = 15;

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const reply = (json: object, status = 200) => NextResponse.json(json, { status, headers: { "Cache-Control": "no-store" } });
  if (!moBrowserOpen()) return reply({ started: false });
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { message?: unknown; newer?: unknown; said?: unknown } | null;
  if (body?.newer === true) { await relayEarly({ userId: guard.session.userId, boardId: id, text: "", recent: [], cancel: true, ...(typeof body.said === "number" ? { said: body.said } : {}) }); return reply({ started: false }); }
  const message = typeof body?.message === "string" ? body.message.trim().slice(0, 1000) : "";
  if (!message) return reply({ error: "message requis" }, 400);
  const board = await loadBoard(id, guard.session.userId);
  if (!board) return reply({ error: "not found" }, 404);
  const thread = parseMoMessages(board.messagesJson);
  // Figures, créas, HQ…: another belt answers those, there is nothing to start in the tab.
  if (moBeltFor(message, false, { tabShared: true, previous: previousTurn(thread) }).name !== "browser") return reply({ started: false });
  return reply({ started: await relayEarly({ userId: guard.session.userId, boardId: board.id, text: message, recent: pilotRecent(thread) }) });
}
