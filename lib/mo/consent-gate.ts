/**
 * The agreement required before Mo's tools publish or spend (rule of reading:
 * lib/mo/consent.ts). Called by the tools themselves (lib/mo/tools.ts,
 * lib/mo/factory-tools.ts): whatever the model passes, the proof is the last
 * thing the person said on the board, after the thing was prepared. Fails
 * closed: no board, no message, no prepared action = refused.
 *
 * A spoken « oui » is never proof. When that is the reason, a card with a
 * « Confirme… » chip is laid on the board, so the click Mo asks for exists
 * even if the model forgets to offer it.
 */

import { prisma } from "@/lib/prisma";
import { consentRefusal, consentSince, readConsent, type ConsentAct, type MoVia } from "@/lib/mo/consent";
import { asksLikeThis, asksToGenerate, fold, mentionsVariations, parseFactoryIntent } from "@/lib/mo/intents";
import { parseMoEntries, type MoMessage } from "@/lib/mo/model";
import { parseMoCards, postMoCards } from "@/lib/mo/thread";

/** What the caller of a tool knows about the person's act. Nothing = the board is read. */
export interface ConsentContext {
  userId: string;
  boardId: string;
  /** The person pressed the button of the card that shows what leaves (POST /api/mo/[id]/act). */
  clicked?: true;
  /** The sentence being handled, not on the board yet (POST /api/mo/[id]/quick). */
  said?: { content: string; via?: MoVia; at: string };
}

export type Gate = { ok: true } | { ok: false; say: string; weakVoice: boolean };
const OK: Gate = { ok: true };
const refused = (reason: Parameters<typeof consentRefusal>[0]): Gate => ({ ok: false, say: consentRefusal(reason), weakVoice: reason === "too_vague" });

const lastUser = (messages: MoMessage[]) => [...messages].reverse().find((m) => m.role === "user") ?? null;
/** A bare « oui » / « vas-y » heard by the microphone. */
const isWeakVoice = (m: { content: string; via?: MoVia } | null, act: ConsentAct) => { if (!m) return false; const r = readConsent(m, act); return !r.ok && r.reason === "too_vague"; };

const COUNT: Record<string, number> = { un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10, douze: 12, quinze: 15, vingt: 20, trente: 30, quarante: 40 };
/** The largest number of visuals named in these sentences (« Je génère 2 visuels, environ 0,12 dollar ? » → 2), else `fallback`. */
export function announcedImages(sentences: Array<string | null | undefined>, fallback: number): number {
  let max = 0;
  for (const s of sentences) for (const m of fold(s ?? "").matchAll(/\b(\d{1,2}|[a-z]+) (?:nouveaux |nouvelles |autres )?(?:visuels?|images?|creas?|statics?)\b/g)) max = Math.max(max, /^\d+$/.test(m[1]) ? Number(m[1]) : COUNT[m[1]] ?? 0);
  return max || fallback;
}

/** May this run generate `n` visuals now? (pure) */
export function generationGate(i: { status: string; /** When the copies were approved: what a « oui » agrees to. */ approvedAt: string | null; messages: MoMessage[]; n: number; fallback: number; now?: number }): Gate {
  const said = lastUser(i.messages);
  if (!said) return refused("not_yet");
  if (isWeakVoice(said, "factory_generate")) return refused("too_vague");
  // Already started: the number and the price were agreed and frozen on the run, this is its next pass.
  if (i.status === "generating") return OK;
  const spoken = said.via === "voice" || said.via === "conversation";
  const asked = asksToGenerate(said.content) || (!spoken && parseFactoryIntent(said.content)?.kind === "factory_generate");
  if (!asked) {
    const c = consentSince(i.messages, "factory_generate", i.approvedAt ?? "", i.now);
    if (!c.ok) return refused(c.reason);
  }
  const before = i.messages.slice(0, i.messages.lastIndexOf(said));
  const mo = [...before].reverse().find((m) => m.role === "assistant");
  const agreed = announcedImages([said.content, mo?.say, mo?.content], i.fallback);
  if (i.n > agreed) return { ok: false, weakVoice: false, say: `${i.n} visuels n'ont pas été annoncés (${agreed} au plus) : dis d'abord le nombre et le prix, puis demande l'accord.` };
  return OK;
}

