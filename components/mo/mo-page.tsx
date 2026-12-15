"use client";

/**
 * /mo — the consultant's Mo workspace. Full-screen board over the app chrome:
 * the violet wave behind, the client frames and the cards in front, the
 * composer at the bottom (text + microphone, always there), the pages rail on
 * the left (« Aujourd'hui », client pages, free pages), the journal of the day
 * on the right, ⌘K for clients / actions / pages. Hold SPACE (or the orb) to
 * talk; release to send. The moment a message leaves, a ghost card marks where
 * the answer will land (inside the client's frame); its cards replace the
 * ghost. Mo writes every answer and says it only when nothing could be shown
 * (components/mo/use-speak-policy.ts). « Conversation » keeps the microphone
 * open from one sentence to the next (components/mo/use-conversation.ts); a
 * sentence said while Mo works waits its turn. /mo opens « Aujourd'hui », /mo?b= a page. The
 * « Mo » intro plays once (localStorage).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Briefcase, ChevronDown, ChevronUp, Columns3, Expand, FileOutput, Frame as FrameIcon, LayoutGrid, Maximize2, Minimize, Rows3, Scan, Search, Volume2, VolumeX, X } from "lucide-react";
import { Board, type BoardHandle } from "@/components/mo/board";
import { MoCardView, MoGhostCard, MoUploadCard, type CardBusy, type Ghost, type PublishEdits, type Upload, type WholeCardAction } from "@/components/mo/card";
import { MoFrameView, MoGhostFrame } from "@/components/mo/frame";
import { EdgeHandle } from "@/components/mo/edge-handle";
import { useBoardSpace } from "@/components/mo/use-board-space";
import { useHands } from "@/components/mo/hands/use-hands";
import { HandsLayer } from "@/components/mo/hands/layer";
import { HandsPanel } from "@/components/mo/hands/panel";
import { PagesRail } from "@/components/mo/pages-rail";
import { JournalRail } from "@/components/mo/journal-rail";
import { MoPalette, type PaletteMode } from "@/components/mo/mo-palette";
import type { ClientRow } from "@/components/client-palette";
import type { MoLayout } from "@/lib/mo/layout-spec";
import { frameChildren, frames as framesOf, isFrame, layoutWithFrames, type MoFrame } from "@/lib/mo/frames";
import { pageTitle, type MoPages } from "@/lib/mo/pages";
import { patched } from "@/lib/mo/board-api";
import { localDay, type JournalEntry } from "@/lib/mo/journal";
import type { CreativeAction } from "@/components/mo/card-actions";
import { Composer, type ComposerAsk, type ComposerHandle } from "@/components/mo/composer";
import { hqConfirmTarget } from "@/lib/mo/hq-draft";
import { warmMoBoard } from "@/components/mo/warm";
import { createBoardWatch, LIVE_POLL_MS, oneAtATime } from "@/lib/mo/live-cards";
import { WaveCanvas, type WaveMood } from "@/components/mo/wave-canvas";
import { useVoice } from "@/components/mo/use-voice";
import { useEarlyStart } from "@/components/mo/use-early-start";
import { useConversation } from "@/components/mo/use-conversation";
import { useSpeakPolicy } from "@/components/mo/use-speak-policy";
import { judgeTurnEnd } from "@/lib/mo/turn-end";
import { dropPhrase, enqueuePhrase, isCorrection, isMumble, leftBehind, parseVoiceOrder, pickChip, QUEUE_MAX, type QueuedPhrase } from "@/lib/mo/conversation";
import type { MoVia } from "@/lib/mo/consent";
import { nextEscape } from "@/lib/mo/escape";
import { boardKey, isTypingIn } from "@/lib/mo/shortcuts";
import { CARD_SIZES, COL_GAP, type MoBoardData, type MoCard, type MoCardPatch, type MoCardSpec } from "@/lib/mo/model";
import { applySheetEdit, type SheetEdit } from "@/lib/mo/sheet";
import { useMonthly } from "@/components/mo/use-monthly";
import { useCreatives } from "@/components/mo/use-creatives";
import { MoClients } from "@/components/mo/variations-body";
import { shownItems } from "@/lib/mo/library";
import { isVariationsCard } from "@/lib/mo/variations";
import { MAX_UPLOAD_BYTES, cardClientOf, fileKindOf, isSheetCard, type SheetCard } from "@/lib/mo/act";
import { linkAnchors, linkPath, rectOf, topZ, type ArrangeLayout, type Rect } from "@/lib/mo/geometry";
import { myChrome } from "@/lib/mo/my-chrome";
import { LastSentence } from "@/lib/mo/pilot";
import { PERIOD_OPTIONS, completeQuickAsk, ghostTitle, orderClientCandidates, parseFactoryIntent, parseFollowUpIntent, parseFollowUpQuick, parseNavIntent, parseQuickIntent, targetIndexes, withClientAliases, type IntentClient, type QuickAsk, type QuickFollowUp, type QuickResult } from "@/lib/mo/intents";
import { cardRemovedTooSoon, misunderstoodBy } from "@/lib/mo/measure";
import { VOICE_MODES, asksAloud, asksToRepeat, boardChange, type VoiceMode } from "@/lib/mo/voice";
import { actStatusLabel, moStatusLabel } from "@/lib/mo/status";
import { readLastPage, readView, saveLastPage, saveView, startPageId } from "@/lib/mo/last-page";
import { AI_JOB_STARTED_EVENT, followJob, stopJob, type JobEvent, type JobOutcome } from "@/lib/ai-job-client";
import { INITIAL_ACTIVITY, reduceActivity, type ActivityState } from "@/lib/ai-activity";

interface Run { jobId: string; startedAt: number; activity: ActivityState }
/** The last turn measured (spec §6): its MoTurn id, what was said, when, the cards it produced — to detect a reformulation, a 👎, a card removed at once. */
interface LastTurn { id: string | null; text: string; at: number; cardIds: string[]; path: "nav" | "quick" | "act" | "model" | "ask"; firstCardSent: boolean }
interface QuickResponse { say: string; cardIds: string[]; cards?: MoCard[]; messages?: MoBoardData["messages"]; turnId?: string | null; needs?: "client" | "brands" | "card"; question?: string; options?: string[]; error?: string; failed?: boolean }
/** How a sentence reached Mo: a chip is a click; `waitedMs` = it waited for the end of the turn before. */
interface SendOptions { fromChip?: boolean; via?: MoVia; waitedMs?: number; /** When it was said, for a sentence that waited. */ saidAt?: number; /** « Réessayer »: a click, not the sentence said again. */ again?: boolean; /** Saying it already made Mo quiet: a « stop » has then done its work. */ silencedMo?: boolean }
const WHICH_TO_CLOSE = "Laquelle je ferme ?";
/** Cards taken off the board, until « Annuler » is over. */
interface Removed { cards: MoCard[]; freed: Array<{ id: string; frame: string }>; timer: number }
/** An action of the board running (POST /api/mo/[id]/act): which card, which button, since when. */
interface Acting { cardId: string | null; key: CardBusy; action: string; startedAt: number }
interface ActResponse { say?: string; cardIds?: string[]; card?: MoCard; open?: string; needs?: { adset: Array<{ adsetId: string; adset: string; campaign: string; spend_30d: number; status: string | null }> }; turnId?: string; error?: string }
const MAX_DROP_FILES = 10;
const readDataUrl = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(f); });

/** The « Mo » wordmark plays on the first visit only. */
const INTRO_KEY = "mo:intro-seen";
const rectOfCard = (c: MoCard) => ({ x: c.x, y: c.y, w: c.w, h: c.h ?? CARD_SIZES[c.type].h });
/** Chips offered when Mo asks for the client (the rest behind « autre… »). */
const MAX_CHIPS = 6;

const SUGGESTIONS = [
  "Hello Mo, montre-moi les créas Meta de Naturalia postées vendredi avec CPA, CPL et leads.",
  "Compare ça avec les créas de la semaine d'avant.",
  "Quel client a le CPL le plus bas sur Meta cette semaine ?",
];

