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

import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { CONSENT_TTL_MS, consentRefusal, consentSince, isAbout, namesAct, otherQuestion, questionsSince, readConsent, type ConsentAct, type MoVia } from "@/lib/mo/consent";
import { awaitsAgreement } from "@/lib/mo/hq-draft";
import { asksForNewVisual, asksLikeThis, asksToGenerate, fold, mentionsVariations, namesSeveralVisuals, parseFactoryIntent } from "@/lib/mo/intents";
import { parseMoEntries, type MoCard, type MoMessage } from "@/lib/mo/model";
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
export function generationGate(i: { status: string; /** When the copies were approved: what a « oui » agrees to. */ approvedAt: string | null; messages: MoMessage[]; cards?: MoCard[]; n: number; fallback: number; now?: number }): Gate {
  const said = lastUser(i.messages);
  if (!said) return refused("not_yet");
  if (isWeakVoice(said, "factory_generate")) return refused("too_vague");
  // Already started: the number and the price were agreed and frozen on the run, this is its next pass.
  if (i.status === "generating") return OK;
  if (said.belt === "browser" && said.via !== "click") return { ok: false, weakVoice: true, say: BROWSER_CLICK };
  const spoken = said.via === "voice" || said.via === "conversation";
  const asked = asksToGenerate(said.content) || (!spoken && parseFactoryIntent(said.content)?.kind === "factory_generate");
  if (!asked) {
    const c = consentSince(i.messages, "factory_generate", i.approvedAt ?? "", i.now);
    if (!c.ok) return refused(c.reason);
    // A « oui » that names nothing: the generation was asked, and nothing else.
    if (!namesAct(said.content, "factory_generate")) {
      const asked = questionsSince(i.messages, i.cards ?? [], i.approvedAt ?? "");
      if (!asked.some((q) => isAbout(q, "factory_generate"))) return refused("none");
      if (asked.some((q) => !isAbout(q, "factory_generate"))) return refused("ambiguous");
    }
  }
  const before = i.messages.slice(0, i.messages.lastIndexOf(said));
  const mo = [...before].reverse().find((m) => m.role === "assistant");
  const agreed = announcedImages([said.content, mo?.say, mo?.content], i.fallback);
  if (i.n > agreed) return { ok: false, weakVoice: false, say: `${i.n} visuels n'ont pas été annoncés (${agreed} au plus) : dis d'abord le nombre et le prix, puis demande l'accord.` };
  return OK;
}

async function journal(ctx: ConsentContext): Promise<{ messages: MoMessage[]; cards: MoCard[] }> {
  const row = await prisma.moBoard.findUnique({ where: { id: ctx.boardId }, select: { messagesJson: true, cardsJson: true } });
  const messages = parseMoEntries(row?.messagesJson);
  return { messages: ctx.said ? [...messages, { role: "user" as const, ...ctx.said }] : messages, cards: parseMoCards(row?.cardsJson) };
}

/** The chip to click, once on the board (a second refusal does not pile up a second card; another number or another price is another question). */
async function offerClick(ctx: ConsentContext, question: string, option: string): Promise<void> {
  const row = await prisma.moBoard.findUnique({ where: { id: ctx.boardId }, select: { cardsJson: true } });
  if (parseMoCards(row?.cardsJson).some((c) => c.type === "ask" && c.options.includes(option) && c.question === question && Date.now() - Date.parse(c.at) <= CONSENT_TTL_MS)) return;
  await postMoCards(ctx.boardId, [{ type: "ask", title: "À confirmer", question, options: [option, "Annule"] }]);
}