async function journal(ctx: ConsentContext): Promise<MoMessage[]> {
  const row = await prisma.moBoard.findUnique({ where: { id: ctx.boardId }, select: { messagesJson: true } });
  const messages = parseMoEntries(row?.messagesJson);
  return ctx.said ? [...messages, { role: "user" as const, ...ctx.said }] : messages;
}

/** The chip to click, once on the board (a second refusal does not pile up a second card). */
async function offerClick(ctx: ConsentContext, question: string, option: string): Promise<void> {
  const row = await prisma.moBoard.findUnique({ where: { id: ctx.boardId }, select: { cardsJson: true } });
  if (parseMoCards(row?.cardsJson).some((c) => c.type === "ask" && c.options.includes(option))) return;
  await postMoCards(ctx.boardId, [{ type: "ask", title: "À confirmer", question, options: [option, "Annule"] }]);
}

/** The agreement to send a prepared publication: the newest draft of the person for this client, agreed to after it was shown. */
export async function publishConsent(ctx: ConsentContext, act: "meta_publish" | "factory_publish", actionId: string): Promise<Gate> {
  if (ctx.clicked) return OK;
  const action = await prisma.pilotAction.findFirst({ where: { id: actionId, createdById: ctx.userId }, select: { id: true, createdAt: true, alertClientId: true, clientName: true } });
  if (!action) return { ok: false, weakVoice: false, say: "Publication préparée introuvable : prépare-la à nouveau." };
  const newest = await prisma.pilotAction.findFirst({ where: { createdById: ctx.userId, alertClientId: action.alertClientId, status: "draft" }, orderBy: { createdAt: "desc" }, select: { id: true } });
  if (newest && newest.id !== action.id) return { ok: false, weakVoice: false, say: "Une préparation plus récente existe : l'accord porte sur elle, pas sur celle-ci." };
  const c = consentSince(await journal(ctx), act, action.createdAt.toISOString());
  if (c.ok) return OK;
  const gate = refused(c.reason);
  if (c.reason === "too_vague") await offerClick(ctx, `Je publie pour ${action.clientName}, en pause ?`, "Confirme la publication");
  return gate;
}

/** The agreement to launch (or go on with) the generation of a fabrique. */
export async function generateConsent(ctx: ConsentContext, i: { status: string; approvedAt: string | null; n: number; fallback: number; clientName: string }): Promise<Gate> {
  if (ctx.clicked) return OK;
  const gate = generationGate({ ...i, messages: await journal(ctx) });
  if (!gate.ok && gate.weakVoice) await offerClick(ctx, `Je lance ${i.n} visuel${i.n > 1 ? "s" : ""} pour ${i.clientName} ?`, "Confirme la génération");
  return gate;
}

/** A free generation (generate_creatives) is asked in plain words, but never started by a « oui » caught by the microphone. */
export async function spokenYesRefusal(ctx: ConsentContext): Promise<string | null> {
  if (ctx.clicked) return null;
  if (!isWeakVoice(lastUser(await journal(ctx)), "factory_generate")) return null;
  await offerClick(ctx, "Je crée ces visuels ?", "Confirme la génération");
  return consentRefusal("too_vague");
}

/** The last sentence asks to vary an existing visual: that is the Variations card and its button (lib/mo/variations-run.ts), whoever calls the engine. */
export async function askedVariations(ctx: ConsentContext): Promise<boolean> {
  const said = lastUser(await journal(ctx));
  return !!said && (mentionsVariations(fold(said.content)) || asksLikeThis(fold(said.content)));
}
