/**
 * The person's agreement before Mo does something that counts (spec v3 §0.3):
 * one rule, read by the SERVER from the last thing the person really said on
 * the board. Neither the model's word nor a `confirm: true` argument is proof,
 * and nothing Mo read (HQ, web, a page) can stand for it.
 *
 *   - a click on « Confirmer » is always proof;
 *   - typed: « oui », « ok », « vas-y », or a sentence that names the act;
 *   - said (push-to-talk or conversation): only a sentence that names the act
 *     (« Mo, confirme », « confirme la publication », « enregistre-le dans
 *     HQ »). « Oui », « ok », « vas-y » heard by the microphone may be meant
 *     for a colleague: never proof.
 *
 * An agreement bears on ONE thing prepared the turn before (30 min at most);
 * using it once and checking that its content did not move is the caller's
 * job (lib/mo/hq-write.ts does it for HQ). Pure, client-safe.
 */

import { fold } from "@/lib/mo/intents";

/** How a message of the person reached Mo. Absent on older messages: « text ». */
export type MoVia = "click" | "text" | "voice" | "conversation";
export const MO_VIAS: readonly MoVia[] = ["click", "text", "voice", "conversation"];
export const parseVia = (v: unknown): MoVia | undefined => (MO_VIAS as readonly unknown[]).includes(v) ? (v as MoVia) : undefined;

/**
 * When a sentence was really said: one that waited for the end of a turn
 * (« Ensuite : … ») is dated from when it was said, so a « oui » typed before
 * something was ready never agrees to it. `waitedMs` comes from the browser: it
 * can only make a sentence older, never newer.
 */
export function saidAt(waitedMs: unknown, now = Date.now()): string {
  const ms = typeof waitedMs === "number" && Number.isFinite(waitedMs) ? Math.min(Math.max(0, waitedMs), 60 * 60_000) : 0;
  return new Date(now - ms).toISOString();
}

/** What is agreed to: each act has its own words. */
export type ConsentAct = "hq_write" | "meta_publish" | "factory_generate" | "factory_publish";

/** What Mo answers when a spoken « oui » is not enough. */
export const CONSENT_HOWTO = "Clique sur Confirmer, ou dis « Mo, confirme ».";
/** A prepared thing is agreed to within this delay. */
export const CONSENT_TTL_MS = 30 * 60_000;

/** Words that carry no decision: dropped from both ends before the sentence is read. */
const FILLER = /^(?:(?:mo|mot|mots|maux|m|hey|he|bon|alors|donc|euh|hum|stp|svp|merci|s il te plait|s il vous plait|maintenant|tout de suite|c est ca|parfait|super|tres bien|ca marche)(?: |$))+/;
const FILLER_END = /(?:(?:^| )(?:mo|stp|svp|merci|s il te plait|s il vous plait|maintenant|tout de suite))+$/;
/** An agreement that does not say to what. */
const YES = /^(?:(?:oui|ouais|yes|ok|okay|d accord|dac|vas y|allez y|go|c est bon|c est ok|je valide|valide|je confirme|confirme|confirmer|confirme le|confirme la)(?: |$))+$/;
/** Agreements piled up before the act itself (« oui, vas-y enregistre-le dans HQ », « c'est bon, confirme »). */
const LEADING_YES = /^(?:(?:oui|ouais|yes|ok|okay|d accord|dac|vas y|allez y|go|c est bon|c est ok|je valide)(?: |$))+/;
/** One of these anywhere and the sentence is not an agreement (« oui mais change le titre », « ne confirme pas »). */
const RESERVE = /\b(?:non|pas|mais|sauf|attends?|attendez|annule|annuler|stop|arrete|plutot|change|modifie|corrige|d abord|avant|si|quand|demain|plus tard|jamais)\b/;

const HQ = "(?:hq|h q|hache q|hache cu|ache cu|ach q|la memoire de l agence|le journal|la fiche)";
const TO_HQ = `(?:(?:dans|sur) ${HQ}|au journal|a la fiche|a la memoire de l agence)`;
/** The act named, the whole sentence (fillers and leading « oui » removed). The one capture of hq_write is the destination (`namesOtherPlace`). */
const NAMED: Record<ConsentAct, RegExp> = {
  hq_write: new RegExp(`^(?:je )?(?:confirme (?:l |la |le )?(?:ecriture|enregistrement|note|ajout|entree|skill|connaissance|proposition)(?: ${TO_HQ})?|(?:confirme|enregistre|ecris|ajoute|consigne|note|sauvegarde|mets)(?: le| la| les| ca| cela| tout)?(?: ${TO_HQ})(?: ((?:de|du|d) [a-z0-9 ]{2,40}))?)$`),
  meta_publish: /^(?:je )?(?:confirme (?:la )?(?:publication|pub|publicite|annonce)(?: (?:en pause|sur meta))*|publie (?:la|le|la pub|la publicite|l annonce)(?: (?:en pause|sur meta))*)$/,
  factory_generate: /^(?:je )?(?:confirme (?:la )?generation(?: des (?:visuels|images))?|(?:genere|lance)(?: les| la)? (?:visuels|images|generation)(?: des (?:visuels|images))?)$/,
  factory_publish: /^(?:je )?(?:confirme (?:la )?publication(?: des (?:visuels|gardees|pubs))?(?: (?:en pause|sur meta))*|publie (?:les |les visuels |les pubs )?(?:gardees|gardes|visuels|pubs)(?: (?:en pause|sur meta))*)$/,
};