/** The agreement to send a prepared publication: the newest draft of the person for this client, agreed to after it was shown. */
export async function publishConsent(ctx: ConsentContext, act: "meta_publish" | "factory_publish", actionId: string): Promise<Gate> {
  if (ctx.clicked) return OK;
  const action = await prisma.pilotAction.findFirst({ where: { id: actionId, createdById: ctx.userId }, select: { id: true, createdAt: true, alertClientId: true, clientName: true } });
  if (!action) return { ok: false, weakVoice: false, say: "Publication préparée introuvable : prépare-la à nouveau." };
  const newest = await prisma.pilotAction.findFirst({ where: { createdById: ctx.userId, alertClientId: action.alertClientId, status: "draft" }, orderBy: { createdAt: "desc" }, select: { id: true } });
  if (newest && newest.id !== action.id) return { ok: false, weakVoice: false, say: "Une préparation plus récente existe : l'accord porte sur elle, pas sur celle-ci." };
  const { messages, cards } = await journal(ctx);
  const since = action.createdAt.toISOString();
  const c = consentSince(messages, act, since);
  if (c.ok) {
    // The whole publication was laid on the board by the server: no card, nothing was shown.
    if (act === "meta_publish" && !cards.some((x) => x.type === "action" && x.actionId === actionId)) return { ok: false, weakVoice: false, say: "La carte « À publier » n'est plus sur le tableau : prépare la publication à nouveau, pour que la personne relise ce qui part." };
    if (namesAct(lastUser(messages)!.content, act)) return OK;
    const waiting = cards.some((x) => x.hqDraft && awaitsAgreement(x) && x.at > since);
    if (!waiting && !otherQuestion(messages, cards, act, since)) return OK;
    await offerClick(ctx, `Je publie pour ${action.clientName}, en pause ?`, "Confirme la publication");
    return refused("ambiguous");
  }
  const gate = refused(c.reason);
  if (c.reason === "too_vague") await offerClick(ctx, `Je publie pour ${action.clientName}, en pause ?`, "Confirme la publication");
  return gate;
}

/** The agreement to launch (or go on with) the generation of a fabrique. */
export async function generateConsent(ctx: ConsentContext, i: { status: string; approvedAt: string | null; n: number; fallback: number; clientName: string }): Promise<Gate> {
  if (ctx.clicked) return OK;
  const gate = generationGate({ ...i, ...(await journal(ctx)) });
  if (!gate.ok && gate.weakVoice) await offerClick(ctx, `Je lance ${i.n} visuel${i.n > 1 ? "s" : ""} pour ${i.clientName} ?`, generateChip(i.n));
  return gate;
}

/** The chip that agrees to a generation: the sentence it sends names the act AND the number (an answered question leaves the board: the sentence is all that stays). */
const generateChip = (n: number) => `Confirme la génération de ${n} visuel${n > 1 ? "s" : ""}`;

/**
 * May a NEW visual (generate_creatives) be made now, and how many? (pure) Each one is paid (fal.ai): the last sentence
 * asks for it in plain words, or it agrees to what Mo announced. Nothing the model read (a page, HQ, the web) can
 * stand for either. The number is the one said, never the model's.
 */
export function creativesGate(i: { messages: MoMessage[]; cards: MoCard[]; n: number; now?: number }): { ok: true; n: number; saidAt: string } | { ok: false; reason: "not_yet" | "expired" | "none" | "reserve" | "too_vague" | "ambiguous" | "browser" } {
  const now = i.now ?? Date.now();
  const said = lastUser(i.messages);
  if (!said) return { ok: false, reason: "not_yet" };
  if (now - Date.parse(said.at) > CONSENT_TTL_MS) return { ok: false, reason: "expired" };
  // In the belt that reads web pages, a page can talk the model into it: only a click counts there.
  if (said.belt === "browser" && said.via !== "click") return { ok: false, reason: "browser" };
  const yes = (n: number) => ({ ok: true as const, n: Math.max(1, Math.min(i.n, n)), saidAt: said.at });
  if (asksForNewVisual(said.content)) return yes(announcedImages([said.content], namesSeveralVisuals(said.content) ? 2 : 1));
  const c = readConsent(said, "factory_generate");
  if (!c.ok) return { ok: false, reason: c.reason };
  // What Mo asked since the sentence before: its question, its card.
  const before = i.messages.slice(0, i.messages.lastIndexOf(said));
  const since = [...before].reverse().find((m) => m.role === "user")?.at ?? new Date(now - CONSENT_TTL_MS).toISOString();
  const questions = questionsSince(before, i.cards, since);
  if (!namesAct(said.content, "factory_generate")) {
    if (!questions.some((q) => isAbout(q, "factory_generate"))) return { ok: false, reason: "none" };
    if (questions.some((q) => !isAbout(q, "factory_generate"))) return { ok: false, reason: "ambiguous" };
  }
  return yes(announcedImages([said.content], 0) || announcedImages(questions.filter((q) => isAbout(q, "factory_generate")), 1));
}

