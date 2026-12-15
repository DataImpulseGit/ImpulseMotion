/**
 * The sentences about the Meta Ad Library, read without the model:
 * « montre les pubs de Greenweez et La Fourche », « les concurrents de
 * Naturalia », « les pubs de Naturalia dans la bibliothèque », with their
 * filters (« en vidéo », « en ligne depuis plus de 30 jours »).
 *
 * One rule decides between two very different answers: « les pubs / créas de
 * <client> » are the client's own ads with their figures (the warehouse);
 * only the word « bibliothèque » sends a client's name to Meta's library.
 *
 * Pure. The client matcher is given by lib/mo/intents.ts (no import cycle).
 */

import { LIBRARY_BRANDS_MAX, brandList, type LibraryMedia } from "@/lib/mo/library";

export interface LibraryFilters { media?: LibraryMedia; minDays?: number; past?: true }
export interface LibraryAsk<C> extends LibraryFilters { brands: string[]; client: C | null; /** The client's own ads, in the library. */ own?: true; say: string }
interface Deps<C> { one: (text: string) => C | null; nameOf: (c: C) => string; split: (original: string, foldedTail: string, opts?: { whole?: boolean }) => string[]; fold: (s: string) => string }

const LIBRARY = /\b(?:(?:dans|sur|de|via|depuis|avec) )?(?:(?:la|l|une) )?(?:biblio(?:theques?)?(?: (?:de )?(?:meta|facebook|fb|publicitaires?|des? pubs?|publicites?))*|ads? library)\b/;
const OTHER_LIBRARY = /\bbiblio(?:theques?)? (?:de |des |d )?(?:nos |mes |tes )?(?:skills?|templates?|creas?|visuels?|images?|prompts?)\b/;
/** The person named Meta's library (not the skills' or the templates'). `t` is folded. */
export const saysLibrary = (t: string): boolean => LIBRARY.test(t) && !OTHER_LIBRARY.test(t);

const N: Record<string, number> = { un: 1, une: 1, deux: 2, trois: 3, quatre: 4, six: 6 };
const VIDEO = /\b(?:en |les? |des |au format )?(?:videos?|reels?)\b/;
const IMAGE = /\b(?:en |les? |des |au format )?(?:images?(?: fixes?)?|photos?|statiques?|statics?)\b/;
const AGE = /\b(?:(?:qui (?:sont|tournent|durent)|en ligne|actives?|lancees?|celles?) )*(?:depuis )?(?:plus d(?:e)?|au moins|il y a plus d(?:e)?) (\d{1,3}|un|une|deux|trois|quatre|six) (jours?|semaines?|mois)\b/;
const LONG = /\b(?:qui (?:durent|tournent)(?: depuis)?(?: longtemps)?|en ligne depuis longtemps|depuis longtemps)\b/;
const PAST = /\b(?:meme |aussi |et )?(?:les )?(?:passees?|inactives?|arretees?|terminees?)\b/;
const PUBS = /\b(?:pubs?|publicites?|annonces?|ads|campagnes?)\b/;

/** The filters a sentence carries, and the sentence without them. */
export function readLibraryFilters(t: string): { filters: LibraryFilters; rest: string } {
  const filters: LibraryFilters = {};
  let rest = t;
  const age = rest.match(AGE);
  if (age) { const n = N[age[1]] ?? Number(age[1]); filters.minDays = n * (age[2].startsWith("jour") ? 1 : age[2].startsWith("semaine") ? 7 : 30); rest = rest.replace(AGE, " "); }
  else if (LONG.test(rest)) { filters.minDays = 30; rest = rest.replace(LONG, " "); }
  if (PAST.test(rest)) { filters.past = true; rest = rest.replace(PAST, " "); }
  const video = VIDEO.test(rest), image = IMAGE.test(rest);
  if (video || image) {
    if (video !== image) filters.media = video ? "video" : "image";
    // « les vidéos de Greenweez » : the noun becomes « pubs », the rest of the reading is the same.
    const noun = PUBS.test(rest) ? " " : " pubs ";
    rest = rest.replace(video ? VIDEO : IMAGE, noun);
    if (video && image) rest = rest.replace(IMAGE, " ");
  }
  return { filters, rest: rest.replace(/\s+/g, " ").trim() };
}

