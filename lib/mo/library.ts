/**
 * The ads read in the Meta Ad Library, as a card of Mo's board: one creatives
 * card for up to four brands, each with its own section, its own age and its
 * own failure. The card keeps everything that was read; the filters (images /
 * vidéos, ancienneté) only choose what is shown, so they answer at once and
 * « la deuxième » always means the second visual on screen.
 *
 * Online the longest first: an ad that lasts is the only hint the library
 * gives. It never tells results, so nothing here pretends to know them.
 *
 * Pure, client-safe.
 */

import type { AdLibraryAd, LibraryAge } from "@/lib/creas/ad-library";
import type { MoCard, MoCardSpec, MoCreative } from "@/lib/mo/model";

export const LIBRARY_BRANDS_MAX = 4;
/** Ads kept on the card, all brands together. */
export const LIBRARY_POOL = 48;
/** Ages offered by the card's filter, in days (0 = all). */
export const LIBRARY_AGES = [0, 30, 90] as const;
export type LibraryMedia = "all" | "image" | "video";

export interface LibraryBrand {
  name: string;
  /** Ads on the card for this brand, before the filters. */
  count: number;
  /** The brand is an advertiser there; false = ads of others that mention it. */
  advertiser: boolean;
  /** When Meta's page was read. */
  at?: string;
  /** An older answer was served and a new reading runs behind. */
  refreshing?: true;
  /** Meta did not answer « Relancer »: the older answer stayed. */
  kept?: true;
  /** Past ads included. */
  past?: true;
  error?: string;
}

/** What a creatives card coming from the library knows about itself. */
export interface MoLibrary {
  country: string;
  brands: LibraryBrand[];
  media: LibraryMedia;
  minDays: number;
  /** « Voir toutes » : every visual, not only the first rows. */
  more?: true;
}

export type LibraryCard = Extract<MoCard, { type: "creatives" }> & { library: MoLibrary };
export const isLibraryCard = (card: MoCard | null | undefined): card is LibraryCard => card?.type === "creatives" && !!card.library;

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const MONTHS: Array<[RegExp, number]> = [[/^jan/, 1], [/^(fev|feb)/, 2], [/^mar/, 3], [/^(avr|apr)/, 4], [/^(mai|may)/, 5], [/^(juin|jun)/, 6], [/^(juil|jul)/, 7], [/^(aou|aug)/, 8], [/^sep/, 9], [/^oct/, 10], [/^nov/, 11], [/^dec/, 12]];

/** « 5 jan 2026 », « 1er août 2026 », « Jan 5, 2026 », an ISO date → 2026-01-05 ; null when it is none of them. */
export function parseStarted(v: string | null | undefined): string | null {
  if (!v) return null;
  const iso = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const t = fold(v);
  const m = t.match(/\b(\d{1,2})(?:er)? ([a-z]{3,9}) (\d{4})\b/) ?? null;
  const en = m ? null : t.match(/\b([a-z]{3,9}) (\d{1,2}) (\d{4})\b/);
  const [day, word, year] = m ? [m[1], m[2], m[3]] : en ? [en[2], en[1], en[3]] : ["", "", ""];
  const month = MONTHS.find(([re]) => re.test(word))?.[1];
  if (!month || Number(day) < 1 || Number(day) > 31) return null;
  return `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/** Whole days since a start date; null when unknown. */
export function daysOnline(since: string | null | undefined, now = Date.now()): number | null {
  if (!since) return null;
  const t = Date.parse(`${since}T00:00:00Z`);
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 86_400_000)) : null;
}
export const onlineLabel = (days: number): string => (days < 1 ? "depuis aujourd'hui" : `depuis ${days} j`);

/** « vu à l'instant », « vu il y a 3 h » : how old what is on screen is. */
export function ageLabel(at: string | undefined, now = Date.now()): string {
  const ms = at ? now - Date.parse(at) : NaN;
  if (!Number.isFinite(ms)) return "";
  const min = Math.round(ms / 60_000);
  return min < 2 ? "vu à l'instant" : min < 60 ? `vu il y a ${min} min` : `vu il y a ${Math.round(min / 60)} h`;
}

/** One ad as a visual of the card. Its own text is kept to credit it and to refuse copying it, never shown as a result. */
function itemOf(ad: AdLibraryAd, brand: string, past: boolean, now: number): MoCreative {
  const since = parseStarted(ad.startedAt);
  const days = daysOnline(since, now);
  return {
    name: ad.pageName || brand, brand, adId: `adlib:${ad.id}`,
    ...(ad.imageUrl && /^https:\/\//.test(ad.imageUrl) ? { image: ad.imageUrl } : {}),
    ...(since ? { since } : {}), ...(ad.videoUrl ? { video: true as const } : {}),
    // Past ads: the library gives the start only, « en ligne » would be a guess.
    metrics: { ...(days !== null ? (past ? { Lancée: frDay(since!) } : { "En ligne": onlineLabel(days) }) : {}), Format: ad.videoUrl ? "Vidéo" : "Image" },
    ...(ad.bodies[0] || ad.titles[0] ? { note: [ad.titles[0], ad.bodies[0]].filter(Boolean).join(" · ").slice(0, 500) } : {}),
    link: ad.snapshotUrl && /^https:\/\//.test(ad.snapshotUrl) ? ad.snapshotUrl : `https://www.facebook.com/ads/library/?id=${ad.id}`,
  };
}
const frDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Paris" });