export type Consent = { ok: true } | { ok: false; reason: "none" | "reserve" | "too_vague" };

const strip = (t: string) => t.replace(FILLER, "").replace(FILLER_END, "").trim();
/** What is left to do once every filler and every « oui » in front is gone, in any order. */
function bare(t: string): string {
  for (let s = strip(t); ; ) { const next = strip(s.replace(LEADING_YES, "")); if (next === s) return s; s = next; }
}

/** Does this message of the person agree to this act? */
export function readConsent(message: { content: string; via?: MoVia }, act: ConsentAct): Consent {
  const all = fold(message.content);
  if (!all) return { ok: false, reason: "none" };
  if (RESERVE.test(all)) return { ok: false, reason: "reserve" };
  const via = message.via ?? "text";
  const spoken = via === "voice" || via === "conversation";
  const core = strip(all);
  const asked = bare(all);
  if (NAMED[act].test(asked)) return { ok: true };
  // « Mo, confirme » : the person speaks to Mo by name, so a bare « confirme » is enough (« Mot confirme », « M, confirme » : how the transcription writes « Mo »).
  const toMo = /(?:^| )(?:mo|mot|mots|maux|m)(?: |$)/.test(all) && /^(?:je )?(?:confirme|confirmer|confirme (?:le|la|ca))$/.test(asked);
  if (toMo) return { ok: true };
  if (!YES.test(core)) return { ok: false, reason: "none" };
  return spoken ? { ok: false, reason: "too_vague" } : { ok: true };
}

/** « du client », « de l'agence » : a place, but no one in particular. */
const ANY_PLACE = /^(?:client|projet|dossier|(?:l )?agence)$/;

/**
 * The destination the sentence names (« au journal de LPEV ») when it is not
 * one of `names`, the client and the folder of what waits; null when it names
 * none, a generic one, or the right one. « Ajoute-le au journal de LPEV » over a
 * text prepared for Naturalia corrects the destination: it agrees to nothing.
 * A name that is not recognised counts as another one.
 */
export function namesOtherPlace(content: string, names: Array<string | null | undefined>): string | null {
  const said = NAMED.hq_write.exec(bare(fold(content)))?.[1];
  if (!said) return null;
  const place = said.replace(/^(?:de|du|d) /, "").replace(/^(?:(?:le|l) )?(?:client|projet|dossier) (?=.)/, "");
  if (ANY_PLACE.test(place)) return null;
  // « du Barth » = « de Le Barth ».
  const forms = said.startsWith("du ") ? [place, `le ${place}`] : [place];
  return names.some((n) => n && forms.includes(fold(n))) ? null : place;
}

/**
 * The agreement to something prepared at `preparedAt`: the last message of the
 * person, the only one since then (« oui » said two questions later is an
 * answer to something else), in time. `messages` = the board's journal.
 */
export function consentSince(messages: Array<{ role: string; content: string; at: string; via?: MoVia }>, act: ConsentAct, preparedAt: string, now = Date.now()): Consent | { ok: false; reason: "expired" | "not_yet" | "other_turn" } {
  const t = Date.parse(preparedAt);
  if (!Number.isFinite(t) || now - t > CONSENT_TTL_MS) return { ok: false, reason: "expired" };
  const since = messages.filter((m) => m.role === "user" && Date.parse(m.at) > t);
  if (!since.length) return { ok: false, reason: "not_yet" };
  // A « oui » heard by the microphone was refused and Mo asked for a click: the click that follows is the answer to the same question, not another exchange.
  const last = since[since.length - 1];
  const others = since.slice(0, -1).filter((m) => { const r = readConsent(m, act); return r.ok || r.reason !== "too_vague"; });
  if (others.length) return { ok: false, reason: "other_turn" };
  return readConsent(last, act);
}

/** Why it was refused, as Mo can say it. */
export function consentRefusal(reason: Exclude<Awaited<ReturnType<typeof consentSince>>, { ok: true }>["reason"]): string {
  switch (reason) {
    case "expired": return "La préparation date de plus de 30 minutes : refais-la, puis demande l'accord.";
    case "not_yet": return `La personne n'a pas encore répondu : montre ce qui est prêt et attends son accord au prochain message. ${CONSENT_HOWTO}`;
    case "other_turn": return "Il y a eu un autre échange depuis la préparation : refais-la, puis demande l'accord.";
    case "reserve": return "La personne a émis une réserve : ce n'est pas un accord. Corrige puis remontre le texte.";
    case "too_vague": return `Un « oui » entendu au micro ne suffit pas. Dis : « ${CONSENT_HOWTO} »`;
    default: return `Ce n'est pas un accord. ${CONSENT_HOWTO}`;
  }
}
