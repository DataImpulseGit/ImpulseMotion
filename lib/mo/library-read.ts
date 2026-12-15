/**
 * Meta's library read for Mo's board: up to four brands asked at once (the
 * relay reads one at a time and answers at once what it already knows), each
 * with its own outcome — one brand that fails never takes the others with it.
 * Server only; the card is built by lib/mo/library.ts.
 */

import { LIBRARY_SILENT, searchAdLibrary } from "@/lib/creas/ad-library";
import { LIBRARY_BRANDS_MAX, type LibraryReading } from "@/lib/mo/library";

type Search = typeof searchAdLibrary;
export interface ReadOptions { country?: string; past?: boolean; /** « Relancer » : read again even when the answer is fresh. */ force?: boolean }

export async function readBrand(brand: string, opts: ReadOptions = {}, search: Search = searchAdLibrary): Promise<LibraryReading> {
  const base = { brand, ...(opts.past ? { past: true } : {}) };
  try {
    const r = await search({ q: brand, country: opts.country ?? "FR", limit: 60, active: !opts.past, ...(opts.force ? { force: true } : {}) });
    if (r.error && !r.ads.length) return { ...base, ok: false, error: r.error };
    return { ...base, ok: true, ads: r.ads, brandAds: r.brandAds ?? null, ...(r.age ? { age: r.age } : {}) };
  } catch (e) {
    console.error(`[mo/library] « ${brand} »`, e instanceof Error ? e.message : e);
    return { ...base, ok: false, error: LIBRARY_SILENT };
  }
}

/** Distinct brands, four at most, in the order asked. */
export const readBrands = (brands: string[], opts: ReadOptions = {}, search: Search = searchAdLibrary): Promise<LibraryReading[]> => {
  const seen = new Set<string>();
  const list = brands.map((b) => b.trim()).filter((b) => b.length >= 2 && !seen.has(b.toLowerCase()) && !!seen.add(b.toLowerCase())).slice(0, LIBRARY_BRANDS_MAX);
  return Promise.all(list.map((b) => readBrand(b, opts, search)));
};
