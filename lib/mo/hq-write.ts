/**
 * Writing in HQ from Mo, in two steps (spec v3 §0.3 and S1):
 *   1. prepare — the relay checks the call (closed list of tools, paths, HQ's
 *      own schema: server/hq-policy.mjs) and sends it back exactly as it would
 *      leave. It is frozen on a card of the board, shown in full. HQ is not
 *      written.
 *   2. confirm — the person agrees at the NEXT turn: a click on the card, or a
 *      sentence read here from the board's journal (lib/mo/consent.ts).
 * Whatever the model passes proves nothing. The agreement bears on the frozen
 * content (a digest; a rewritten card loses its draft), 30 minutes, once: the
 * draft is claimed by an optimistic write before anything leaves, and a call
 * that failed is never sent again by itself — HQ may have it.
 * A sentence that names another client than the card's is not an agreement: the
 * person is correcting the destination (a click is not concerned).
 * A corrected version closes the one it corrects (same tool and same target, or
 * the card named by `replaces`): one text waits, and it is the last one shown.
 */

import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { RELAY_URLS } from "@/lib/relay-server";
import { relayHeaders } from "@/lib/relay-headers";
import { fold } from "@/lib/mo/intents";
import { awaitsAgreement, otherPlaceFor } from "@/lib/mo/hq-draft";
import { CONSENT_TTL_MS, consentRefusal, consentSince, otherQuestion, readConsent, type MoVia } from "@/lib/mo/consent";
import { parseMoEntries, hqOutcomeUnknown, type MoCard, type MoCardSpec, type MoHqDraft, type MoMessage } from "@/lib/mo/model";
import { appendMoAction, parseMoCards, postMoCards } from "@/lib/mo/thread";

export class HqWriteError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

type Args = Record<string, unknown>;

/** JSON with sorted keys: the same content always gives the same digest. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as Args).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Args)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}
export const draftDigest = (tool: string, args: Args): string => createHash("sha256").update(stable([tool, args])).digest("hex").slice(0, 32);

const WHAT: Record<string, string> = {
  hq_project_journal_append: "Journal du client", hq_knowledge_capture: "Nouvelle connaissance", hq_skill_create: "Nouveau skill", hq_skill_update: "Modification d'un skill",
  hq_skill_improvement_post: "Proposition d'amélioration d'un skill", hq_files_create: "Nouveau fichier", hq_files_update: "Modification d'un fichier",
};

export interface HqWriteDeps {
  /** POST /api/hq/mo of the relay; `at` = the relay to use (the one that answered the check). */
  relay(op: "check" | "write", input: { tool: string; args: Args }, at?: string): Promise<{ result: { tool?: string; args?: Args; result?: string }; at: string }>;
  loadBoard(): Promise<{ cardsJson: string; messagesJson: string } | null>;
  post(spec: MoCardSpec): Promise<string | null>;
  /** Writes the cards only if they are still the ones read: false when the board moved meanwhile. */
  swapCards(before: string, after: string): Promise<boolean>;
  journal(cardIds: string[], label: string, clientId?: string): Promise<void>;
  /** The HQ briefs cached on the client's dashboards are out of date. */
  forgetBrief(project: string): Promise<void>;
  now?(): number;
}

const draftOf = (c: MoCard | undefined): MoHqDraft | null => c?.hqDraft ?? null;

/** What each write bears on: two preparations with the same one are two versions of the same text. */
const TARGET: Record<string, string> = {
  hq_project_journal_append: "project", hq_files_create: "path", hq_files_update: "path",
  hq_skill_update: "skillUid", hq_skill_improvement_post: "skillUid", hq_skill_create: "slug", hq_knowledge_capture: "title",
};
const targetOf = (d: MoHqDraft): string | null => { const v = d.args[TARGET[d.tool] ?? ""]; return typeof v === "string" && v.trim() ? `${d.tool}:${v.trim()}` : null; };

/** The card that corrects this one, when there is one (read from the board: it holds even if the old card could not be closed). */
function correctionOf(cards: MoCard[], old: MoCard): MoCard | null {
  const draft = draftOf(old);
  if (!draft) return null;
  const at = cards.indexOf(old); const target = targetOf(draft);
  return cards.find((c, i) => {
    const d = c === old ? null : draftOf(c);
    if (!d) return false;
    if (d.replaces === old.id) return true;
    return target !== null && targetOf(d) === target && (d.preparedAt > draft.preparedAt || (d.preparedAt === draft.preparedAt && i > at));
  }) ?? null;
}
const REPLACED = "Remplacé par une version corrigée";
const replacedError = () => new HqWriteError("Ce texte a été remplacé par une version corrigée : confirme la nouvelle carte.", 409);