/** What a search gave for one brand: its ads, or why there are none. */
export type LibraryReading = { brand: string; past?: boolean } & ({ ok: true; ads: AdLibraryAd[]; brandAds: number | null; age?: LibraryAge } | { ok: false; error: string });

const brandOf = (r: LibraryReading, count: number, now: number): LibraryBrand => ({
  name: r.brand, count, advertiser: r.ok && (r.brandAds ?? 0) > 0, ...(r.past ? { past: true as const } : {}),
  ...(r.ok ? { at: r.age?.at ?? new Date(now).toISOString(), ...(r.age?.refreshing ? { refreshing: true as const } : {}), ...(r.age?.failed ? { kept: true as const } : {}) } : { error: r.error.slice(0, 160) }),
});

/** Oldest start first, unknown dates last, the library's order between equals. */
const longestFirst = (items: MoCreative[]) => items.map((it, i) => ({ it, i })).sort((a, b) => (a.it.since ?? "9999").localeCompare(b.it.since ?? "9999") || a.i - b.i).map((x) => x.it);

function itemsOf(r: LibraryReading, brands: number, now: number): MoCreative[] {
  if (!r.ok) return [];
  const seen = new Set<string>();
  const items = longestFirst(r.ads.filter((a) => !seen.has(a.id) && !!seen.add(a.id)).map((a) => itemOf(a, r.brand, !!r.past, now)));
  // The longest ones, but both formats stay represented: « Vidéos » must not open on nothing because forty images came first.
  const max = Math.floor(LIBRARY_POOL / Math.max(1, brands));
  if (items.length <= max) return items;
  const kept = new Set<MoCreative>();
  const take = (list: MoCreative[], n: number) => { for (const it of list) { if (n <= 0) break; if (!kept.has(it)) { kept.add(it); n--; } } };
  take(items.filter((i) => i.video), Math.floor(max / 3));
  take(items.filter((i) => !i.video), Math.floor(max / 3));
  take(items, max - kept.size);
  return items.filter((i) => kept.has(i));
}

