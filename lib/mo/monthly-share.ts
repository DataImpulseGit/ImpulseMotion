/**
 * Sharing a monthly: who may receive it, and on which proof. Read on the
 * server before anything leaves (lib/mo/act.ts); the panel of the card uses the
 * same rules to say the refusal before the click. Client-safe, pure.
 *
 * The only way to share is this: the click on « Donner l'accès », on the deck
 * the person has in front of them. No tool of the model leads here, no « oui »
 * typed or spoken either (lib/mo/consent.ts does not know this act). The relay
 * then checks the file itself: a deck Mo published, person by person, no link,
 * no domain (server/drive-direct.mjs shareDeck).
 */

import { externalBlockers, type DeckRole, type MonthlyDoc } from "@/lib/mo/monthly";
import { SHARE_MAX, domainOf, isShareEmail, splitByAgency } from "@/lib/mo/monthly-emails";

export interface ShareAsk {
  emails: string[]; role: DeckRole;
  /** The deck the panel showed: another one since = the person has not seen what they would share. */
  deckId: string;
  /** « J'ai relu le deck ». */
  reviewed: boolean;
}

/** Why this sharing does not go out, or null. `clicked` is set by the action route alone, never read from the request. */
export function shareRefusal(doc: MonthlyDoc, ask: ShareAsk, clicked: boolean): string | null {
  if (!clicked) return "Un deck se partage avec le bouton « Donner l'accès » de la carte, rien d'autre.";
  const deck = doc.deck;
  if (!deck) return "Crée d'abord le Google Slides.";
  if (!deck.id) return "Ce Slides date d'avant le partage : mets-le à jour, puis partage-le.";
  if (ask.deckId !== deck.id) return "Le Slides a changé depuis : relis le panneau, puis recommence.";
  if (!ask.emails.length) return "Écris au moins une adresse.";
  if (ask.emails.length > SHARE_MAX) return `${SHARE_MAX} adresses au plus à la fois.`;
  const wrong = ask.emails.find((e) => !isShareEmail(e));
  if (wrong !== undefined) return `« ${wrong.slice(0, 60)} » n'est pas une adresse complète.`;
  if (ask.role !== "reader" && ask.role !== "writer") return "Choisis lecture ou modification.";
  const { external } = splitByAgency(ask.emails);
  return external.length ? externalRefusal(doc, ask.reviewed) : null;
}

/** What stands between the deck and somebody outside the agency. */
export function externalRefusal(doc: MonthlyDoc, reviewed: boolean): string | null {
  const left = externalBlockers(doc);
  if (left.length) return `Pas encore hors de l'agence. ${left[0]}${left.length > 1 ? ` Et ${left.length - 1} autre${left.length > 2 ? "s" : ""} point${left.length > 2 ? "s" : ""}.` : ""}`;
  // Corrected on the card, not yet in the file the client would open.
  if (doc.deck?.pending !== 0) return "Les corrections ne sont pas encore dans le Slides : mets-le à jour, puis partage-le.";
  return reviewed ? null : "Coche « J'ai relu le deck » pour le donner à quelqu'un hors de l'agence.";
}

export const ROLE_LABELS: Record<DeckRole, string> = { reader: "lecture", writer: "modification" };
/** « naturalia.fr (2), gmail.com » */
export function domainsLabel(emails: string[]): string {
  const n = new Map<string, number>();
  for (const e of emails) n.set(domainOf(e), (n.get(domainOf(e)) ?? 0) + 1);
  return [...n].map(([d, k]) => (k > 1 ? `${d} (${k})` : d)).join(", ");
}