const ASKS = /\b(?:montre|montres|affiche|cherche|cherches|regarde|sors|voir|vois|trouve|donne|liste|fais voir|je veux|il me faut|ouvre|quelles?|lis)\b/;
/** A question to think about, not a search: the model's. */
const THINK = /\b(?:pourquoi|explique|analyse|analyser|etudie|etudier|compare|comparer|resume|playbook|formats? recurrents?|inspire|decline|variations?|variantes?)\b/;
const BRAND_ADS = /\b(?:pubs?|publicites?|annonces?|ads|campagnes?)\s+(?:actives?\s+|en cours\s+)?(?:de|du|des|d|chez)\s+(.+)$/;
const BARE_ADS = /^(?:(?:mo|et|ok|stp) )*(?:(?:toutes )?les |des )?(?:pubs?|publicites?|annonces?|ads)\s+(?:actives?\s+|en cours\s+)?(?:de|d|chez)\s/;
// Seasons, platforms, and the campaign types of the platforms (« les pubs de Performance Max »).
const NOT_A_BRAND = /^(?:performance max|p ?max|demand gen|search|youtube|display|shopping|retargeting|remarketing|prospecting|prospection|acquisition|notoriete|marque$|noel|paques|halloween|black friday|rentree|soldes|ete|hiver|meta|facebook|instagram|google|tiktok|linkedin|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre)\b/;
// « pubs du concurrent Greenweez pour Naturalia » (the chips Mo offers, lib/competitors-core.ts competitorChips): the brand and the client.
const COMPETITOR_FOR = /\bconcurrents?\s+(.+)\s+(?:pour|de|du|d|chez)\s+(.+)$/;
const COMPETITORS_OF = /\b(?:concurrents?|concurrence|competiteurs?|competition)\s+(?:de|du|des|d|chez|pour)\s+(.+)$/;
const FILLER = /^(?:(?:mo|montre|montres|affiche|cherche|cherches|regarde|sors|vois|voir|trouve|donne|liste|fais|je|veux|il|faut|ouvre|lis|moi|me|nous|la|le|les|l|de|du|des|d|pubs?|publicites?|annonces?|creas?|visuels?|chez|pour|stp|en ce moment|s il te plait|et|peux|tu) )+/;
const TAIL = /\b(?:en ce moment|actuellement|aujourd hui|stp|s il te plait|en cours)\b/g;