const BROWSER_CLICK = "Pendant que je suis dans un navigateur, une création payante se confirme d'un clic : la puce est sur le tableau.";

/** The agreement to make new visuals: how many, and the sentence it spends (claimCreation). Refused = a chip with the number and the price is laid on the board. */
export async function creativesConsent(ctx: ConsentContext, i: { n: number; clientName: string; prompt: string; price: () => Promise<string> }): Promise<{ ok: true; n: number; saidAt: string | null } | { ok: false; say: string }> {
  if (ctx.clicked) return { ok: true, n: i.n, saidAt: null };
  const gate = creativesGate({ ...(await journal(ctx)), n: i.n });
  if (gate.ok) return gate;
  if (gate.reason === "reserve") return { ok: false, say: consentRefusal("reserve") };
  const price = await i.price().catch(() => "");
  await offerClick(ctx, `Je crée ${i.n} visuel${i.n > 1 ? "s" : ""} pour ${i.clientName}${price ? ` (${price})` : ""} ? « ${i.prompt.replace(/\s+/g, " ").slice(0, 90)} »`, generateChip(i.n));
  return { ok: false, say: gate.reason === "browser" ? BROWSER_CLICK : `La personne n'a pas demandé cette création : rien n'est lancé. La question est DÉJÀ sur le tableau, avec le prix et une puce : attends sa réponse. ${gate.reason === "too_vague" ? consentRefusal("too_vague") : ""}`.trim() };
}

/**
 * One creation per sentence of the person: whatever the number of calls the
 * model makes for it, at once or one after the other, one spends. Claimed by an
 * atomic write before anything is paid; `release` gives it back when nothing came out.
 */
export async function claimCreation(ctx: ConsentContext, saidAt: string | null): Promise<{ ok: true; release: () => Promise<void> } | { ok: false; say: string }> {
  if (saidAt === null) return { ok: true, release: async () => undefined };
  const key = `mo-gen:${ctx.boardId}`; const mine = JSON.stringify({ at: saidAt, by: randomUUID() });
  const refusal = { ok: false as const, say: "Une création est déjà partie pour cette demande : une seule par message. Montre ce qui est fait, et propose la suite." };
  const row = await prisma.appSetting.findUnique({ where: { key }, select: { valueJson: true } });
  let last = NaN;
  try { last = Date.parse(String((JSON.parse(row?.valueJson ?? "{}") as { at?: string }).at)); } catch { /* unreadable: taken over */ }
  if (Number.isFinite(last) && last >= Date.parse(saidAt)) return refusal;
  const done = row ? (await prisma.appSetting.updateMany({ where: { key, valueJson: row.valueJson }, data: { valueJson: mine, updatedBy: ctx.userId } })).count === 1
    : await prisma.appSetting.create({ data: { key, valueJson: mine, updatedBy: ctx.userId } }).then(() => true, () => false);
  if (!done) return refusal;
  return { ok: true, release: async () => { await prisma.appSetting.updateMany({ where: { key, valueJson: mine }, data: { valueJson: row?.valueJson ?? "{}" } }).catch(() => undefined); } };
}

/** The last sentence asks to vary an existing visual: that is the Variations card and its button (lib/mo/variations-run.ts), whoever calls the engine. */
export async function askedVariations(ctx: ConsentContext): Promise<boolean> {
  const said = lastUser((await journal(ctx)).messages);
  return !!said && (mentionsVariations(fold(said.content)) || asksLikeThis(fold(said.content)));
}