const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} et ${names[names.length - 1]}`);
export const brandList = list;

/** The card of one search: one brand or four, the failed ones named in their section. */
export function libraryCardSpec(readings: LibraryReading[], opts: { country?: string; media?: LibraryMedia; minDays?: number; title?: string; now?: number; client?: { id: string; name: string } | null } = {}): MoCardSpec & { type: "creatives"; library: MoLibrary } {
  const now = opts.now ?? Date.now();
  const rs = readings.slice(0, LIBRARY_BRANDS_MAX);
  const per = rs.map((r) => itemsOf(r, rs.length, now));
  const country = opts.country ?? "FR";
  return {
    type: "creatives", title: (opts.title || `Pubs ${list(rs.map((r) => r.brand))}`).slice(0, 90),
    subtitle: `Bibliothèque publicitaire Meta · ${country === "FR" ? "France" : country}`,
    items: per.flat(),
    library: { country, brands: rs.map((r, i) => brandOf(r, per[i].length, now)), media: opts.media ?? "all", minDays: cleanAge(opts.minDays) },
    ...(opts.client ? { clientId: opts.client.id, clientName: opts.client.name } : {}),
  };
}

const cleanAge = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(3650, Math.max(0, Math.round(v))) : 0);
export function cleanView(v: { media?: unknown; minDays?: unknown; more?: unknown }): { media?: LibraryMedia; minDays?: number; more?: boolean } {
  return { ...(v.media === "all" || v.media === "image" || v.media === "video" ? { media: v.media } : {}), ...(typeof v.minDays === "number" ? { minDays: cleanAge(v.minDays) } : {}), ...(typeof v.more === "boolean" ? { more: v.more } : {}) };
}

/** Same function in the browser (shown at once) and on the server (kept). */
export function withLibraryView<C extends MoCard>(card: C, view: { media?: LibraryMedia; minDays?: number; more?: boolean }): C {
  if (!isLibraryCard(card)) return card;
  const { more: was, ...lib } = card.library;
  const more = view.more ?? was;
  return { ...card, library: { ...lib, ...(view.media ? { media: view.media } : {}), ...(view.minDays !== undefined ? { minDays: view.minDays } : {}), ...(more ? { more: true as const } : {}) } };
}

/** One brand read again: its section is replaced, the others stay, the verdicts already given too. */
export function withReading<C extends MoCard>(card: C, r: LibraryReading, now = Date.now()): C {
  if (!isLibraryCard(card)) return card;
  const brands = card.library.brands;
  const k = brands.findIndex((b) => fold(b.name) === fold(r.brand));
  if (k < 0) return card;
  const old = card.items.filter((it) => it.brand === brands[k].name);
  // A failure over something good: what was there stays, with a word.
  if (!r.ok && old.length) return { ...card, library: { ...card.library, brands: brands.map((b, i) => { if (i !== k) return b; const { refreshing: _r, ...rest } = b; void _r; return { ...rest, kept: true as const }; }) } };
  const judged = new Map(old.filter((it) => it.verdict || it.templateId).map((it) => [it.adId, it]));
  const fresh = itemsOf({ ...r, brand: brands[k].name }, brands.length, now).map((it) => { const was = judged.get(it.adId); return was ? { ...it, ...(was.verdict ? { verdict: was.verdict } : {}), ...(was.templateId ? { templateId: was.templateId } : {}) } : it; });
  const next = brands.map((b, i) => (i === k ? brandOf({ ...r, brand: b.name }, fresh.length, now) : b));
  return { ...card, items: next.flatMap((b, i) => (i === k ? fresh : card.items.filter((it) => it.brand === b.name))), library: { ...card.library, brands: next } };
}

const passes = (it: MoCreative, lib: MoLibrary, now: number) => {
  if (lib.media === "video" && !it.video) return false;
  if (lib.media === "image" && it.video) return false;
  if (!lib.minDays) return true;
  const d = daysOnline(it.since, now);
  return d !== null && d >= lib.minDays;
};
/** Visuals shown per brand before « Voir toutes » (whole rows of three). */
export const firstShown = (brands: number) => (brands <= 1 ? 12 : brands === 4 ? 3 : 6);

export interface LibrarySection { brand: LibraryBrand; /** Places in `card.items` of what is shown. */ shown: number[]; /** How many pass the filters. */ matching: number }
export function librarySections(card: LibraryCard, now = Date.now()): LibrarySection[] {
  const max = card.library.more ? Infinity : firstShown(card.library.brands.length);
  return card.library.brands.map((brand) => {
    const all = card.items.map((it, i) => ({ it, i })).filter(({ it }) => it.brand === brand.name && passes(it, card.library, now)).map(({ i }) => i);
    return { brand, shown: all.slice(0, max), matching: all.length };
  });
}

/** The visuals of a creatives card as they are on screen, by their place in `items`: what « la deuxième » counts. */
export function shownItems(card: Extract<MoCard, { type: "creatives" }>, now = Date.now()): number[] {
  return isLibraryCard(card) ? librarySections(card, now).flatMap((s) => s.shown) : card.items.map((_, i) => i);
}

/** Why a section shows nothing, or what to know before reading it. Null when there is nothing to say. */
export function sectionNote(s: LibrarySection, lib: MoLibrary): string | null {
  const { brand } = s;
  if (brand.error) return brand.error;
  if (!brand.count) return brand.past ? `Aucune pub pour ${brand.name} ${lib.country === "FR" ? "en France" : `(${lib.country})`}, même passée.` : `Aucune pub en cours pour ${brand.name} ${lib.country === "FR" ? "en France" : `(${lib.country})`}.`;
  if (!s.matching) return "Aucune pub avec ces filtres.";
  if (!brand.advertiser) return `${brand.name} n'apparaît pas comme annonceur. Voici des pubs qui en parlent.`;
  return null;
}

/** What Mo says once the card is there: what was found, what failed, how old it is. */
export function librarySay(spec: { items: MoCreative[]; library?: MoLibrary }, now = Date.now()): string {
  const lib = spec.library;
  if (!lib) return "";
  const parts: string[] = [];
  const good = lib.brands.filter((b) => !b.error && b.count);
  const sections = librarySections({ ...(spec as object), type: "creatives", library: lib } as LibraryCard, now);
  const matching = (name: string) => sections.find((s) => s.brand.name === name)?.matching ?? 0;
  if (good.length) {
    const what = (n: number) => `${n} ${lib.media === "video" ? "vidéo" : lib.media === "image" ? "image" : "pub"}${n > 1 ? "s" : ""}`;
    parts.push(`Voilà ${list(good.map((b) => (b.advertiser ? `${what(matching(b.name))} de ${b.name}` : `${what(matching(b.name))} qui ${matching(b.name) > 1 ? "parlent" : "parle"} de ${b.name}`)))}, les plus anciennes d'abord.`);
    const oldest = good.map((b) => b.at).filter((v): v is string => !!v).sort()[0];
    const ageMin = oldest ? (now - Date.parse(oldest)) / 60_000 : 0;
    if (ageMin >= 60) parts.push(`C'est ${ageLabel(oldest, now)}${good.some((b) => b.refreshing) ? ", je relis en même temps" : ""}.`);
  }
  const none = lib.brands.filter((b) => !b.error && !b.count).map((b) => b.name);
  if (none.length) parts.push(`Aucune pub en cours pour ${list(none)}.`);
  const failed = lib.brands.filter((b) => b.error).map((b) => b.name);
  if (failed.length) parts.push(`Meta n'a pas répondu pour ${list(failed)}.`);
  return parts.join(" ");
}