export function readLibraryAsk<C>(text: string, t: string, d: Deps<C>): LibraryAsk<C> | null {
  if (!t || THINK.test(t)) return null;
  const lib = saysLibrary(t);
  const { filters, rest } = readLibraryFilters((lib ? t.replace(LIBRARY, " ") : t).replace(/\s+/g, " ").trim());
  const ask = (brands: string[], client: C | null, say: string, own = false): LibraryAsk<C> => ({ brands, client, ...(own ? { own: true as const } : {}), ...filters, say });
  const reading = (brands: string[]) => `Je lis la bibliothèque Meta pour ${brandList(brands)}.`;

  const named = rest.match(COMPETITOR_FOR);
  if (named && !/^(?:de|du|d|des|pour|chez)\b/.test(named[1])) {
    const client = d.one(named[2]);
    const brands = client ? d.split(text, named[1], { whole: true }) : [];
    // Another client of the agency can be the competitor named (« concurrent La Fourche pour Naturalia »), the client itself cannot.
    if (client && brands.length && !brands.some((b) => d.fold(b) === d.fold(d.nameOf(client)))) return ask(brands, client, reading(brands));
  }
  const comp = rest.match(COMPETITORS_OF);
  if (comp) {
    const client = d.one(comp[1]);
    if (client) return ask([], client, `Je cherche les concurrents de ${d.nameOf(client)} dans la bibliothèque Meta.`);
    const brands = d.split(text, comp[1]);
    return brands.length ? ask(brands, null, reading(brands)) : null;
  }

  let tail = rest.match(BRAND_ADS)?.[1] ?? "";
  // Without a verb, only a bare « les pubs de Greenweez » : a short name written as one, nothing after it.
  const bare = !!tail && !lib && !ASKS.test(rest);
  if (bare && !BARE_ADS.test(rest)) return null;
  if (!tail && lib) tail = `${rest} `.replace(FILLER, "").trim();
  tail = tail.replace(TAIL, " ").replace(/\s+/g, " ").trim();
  if (!tail || tail.split(" ").length > 16) return null;
  // « les pubs de Greenweez pour Naturalia » : who it is for, not another brand.
  const pour = tail.match(/^(.+)\s+pour\s+(.+)$/);
  const forClient = pour ? d.one(pour[2]) : null;
  if (pour && forClient) tail = pour[1];
  const brands = d.split(text, tail);
  if (!brands.length) return null;
  if (bare && brands.some((b) => !/^[A-Z0-9À-Ý]/.test(b) || b.split(" ").length > 3 || NOT_A_BRAND.test(d.fold(b)))) return null;
  // A name that is a client's: its registry name, so « natu » finds Naturalia's ads.
  const clients = brands.map((b) => d.one(b));
  if (brands.length === 1 && clients[0] && !forClient) return lib ? ask([d.nameOf(clients[0])], clients[0], `Je cherche les pubs de ${d.nameOf(clients[0])} dans la bibliothèque Meta.`, true) : null;
  if (!lib && clients.every(Boolean)) return null;
  // « les pubs de Naturalia et leurs chiffres » : what follows the client is not a brand.
  if (!lib && clients.some(Boolean) && brands.some((b, i) => !clients[i] && !/^[A-Z0-9À-Ý]/.test(b))) return null;
  const names = [...new Set(brands.map((b, i) => (clients[i] ? d.nameOf(clients[i]!) : b)))].slice(0, LIBRARY_BRANDS_MAX);
  return ask(names, forClient, reading(names));
}

/** « Que les vidéos », « celles de plus de 30 jours », « toutes » said over a library card: its filters, nothing is read again. */
export function readLibraryView(t: string): { media?: LibraryMedia; minDays?: number; more?: boolean } | null {
  if (!t || t.split(" ").length > 10 || THINK.test(t)) return null;
  const left = (s: string) => s.replace(/\b(?:montre|affiche|garde|laisse|mets|fais|voir|moi|que|qu|seulement|uniquement|juste|rien|les|la|des|de|celles?|pubs?|sont|qui|en ligne|stp|mo|ok|maintenant|et|filtre|filtres|filtrer?|sur|en|format|au)\b/g, " ").replace(/\s+/g, " ").trim();
  if (/\b(?:enleve|retire|supprime|vire|annule|sans|plus de)\s+(?:les? |des )?filtres?\b/.test(t)) return { media: "all", minDays: 0 };
  if (/^(?:montre|affiche|voir|fais voir|mets)?\s*(?:moi )?(?:toutes?|tout|le reste|la suite)(?: les pubs| les visuels)?$/.test(t) || /^(?:voir|montre|affiche)(?: m en| en)? plus$/.test(t)) return { more: true };
  const { filters, rest } = readLibraryFilters(t);
  if (filters.past || (!filters.media && filters.minDays === undefined) || left(rest)) return null;
  return { ...(filters.media ? { media: filters.media } : {}), ...(filters.minDays !== undefined ? { minDays: filters.minDays } : {}) };
}