export function MoPage() {
  const router = useRouter();
  const params = useSearchParams();
  const wanted = params.get("b");
  const boardRef = useRef<BoardHandle>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const kRef = useRef(1);
  /** The page the camera belongs to (set once the page's view is placed): only then is it remembered for that page. */
  const viewOwner = useRef<string | null>(null);
  const [board, setBoard] = useState<MoBoardData | null>(null);
  const [pages, setPages] = useState<MoPages | null>(null);
  const [run, setRunState] = useState<Run | null>(null);
  /** The same, read at once: a sentence can arrive between two renders. */
  const runRef = useRef<Run | null>(null);
  const setRun = useCallback((next: Run | null | ((r: Run | null) => Run | null)) => { runRef.current = typeof next === "function" ? next(runRef.current) : next; setRunState(runRef.current); }, []);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [lastSaid, setLastSaid] = useState<{ you: string; mo: string | null } | null>(null);
  const [intro, setIntro] = useState(false);
  const [palette, setPalette] = useState<{ open: boolean; mode: PaletteMode }>({ open: false, mode: "all" });
  /** The menu of a frame (right-click / ⋯): screen point and frame id. */
  const [menu, setMenu] = useState<{ frameId: string; x: number; y: number } | null>(null);
  const [journal, setJournal] = useState<{ day: string; entries: JournalEntry[]; loading: boolean }>({ day: localDay(), entries: [], loading: false });
  /** Bumped after anything Mo did, so the journal refreshes. */
  const [journalTick, setJournalTick] = useState(0);
  /** The placeholder card drawn where the answer will land, from the send to the first real card. */
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const ghostRef = useRef<Ghost | null>(null);
  useEffect(() => { ghostRef.current = ghost; }, [ghost]);
  /** Mo is missing one thing (the client, the period): chips in the composer. */
  const [ask, setAsk] = useState<QuickAsk | null>(null);
  /** Chips of an action in progress (which ad set, which visual, which client for a dropped file). */
  const [choice, setChoice] = useState<ComposerAsk | null>(null);
  /** The action of the board running now (verdict, publication, file…), shown in the composer's state line. */
  const [acting, setActingState] = useState<Acting | null>(null);
  const actingRef = useRef<Acting | null>(null);
  const setActing = useCallback((next: Acting | null) => { actingRef.current = next; setActingState(next); }, []);
  /** Sentences said while Mo works, sent in order at the end of the turn (three at most). */
  const [queued, setQueuedState] = useState<QueuedPhrase[]>([]);
  const queuedRef = useRef<QueuedPhrase[]>([]);
  const setQueued = useCallback((next: QueuedPhrase[]) => { queuedRef.current = next; setQueuedState(next); }, []);
  const queuedId = useRef(0);
  /** The turn is being posted and must stop as soon as its job exists. */
  const stopWanted = useRef(false);
  /** Files dropped on the board, being sent (their local preview sits where the card will land). */
  const [uploads, setUploads] = useState<Upload[]>([]);
  /** The visual the pointer or the focus is on (« garde celle-là »). */
  const hotItem = useRef<{ cardId: string; index: number } | null>(null);
  const composerRef = useRef<ComposerHandle>(null);
  /** The only door to Mo's voice (lib/mo/voice.ts shouldSpeak). */
  const speech = useSpeakPolicy();
  const { tell } = speech;
  /** The key or the orb went down while Mo was speaking: this sentence made it quiet. */
  const silencedByTalk = useRef(false);
  /** The cards as they were when the turn started: what changed since is what the answer shows. */
  const cardsAtStart = useRef<MoCard[]>([]);
  const follower = useRef<AbortController | null>(null);
  const pending = useRef<Map<string, MoCardPatch>>(new Map());
  const flushTimer = useRef<number | null>(null);
  /** Cards just taken off, for 5 s (and what they held: the cards of a frame). Read at once through the ref. */
  const [undo, setUndoState] = useState<Removed | null>(null);
  const undoRef = useRef<Removed | null>(null);
  const setUndo = useCallback((u: Removed | null) => { undoRef.current = u; setUndoState(u); }, []);
  /** The last turn, for the measures (reformulation within 60 s, 👎, card removed within 30 s). */
  const lastTurn = useRef<LastTurn | null>(null);
  /** Fire-and-forget writes of the measures (never block a turn). */
  const patchTurn = useCallback((id: string | null, patch: Record<string, unknown>) => { if (!id) return; void fetch(`/api/mo/turn/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) }).catch(() => undefined); }, []);
  const createTurn = useCallback(async (body: Record<string, unknown>): Promise<string | null> => { try { const r = await fetch("/api/mo/turn", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); const j = (await r.json().catch(() => ({}))) as { id?: string | null }; return j.id ?? null; } catch { return null; } }, []);
  /** The first card of the running turn landed: its delay goes on the turn (once). */
  const firstCardLanded = useCallback(() => { const t = lastTurn.current; if (!t || t.firstCardSent) return; t.firstCardSent = true; patchTurn(t.id, { firstCardMs: Date.now() - t.at }); }, [patchTurn]);
  /** Streamed answer of the running turn, to catch « say » before the JSON is complete. */
  const streamText = useRef("");
  /** Ids of the cards the person already has (new ones found by the live refresh get the spotlight). */
  const knownIds = useRef<Set<string>>(new Set());
  const boardStateRef = useRef<MoBoardData | null>(null);
  useEffect(() => { boardStateRef.current = board; }, [board]);
  const lastSaidRef = useRef<{ you: string; mo: string | null } | null>(null);
  useEffect(() => { lastSaidRef.current = lastSaid; }, [lastSaid]);

  // ── Loading ───────────────────────────────────────────────────────────
  /** What the server sends while a move or a removal is still on its way: what the person did stays. */
  const withMine = useCallback(<B extends { cards: MoCard[] }>(b: B): B => {
    const off = new Set(undoRef.current?.cards.map((c) => c.id) ?? []);
    if (!off.size && !pending.current.size) return b;
    return { ...b, cards: b.cards.filter((c) => !off.has(c.id) && !pending.current.get(c.id)?.removed).map((c) => { const p = pending.current.get(c.id); return p ? patched(c, p) : c; }) };
  }, []);
  const loadBoard = useCallback(async (id: string) => {
    const r = await fetch(`/api/mo/${id}`, { cache: "no-store" });
    if (!r.ok) throw new Error(r.status === 404 ? "Session introuvable" : `Erreur ${r.status}`);
    const j = (await r.json()) as { board: MoBoardData; jobId: string | null };
    j.board = withMine(j.board);
    setBoard(j.board);
    knownIds.current = new Set(j.board.cards.map((c) => c.id));
    warmMoBoard(j.board.id);
    return j;
  }, [withMine]);

  /** The pages of the workspace (rail): home, client pages, free pages. */
  const loadPages = useCallback(async (): Promise<MoPages | null> => {
    const r = await fetch("/api/mo", { cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json()) as { home: MoPages["home"]; pages: { client: MoPages["client"]; free: MoPages["free"] } };
    const p: MoPages = { home: j.home, client: j.pages?.client ?? [], free: j.pages?.free ?? [] };
    pagesRef.current = p;
    setPages(p);
    return p;
  }, []);
  const listBoards = loadPages;
  /** The pages as last loaded (set at once, before React renders them: openPage needs the home id right after the first load). */
  const pagesRef = useRef<MoPages | null>(null);

  /** Shows a page: URL, board, running reply, view on its cards, last exchange. */
  const openPage = useCallback(async (id: string, focusIds?: string[]) => {
    setFresh(new Set()); setSelected(new Set()); setGhost(null); setMenu(null);
    viewOwner.current = null;
    leavePage.current();
    const home = pagesRef.current?.home.id;
    router.replace(id === home ? "/mo" : `/mo?b=${id}`);
    const from = boardStateRef.current?.id;
    const j = await loadBoard(id);
    // What waited was said about the page left: it must not be answered on this one.
    if (from && from !== id && queuedRef.current.length) { setError(leftBehind(queuedRef.current)); setQueued([]); }
    // Back on /mo later, this page reopens (lib/mo/last-page.ts).
    if (home) saveLastPage(home, id);
    if (j.jobId) { cardsAtStart.current = j.board.cards; speech.begin(); followRef.current?.(j.jobId, id); }
    const last = [...j.board.messages].reverse();
    const you = last.find((m) => m.role === "user");
    setLastSaid(you ? { you: you.content, mo: last.find((m) => m.role === "assistant")?.say ?? null } : null);
    window.setTimeout(() => {
      const wanted = focusIds?.length ? j.board.cards.filter((c) => focusIds.includes(c.id)) : [];
      viewOwner.current = id;
      if (wanted.length) { setSelected(new Set(wanted.map((c) => c.id))); boardRef.current?.fit(wanted.map(rectOfCard), 90, { kMin: 0.5, kMax: 1 }); return; }
      // The camera of last time on this page, else every card in view.
      const saved = home && j.board.cards.length ? readView(home, id) : null;
      if (saved) { boardRef.current?.setView(fromHomeRef.current(saved)); return; }
      const rects = j.board.cards.map(rectOfCard);
      if (rects.length) boardRef.current?.fit(rects, 90);
    }, 60);
    return j.board;
  }, [loadBoard, router, speech, setQueued]);
  const layOutRef = useRef<(layout: MoLayout) => void>(() => undefined);
  /** A card just laid is looked at, at once: chosen, whole, as large as it can be. Once more if its content makes it grow right after. */
  const lookRef = useRef<(ids: string[]) => void>(() => undefined);
  const lookedAt = useRef<{ ids: string[]; until: number } | null>(null);
  const followRef = useRef<((jobId: string, boardId: string) => void) | null>(null);
  /** What was moved or closed on the page left is saved there, and can no longer be undone here (set below). */
  const leavePage = useRef<() => void>(() => undefined);
  const fromHomeRef = useRef((v: { x: number; y: number; k: number }) => v);

  /** A new page: free, or the client's (created when missing). Opens it. */
  const createPage = useCallback(async (body: { kind: "free"; title?: string } | { kind: "client"; clientId: string }) => {
    const r = await fetch("/api/mo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = (await r.json().catch(() => ({}))) as { board?: MoBoardData; error?: string };
    if (!r.ok || !j.board) throw new Error(j.error ?? "Impossible de créer la page");
    await loadPages();
    await openPage(j.board.id);
    warmMoBoard(j.board.id);
    return j.board;
  }, [loadPages, openPage]);
  const createBoard = useCallback(() => createPage({ kind: "free" }), [createPage]);

  // ── Following a reply ─────────────────────────────────────────────────
  const finishTurn = useCallback(async (id: string, outcome: JobOutcome) => {
    // The "done" event is released after the answer is stored; a short retry covers a slow write anyway.
    // The person went to another page meanwhile: the answer waits on its own board, nothing moves under their eyes.
    const elsewhere = () => !!boardStateRef.current && boardStateRef.current.id !== id;
    const leaveIt = () => { setGhost(null); setJournalTick((t) => t + 1); };
    if (elsewhere()) { leaveIt(); return; }
    let j: Awaited<ReturnType<typeof loadBoard>> | null = null;
    let end = judgeTurnEnd(null, outcome);
    for (let attempt = 0; attempt < 4; attempt++) {
      j = await loadBoard(id).catch(() => null);
      end = judgeTurnEnd(j?.board.messages ?? null, outcome);
      if (!end.readAgain) break;
      await new Promise((r) => window.setTimeout(r, 500 * (attempt + 1)));
      if (elsewhere()) { leaveIt(); return; }
    }
    if (end.failure) tell(end.failure, { failed: true });
    if (!j) { setError("Mo n'a pas répondu."); return; }
    // Without a new answer, the last one on the board is an old one: neither written again nor said.
    const last = end.answer;
    const ids = new Set(last?.cardIds ?? []);
    setFresh(ids);
    knownIds.current = new Set(j.board.cards.map((c) => c.id));
    if (ids.size) firstCardLanded();
    if (lastTurn.current && lastTurn.current.path === "model") lastTurn.current.cardIds = [...ids];
    // The answer is in: the ghost has done its job (a card replaced it, or Mo only spoke).
    setGhost((g) => (g && g.state === "pending" ? null : g));
    if (last) setLastSaid((s) => ({ you: s?.you ?? "", mo: last.say ?? null }));
    if (last?.say && outcome !== "failed") {
      const change = boardChange(cardsAtStart.current, j.board.cards);
      speech.end(last.say, { shown: change.shown || !!last.open || !!last.layout, question: change.question });
    }
    // Moved as asked once the cards of this turn are on the board: like any order, « Annuler » takes it back.
    const laid = j.board.cards.filter((c) => ids.has(c.id) && !isFrame(c)).map((c) => c.id);
    if (last?.layout && outcome !== "failed") window.setTimeout(() => { if (elsewhere()) return; layOutRef.current(last.layout!); if (laid.length && !last.layout!.focus) lookRef.current(laid); }, 120);
    else if (laid.length) window.setTimeout(() => { if (!elsewhere()) lookRef.current(laid); }, 60);
    setJournalTick((t) => t + 1);
    // Mo was asked to open a page: the board stays (reopened from the rail), the page comes up once the sentence is said.
    if (last?.open && !last.cardIds?.length) window.setTimeout(() => router.push(last.open!), 900);
  }, [loadBoard, router, firstCardLanded, speech, tell]);

  const follow = useCallback((jobId: string, boardId: string) => {
    follower.current?.abort();
    const ctl = new AbortController();
    follower.current = ctl;
    setRun({ jobId, startedAt: Date.now(), activity: INITIAL_ACTIVITY });
    streamText.current = "";
    // A tool of Mo may show something by itself: what is said then waits for the board.
    let moToolRan = false;
    // The cards a tool posts land on the board while the turn still runs: read as soon as the tool is done (its event in the stream), light the new ones up.
    const boardMayHaveChanged = createBoardWatch();
    const readCards = oneAtATime(async () => {
      if (ctl.signal.aborted) return;
      await fetch(`/api/mo/${boardId}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j: { board: MoBoardData } | null) => {
        // A turn that ended meanwhile has loaded the board itself (finishTurn).
        if (!j || ctl.signal.aborted || follower.current !== ctl) return;
        const added = j.board.cards.filter((c) => !knownIds.current.has(c.id));
        if (!added.length) return;
        for (const c of added) knownIds.current.add(c.id);
        setBoard(withMine(j.board));
        setGhost(null);
        firstCardLanded();
        setFresh((f) => new Set([...f, ...added.map((c) => c.id)]));
        const laid = added.filter((c) => !isFrame(c)).map((c) => c.id);
        if (laid.length) window.setTimeout(() => lookRef.current(laid), 60);
      });
    });
    // Fallback only (a card laid in the background, an event lost): the stream above is what brings the cards.
    const live = window.setInterval(() => { if (ctl.signal.aborted) window.clearInterval(live); else readCards(); }, LIVE_POLL_MS);
    const onEvent = (e: JobEvent) => {
      if (e.type === "job") return;
      if (boardMayHaveChanged(e)) readCards();
      if (e.type === "tool_call" && e.name?.startsWith("mcp__mo__")) moToolRan = true;
      // « say » is the first field of the answer: written sentence by sentence as it streams, said only when nothing else shows (use-speak-policy).
      if ((e.type === "delta" || e.type === "content") && typeof e.text === "string") {
        streamText.current = e.type === "content" && !streamText.current ? e.text : streamText.current + (e.type === "delta" ? e.text : "");
        const written = speech.stream(streamText.current, !moToolRan);
        if (written) setLastSaid((s) => ({ you: s?.you ?? "", mo: written }));
      }
      setRun((r) => (r && r.jobId === jobId ? { ...r, activity: reduceActivity(r.activity, e) } : r));
      if (e.type === "error" && e.message) { setError(e.message); setGhost((g) => (g && g.state === "pending" ? { ...g, state: "error", message: e.message } : g)); }
    };
    void followJob(jobId, onEvent, ctl.signal).then(async (outcome) => {
      window.clearInterval(live);
      if (outcome === "aborted") return;
      follower.current = null;
      if (outcome === "failed" || outcome === "stopped") setGhost((g) => (g && g.state === "pending" ? { ...g, state: "error", message: outcome === "stopped" ? "Arrêté." : "La réponse a échoué." } : g));
      // Busy until the answer is on the board: a sentence sent meanwhile would mix the two turns.
      await finishTurn(boardId, outcome);
      setRun((r) => (r?.jobId === jobId ? null : r));
    }).catch((e) => { window.clearInterval(live); follower.current = null; setRun(null); const msg = e instanceof Error ? e.message : "Suivi interrompu"; setError(msg); tell(msg, { failed: true }); setGhost((g) => (g && g.state === "pending" ? { ...g, state: "error", message: msg } : g)); });
  }, [finishTurn, firstCardLanded, setRun, speech, tell, withMine]);
  useEffect(() => { followRef.current = follow; }, [follow]);

  // First load: the wanted page (deep link), else the page opened last (still there, not archived), else « Aujourd'hui » (always there).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const p = await loadPages();
        if (cancelled) return;
        if (!p) throw new Error("Espace indisponible");
        const id = startPageId(p, wanted, readLastPage(p.home.id));
        try { await openPage(id); } catch { if (cancelled) return; if (id !== p.home.id) await openPage(p.home.id); else throw new Error("Page introuvable"); }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Chargement impossible");
      }
    })();
    return () => { cancelled = true; follower.current?.abort(); follower.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The journal of the day, across pages: refreshed after each thing Mo does, and every minute.
  useEffect(() => {
    let cancelled = false;
    setJournal((j) => ({ ...j, loading: true }));
    const load = () => fetch(`/api/mo/journal?day=${journal.day}&tz=${new Date().getTimezoneOffset()}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j: { entries: JournalEntry[] } | null) => { if (!cancelled && j) setJournal((s) => ({ ...s, entries: j.entries, loading: false })); }).catch(() => { if (!cancelled) setJournal((s) => ({ ...s, loading: false })); });
    void load();
    const t = window.setInterval(load, 60_000);
    return () => { cancelled = true; window.clearInterval(t); };
  }, [journal.day, journalTick]);

  // The wordmark plays once; afterwards the board is usable the moment it loads.
  useEffect(() => {
    let seen = true;
    try { seen = !!localStorage.getItem(INTRO_KEY); if (!seen) localStorage.setItem(INTRO_KEY, "1"); } catch { seen = true; }
    if (seen) return;
    queueMicrotask(() => setIntro(true));
    const t = window.setTimeout(() => setIntro(false), 3400);
    return () => window.clearTimeout(t);
  }, []);

  // ── Sending ───────────────────────────────────────────────────────────
  // Clients of the viewer (names → ids) for the instant navigation path (lib/mo/intents.ts).
  const clientsRef = useRef<IntentClient[]>([]);
  const [clientNames, setClientNames] = useState<IntentClient[]>([]);
  useEffect(() => {
    fetch("/api/clients").then((r) => (r.ok ? r.json() : { clients: [] })).then((j: { clients: Array<{ id: string; name: string; dashboardId: string | null; aliasIds?: string[] }> }) => {
      clientsRef.current = withClientAliases((j.clients ?? []).map((c) => ({ id: c.id, name: c.name, dashboardId: c.dashboardId, aliasIds: c.aliasIds ?? [] })));
      setClientNames(clientsRef.current);
    }).catch(() => undefined);
  }, []);

  /** The frame a ghost would open (dashed outline) while the quick answer runs. */
  const [ghostFrame, setGhostFrame] = useState<{ rect: Rect; name: string; color: string } | null>(null);
  useEffect(() => { if (!ghost) setGhostFrame(null); }, [ghost]);
  /** Draws the ghost where the next card will land (same rule as the server: inside the client's frame, else a new row under everything), and brings it into view. */
  const placeGhost = useCallback((text: string, quick: QuickResult | QuickFollowUp | null, clientHint?: IntentClient | null) => {
    const b = boardStateRef.current;
    if (!b) return;
    const type: MoCard["type"] = quick?.kind === "creatives" || quick?.kind === "more_like_this" || quick?.kind === "competitor_ads" ? "creatives" : "kpis";
    const title = ghostTitle(text, quick);
    const client = quick && (quick.kind === "creatives" || quick.kind === "metrics") ? quick.client : quick && (quick.kind === "compare" || quick.kind === "competitor_ads") ? quick.client ?? clientHint ?? null : clientHint ?? null;
    const spec = { type, title, ...(client ? { clientId: client.id, clientName: client.name } : {}) } as unknown as MoCardSpec;
    const laid = layoutWithFrames(b.cards, [spec], b.messages.filter((m) => m.role === "assistant").length, new Date().toISOString());
    const placed = laid.placed[0];
    if (!placed) return;
    const g: Ghost = { id: placed.id, text, title, x: placed.x, y: placed.y, w: placed.w, h: placed.h ?? CARD_SIZES[type].h, z: placed.z ?? 0, state: "pending", startedAt: Date.now() };
    const nf = laid.newFrames[0];
    setGhostFrame(nf ? { rect: { x: nf.x, y: nf.y, w: nf.w, h: nf.h ?? CARD_SIZES.frame.h }, name: nf.clientName, color: nf.color } : null);
    setGhost(g);
    const rects = [{ x: g.x, y: g.y, w: g.w, h: g.h }, ...(nf ? [{ x: nf.x, y: nf.y, w: nf.w, h: nf.h ?? CARD_SIZES.frame.h }] : [])];
    window.setTimeout(() => boardRef.current?.fit(rects, 90, { kMin: 0.5, kMax: 1 }), 30);
  }, []);

  /** `send` is called from the chips it offers (428 answers): through this ref, so the callback does not depend on itself. */
  const sendRef = useRef<(text: string, opts?: SendOptions) => Promise<void>>(async () => undefined);
  /** Orders to Mo itself (stop, pause, end…): set below, once the voice exists. Returns what is left to send: null when the sentence was an order and nothing else. */
  const orderRef = useRef<(text: string, silencedMo: boolean) => string | null>((text) => text);
  /** How the last sentence arrived: « Réessayer » sends it again as it was said, never as something stronger (lib/mo/consent.ts). */
  const lastVia = useRef<MoVia>("text");
  /** When the person last spoke: « crée la campagne » opens that click only if nothing was said since (lib/mo/pilot.ts). */
  const lastSentence = useRef(new LastSentence());
  /** Orders for the board itself (« élargis », « range », « ferme-la »…): set below. True when the sentence was one. */
  const boardOrderRef = useRef<(text: string) => boolean>(() => false);
  /** « Active les mains », « éteins la caméra », « refais le tuto »: what Mo answers, null when it is something else. */
  const handsOrderRef = useRef<(text: string) => string | null>(() => null);
  /** « Que les vidéos », over a card of Meta's library (components/mo/use-creatives.ts): what Mo answers, null when it is something else. */
  const libraryOrderRef = useRef<(text: string) => string | null>(() => null);
  const clearNotice = useRef<() => void>(() => undefined);
  /** The chips on screen: « Naturalia » or « la deuxième » said out loud picks one. */
  const chipsRef = useRef<ComposerAsk | null>(null);
  /** Stops the running turn. False when it cannot be (an action already sent to a platform runs to its end). */
  const stopTurn = useCallback((): boolean => {
    const r = runRef.current;
    if (!r || actingRef.current || r.jobId.startsWith("quick")) return false;
    if (r.jobId === "pending") stopWanted.current = true;
    else void stopJob(r.jobId).catch(() => undefined);
    return true;
  }, []);
  /** The only way in, typed or spoken: orders to Mo, orders for the board (both also while Mo works), then the chips on screen, then the request itself — which waits when Mo is busy. */
  const send = useCallback(async (text: string, opts: SendOptions = {}) => {
    let t = text.trim();
    if (!t || !board) return;
    const via: MoVia = opts.fromChip ? "click" : opts.via ?? "text";
    const at = opts.saidAt ?? Date.now();
    lastSentence.current.heard(at);
    // While Mo works, « crée la campagne » is no longer their last sentence, whatever becomes of this one (an order to Mo, a full queue): the relay takes the right to that click back first.
    if ((runRef.current || actingRef.current) && myChrome.sharing()) void fetch(`/api/mo/${board.id}/early`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ newer: true, said: at }) }).catch(() => undefined);
    if (!opts.fromChip) {
      const left = orderRef.current(t, !!opts.silencedMo);
      if (left === null) return;
      t = left;
      // « Je prends la main », « arrête mon Chrome » : about the shared tab (lib/mo/my-chrome.ts), even while Mo works in it.
      // Opened without a model only where it can be watched: its card is on the board.
      const tabOrder = (myChrome.getState().phase !== "ready" || (boardStateRef.current?.cards ?? []).some((c) => c.type === "browser")) && myChrome.order(t, via === "conversation");
      if (tabOrder) { setLastSaid({ you: t, mo: tabOrder }); return; }
      const handsOrder = handsOrderRef.current(t);
      if (handsOrder) { setLastSaid({ you: t, mo: handsOrder }); return; }
      if (boardOrderRef.current(t)) return;
      const chips = chipsRef.current?.chips.filter((c) => !c.muted) ?? [];
      const picked = runRef.current || actingRef.current ? null : pickChip(t, chips.map((c) => c.label));
      if (picked !== null) { chips[picked].onPick(); return; }
    }
    if (runRef.current || actingRef.current) {
      const correction = !opts.fromChip && isCorrection(t);
      const next = enqueuePhrase(queuedRef.current, { id: ++queuedId.current, text: t, via, at }, correction);
      if (!next.accepted) { setError(`${QUEUE_MAX} phrases attendent déjà : « ${t.length > 60 ? `${t.slice(0, 59)}…` : t} » n'a pas été prise. Retires-en une, ou attends la fin.`); return; }
      setQueued(next.queue);
      setError(correction && !stopTurn() ? "Ce qui est en cours ne peut plus être arrêté : ta correction part juste après." : null);
      return;
    }
    setChoice(null);
    clearNotice.current();
    lastVia.current = via;
    const said = { via, ...(opts.waitedMs ? { waitedMs: opts.waitedMs } : {}) };
    const asked = asksAloud(t);
    cardsAtStart.current = boardStateRef.current?.cards ?? [];
    speech.begin(asked);
    setGhost((g) => (g && g.state === "error" ? null : g));
    setError(null);
    setLastSaid({ you: t, mo: null });
    const now = Date.now();
    // Measures (spec §6): « non / pas ça » or the same thing said again within 60 s = the previous turn was not understood; an ask left without a chip too.
    const prev = lastTurn.current;
    const why = misunderstoodBy(prev ? { text: prev.text, at: prev.at } : null, { text: t, at: now });
    if (prev && !opts.fromChip && (why || prev.path === "ask")) patchTurn(prev.id, { misunderstood: true });
    if (prev && opts.fromChip && prev.path === "ask") patchTurn(prev.id, { clarified: true });
    const retried = why === "reformulation";
    const startTurn = (path: LastTurn["path"], id: string | null = null): LastTurn => { const lt: LastTurn = { id, text: t, at: now, cardIds: [], path, firstCardSent: false }; lastTurn.current = lt; return lt; };
    const withTurn = (turn: LastTurn) => (j: ActResponse | null) => { if (j?.turnId) { turn.id = j.turnId; turn.cardIds = j.cardIds ?? []; if (turn.cardIds.length) turn.firstCardSent = true; } };

    // "Ouvre le cockpit de Naturalia": understood here, executed at once, no model call.
    const nav = parseNavIntent(t, clientsRef.current);
    if (nav) {
      setLastSaid({ you: t, mo: nav.say });
      tell(nav.say, { shown: true, asked });
      const turn = startTurn("nav");
      void createTurn({ boardId: board.id, path: "nav", totalMs: 0, firstCardMs: 0, retried }).then((id) => { turn.id = id; });
      window.setTimeout(() => router.push(nav.path), 600);
      return;
    }
    const filtered = libraryOrderRef.current(t);
    if (filtered) { startTurn("act"); setLastSaid({ you: t, mo: filtered }); tell(filtered, { shown: true, asked }); return; }
    // « Valide 1 à 5 », « génère 8 visuels », « repropose » over the copies table of a fabrique: the server runs it, no model.
    // A verdict word (« valide la 3 ») goes to the copies table only when it is fresher than the creatives card at hand.
    const fx = parseFactoryIntent(t);
    const copiesTable = fx ? targetCopiesCard() : null;
    const creativesAtHand = fx?.kind === "factory_approve" && copiesTable ? targetCreativesCard() : null;
    const factory = fx && copiesTable && (!creativesAtHand || copiesTable.at >= creativesAtHand.at) ? { fx, card: copiesTable } : null;
    // « Mets ça dans un Google Sheet » over the table / KPI / creatives card at hand: an export, no model.
    const followUp = factory ? null : parseFollowUpIntent(t);
    if (followUp?.kind === "sheet") {
      const target = targetSheetCard();
      if (!target) { setLastSaid({ you: t, mo: "Je ne vois pas de tableau à exporter." }); tell("Je ne vois pas de tableau à exporter.", { failed: true }); return; }
      setLastSaid({ you: t, mo: followUp.say });
      const turn = startTurn("act");
      void act({ action: "sheet", cardId: target.id, said: t }, { cardId: target.id, key: "sheet" }).then(withTurn(turn));
      return;
    }
    // « Mets les chiffres dessous », « garde celle-là », « coupe les deux dernières », « publie la première » over the creatives card at hand: an action, no model.
    if (followUp) {
      const target = targetCreativesCard();
      if (target) {
        setLastSaid({ you: t, mo: followUp.say });
        const turn = startTurn("act");
        // « La deuxième » is the second one on screen: a library card hides what its filters leave out.
        const shown = shownItems(target);
        const at = shown.indexOf(hotItem.current?.cardId === target.id ? hotItem.current.index : -1);
        const pointed = (aim: Parameters<typeof targetIndexes>[0]) => targetIndexes(aim, shown.length, at < 0 ? null : at).map((k) => shown[k]);
        const visuals = shown.slice(0, 8).map((i, k) => { const name = target.items[i].name; return { i, label: `${k + 1}. ${name.length > 28 ? `${name.slice(0, 27)}…` : name}` }; });
        if (followUp.kind === "creative_metrics") { void act({ action: "creative_metrics", cardId: target.id, ...(followUp.period ? { period: followUp.period } : {}), said: t }, { cardId: target.id, key: null }).then(withTurn(turn)); return; }
        if (followUp.kind === "publish") {
          const idx = pointed(followUp.target)[0];
          if (idx !== undefined) { void act({ action: "publish_prepare", cardId: target.id, item: idx, said: t }, { cardId: target.id, key: `item:${idx}:publish` }).then(withTurn(turn)); return; }
          setChoice({ question: "Laquelle je publie ?", chips: visuals.map(({ i, label }) => ({ label, onPick: () => { setChoice(null); void act({ action: "publish_prepare", cardId: target.id, item: i, said: t }, { cardId: target.id, key: `item:${i}:publish` }).then(withTurn(turn)); } })) });
          tell("Laquelle je publie ?", { question: true });
          return;
        }
        const verdict = followUp.verdict;
        const runVerdict = (i: number) => act({ action: "verdict", cardId: target.id, item: i, verdict, said: t }, { cardId: target.id, key: `item:${i}:${verdict === "keep" ? "keep" : "cut"}` }).then(withTurn(turn));
        const idxs = pointed(followUp.target);
        if (idxs.length) { (async () => { for (const i of idxs) await runVerdict(i); })(); return; }
        setChoice({ question: verdict === "keep" ? "Laquelle je garde ?" : "Laquelle je coupe ?", chips: visuals.map(({ i, label }) => ({ label, onPick: () => { setChoice(null); void runVerdict(i); } })) });
        tell(verdict === "keep" ? "Laquelle je garde ?" : "Laquelle je coupe ?", { question: true });
        return;
      }
    }
    const quick: QuickResult | null = factory ? null : parseQuickIntent(t, clientsRef.current);
    // « Créas cette semaine » without a client: Mo asks with chips, nothing leaves the browser.
    if (quick?.kind === "ask") {
      setAsk(quick);
      setLastSaid({ you: t, mo: quick.question });
      tell(quick.question, { question: true });
      const turn = startTurn("ask");
      void createTurn({ boardId: board.id, path: "ask", kind: quick.draft.what, retried }).then((id) => { turn.id = id; });
      return;
    }
    setAsk(null);
    // « Deux autres comme ça », « compare avec la semaine d'avant », « montre les pubs de La Fourche » : the server resolves them against the card at hand, without the model.
    const hqCard = quick || factory ? null : hqConfirmTarget(t, boardStateRef.current?.cards ?? [], via);
    const fu: QuickFollowUp | null = quick || factory ? null : hqCard ? { kind: "hq_confirm", say: "Je l'enregistre dans HQ." } : parseFollowUpQuick(t, clientsRef.current, { factory: !!targetCreativesCard()?.runId });
    const plan: QuickResult | QuickFollowUp | null = quick ?? fu;
    const hint = factory ? factory.card : fu?.kind === "more_like_this" ? targetCreativesCard() : fu?.kind === "compare" ? targetKpiCard() : null;
    const hintClient = hint ? cardClientOf(hint, clientsRef.current) : null;
    setBoard((b) => (b ? { ...b, messages: [...b.messages, { role: "user", content: t, at: new Date().toISOString() }] } : b));
    // The copies table is rewritten in place: no ghost for a fabrique step.
    // The Variations card lands beside its visual, within a second or two: no ghost either.
    if (!factory && !hqCard && plan?.kind !== "more_like_this") placeGhost(t, plan, hintClient);
    // « Les créas de Cours Legendre cette semaine », « le CPA de Naturalia ce mois-ci » : the app runs the tool itself, no model, 3 seconds.
    if (plan || factory) {
      const turn = startTurn("quick");
      // A follow-up takes longer (a generation, the Ad Library): Mo writes it at once (a wait is never said out loud).
      const announce = factory?.fx.say ?? fu?.say;
      if (announce) setLastSaid({ you: t, mo: announce });
      setRun({ jobId: `quick:${(factory?.fx ?? plan)!.kind}`, startedAt: now, activity: INITIAL_ACTIVITY });
      try {
        const res = await fetch(`/api/mo/${board.id}/quick`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: t, ...said, ...(hint ? { cardId: hint.id, ...(hotItem.current?.cardId === hint.id ? { item: hotItem.current.index } : {}) } : {}), retried }) });
        if (res.status === 200) {
          const j = (await res.json()) as QuickResponse;
          setRun(null);
          turn.id = j.turnId ?? null; turn.cardIds = j.cardIds;
          if (j.cardIds.length) { turn.firstCardSent = true; patchTurn(turn.id, { firstCardMs: Date.now() - now }); }
          setLastSaid({ you: t, mo: j.say });
          const ids = new Set(j.cardIds);
          let cards: MoCard[];
          if (j.cards && j.messages) {
            // The answer carries the board: the cards show at once, no second round trip.
            const next = withMine({ cards: j.cards, messages: j.messages });
            setBoard((b) => (b ? { ...b, ...next } : b));
            cards = next.cards;
          } else {
            const loaded = await loadBoard(board.id);
            cards = loaded.board.cards;
          }
          tell(j.say, { ...boardChange(cardsAtStart.current, cards), failed: j.failed, asked });
          knownIds.current = new Set(cards.map((c) => c.id));
          setFresh(ids);
          // No card came back: the ghost says why, with a retry.
          setGhost((g) => (g && g.state === "pending" ? (ids.size ? null : { ...g, state: "error", message: j.say }) : g));
          const laid = cards.filter((c) => ids.has(c.id) && !isFrame(c)).map((c) => c.id);
          if (laid.length) window.setTimeout(() => lookRef.current(laid), 60);
          void listBoards();
          setJournalTick((k) => k + 1);
          return;
        }
        if (res.status === 428) {
          // One thing missing: Mo asks with chips (the client), or puts the sentence back for the brands.
          const j = (await res.json().catch(() => ({}))) as QuickResponse;
          setRun(null); setGhost(null);
          const question = j.question ?? "Il me manque une précision.";
          setLastSaid({ you: t, mo: question });
          tell(question, { question: true });
          if (j.needs === "client" && j.options?.length) {
            const ordered = orderClientCandidates(clientsRef.current.filter((c) => j.options!.includes(c.name)), boardStateRef.current?.cards ?? []);
            setChoice({ question, chips: ordered.slice(0, MAX_CHIPS).map((c) => ({ label: c.name, onPick: () => { setChoice(null); void sendRef.current(`${t.replace(/[\s?.!…]+$/, "")} pour ${c.name}`, { fromChip: true }); } })) });
          } else if (j.needs === "brands") composerRef.current?.setText("montre les pubs de ");
          return;
        }
        if (res.status !== 204) { const j = (await res.json().catch(() => ({}))) as { error?: string }; if (res.status === 409) { setRun(null); setError(j.error ?? "Mo répond déjà."); setGhost(null); return; } }
      } catch { /* the normal way below */ }
      setRun(null);
    }
    try {
      // The state line says « je réfléchis » from the first instant: the turn is being posted (follow() takes over once the job exists).
      stopWanted.current = false;
      setRun({ jobId: "pending", startedAt: Date.now(), activity: INITIAL_ACTIVITY });
      const res = await fetch(`/api/mo/${board.id}/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: t, ...said, retried, said: at, ...(opts.again || lastSentence.current.since(at) ? { newer: true } : {}), ...(myChrome.sharing() ? { tab: true } : {}) }) });
      const j = (await res.json().catch(() => ({}))) as { jobId?: string; turnId?: string; error?: string };
      if (res.status === 409 && j.jobId) { follow(j.jobId, board.id); return; }
      if (!res.ok || !j.jobId) throw new Error(j.error ?? `Erreur ${res.status}`);
      if (stopWanted.current) void stopJob(j.jobId).catch(() => undefined);
      startTurn("model", j.turnId ?? null);
      window.dispatchEvent(new Event(AI_JOB_STARTED_EVENT));
      follow(j.jobId, board.id);
      void listBoards();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Mo n'a pas répondu";
      setRun(null);
      setError(msg);
      tell(msg, { failed: true });
      setGhost((g) => (g && g.state === "pending" ? { ...g, state: "error", message: msg } : g));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- act, targetCreativesCard and targetKpiCard are defined below (stable callbacks)
  }, [board, follow, listBoards, loadBoard, router, placeGhost, patchTurn, createTurn, setRun, setQueued, stopTurn, speech, tell, withMine]);
  useEffect(() => { sendRef.current = send; }, [send]);
  // The turn is over: the next sentence leaves (not over a question on screen, which is answered first).
  useEffect(() => {
    if (run || acting || ask || choice || !queued.length) return;
    const timer = window.setTimeout(() => {
      if (runRef.current || actingRef.current) return;
      const [next, ...rest] = queuedRef.current;
      if (!next) return;
      setQueued(rest);
      void sendRef.current(next.text, { via: next.via, fromChip: next.via === "click", ...(next.at ? { saidAt: next.at, waitedMs: Math.max(0, Date.now() - next.at) } : {}) });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [run, acting, ask, choice, queued, setQueued]);
  const dropQueued = useCallback((id: number) => setQueued(dropPhrase(queuedRef.current, id)), [setQueued]);

  const heard = useCallback((text: string) => { if (!isMumble(text)) void sendRef.current(text, { via: "voice", silencedMo: silencedByTalk.current }); }, []);
  const voice = useVoice(heard);
  useEffect(() => { speech.bind(voice); }, [speech, voice]);
  // About the shared tab: Mo starts thinking on the words already said, and waits for the last one to act.
  useEarlyStart(board?.id ?? null, voice, !run && !acting);
  // A dictation starts, the composer takes the focus: Mo's process is warmed on the relay meanwhile (fire and forget).
  const boardIdRef = useRef<string | null>(null);
  useEffect(() => { boardIdRef.current = board?.id ?? null; }, [board]);
  const warm = useCallback(() => warmMoBoard(boardIdRef.current), []);
  const inConversation = useCallback((text: string, silencedMo: boolean) => void sendRef.current(text, { via: "conversation", silencedMo }), []);
  const conversation = useConversation({ voice, onText: inConversation, onSpeechStart: warm });
  useEffect(() => { clearNotice.current = conversation.clearNotice; }, [conversation.clearNotice]);
  /** « Stop », « pause », « fin de la conversation », « répète » : for Mo itself, typed or spoken, even while a turn runs. */
  orderRef.current = (text, silencedMo) => {
    const answer = (mo: string) => setLastSaid({ you: text, mo });
    if (asksToRepeat(text)) {
      const last = lastSaidRef.current?.mo;
      if (last) tell(last, { asked: true }); else answer("Je n'ai encore rien dit.");
      return null;
    }
    const order = parseVoiceOrder(text);
    switch (order?.kind) {
      case "stop":
        if (voice.isSpeaking()) { voice.hush(); return null; }
        // The voice that said « stop » already made Mo quiet: that was the order.
        if (silencedMo) return null;
        if (stopTurn()) return null;
        if (runRef.current || actingRef.current) setError("Ce qui est en cours ne peut plus être arrêté."); else answer("Je ne fais rien en ce moment.");
        return null;
      case "pause":
        voice.hush();
        if (conversation.state.micOpen) conversation.pause(); else answer("La conversation n'est pas ouverte : le micro est fermé.");
        return null;
      case "end":
        voice.hush();
        if (conversation.active) conversation.close(); else answer("Très bien.");
        return null;
      case "resume":
        // Outside a pause, « reprends » is a request like another.
        if (conversation.state.phase !== "paused" && conversation.state.phase !== "cut") return text;
        conversation.resume();
        return order.rest || null;
      default: return text;
    }
  };
  /** The key or the orb goes down: the open microphone of the conversation, else push-to-talk. */
  const talkDown = useCallback(() => { warm(); silencedByTalk.current = voice.isSpeaking(); if (conversation.state.micOpen) conversation.hold(); else voice.begin(); }, [warm, voice, conversation]);
  const talkUp = useCallback(() => { if (conversation.state.held) conversation.letGo(); else voice.end(); }, [voice, conversation]);
  /** The camera of the open page, kept for the next visit (debounced: the view changes at every frame of a pan). */
  const viewSaveTimer = useRef<number | null>(null);
  const rememberView = useCallback((v: { x: number; y: number; k: number }) => {
    const id = viewOwner.current, home = pagesRef.current?.home.id;
    if (!id || !home || id !== boardIdRef.current) return;
    if (viewSaveTimer.current) window.clearTimeout(viewSaveTimer.current);
    const kept = toHomeRef.current(v);
    viewSaveTimer.current = window.setTimeout(() => { viewSaveTimer.current = null; saveView(home, id, kept); }, 400);
  }, []);
  const toHomeRef = useRef((v: { x: number; y: number; k: number }) => v);

  // SPACE held = talk (outside text fields), also while Mo works: the sentence then waits its turn.
  useEffect(() => {
    const isTyping = () => isTypingIn(document.activeElement as HTMLElement | null);
    const down = (e: KeyboardEvent) => { if (e.code === "Space" && !isTyping()) { e.preventDefault(); if (!e.repeat) talkDown(); } };
    const up = (e: KeyboardEvent) => { if (e.code === "Space" && !isTyping()) { e.preventDefault(); talkUp(); } };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); };
  }, [talkDown, talkUp]);

  // ── Cards geometry ────────────────────────────────────────────────────
  // Moving, resizing, the view, the menus, the orders and « Annuler » live in
  // components/mo/use-board-space.ts (one API for the mouse, the keys, the
  // voice and the hands); here: the saves (PATCH, debounced) and the z-order.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [hoverLink, setHoverLink] = useState<string | null>(null);
  const getK = useCallback(() => kRef.current, []);

  const flush = useCallback(() => {
    const b = boardStateRef.current;
    if (!b || !pending.current.size) return;
    const cards = Array.from(pending.current.entries()).map(([id, p]) => ({ id, ...p }));
    pending.current = new Map();
    void fetch(`/api/mo/${b.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cards }) }).catch(() => undefined);
  }, []);
  const queue = useCallback((id: string, p: MoCardPatch) => {
    pending.current.set(id, { ...(pending.current.get(id) ?? {}), ...p });
    if (flushTimer.current) window.clearTimeout(flushTimer.current);
    flushTimer.current = window.setTimeout(flush, 500);
  }, [flush]);

  const onFront = useCallback((id: string) => {
    const b = boardStateRef.current; if (!b) return;
    const top = topZ(b.cards);
    const c = b.cards.find((x) => x.id === id);
    if (!c || (c.z ?? 0) === top && b.cards.filter((x) => (x.z ?? 0) === top).length === 1) return;
    const z = top + 1;
    setBoard((bb) => (bb ? { ...bb, cards: bb.cards.map((x): MoCard => (x.id === id ? { ...x, z } as MoCard : x)) } : bb));
    queue(id, { z });
  }, [queue]);
  const onSelect = useCallback((id: string, additive: boolean) => {
    setSelected((s) => { if (additive) { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; } return s.size === 1 && s.has(id) ? s : new Set([id]); });
  }, []);
  const clearSelection = useCallback(() => setSelected((s) => (s.size ? new Set() : s)), []);
  const onToggle = useCallback((id: string) => {
    const c = boardStateRef.current?.cards.find((x) => x.id === id);
    if (!c) return;
    queue(id, { minimized: !c.minimized });
    setBoard((b) => (b ? { ...b, cards: b.cards.map((x): MoCard => (x.id === id ? { ...x, minimized: !x.minimized } as MoCard : x)) } : b));
  }, [queue]);
  /** The removal is final: the PATCH leaves. */
  const endUndo = useCallback(() => { const u = undoRef.current; if (!u) return; window.clearTimeout(u.timer); u.cards.forEach((c) => queue(c.id, { removed: true })); setUndo(null); }, [queue, setUndo]);
  /** Takes cards off with a 5 s « Annuler »; the PATCH leaves when it expires. */
  const takeOff = useCallback((ids: string[]) => {
    // Measures (spec §6): the card Mo just produced, removed within 30 s, was not what was wanted.
    const lt = lastTurn.current;
    if (lt && ids.some((id) => cardRemovedTooSoon(lt, id, Date.now()))) patchTurn(lt.id, { misunderstood: true });
    const b = boardStateRef.current; if (!b) return;
    const removed = b.cards.filter((c) => ids.includes(c.id));
    if (!removed.length) return;
    endUndo();
    // Closed by the person while Mo works: it is not something the answer shows.
    cardsAtStart.current = cardsAtStart.current.filter((c) => !ids.includes(c.id));
    const gone = new Set(removed.filter(isFrame).map((f) => f.id));
    const freed = b.cards.flatMap((c) => (c.frame && gone.has(c.frame) && !ids.includes(c.id) ? [{ id: c.id, frame: c.frame }] : []));
    const without = (bb: MoBoardData | null) => (bb ? { ...bb, cards: bb.cards.filter((c) => !ids.includes(c.id)).map((c) => (c.frame && gone.has(c.frame) ? ({ ...c, frame: undefined } as MoCard) : c)) } : bb);
    boardStateRef.current = without(boardStateRef.current);
    setBoard(without);
    setSelected((s) => { const n = new Set(s); ids.forEach((i) => n.delete(i)); return n; });
    setUndo({ cards: removed, freed, timer: window.setTimeout(endUndo, 5000) });
  }, [patchTurn, endUndo, setUndo]);
  const putBack = useCallback((ids: string[]): boolean => {
    const u = undoRef.current;
    if (!u || !u.cards.some((c) => ids.includes(c.id))) return false;
    window.clearTimeout(u.timer);
    const inFrame = new Map(u.freed.map((f) => [f.id, f.frame]));
    const back = (b: MoBoardData | null) => (b ? { ...b, cards: [...b.cards.map((c) => (inFrame.has(c.id) ? ({ ...c, frame: inFrame.get(c.id) } as MoCard) : c)), ...u.cards.filter((c) => !b.cards.some((x) => x.id === c.id))] } : b);
    boardStateRef.current = back(boardStateRef.current);
    setBoard(back);
    setUndo(null);
    return true;
  }, [setUndo]);
  const space = useBoardSpace({ boardRef, stageRef, boardStateRef, setBoard, save: queue, selected, setSelected, remove: takeOff, restore: putBack, clientsRef });
  const { api, guides, onMove, onMoveEnd, onResizeStart, onResize, onResizeEnd } = space;
  useEffect(() => { toHomeRef.current = space.toHome; fromHomeRef.current = space.fromHome; }, [space.toHome, space.fromHome]);
  leavePage.current = () => { endUndo(); if (flushTimer.current) window.clearTimeout(flushTimer.current); flush(); api.reset(); };
  useEffect(() => () => leavePage.current(), []);
  boardOrderRef.current = (text) => {
    const done = space.command(text, lastTurn.current?.at ?? null);
    if (!done) return false;
    setError(null);
    // « Laquelle je ferme ? » is answered, or no longer the question. Any other question stays.
    setChoice((c) => (c?.question === WHICH_TO_CLOSE ? null : c));
    if (done === true) return true;
    // Closing without knowing which card: nothing is closed, the person says.
    if (runRef.current || actingRef.current) { space.say("Laquelle ? Clique sur la carte, puis dis « ferme-la »."); return true; }
    setChoice({ question: WHICH_TO_CLOSE, chips: done.ask.slice(0, MAX_CHIPS).map((c) => ({ label: c.title.length > 32 ? `${c.title.slice(0, 31)}…` : c.title, onPick: () => { setChoice(null); api.close([c.id]); } })) });
    tell(WHICH_TO_CLOSE, { question: true });
    return true;
  };
  const onClose = useCallback((id: string) => api.close([id]), [api]);
  const onFit = useCallback((id: string, need: { w?: number; h?: number }) => { api.fitContent(id, need); const l = lookedAt.current; if (l && Date.now() < l.until && l.ids.includes(id)) api.show(l.ids); }, [api]);
  /** The hands over the board, read by the camera (components/mo/hands): off until asked for. */
  const hands = useHands({ api, stageRef, onFront, say: space.say, blocked: !!menu || palette.open || conversation.intro });
  handsOrderRef.current = hands.order;
  const onFocusRef = useCallback((id: string) => {
    const c = boardStateRef.current?.cards.find((x) => x.id === id);
    if (c) { boardRef.current?.focus(rectOf(c)); onFront(id); }
  }, [onFront]);
  const onHoverRef = useCallback((id: string | null) => setHoverLink(id), []);

  // ── Actions on the cards (no model): verdicts, figures, editors, Drive, publication, files ──
  const selectedRef = useRef(selected); useEffect(() => { selectedRef.current = selected; }, [selected]);
  const freshRef = useRef(fresh); useEffect(() => { freshRef.current = fresh; }, [fresh]);
  /** The creatives card a follow-up is about: the one selected, else the freshest, else the latest on the board. */
  /** The « Copys à valider » table of a fabrique (a table carrying a runId): the selected one, else the freshest. */
  const targetCopiesCard = useCallback((): Extract<MoCard, { type: "table" }> | null => {
    const b = boardStateRef.current; if (!b) return null;
    const tables = b.cards.filter((c): c is Extract<MoCard, { type: "table" }> => c.type === "table" && typeof c.runId === "string");
    const sel = tables.filter((c) => selectedRef.current.has(c.id));
    if (sel.length === 1) return sel[0];
    return [...tables].sort((a, c) => (c.at > a.at ? 1 : c.at < a.at ? -1 : 0))[0] ?? null;
  }, []);

  const targetCreativesCard = useCallback((): Extract<MoCard, { type: "creatives" }> | null => {
    const b = boardStateRef.current; if (!b) return null;
    const creatives = b.cards.filter((c): c is Extract<MoCard, { type: "creatives" }> => c.type === "creatives");
    const sel = creatives.filter((c) => selectedRef.current.has(c.id));
    if (sel.length === 1) return sel[0];
    const latest = (list: typeof creatives) => [...list].sort((a, c) => (c.at > a.at ? 1 : c.at < a.at ? -1 : 0))[0] ?? null;
    // A Variations form with nothing made yet has no visual to point at.
    const filled = creatives.filter((c) => c.items.length > 0 || !isVariationsCard(c));
    return latest(filled.filter((c) => freshRef.current.has(c.id))) ?? latest(filled);
  }, []);

  /** The card an export to Google Sheets is about (table, KPI, creatives): the one selected, else the freshest, else the latest on the board. */
  const targetSheetCard = useCallback((): SheetCard | null => {
    const b = boardStateRef.current; if (!b) return null;
    const rows = b.cards.filter(isSheetCard);
    const sel = rows.filter((c) => selectedRef.current.has(c.id));
    if (sel.length === 1) return sel[0];
    const latest = (list: SheetCard[]) => [...list].sort((a, c) => (c.at > a.at ? 1 : c.at < a.at ? -1 : 0))[0] ?? null;
    return latest(rows.filter((c) => freshRef.current.has(c.id))) ?? latest(rows);
  }, []);

  /** The KPI card a comparison is about: the one selected, else the freshest, else the latest on the board. */
  const targetKpiCard = useCallback((): Extract<MoCard, { type: "kpis" }> | null => {
    const b = boardStateRef.current; if (!b) return null;
    const kpis = b.cards.filter((c): c is Extract<MoCard, { type: "kpis" }> => c.type === "kpis");
    const sel = kpis.filter((c) => selectedRef.current.has(c.id));
    if (sel.length === 1) return sel[0];
    const latest = (list: typeof kpis) => [...list].sort((a, c) => (c.at > a.at ? 1 : c.at < a.at ? -1 : 0))[0] ?? null;
    return latest(kpis.filter((c) => freshRef.current.has(c.id))) ?? latest(kpis);
  }, []);

  /** Runs one action on the board; the answer's card replaces (or joins) the board's, Mo says its sentence. Returns the response (null on failure). */
  const act = useCallback(async (body: Record<string, unknown>, opts: { cardId: string | null; key: CardBusy }): Promise<ActResponse | null> => {
    const b = boardStateRef.current; if (!b) return null;
    setError(null); setChoice(null);
    setActing({ cardId: opts.cardId, key: opts.key, action: String(body.action), startedAt: Date.now() });
    try {
      const res = await fetch(`/api/mo/${b.id}/act`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = (await res.json().catch(() => ({}))) as ActResponse;
      if (!res.ok) throw new Error(j.error ?? `Erreur ${res.status}`);
      if (j.card) {
        const card = j.card;
        setBoard((bb) => (bb ? { ...bb, cards: bb.cards.some((c) => c.id === card.id) ? bb.cards.map((c) => (c.id === card.id ? card : c)) : [...bb.cards, card] } : bb));
        if (!knownIds.current.has(card.id)) { knownIds.current.add(card.id); setFresh(new Set([card.id])); window.setTimeout(() => boardRef.current?.fit([{ x: card.x, y: card.y, w: card.w, h: card.h ?? CARD_SIZES[card.type].h }], 90, { kMin: 0.5, kMax: 1 }), 60); }
      } else if (j.cardIds?.length) {
        // Cards rewritten or posted by a tool (figures under the visuals, a competitor card): reloaded.
        const loaded = await loadBoard(b.id).catch(() => null);
        if (loaded) { const ids = new Set(j.cardIds); setFresh(ids); const rects = loaded.board.cards.filter((c) => ids.has(c.id)).map(rectOf); if (rects.length && !b.cards.some((c) => ids.has(c.id))) window.setTimeout(() => boardRef.current?.fit(rects, 90, { kMin: 0.5, kMax: 1 }), 60); }
      }
      if (j.needs?.adset) {
        const base = { ...body };
        setChoice({ question: "Dans quel ensemble ?", chips: j.needs.adset.map((t) => ({ label: `${t.adset}${t.spend_30d ? ` · ${t.spend_30d} € / 30 j` : ""}`, onPick: () => { setChoice(null); void act({ ...base, adsetId: t.adsetId }, opts); } })) });
      }
      if (j.say) { setLastSaid((s) => ({ you: s?.you ?? "", mo: j.say! })); tell(j.say, { shown: !!(j.card || j.cardIds?.length || j.open) || body.action === "verdict", question: !!j.needs }); }
      if (j.open) window.setTimeout(() => router.push(j.open!), 500);
      return j;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "L'action a échoué.";
      setError(msg);
      tell(msg, { failed: true });
      return null;
    } finally {
      setActing(null);
    }
  }, [loadBoard, router, setActing, tell]);

  const onItemAction = useCallback((cardId: string, index: number, action: CreativeAction) => {
    const item = boardStateRef.current?.cards.find((c): c is Extract<MoCard, { type: "creatives" }> => c.id === cardId && c.type === "creatives")?.items[index];
    const body: Record<string, unknown> = action === "variations" ? { action: "variations_open", ...(item?.adId ? { adId: item.adId } : {}), ...(item?.assetId ? { assetId: item.assetId } : {}) } : action === "keep" || action === "cut" ? { action: "verdict", verdict: action } : action === "metrics" ? { action: "creative_metrics" } : action === "figcraft" || action === "photocraft" ? { action: "open_editor", editor: action } : action === "drive" ? { action: "drive" } : { action: "publish_prepare" };
    void act({ ...body, cardId, item: index }, { cardId, key: `item:${index}:${action}` });
  }, [act]);
  /** A table worked like a spreadsheet: shown at once (same pure function as the server), then saved — edits of one board go up in order. */
  const tableSaves = useRef<Promise<unknown>>(Promise.resolve());
  const onTableEdit = useCallback((cardId: string, edit: SheetEdit) => {
    const b = boardStateRef.current; if (!b) return;
    setBoard((bb) => (bb ? { ...bb, cards: bb.cards.map((c): MoCard => { if (c.id !== cardId || c.type !== "table") return c; const next = applySheetEdit(c, edit); return { ...c, columns: next.columns, rows: next.rows, align: next.align, sheet: next.sheet }; }) } : bb));
    tableSaves.current = tableSaves.current.then(() => fetch(`/api/mo/${b.id}/act`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "table", cardId, edit }) }))
      .then((res) => { if (res instanceof Response && !res.ok) setError("Le tableau n'a pas pu être enregistré."); })
      .catch(() => setError("Le tableau n'a pas pu être enregistré."));
  }, []);

  /** The monthly workshop: its texts, its writing, its deck and its sharing (components/mo/use-monthly.ts). */
  const onMonthly = useMonthly({ boardRef: boardStateRef, setBoard, setError, act });

  /** Meta's library and the Variations card: filters, readings, the form and its button (components/mo/use-creatives.ts). */
  const sayCreatives = useCallback((text: string, failed?: boolean) => { if (!failed) setLastSaid((s) => ({ you: s?.you ?? "", mo: text })); tell(text, failed ? { failed: true } : { shown: true }); }, [tell]);
  const creatives = useCreatives({ board, boardRef: boardStateRef, selectedRef, setBoard, setError, say: sayCreatives });
  libraryOrderRef.current = creatives.order;

  /** A write prepared for HQ: the click is the agreement to what the card shows. */
  const onHqDraft = useCallback((cardId: string, digest: string | null) => { void act(digest ? { action: "hq_confirm", cardId, digest } : { action: "hq_cancel", cardId }, { cardId, key: "hq" }); }, [act]);
  const onConfirmPublish = useCallback((cardId: string, edits: PublishEdits) => { void act({ action: "publish_confirm", cardId, ...edits }, { cardId, key: "confirm" }); }, [act]);
  /** « Google Sheet » in a card's header (or S on the selected card): its rows exported, the link lands on the card. */
  const onCardAction = useCallback((cardId: string, action: WholeCardAction) => { if (action === "sheet") void act({ action: "sheet", cardId }, { cardId, key: "sheet" }); }, [act]);
  const onItemHover = useCallback((cardId: string, index: number | null) => { hotItem.current = index === null ? (hotItem.current?.cardId === cardId ? null : hotItem.current) : { cardId, index }; }, []);

  /** One dropped file sent to the board (POST act upload); 428 = Mo asks which client with chips, then sends again. */
  const uploadOne = useCallback(async (file: File, up: Upload, clientId?: string) => {
    const b = boardStateRef.current; if (!b) return;
    try {
      const data = await readDataUrl(file);
      const res = await fetch(`/api/mo/${b.id}/act`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "upload", name: file.name, mime: file.type, bytes: file.size, data, x: up.x, y: up.y, ...(clientId ? { clientId } : {}) }) });
      const j = (await res.json().catch(() => ({}))) as ActResponse;
      if (res.status === 428) {
        const ordered = orderClientCandidates(clientsRef.current, boardStateRef.current?.cards ?? []);
        setChoice({ question: `${file.name} : pour quel client ?`, chips: ordered.slice(0, MAX_CHIPS + 2).map((c) => ({ label: c.name, onPick: () => { setChoice(null); void uploadOne(file, up, c.id); } })) });
        tell("Pour quel client ?", { question: true });
        return;
      }
      if (!res.ok || !j.card) throw new Error(j.error ?? `Erreur ${res.status}`);
      const card = j.card;
      knownIds.current.add(card.id);
      setBoard((bb) => (bb ? { ...bb, cards: [...bb.cards.filter((c) => c.id !== card.id), card] } : bb));
      setUploads((u) => u.filter((x) => x.id !== up.id));
      if (up.preview) URL.revokeObjectURL(up.preview);
      setFresh((f) => new Set([...f, card.id]));
      if (j.say) { setLastSaid((s) => ({ you: s?.you ?? "", mo: j.say! })); tell(j.say, { shown: true }); }
    } catch (e) {
      setUploads((u) => u.map((x) => (x.id === up.id ? { ...x, state: "error", message: e instanceof Error ? e.message : "Le fichier n'a pas pu être rangé." } : x)));
    }
  }, [tell]);

  /** Files dropped or pasted: a local preview at once where they land, then each one is sent. */
  const dropFiles = useCallback((files: File[], world: { x: number; y: number }) => {
    const b = boardStateRef.current; if (!b) return;
    let dx = 0;
    const z = topZ(b.cards) + 1;
    files.slice(0, MAX_DROP_FILES).forEach((f, i) => {
      const kind = fileKindOf(f.type, f.name);
      const up: Upload = { id: `up_${Math.random().toString(36).slice(2, 8)}`, name: f.name, mime: f.type, bytes: f.size, x: Math.round(world.x + dx), y: Math.round(world.y), z: z + i, preview: kind === "image" ? URL.createObjectURL(f) : null, state: "pending" };
      dx += CARD_SIZES.file.w + COL_GAP;
      if (!kind) { setUploads((u) => [...u, { ...up, state: "error", message: "Format non pris en charge : PNG, JPG, WebP (visuel) ou PDF, DOCX (brief)." }]); return; }
      if (f.size > MAX_UPLOAD_BYTES) { setUploads((u) => [...u, { ...up, state: "error", message: "Fichier trop lourd : 20 Mo au plus." }]); return; }
      setUploads((u) => [...u, up]);
      void uploadOne(f, up);
    });
    if (files.length > MAX_DROP_FILES) setError(`${MAX_DROP_FILES} fichiers à la fois au plus : les suivants n'ont pas été pris.`);
  }, [uploadOne]);

  /** « Ranger » : frame by frame (each sized to its cards), then the free cards by turn — masonry, one line (`row`) or one column (`column`). */
  const arrange = useCallback((layout: ArrangeLayout = "grid") => api.arrange(layout), [api]);
  // « Mon Chrome » is linked as long as Mo is open, its card shown or not: « ouvre Meta » works at once.
  const myName = useSession().data?.user?.name ?? "";
  useEffect(() => myChrome.subscribe(() => undefined), []);
  useEffect(() => { myChrome.setName(myName); }, [myName]);
  useEffect(() => { layOutRef.current = (layout) => { api.layOut(layout); }; }, [api]);
  useEffect(() => { lookRef.current = (ids) => { lookedAt.current = { ids, until: Date.now() + 1500 }; setSelected(new Set(ids)); api.show(ids); }; }, [api]);
  const fitAll = api.fitAll;
  const fitFresh = useCallback(() => { const b = boardStateRef.current; const rects = (b?.cards ?? []).filter((c) => fresh.has(c.id)).map(rectOf); if (rects.length) boardRef.current?.fit(rects, 90, { kMin: 0.5, kMax: 1 }); else fitAll(); }, [fresh, fitAll]);

  /** Escape: one press, one level (lib/mo/escape.ts). The one that just left the browser's full screen has done its work. */
  const escape = useCallback(() => {
    if (space.big.justLeft()) return;
    switch (nextEscape({ panel: !!menu || !!choice || !!ask || conversation.intro || palette.open || !!hands.panel, speaking: voice.isSpeaking(), hands: hands.camera.phase !== "off", bigBoard: space.big.big, mic: conversation.active || voice.listening, selection: selectedRef.current.size > 0 })) {
      // The panel of the hands is over everything else: it goes first, alone.
      case "panel": if (hands.panel) { hands.closePanel(); return; } setMenu(null); setChoice(null); setAsk(null); conversation.dismissIntro(); setPalette((p) => (p.open ? { ...p, open: false } : p)); return;
      case "voice": voice.hush(); return;
      case "hands": hands.stop(); return;
      case "board": api.setFullscreen(false); return;
      case "mic": if (voice.listening) voice.cancel(); else conversation.close(); return;
      case "selection": clearSelection(); return;
      default: return;
    }
  }, [menu, choice, ask, palette.open, conversation, voice, clearSelection, space.big, api, hands]);

  // Keyboard (lib/mo/shortcuts.ts): Esc one level back · M menus · ⇧M hands · ⇧F full screen · C conversation · Delete/Backspace remove · arrows nudge (Shift = 20) · ⌘/Ctrl+0 fit all · F fit new cards · R ranger · H in a line · V in a column · ⌘/Ctrl +/− zoom.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const key = boardKey({ key: e.key, shift: e.shiftKey, meta: e.metaKey || e.ctrlKey, alt: e.altKey, repeat: e.repeat, typing: isTypingIn(document.activeElement as HTMLElement | null) });
      const nudge = (dx: number, dy: number) => { if (!selected.size) return; const step = e.shiftKey ? 20 : 1; e.preventDefault(); api.move([...selected], dx * step, dy * step); };
      switch (key) {
        case "escape": escape(); return;
        case "fit_all": e.preventDefault(); fitAll(); return;
        case "zoom_in": e.preventDefault(); api.zoomBy(1.25); return;
        case "zoom_out": e.preventDefault(); api.zoomBy(1 / 1.25); return;
        case "conversation": if (!palette.open) conversation.toggle(); return;
        case "hands": if (!palette.open) hands.toggle(); return;
        case "rails": if (!palette.open) space.toggleRails(); return;
        case "fullscreen": if (!palette.open) { e.preventDefault(); api.setFullscreen(!api.isFullscreen()); } return;
        case "fit_fresh": fitFresh(); return;
        case "arrange": arrange(); return;
        case "arrange_row": arrange("row"); return;
        case "arrange_column": arrange("column"); return;
        case "remove": if (selected.size) { e.preventDefault(); api.close([...selected]); } return;
        case "left": nudge(-1, 0); return;
        case "right": nudge(1, 0); return;
        case "up": nudge(0, -1); return;
        case "down": nudge(0, 1); return;
        default: return;
      }
    };
    window.addEventListener("keydown", onKey);
    // ⌘K is Mo's palette here (the app's own ⌘K listens on the window too: captured first, stopped).
    const onPalette = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); e.stopPropagation(); if (!hands.panel) setPalette((p) => ({ open: !p.open, mode: "all" })); } };
    window.addEventListener("keydown", onPalette, true);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("keydown", onPalette, true); };
  }, [selected, escape, conversation, palette.open, fitAll, fitFresh, arrange, api, space, hands]);

  const frameList = useMemo(() => framesOf(board?.cards ?? []), [board]);
  const foldedFrames = useMemo(() => new Set(frameList.filter((f) => f.minimized).map((f) => f.id)), [frameList]);
  const frameCounts = useMemo(() => { const m = new Map<string, number>(); for (const c of board?.cards ?? []) if (c.frame && !isFrame(c)) m.set(c.frame, (m.get(c.frame) ?? 0) + 1); return m; }, [board]);
  const sortedCards = useMemo(() => (board?.cards ?? []).filter((c) => !isFrame(c) && !(c.frame && foldedFrames.has(c.frame))).sort((a, b) => (a.z ?? 0) - (b.z ?? 0) || a.turn - b.turn), [board, foldedFrames]);
  const framedClients = useMemo(() => frameList.map((f) => ({ clientId: f.clientId, clientName: f.clientName })), [frameList]);
  const freshOrder = useMemo(() => { const m = new Map<string, number>(); let i = 0; for (const c of board?.cards ?? []) if (fresh.has(c.id)) m.set(c.id, i++); return m; }, [board, fresh]);
  const titles = useMemo(() => new Map((board?.cards ?? []).map((c) => [c.id, c.title])), [board]);
  const links = useMemo(() => (board?.cards ?? []).flatMap((c) => {
    const r = c.ref ? board?.cards.find((x) => x.id === c.ref) : null;
    if (!r) return [];
    const anchors = linkAnchors(rectOf(r), rectOf(c));
    return [{ id: c.id, d: linkPath(anchors), mid: { x: (anchors.a.x + anchors.b.x) / 2, y: (anchors.a.y + anchors.b.y) / 2 } }];
  }), [board]);

  const mood: WaveMood = intro ? "intro" : voice.listening || conversation.state.held || conversation.state.phase === "hearing" ? "listening" : run || acting ? "thinking" : voice.speaking ? "speaking" : "idle";
  const running = useMemo(() => (run ? { label: moStatusLabel(run.activity, run.jobId.startsWith("quick") ? (run.jobId as `quick:${string}`) : "model"), startedAt: run.startedAt, onStop: () => { if (!stopTurn()) setError("Ce qui est en cours ne peut plus être arrêté."); } }
    : acting ? { label: actStatusLabel(acting.action), startedAt: acting.startedAt, onStop: () => setError("Ce qui est en cours ne peut plus être arrêté.") } : null), [run, acting, stopTurn]);

  /** An « ask » card answered: the option is the next message, the card leaves quietly. */
  const onAnswer = useCallback((id: string, option: string) => {
    setBoard((b) => (b ? { ...b, cards: b.cards.filter((c) => c.id !== id) } : b));
    queue(id, { removed: true });
    void send(option, { fromChip: true });
  }, [queue, send]);

  /** « autre… » : the sentence goes back to the input, ready for the client's name. */
  const typeOther = useCallback((draft: string) => { setAsk(null); composerRef.current?.setText(`${draft.trim().replace(/[\s?.!…]+$/, "")} pour `); }, []);
  // Chips of the composer: clients of the day first (those named on the board), then the rest; « autre… » lets one type the name.
  const composerAsk = useMemo<ComposerAsk | null>(() => {
    if (!ask) return null;
    const pick = (text: string) => { setAsk(null); void send(text, { fromChip: true }); };
    if (ask.missing === "client") {
      const ordered = orderClientCandidates(ask.candidates, board?.cards ?? []);
      const chips = ordered.slice(0, MAX_CHIPS).map((c) => ({ label: c.name, onPick: () => pick(completeQuickAsk(ask, c)) }));
      const other = ordered.length > MAX_CHIPS ? [{ label: "autre…", muted: true, onPick: () => typeOther(ask.draft.text) }] : [];
      return { question: ask.question, chips: [...chips, ...other] };
    }
    return { question: ask.question, chips: PERIOD_OPTIONS.map((p) => ({ label: p.label, onPick: () => pick(completeQuickAsk(ask, p)) })) };
  }, [ask, board, send, typeOther]);

  useEffect(() => { chipsRef.current = composerAsk ?? choice; }, [composerAsk, choice]);

  // ── Workspace: pages, frames menu, palette, journal ───────────────────
  const openPageSafe = useCallback((id: string, focusIds?: string[]) => { void openPage(id, focusIds).catch((e) => setError(e instanceof Error ? e.message : "Page introuvable")); }, [openPage]);
  const renamePage = useCallback(async (id: string, title: string) => {
    await fetch(`/api/mo/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title }) }).catch(() => undefined);
    setBoard((b) => (b && b.id === id ? { ...b, title } : b));
    void loadPages();
  }, [loadPages]);
  const archivePage = useCallback(async (id: string) => {
    await fetch(`/api/mo/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ archived: true }) }).catch(() => undefined);
    const p = await loadPages();
    if (boardStateRef.current?.id === id && p) openPageSafe(p.home.id);
  }, [loadPages, openPageSafe]);
  /** The frame of a client on this page brought into view and selected (true when there is one). */
  const focusFrame = useCallback((clientId: string): boolean => {
    const f = framesOf(boardStateRef.current?.cards ?? []).find((x) => x.clientId === clientId);
    if (!f) return false;
    const kids = frameChildren(boardStateRef.current?.cards ?? [], f.id);
    boardRef.current?.fit([rectOf(f), ...kids.map(rectOf)], 90, { kMin: 0.3, kMax: 1 });
    setSelected(new Set([f.id]));
    return true;
  }, []);
  /** A client picked in the palette: its frame here, else its page (created when needed). */
  const pickClient = useCallback((c: ClientRow, mode: PaletteMode) => {
    if (mode === "all" && focusFrame(c.id)) return;
    const page = pagesRef.current?.client.find((p) => p.clientId === c.id);
    if (page) { openPageSafe(page.id); return; }
    void createPage({ kind: "client", clientId: c.id }).catch((e) => setError(e instanceof Error ? e.message : "Impossible d'ouvrir la page du client"));
  }, [focusFrame, openPageSafe, createPage]);
  /** « Détacher en page » : the frame and its cards leave for the client's page, which opens. */
  const detachFrame = useCallback(async (frameId: string) => {
    const b = boardStateRef.current; if (!b) return;
    setMenu(null);
    try {
      const r = await fetch(`/api/mo/${b.id}/detach`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ frameId }) });
      const j = (await r.json().catch(() => ({}))) as { pageId?: string; error?: string };
      if (!r.ok || !j.pageId) throw new Error(j.error ?? `Erreur ${r.status}`);
      await loadPages();
      openPageSafe(j.pageId);
      setJournalTick((t) => t + 1);
    } catch (e) { setError(e instanceof Error ? e.message : "Le cadre n'a pas pu être détaché."); }
  }, [loadPages, openPageSafe]);
  const onFrameMenu = useCallback((frameId: string, x: number, y: number) => setMenu({ frameId, x, y }), []);
  const onFrameOpenPage = useCallback((frameId: string) => { const f = frameList.find((x) => x.id === frameId); if (f) pickClient({ id: f.clientId } as ClientRow, "client-page"); }, [frameList, pickClient]);
  const onJournalOpen = useCallback((e: JournalEntry) => { if (e.boardId === boardStateRef.current?.id) { const wanted = (boardStateRef.current?.cards ?? []).filter((c) => e.cardIds.includes(c.id)); if (wanted.length) { setSelected(new Set(wanted.map((c) => c.id))); boardRef.current?.fit(wanted.map(rectOfCard), 90, { kMin: 0.5, kMax: 1 }); } return; } openPageSafe(e.boardId, e.cardIds); }, [openPageSafe]);
  /** « Publier la sélection » : the selected creatives card's visual at hand (else its first) goes to publish_prepare. */
  const publishSelection = useCallback(() => {
    const target = targetCreativesCard();
    if (!target) { setError("Sélectionne d'abord une carte de créas."); return; }
    const idx = hotItem.current?.cardId === target.id ? hotItem.current.index : target.items.findIndex((it) => it.verdict !== "cut");
    onItemAction(target.id, Math.max(0, idx), "publish");
  }, [targetCreativesCard, onItemAction]);
  const menuFrame = menu ? frameList.find((f) => f.id === menu.frameId) ?? null : null;
  const menuFrameHasPage = !!menuFrame && board?.kind === "client" && board.clientId === menuFrame.clientId;
  const currentTitle = board ? pageTitle({ kind: board.kind, title: board.title, clientName: pages?.client.find((p) => p.id === board.id)?.clientName }) : "";
  const railTop = "top-14", railBottom = "bottom-28";
  const big = space.big.big;

  return (
    <div className="fixed inset-0 z-[70] bg-ui-bg text-ui-fg overflow-hidden" data-mo-ready={board ? "1" : undefined} data-mo-page-kind={board?.kind}>
      <WaveCanvas mood={mood} level={conversation.state.micOpen ? conversation.level : voice.level} levelRef={conversation.state.micOpen ? conversation.levelRef : voice.levelRef} className="absolute inset-0 w-full h-full pointer-events-none" />


      {/* Intro wordmark */}
      <div className={`absolute inset-0 flex flex-col items-center justify-center pointer-events-none transition-opacity duration-700 ${intro ? "opacity-100" : "opacity-0"}`}>
        <div className="text-[96px] font-medium tracking-tight text-ui-fg mo-intro-title">Mo</div>
        <div className="text-sm text-ui-accent-ink mo-intro-sub">Maintiens <kbd className="px-1.5 py-0.5 rounded border border-ui-line bg-ui-raised text-[11px]">espace</kbd> et parle-moi</div>
      </div>

      {/* Board — inset by the open rails, so « tout voir » and the focus on a card fit between them */}
      <div ref={stageRef} className="absolute inset-y-0" style={space.insets} onPointerMove={(e) => { const id = (e.target as HTMLElement).closest<HTMLElement>("[data-card]")?.dataset.cardId; if (id) api.aim(id); }}>
      <Board ref={boardRef} className="absolute inset-0" onViewChange={(v) => { kRef.current = v.k; rememberView(v); }} onZoom={api.zoomBy} onBackgroundClick={() => { clearSelection(); if (space.overlay && (space.rails.left || space.rails.right)) space.closeOverlay(); }} onDropFiles={dropFiles} onPasteFiles={dropFiles}
        underlay={links.length ? (
          <svg className="absolute left-0 top-0 overflow-visible pointer-events-none" width={1} height={1}>
            <defs>
              <marker id="mo-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="rgba(167,139,250,0.7)" /></marker>
              <marker id="mo-arrow-hot" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#f0abfc" /></marker>
            </defs>
            {links.map((l) => {
              const hot = hoverLink === l.id;
              return (
                <g key={l.id}>
                  <path d={l.d} stroke={hot ? "#f0abfc" : "rgba(167,139,250,0.45)"} strokeWidth={hot ? 3 : 2} strokeDasharray={hot ? undefined : "6 6"} fill="none" markerEnd={`url(#${hot ? "mo-arrow-hot" : "mo-arrow"})`} />
                  <circle cx={l.mid.x} cy={l.mid.y} r={11} fill="var(--ui-card)" stroke={hot ? "#f0abfc" : "rgba(167,139,250,0.6)"} strokeWidth={1.5} />
                  <text x={l.mid.x} y={l.mid.y + 4} textAnchor="middle" fontSize={12} fill={hot ? "#f0abfc" : "var(--ui-accent-ink)"}>Δ</text>
                </g>
              );
            })}
          </svg>
        ) : null}
        overlay={<>{space.lit?.rects.map((rect, i) => (
          <div key={i} data-mo-lit className="absolute left-0 top-0 rounded-xl ring-4 ring-ui-accent pointer-events-none" style={{ transform: `translate(${rect.x}px, ${rect.y}px)`, width: rect.w, height: rect.h, zIndex: 1_000_000_001 }}>
            {i === 0 && space.lit!.text && <span className="absolute left-0 bottom-full origin-bottom-left whitespace-nowrap rounded-full bg-ui-accent px-2.5 py-1 text-[12px] font-medium text-ui-on-accent" style={{ transform: `scale(${1 / space.lit!.k})`, marginBottom: 8 }}>{space.lit!.text}</span>}
          </div>
        ))}{guides.length ? (
          <svg className="absolute left-0 top-0 overflow-visible pointer-events-none" width={1} height={1}>
            {guides.map((g, i) => g.axis === "x"
              ? <line key={i} x1={g.pos} x2={g.pos} y1={g.from} y2={g.to} stroke="rgba(167,139,250,0.6)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
              : <line key={i} y1={g.pos} y2={g.pos} x1={g.from} x2={g.to} stroke="rgba(167,139,250,0.6)" strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
          </svg>
        ) : null}</>}
      >
        {frameList.map((f) => (
          <MoFrameView key={f.id} frame={f as MoFrame} count={frameCounts.get(f.id) ?? 0} selected={selected.has(f.id)} getK={getK}
            onMove={onMove} onMoveEnd={onMoveEnd} onResizeStart={onResizeStart} onResize={onResize} onResizeEnd={onResizeEnd}
            onSelect={onSelect} onToggle={onToggle} onMenu={onFrameMenu} onOpenPage={onFrameOpenPage} />
        ))}
        {ghostFrame && <MoGhostFrame rect={ghostFrame.rect} name={ghostFrame.name} color={ghostFrame.color} />}
        <MoClients value={clientNames}>
        {sortedCards.map((c) => (
          <MoCardView key={c.id} card={c} fresh={fresh.has(c.id)} delayMs={(freshOrder.get(c.id) ?? 0) * 60} selected={selected.has(c.id)} refTitle={c.ref ? titles.get(c.ref) ?? null : null} getK={getK}
            onFit={onFit} onMove={onMove} onMoveEnd={onMoveEnd} onResizeStart={onResizeStart} onResize={onResize} onResizeEnd={onResizeEnd}
            onFront={onFront} onSelect={onSelect} onToggle={onToggle} onClose={onClose} onFocusRef={onFocusRef} onHoverRef={onHoverRef} onAnswer={onAnswer}
            onItemAction={onItemAction} onItemHover={onItemHover} onConfirmPublish={onConfirmPublish} onTableEdit={onTableEdit} onMonthly={onMonthly} onCreative={creatives.onOp} onHqDraft={onHqDraft} onCardAction={onCardAction} busy={acting?.cardId === c.id ? acting.key : creatives.busyOf(c.id)} />
        ))}
        </MoClients>
        {ghost && <MoGhostCard ghost={ghost} onRetry={() => { setGhost(null); void send(ghost.text, { via: lastVia.current, again: true }); }} onClose={() => setGhost(null)} />}
        {uploads.map((up) => <MoUploadCard key={up.id} up={up} onClose={() => { if (up.preview) URL.revokeObjectURL(up.preview); setUploads((u) => u.filter((x) => x.id !== up.id)); }} />)}
      </Board>
      <HandsLayer hands={hands} stageRef={stageRef} covered={space.overlay && space.rails.right ? 340 : 0} />
      </div>

      {/* Board toolbar: ranger · fit · shortcuts — and the undo toast after a removal */}
      {!big && <div className="absolute bottom-5 left-5 flex items-center gap-1.5 pointer-events-auto">
        <button type="button" onClick={() => arrange()} className="inline-flex items-center gap-1.5 rounded-full border border-ui-line bg-black/50 backdrop-blur px-3 py-1.5 text-xs text-ui-fg2 hover:text-ui-fg hover:bg-ui-raised" title="Ranger les cartes (R)"><LayoutGrid className="w-3.5 h-3.5" /> Ranger</button>
        <button type="button" onClick={() => arrange("row")} className="inline-flex items-center justify-center rounded-full border border-ui-line bg-black/50 backdrop-blur w-7 h-7 text-ui-fg2 hover:text-ui-fg hover:bg-ui-raised" title="Ranger en ligne, de gauche à droite (H)" aria-label="Ranger en ligne"><Columns3 className="w-3.5 h-3.5" /></button>
        <button type="button" onClick={() => arrange("column")} className="inline-flex items-center justify-center rounded-full border border-ui-line bg-black/50 backdrop-blur w-7 h-7 text-ui-fg2 hover:text-ui-fg hover:bg-ui-raised" title="Ranger en colonne, de haut en bas (V)" aria-label="Ranger en colonne"><Rows3 className="w-3.5 h-3.5" /></button>
        <span className="hidden md:inline text-[11px] text-ui-muted ml-1 cursor-help" title="⌘K clients, actions, pages · M menus · Maj+M mains · Maj+F plein écran · ⌘0 tout voir · F nouvelles cartes · R ranger · H en ligne · V en colonne · Suppr retirer · C conversation · G garder · X couper · P publier · glisse un fichier">Raccourcis</span>
      </div>}

      {/* What an order just did, what can be undone, the browser's full screen when it asks for a click */}
      <div className="absolute top-14 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-2 pointer-events-none" role="status">
        {undo && (
          <Toast text={undo.cards.length > 1 ? `${undo.cards.length} cartes retirées` : undo.cards[0].type === "frame" ? "Cadre retiré, ses cartes restent" : "Carte retirée"} action="Annuler" onAction={() => putBack(undo.cards.map((c) => c.id))} />
        )}
        {space.note && <Toast text={space.note.text} action={space.note.undoable ? "Annuler" : undefined} onAction={space.undo} />}
        {space.big.offer && <Toast text="Le tableau remplit la fenêtre" action="Tout l'écran" onAction={space.big.fill} />}
      </div>
      {big && (
        <button type="button" data-mo-fullscreen="off" onClick={() => api.setFullscreen(false)} className="absolute top-3 right-4 z-20 inline-flex items-center gap-1.5 rounded-full border border-ui-line bg-ui-bg/85 backdrop-blur px-3 py-1.5 text-xs text-ui-fg hover:bg-ui-raised" title="Quitter le plein écran (Maj+F ou Échap)"><Minimize className="w-3.5 h-3.5" /> Quitter</button>
      )}

      {/* Top bar */}
      {!big && <div className="absolute top-0 left-0 right-0 flex items-center justify-between px-4 py-3 pointer-events-none">
        <div className="flex items-center gap-2 pointer-events-auto">
          <Link href="/cockpit" className="inline-flex items-center gap-1.5 rounded-full border border-ui-line bg-black/50 backdrop-blur px-3 py-1.5 text-xs text-ui-fg2 hover:text-ui-fg hover:bg-ui-raised"><ArrowLeft className="w-3.5 h-3.5" /> Quitter</Link>
          <div data-mo-page-title className="inline-flex items-center gap-1.5 rounded-full border border-ui-line bg-black/50 backdrop-blur px-3 py-1.5 text-xs text-ui-fg max-w-[320px]">
            {board?.kind === "client" ? <Briefcase className="w-3.5 h-3.5 text-ui-accent-ink shrink-0" /> : <span className="w-2 h-2 rounded-full bg-ui-accent shrink-0" />}<span className="truncate">{currentTitle || "…"}</span>
          </div>
        </div>
        <div className="flex items-center gap-2 pointer-events-auto">
          <button type="button" data-mo-palette-button onClick={() => setPalette({ open: true, mode: "all" })} className="inline-flex items-center gap-1.5 rounded-full border border-ui-line bg-black/50 backdrop-blur px-3 py-1.5 text-xs text-ui-fg2 hover:text-ui-fg hover:bg-ui-raised" title="Clients, actions, pages (⌘K)"><Search className="w-3.5 h-3.5" /> <span className="hidden md:inline">Rechercher</span> <kbd className="hidden md:inline text-[10px] text-ui-muted border border-ui-line rounded px-1">⌘K</kbd></button>
          <button type="button" onClick={fitAll} className="inline-flex items-center gap-1.5 rounded-full border border-ui-line bg-black/50 backdrop-blur px-3 py-1.5 text-xs text-ui-fg2 hover:text-ui-fg hover:bg-ui-raised" title="Tout voir (⌘0)"><Scan className="w-3.5 h-3.5" /> Tout voir</button>
          <label className="inline-flex items-center gap-1.5 rounded-full border border-ui-line bg-black/50 backdrop-blur pl-2.5 pr-1.5 py-1 text-xs text-ui-fg2 hover:text-ui-fg hover:bg-ui-raised" title={`Voix de Mo : ${VOICE_MODES.find((m) => m.mode === speech.mode)?.hint}`}>
            {speech.mode === "muted" ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
            <select data-mo-voice-mode aria-label="Voix de Mo" value={speech.mode} onChange={(e) => { speech.setMode(e.target.value as VoiceMode); e.target.blur(); }} className="bg-transparent py-0.5 text-xs text-inherit focus:outline-none cursor-pointer">
              {VOICE_MODES.map((m) => <option key={m.mode} value={m.mode} className="bg-ui-card text-ui-fg">{m.label}</option>)}
            </select>
          </label>
          <button type="button" data-mo-fullscreen="on" onClick={() => api.setFullscreen(true)} className="inline-flex items-center gap-1.5 rounded-full border border-ui-line bg-black/50 backdrop-blur px-3 py-1.5 text-xs text-ui-fg2 hover:text-ui-fg hover:bg-ui-raised" title="Le tableau sur tout l'écran, sans les menus (Maj+F)"><Expand className="w-3.5 h-3.5" /> Plein écran</button>
        </div>
      </div>}

      {/* Menus: pages on the left, the journal of the day on the right, each with its handle on the edge */}
      {space.rails.left && <div id="mo-rail-left" className={`absolute left-4 ${railTop} ${railBottom} w-60 z-10 pointer-events-auto mo-rail-in-left`}><PagesRail pages={pages} currentId={board?.id ?? null} onOpen={openPageSafe} onNewFree={() => void createBoard().catch((e) => setError(e.message))} onNewClient={() => setPalette({ open: true, mode: "client-page" })} onRename={(id, t) => void renamePage(id, t)} onArchive={(id) => void archivePage(id)} className="h-full" /></div>}
      {space.rails.right && <div id="mo-rail-right" className={`absolute right-4 ${railTop} ${railBottom} w-72 z-10 pointer-events-auto mo-rail-in-right`}><JournalRail day={journal.day} entries={journal.entries} loading={journal.loading} onDay={(day) => setJournal((j) => ({ ...j, day }))} onOpen={onJournalOpen} className="h-full" /></div>}
      <EdgeHandle side="left" open={space.rails.left} offset={space.rails.left ? 256 : 0} quiet={big} onToggle={() => space.toggleRail("left")} />
      <EdgeHandle side="right" open={space.rails.right} offset={space.rails.right ? 304 : 0} quiet={big} onToggle={() => space.toggleRail("right")} />

      {/* Menu of a frame */}
      {menu && menuFrame && (
        <>
          <div className="fixed inset-0 z-30" onMouseDown={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null); }} />
          <div data-frame-context-menu className="fixed z-40 w-72 rounded-xl border border-ui-line bg-ui-bg/95 backdrop-blur-xl shadow-2xl p-1.5 text-xs" style={{ left: Math.min(menu.x, window.innerWidth - 300), top: Math.min(menu.y, window.innerHeight - 200) }}>
            <div className="px-2.5 py-1.5 text-[10px] text-ui-muted flex items-center gap-1.5"><FrameIcon className="w-3 h-3" /> {menuFrame.clientName}</div>
            {!menuFrameHasPage && <button type="button" data-menu-detach onClick={() => void detachFrame(menuFrame.id)} className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-ui-accent-ink hover:bg-ui-raised"><FileOutput className="w-3.5 h-3.5" /> Détacher en page</button>}
            <button type="button" onClick={() => { setMenu(null); focusFrame(menuFrame.clientId); }} className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-ui-fg hover:bg-ui-raised"><Maximize2 className="w-3.5 h-3.5" /> Voir le cadre</button>
            <button type="button" onClick={() => { setMenu(null); onToggle(menuFrame.id); }} className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-ui-fg hover:bg-ui-raised">{menuFrame.minimized ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />} {menuFrame.minimized ? "Déplier" : "Replier"}</button>
            <button type="button" onClick={() => { setMenu(null); api.close([menuFrame.id]); }} className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-ui-fg2 hover:text-rose-300 hover:bg-ui-raised"><X className="w-3.5 h-3.5 shrink-0" /> <span className="whitespace-nowrap">Retirer le cadre <span className="text-ui-muted">(les cartes restent)</span></span></button>
          </div>
        </>
      )}

      {/* ⌘K */}
      <MoPalette open={palette.open} mode={palette.mode} onMode={(mode) => setPalette({ open: true, mode })} onClose={() => setPalette((p) => ({ ...p, open: false }))} pages={pages} currentId={board?.id ?? null} framed={framedClients} hasSelection={selected.size > 0}
        onPickClient={pickClient} onOpenPage={openPageSafe} onNewFree={() => void createBoard().catch((e) => setError(e.message))} onSend={(t) => void send(t)} onArrange={arrange} onFitAll={fitAll} onPublishSelection={publishSelection} onHands={hands.toggle} onHandsTutorial={hands.openTutorial} handsOn={hands.on} />

      {/* The welcome and the tutorial of the hands */}
      {hands.panel && <HandsPanel hands={hands} />}

      {/* Empty state */}
      {board && !board.cards.length && !run && !intro && !ghost && (
        <div className="absolute inset-x-0 top-[28%] flex flex-col items-center pointer-events-none">
          <div className="text-lg text-ui-fg2">Qu&apos;est-ce qu&apos;on regarde ?</div>
          <div className="mt-3 flex flex-col gap-1.5 items-center pointer-events-auto">
            {SUGGESTIONS.map((s) => <button key={s} type="button" onClick={() => send(s)} className="rounded-full border border-ui-line bg-black/50 backdrop-blur px-3.5 py-1.5 text-xs text-ui-fg2 hover:text-ui-fg hover:border-ui-accent">{s}</button>)}
          </div>
        </div>
      )}

      {/* Bottom: the composer (always there) */}
      <Composer ref={composerRef} compact={big} voice={voice} conversation={conversation} hands={hands} queue={queued} onDropQueued={dropQueued} onListen={speech.listen} running={running} lastSaid={lastSaid} error={error ?? conversation.state.error} ask={composerAsk ?? choice} onSend={(t) => void send(t)} onEscape={escape} onFocus={warm} onBegin={() => { warm(); silencedByTalk.current = voice.isSpeaking(); }} onThumbsDown={() => patchTurn(lastTurn.current?.id ?? null, { misunderstood: true })} className="absolute inset-x-0 bottom-0 pb-5" />
    </div>
  );
}

/** One line at the top of the board, with at most one thing to do about it. */
function Toast({ text, action, onAction }: { text: string; action?: string; onAction: () => void }) {
  return (
    <div data-mo-note className="inline-flex items-center gap-3 rounded-full border border-ui-line bg-ui-bg/95 backdrop-blur px-4 py-2 text-xs text-ui-fg shadow-xl pointer-events-auto">
      {text}
      {action && <button type="button" onClick={onAction} className="font-medium text-ui-accent-ink hover:text-ui-fg">{action}</button>}
    </div>
  );
}