/** Step 1. Nothing is written in HQ. `replaces` = the card this one corrects, when the target does not say it (a new knowledge, a new skill). */
export async function prepareHqWrite(deps: HqWriteDeps, input: { tool: string; args: Args; client?: { id: string; name: string }; replaces?: string }): Promise<{ posted_card: string; posted: string; replaced_cards?: string[] }> {
  if (input.replaces) {
    const old = parseMoCards((await deps.loadBoard())?.cardsJson).find((c) => c.id === input.replaces);
    if (!draftOf(old)) throw new HqWriteError("replaces : cette carte n'est pas une écriture HQ préparée. Donne l'id de la carte à corriger, ou rien.", 404);
  }
  const { result } = await deps.relay("check", { tool: input.tool, args: input.args });
  const tool = result.tool ?? ""; const args = result.args;
  if (tool !== input.tool || !args) throw new HqWriteError("HQ n'a pas pu vérifier cette écriture.", 502);
  const draft: MoHqDraft = { tool, args, digest: draftDigest(tool, args), status: "to_confirm", preparedAt: new Date(deps.now?.() ?? Date.now()).toISOString(), ...(input.replaces ? { replaces: input.replaces } : {}) };
  const id = await deps.post({
    type: "note", title: "À enregistrer dans HQ", subtitle: [WHAT[tool] ?? tool, input.client?.name].filter(Boolean).join(" · "), markdown: "Préparé, pas encore écrit dans HQ.",
    ...(input.client ? { clientId: input.client.id, clientName: input.client.name } : {}), hqDraft: draft,
  });
  if (!id) throw new HqWriteError("La carte n'a pas pu être posée : rien n'est préparé.", 500);
  // Only now that the new text is on the board: a failure above leaves the old one as it was.
  const board = parseMoCards((await deps.loadBoard())?.cardsJson);
  const replaced: string[] = [];
  for (const old of board) {
    if (old.hqDraft?.status !== "to_confirm" || !correctionOf(board, old)) continue;
    if (await moveDraft(deps, old.id, "to_confirm", { status: "cancelled", replacedBy: correctionOf(board, old)!.id }, REPLACED)) replaced.push(old.id);
  }
  return { posted_card: id, ...(replaced.length ? { replaced_cards: replaced } : {}), posted: "RIEN n'est encore écrit dans HQ. Le texte complet est sur la carte, avec un bouton Confirmer : dis en une phrase ce qui est prêt et attends l'accord de la personne à son prochain message. Ne recopie pas le texte." };
}

/** Rewrites the draft of one card, whatever else moves on the board; null when the card, or the state expected, is gone. */
async function moveDraft(deps: HqWriteDeps, cardId: string, from: MoHqDraft["status"], patch: Partial<MoHqDraft>, title?: string, unless?: (cards: MoCard[], card: MoCard) => boolean): Promise<MoCard | null> {
  for (let i = 0; i < 5; i++) {
    const row = await deps.loadBoard();
    if (!row) return null;
    const cards = parseMoCards(row.cardsJson);
    const card = cards.find((c) => c.id === cardId);
    const draft = draftOf(card);
    if (!card || !draft || draft.status !== from || unless?.(cards, card)) return null;
    const next = { ...card, ...(title ? { title } : {}), hqDraft: { ...draft, ...patch } } as MoCard;
    if (await deps.swapCards(row.cardsJson, JSON.stringify(cards.map((c) => (c.id === cardId ? next : c))))) return next;
  }
  return null;
}

/** An agreement that names HQ, when a bare « oui » could be meant for something else. */
const NAMES_HQ = /\b(?:hq|h q|journal|fiche|skill|connaissance|ecriture|enregistre|enregistrement|memoire)\b/;

/**
 * The proof: the click on the card as it was shown (`digest`), else the last
 * sentence of the person. `said` = the sentence being handled, not on the
 * board yet (quick path).
 */
