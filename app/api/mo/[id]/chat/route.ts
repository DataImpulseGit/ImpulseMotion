/**
 * POST /api/mo/[id]/chat → one turn of Mo on this board, detached (lib/ai-jobs).
 *   body { message, via?, waitedMs?, said?, newer?, model?, effort?, account?, page?, tab? } → 202 { jobId }
 *   `via` = how it was said (click | text | voice | conversation): kept with the message, read by lib/mo/consent.ts;
 *   `waitedMs` = how long the sentence waited for the end of the previous turn (it is dated from when it was said).
 *   `said` = when it was said by the browser's clock, `newer` = the person has said something else since (lib/mo/pilot.ts creationProof);
 *   `page` = the path the person is on (sent by the orb present on every page), so
 *   "ouvre l'analyse de ce client" resolves against the page.
 *   `tab` = a tab of their Chrome is shared right now (« Mon Chrome »): an ordinary sentence is about it.
 *
 * Staff tool belt (same as the console: ads servers within the ACL scope, HQ,
 * Sheets, web, sandbox, client warehouses); the session is resumed per board
 * so a follow-up ("compare avec la semaine d'avant") costs only the new
 * message. The answer is parsed into cards when the job ends.
 */

import { NextRequest, NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth-helpers";
import { relayNewerSentence, type RelayChatBody, type RelayEffort, type RelayMessage, type RelayModel } from "@/lib/relay-chat";
import { runningJobCount, runningJobOf, startAiJob } from "@/lib/ai-jobs";
import { parseVia, saidAt } from "@/lib/mo/consent";
import { missedTurns, previousTurn } from "@/lib/mo/belt-choice";
import { describeCards } from "@/lib/mo/model";
import { creationProof, pilotRecent } from "@/lib/mo/pilot";
import { appendMoUserMessage, loadBoard, parseMoCards, parseMoMessages, postMoCards } from "@/lib/mo/thread";
import { moBeltFor, moRelayBase, moTurnContext } from "@/lib/mo/turn";
import { recordMoTurn } from "@/lib/mo/turns";

const MAX_RUNNING_JOBS_PER_USER = 3;
const MAX_HISTORY = 16;
const MAX_MESSAGE_CHARS = 4000;
const MODELS = new Set<RelayModel>(["sonnet", "opus", "fable"]);
const EFFORTS = new Set<RelayEffort>(["low", "medium", "high"]);
const ACCOUNT_RE = /^[a-z0-9][a-z0-9-]{1,30}$/;

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const t0 = Date.now();
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as { message?: unknown; via?: unknown; waitedMs?: unknown; said?: unknown; newer?: unknown; model?: unknown; effort?: unknown; account?: unknown; page?: unknown; tab?: unknown; retried?: unknown };
  const page = typeof body.page === "string" && /^\/[A-Za-z0-9\-_./?=&%:+,]{0,300}$/.test(body.page) ? body.page : null;
  const message = typeof body.message === "string" ? body.message.trim().slice(0, MAX_MESSAGE_CHARS) : "";
  if (!message) return NextResponse.json({ error: "message requis" }, { status: 400 });

  // Every read of the turn at once: each one is a round trip to the database, they used to queue one behind the other.
  const [board, running, runningCount, ctx] = await Promise.all([
    loadBoard(id, guard.session.userId),
    runningJobOf(id, guard.session.userId),
    runningJobCount(guard.session.userId),
    moTurnContext(guard.session),
  ]);
  if (!board) return NextResponse.json({ error: "not found" }, { status: 404 });
  // Refused, the sentence is still the person's last one (the orb, another tab of the app): the right to « Créer la campagne » goes with it.
  if (running) {
    await relayNewerSentence(guard.session.userId, board.id, body.said);
    return NextResponse.json({ error: "Mo répond déjà. Attends la fin de sa réponse.", jobId: running.id }, { status: 409 });
  }
  // Counted while a stale job of this board may have been closing: counted again before refusing.
  if (runningCount >= MAX_RUNNING_JOBS_PER_USER && await runningJobCount(guard.session.userId) >= MAX_RUNNING_JOBS_PER_USER) {
    await relayNewerSentence(guard.session.userId, board.id, body.said);
    return NextResponse.json({ error: `${MAX_RUNNING_JOBS_PER_USER} réponses sont déjà en cours sur ton compte. Attends qu'une se termine.` }, { status: 429 });
  }

  const cards = parseMoCards(board.cardsJson);
  const thread = parseMoMessages(board.messagesJson);
  const history = thread.slice(-MAX_HISTORY);
  const hasBrowserCard = cards.some((c) => c.type === "browser");
  const belt = moBeltFor(message, !!ctx.dataScope, { browserCard: hasBrowserCard, tabShared: body.tab === true, previous: previousTurn(thread) });
  const at = new Date().toISOString();
  // The board's inventory travels with the question (never into storage) so
  // "compare with that" resolves to a card id.
  const context = `\n\n[${page ? `Page actuelle de la personne : ${page}\n` : ""}Cartes à l'écran :\n${describeCards(cards)}]`;
  // Each belt has its own conversation: what was said on the board without this one travels with the message.
  const missed = missedTurns(thread, belt.name);
  const relayMessages: RelayMessage[] = [
    ...history.map((m) => ({ role: m.role, content: m.content.slice(0, 12_000) })),
    { role: "user", content: `${message}${missed ? `\n\n${missed}` : ""}${context}` },
  ];

  const model: RelayModel | undefined = MODELS.has(body.model as RelayModel) ? (body.model as RelayModel) : undefined;
  const effort: RelayEffort | undefined = EFFORTS.has(body.effort as RelayEffort) ? (body.effort as RelayEffort) : undefined;
  const account = typeof body.account === "string" && ACCOUNT_RE.test(body.account) && body.account !== "auto" ? body.account : undefined;

  // « Mon Chrome » is asked for: its card is on the board before the model's first step, so the person watches from the start.
  if (belt.name === "browser" && !hasBrowserCard) await postMoCards(board.id, [{ type: "browser", title: "Mon Chrome", subtitle: "Un onglet de ton Chrome, en direct · rien n'est publié sans ton clic" }], at);
  const relayBody: RelayChatBody = { ...moRelayBase(ctx, guard.session, board.id, belt, { ...(model ? { model } : {}), ...(effort ? { effort } : {}), account }), messages: relayMessages,
    // About the tab shared right now: the relay's fast loop first, this very turn if it cannot (lib/mo/pilot.ts).
    ...(belt.name === "browser" && body.tab === true ? { pilot: { message, recent: pilotRecent(thread), ...creationProof(body, parseVia(body.via), Date.now() - t0) } } : {}) };

  // The message first (a tool that asks for the person's agreement reads it there), then the turn.
  await appendMoUserMessage(board.id, message, saidAt(body.waitedMs), parseVia(body.via), belt.name);
  const readyMs = Date.now() - t0;
  const started = await startAiJob({
    relayBody,
    surface: "mo",
    userId: guard.session.userId,
    conversationId: board.id,
    title: message,
    usageContext: { feature: "mo", clientName: "—", user: { id: guard.session.userId, email: guard.session.user?.email ?? null, role: guard.session.role ?? "" } },
  });
  if ("error" in started) return NextResponse.json({ error: started.error }, { status: 502 });
  // Measured (spec §6): the row is opened now (path model), closed with its total time when the job ends (lib/ai-jobs.ts); the browser adds the first-card time.
  const turnId = await recordMoTurn({ userId: guard.session.userId, boardId: board.id, path: "model", jobId: started.jobId, retried: body.retried === true });
  console.log(`[mo/chat] ceinture=${belt.name} lectures=${readyMs} ms lancé=${Date.now() - t0} ms`);
  return NextResponse.json({ jobId: started.jobId, ...(turnId ? { turnId } : {}) }, { status: 202 });
}
