/**
 * Tracking monitor — which clients are actually followed (client-safe, pure).
 *
 * A client is judged only when everything needed to cross-check is readable:
 * its site, a GA4 property and at least one ad platform that spends. Without
 * one of them the night would only produce half-verdicts (« sain » with GA4
 * never read), so the client is set aside with the list of what is missing,
 * and no finding is opened for it.
 *
 * A site that is down TONIGHT is a finding, not a missing access: the site
 * counts as readable when it was read tonight or during the last seven nights.
 */

import type { ClientReading, PreviousState } from "@/lib/tracking/types";

export type AccessGap = "site" | "site_unreadable" | "ga4" | "platform";

export const ACCESS_LABEL: Record<AccessGap, string> = {
  site: "site inconnu",
  site_unreadable: "site illisible par le robot",
  ga4: "propriété GA4",
  platform: "plateforme publicitaire",
};

export const ACCESS_HELP: Record<AccessGap, string> = {
  site: "Aucune page de destination connue pour ce client : saisir l'adresse du site dans les réglages ci-dessous.",
  site_unreadable: "Le site bloque le robot ou ne s'ouvre pas : rien ne peut être vérifié sur les pages. Saisir une autre page dans les réglages, ou faire autoriser le robot par le client.",
  ga4: "Aucune propriété GA4 lisible par le compte data@ de l'agence ne correspond à ce site : demander un accès lecteur sur la propriété du client, ou saisir son identifiant dans les réglages ci-dessous.",
  platform: "Aucun compte Meta ou Google Ads de ce client n'a pu être lu avec une dépense sur les 28 derniers jours.",
};

const readable = (s: { error: string | null; blocked: boolean; status: number | null }) => s.error === null && !s.blocked && s.status !== null && s.status < 400;

export function missingAccess(
  reading: Pick<ClientReading, "sites" | "ads" | "ga4" | "errors">,
  ctx: { siteKnown: boolean; ga4Identified: boolean; previous?: PreviousState | null; sitesSkipped?: boolean },
): AccessGap[] {
  const out: AccessGap[] = [];
  if (!ctx.siteKnown) out.push("site");
  else if (!ctx.sitesSkipped && !reading.sites.some(readable) && !ctx.previous?.sites.length) out.push("site_unreadable");
  // A property that is identified but failed to answer tonight is a failed read, not a missing access.
  if (!reading.ga4 && !ctx.ga4Identified) out.push("ga4");
  const platformFailed = reading.errors.some((e) => e.source.startsWith("Meta ") || e.source.startsWith("Google Ads "));
  if (!reading.ads.length && !platformFailed) out.push("platform");
  return out;
}