function agreement(cards: MoCard[], card: MoCard, draft: MoHqDraft, messages: MoMessage[], proof: { clicked?: { digest: string } }, now: number): void {
  if (proof.clicked) {
    if (proof.clicked.digest !== draft.digest) throw new HqWriteError("Le texte a changé depuis l'affichage : relis-le avant de confirmer.", 409);
    if (now - Date.parse(draft.preparedAt) > CONSENT_TTL_MS) throw new HqWriteError(consentRefusal("expired"), 409);
    return;
  }
  const c = consentSince(messages, "hq_write", draft.preparedAt, now);
  if (!c.ok) throw new HqWriteError(consentRefusal(c.reason), 409);
  const last = [...messages].reverse().find((m) => m.role === "user")!;
  const elsewhere = otherPlaceFor(last.content, card);
  if (elsewhere) {
    const project = typeof draft.args.project === "string" ? draft.args.project : null;
    const target = card.clientName ?? project;
    throw new HqWriteError(`${target ? `Ce texte est préparé pour ${target}` : "Ce texte n'est rattaché à aucun client"}, la personne a dit « ${elsewhere} » : rien n'est écrit. Prépare-le pour le bon client, ou demande-lui de cliquer sur Confirmer si la carte est la bonne.`, 409);
  }
  const others = cards.filter((x) => x.id !== card.id && awaitsAgreement(x, now));
  const named = readConsent({ content: last.content, via: "voice" }, "hq_write").ok && NAMES_HQ.test(fold(last.content));
  // « Oui » after a question on something else answers that question.
  if (!named && otherQuestion(messages, cards, "hq_write", draft.preparedAt)) throw new HqWriteError(consentRefusal("ambiguous"), 409);
  if (!others.length) return;
  const newer = others.some((x) => x.hqDraft && x.hqDraft.preparedAt >= draft.preparedAt);
  if (!named || newer) throw new HqWriteError("Plusieurs choses attendent un accord : demande à la personne de cliquer sur Confirmer, sur la bonne carte.", 409);
}

/** Step 2. `expect` = what the model believes it confirms, when it says so: a different content is refused. */
export async function confirmHqWrite(deps: HqWriteDeps, input: { cardId: string; clicked?: { digest: string }; said?: { content: string; via?: MoVia; at: string }; expect?: { tool?: string; args?: Args } }): Promise<{ card: MoCard; say: string }> {
  const now = deps.now?.() ?? Date.now();
  const row = await deps.loadBoard();
  if (!row) throw new HqWriteError("Tableau introuvable.", 404);
  const cards = parseMoCards(row.cardsJson);
  const card = cards.find((c) => c.id === input.cardId);
  const draft = draftOf(card);
  if (!card || !draft) throw new HqWriteError("Cette carte n'est pas (ou plus) une écriture préparée : prépare-la à nouveau.", 404);
  if (draft.replacedBy || (draft.status === "to_confirm" && correctionOf(cards, card))) throw replacedError();
  if (hqOutcomeUnknown(draft, now)) throw new HqWriteError("Résultat inconnu : le texte a peut-être été écrit. Vérifie dans HQ avant de recommencer.", 409);
  if (draft.status !== "to_confirm") throw new HqWriteError(draft.status === "done" ? "C'est déjà enregistré dans HQ : un accord ne sert qu'une fois." : draft.status === "writing" ? "L'enregistrement est déjà en cours." : "Cette préparation n'est plus valable : refais-la.", 409);
  if (draftDigest(draft.tool, draft.args) !== draft.digest) throw new HqWriteError("Le texte a changé depuis la préparation : refais-la, puis demande l'accord.", 409);
  if (input.expect?.tool && input.expect.tool !== draft.tool) throw new HqWriteError("Ce n'est pas ce qui a été montré à la personne : prépare-le d'abord, sans confirm.", 409);
  if (input.expect?.args && Object.keys(input.expect.args).some((k) => k !== "company" && stable(input.expect!.args![k]) !== stable(draft.args[k]))) throw new HqWriteError("Le texte n'est pas celui qui a été montré à la personne : prépare-le d'abord, sans confirm.", 409);
  const messages = parseMoEntries(row.messagesJson);
  agreement(cards, card, draft, input.said ? [...messages, { role: "user", ...input.said }] : messages, input, now);

  // The relay (and HQ's schema) say again that it may leave, and which relay is up: nothing is consumed by an HQ that is down.
  const { at } = await deps.relay("check", { tool: draft.tool, args: draft.args });
  // Claimed only if no correction landed while HQ was being asked.
  const claimed = await moveDraft(deps, card.id, "to_confirm", { status: "writing", writingAt: new Date(deps.now?.() ?? Date.now()).toISOString() }, undefined, (all, c) => correctionOf(all, c) !== null);
  if (!claimed) {
    const after = parseMoCards((await deps.loadBoard())?.cardsJson); const c = after.find((x) => x.id === card.id);
    if (c && (c.hqDraft?.replacedBy || correctionOf(after, c))) throw replacedError();
    throw new HqWriteError("Cet accord a déjà servi.", 409);
  }
  const clientId = card.clientId;
  const project = draft.tool === "hq_project_journal_append" && typeof draft.args.project === "string" ? draft.args.project : null;
  try {
    await deps.relay("write", { tool: draft.tool, args: draft.args }, at);
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    await moveDraft(deps, card.id, "writing", { status: "failed", error });
    await deps.journal([card.id], `HQ : enregistrement en échec${card.clientName ? ` (${card.clientName})` : ""}`, clientId).catch(() => undefined);
    throw new HqWriteError(`L'enregistrement dans HQ n'a pas abouti : ${error}`, 502);
  }
  const done = await moveDraft(deps, card.id, "writing", { status: "done", doneAt: new Date(deps.now?.() ?? Date.now()).toISOString() }, "Enregistré dans HQ");
  if (project) await deps.forgetBrief(project).catch(() => undefined);
  await deps.journal([card.id], `HQ : ${(WHAT[draft.tool] ?? draft.tool).toLowerCase()} enregistré${card.clientName ? ` (${card.clientName})` : ""}`, clientId).catch(() => undefined);
  return { card: done ?? card, say: "C'est enregistré dans HQ." };
}

