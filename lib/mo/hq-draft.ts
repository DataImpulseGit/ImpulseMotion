/**
 * The HQ writes waiting on the board, read the same way by the browser and the
 * server (client-safe; the rules of the agreement are in lib/mo/hq-write.ts).
 */

import { CONSENT_TTL_MS, namesOtherPlace, readConsent, type MoVia } from "@/lib/mo/consent";
import type { MoCard } from "@/lib/mo/model";

/** Something on the board waits for the person's agreement: a write in HQ, a publication. */
export const awaitsAgreement = (c: MoCard, now = Date.now()): boolean =>
  (c.hqDraft?.status === "to_confirm" && now - Date.parse(c.hqDraft.preparedAt) <= CONSENT_TTL_MS) || (c.type === "action" && c.status === "to_confirm" && now - Date.parse(c.at) <= CONSENT_TTL_MS);

/** The sentence sends the text somewhere else than where this card writes: the place named, else null. */
export const otherPlaceFor = (text: string, card: MoCard): string | null =>
  namesOtherPlace(text, [card.clientName, typeof card.hqDraft?.args.project === "string" ? card.hqDraft.args.project : null]);

/** « Oui » when ONE write in HQ is all that waits: the card to confirm, without the model. The server reads the agreement again. */
export function hqConfirmTarget(text: string, cards: MoCard[], via?: MoVia, now = Date.now()): string | null {
  const waiting = cards.filter((c) => awaitsAgreement(c, now));
  // A question of Mo newer than the draft is what « oui » answers.
  if (waiting.length !== 1 || !waiting[0].hqDraft) return null;
  const draft = waiting[0].hqDraft;
  if (cards.some((c) => c.type === "ask" && c.at > draft.preparedAt)) return null;
  // « Au journal de LPEV » over a text for Naturalia: for the model, which can prepare the right one.
  if (otherPlaceFor(text, waiting[0])) return null;
  return readConsent({ content: text, ...(via ? { via } : {}) }, "hq_write").ok ? waiting[0].id : null;
}