export async function cancelHqWrite(deps: HqWriteDeps, cardId: string): Promise<{ card: MoCard; say: string }> {
  const card = await moveDraft(deps, cardId, "to_confirm", { status: "cancelled" }, "Non enregistré dans HQ");
  if (!card) throw new HqWriteError("Il n'y a plus rien à annuler sur cette carte.", 409);
  return { card, say: "Annulé, rien n'a été écrit dans HQ." };
}

/** One call to the relay's HQ door for Mo, as this consultant on this board. A check and the write after it must both end before the route does (120 s), or the card never learns the outcome. */
export async function moHqRelay<T = { tool?: string; args?: Args; result?: string }>(who: { userId: string; boardId: string }, op: string, input: Args, at?: string): Promise<{ result: T; at: string }> {
  let last = "le relay ne répond pas";
  for (const url of at ? [at] : RELAY_URLS) {
    let res: Response;
    try {
      res = await fetch(`${url}/api/hq/mo`, { method: "POST", headers: relayHeaders(), body: JSON.stringify({ op, ...who, input }), signal: AbortSignal.timeout(op === "check" ? 45_000 : 60_000) });
    } catch (e) {
      last = op === "write" ? "pas de réponse à temps. Le texte a peut-être été écrit : vérifie dans HQ avant de recommencer" : e instanceof Error && e.name === "TimeoutError" ? "HQ n'a pas répondu à temps" : last;
      continue;
    }
    const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; error?: string } | null;
    if (res.ok && json?.ok) return { result: json.result as T, at: url };
    // An answer of our relay is final (a refusal is not retried elsewhere); anything else is another server on that port.
    if (json?.error) throw new HqWriteError(json.error, res.status === 422 ? 409 : 502);
    last = `relay ${res.status}`;
  }
  throw new HqWriteError(last, 502);
}

/** The real thing, for one consultant and one board (ownership checked by the caller). */
export function hqWriteDeps(who: { userId: string; boardId: string }): HqWriteDeps {
  const { boardId, userId } = who;
  return {
    relay: (op, input, at) => moHqRelay({ userId, boardId }, op, input, at),
    loadBoard: () => prisma.moBoard.findFirst({ where: { id: boardId, userId }, select: { cardsJson: true, messagesJson: true } }),
    post: async (spec) => (await postMoCards(boardId, [spec]))[0] ?? null,
    swapCards: async (before, after) => (await prisma.moBoard.updateMany({ where: { id: boardId, userId, cardsJson: before }, data: { cardsJson: after } })).count === 1,
    journal: (cardIds, label, clientId) => appendMoAction(boardId, { kind: "hq", cardIds, label, ...(clientId ? { clientId } : {}) }),
    forgetBrief: async (project) => { await prisma.dashboard.updateMany({ where: { hqSlug: project }, data: { hqContextAt: null } }); },
  };
}
