/**
 * The actions of the library and Variations cards, beside those of
 * lib/mo/act.ts: checked field by field here, run by lib/mo/variations-run.ts
 * and the library functions below. Same route (POST /api/mo/[id]/act), same
 * answers.
 *
 *   library              { cardId, media?, minDays?, more? }  filters: nothing is read again
 *   library_read         { cardId, brand, past?, soft? }      one brand read again (« Relancer », « Voir les pubs passées »)
 *   variations_open      { cardId, item, adId?, assetId?, clientId?, n?, style? }
 *   variations_edit      { cardId, axes?, ratio?, clientId? }
 *   variations_read      { cardId }                           how another brand's picture is built
 *   variations_generate  { cardId, batch, usd }               the click, and the only spending
 */

import { ActError, type ActResult } from "@/lib/mo/act";
import { cleanView, isLibraryCard, librarySay, withLibraryView, withReading, type LibraryMedia, type LibraryReading } from "@/lib/mo/library";
import { AXIS_VALUE_MAX, cleanEdit, type VariationsEdit } from "@/lib/mo/variations";
import { editVariations, generateVariations, openVariations, readVariations, type OpenRequest, type VariationDeps } from "@/lib/mo/variations-run";

export type CreativeAct =
  | { action: "library"; cardId: string; view: { media?: LibraryMedia; minDays?: number; more?: boolean } }
  | { action: "library_read"; cardId: string; brand: string; past?: boolean; /** Not asked by the person (the fresh answer announced by « refreshing »): the relay's cache is enough. */ soft?: boolean }
  | ({ action: "variations_open" } & OpenRequest)
  | { action: "variations_edit"; cardId: string; edit: VariationsEdit; clientId?: string }
  | { action: "variations_read"; cardId: string }
  | { action: "variations_generate"; cardId: string; batch: number; usd: number };

const ACTIONS = /^(library|library_read|variations_(open|edit|read|generate))$/;
export const isCreativeAct = (r: { action: string }): r is CreativeAct => ACTIONS.test(r.action);

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const id = (v: unknown) => { const s = str(v, 41); return ID.test(s) ? s : undefined; };
const whole = (v: unknown, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined);

/** Null when the request is not one of ours (lib/mo/act.ts reads it then). */
export function parseCreativeAct(body: unknown): CreativeAct | { error: string } | null {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const action = str(b.action, 30);
  if (!ACTIONS.test(action)) return null;
  const cardId = str(b.cardId, 24);
  if (!/^[A-Za-z0-9_-]{4,24}$/.test(cardId)) return { error: "Carte inconnue." };
  const clientId = id(b.clientId);
  switch (action) {
    case "library": return { action, cardId, view: cleanView(b) };
    case "library_read": { const brand = str(b.brand, 100); return brand ? { action, cardId, brand, ...(b.past === true ? { past: true } : {}), ...(b.soft === true ? { soft: true } : {}) } : { error: "Quelle marque ?" }; }
    case "variations_open": {
      const item = whole(b.item, 63); const n = whole(b.n, 12); const adId = str(b.adId, 60); const assetId = id(b.assetId); const style = str(b.style, AXIS_VALUE_MAX); const said = str(b.said, 400);
      return { action, cardId, ...(item !== undefined ? { item } : {}), ...(/^[\w:-]{3,60}$/.test(adId) ? { adId } : {}), ...(assetId ? { assetId } : {}), ...(clientId ? { clientId } : {}), ...(n ? { n } : {}), ...(style ? { style } : {}), ...(said ? { said } : {}) };
    }
    case "variations_edit": return { action, cardId, edit: cleanEdit(b), ...(clientId ? { clientId } : {}) };
    case "variations_read": return { action, cardId };
    default: {
      // A sentence never generates: a request that carries one is not the button.
      if (b.said !== undefined || b.via !== undefined) return { error: "Une génération part seulement d'un clic sur « Générer »." };
      const batch = whole(b.batch, 10_000);
      if (batch === undefined || typeof b.usd !== "number" || !Number.isFinite(b.usd) || b.usd <= 0) return { error: "Le prix n'était pas affiché : rien n'est lancé." };
      return { action: "variations_generate", cardId, batch, usd: b.usd };
    }
  }
}

export interface CreativeActDeps extends VariationDeps { readBrand(brand: string, opts: { country: string; past?: boolean; force?: boolean }): Promise<LibraryReading> }

export async function runCreativeAct(req: CreativeAct, deps: CreativeActDeps, who: string): Promise<ActResult> {
  switch (req.action) {
    case "library": {
      const card = await deps.updateCard(req.cardId, (c) => (isLibraryCard(c) ? withLibraryView(c, req.view) : null));
      if (!card) throw new ActError("Cette carte de la bibliothèque n'est plus sur le tableau.", 404);
      return { say: "", cardIds: [card.id], card };
    }
    case "library_read": {
      const card = (await deps.loadCards()).find((c) => c.id === req.cardId);
      if (!isLibraryCard(card)) throw new ActError("Cette carte de la bibliothèque n'est plus sur le tableau.", 404);
      const brand = card.library.brands.find((b) => b.name === req.brand);
      if (!brand) throw new ActError("Cette marque n'est plus sur la carte.", 404);
      const past = req.past || brand.past;
      const r = await deps.readBrand(brand.name, { country: card.library.country, ...(past ? { past: true } : {}), ...(req.soft || req.past ? {} : { force: true }) });
      const next = await deps.updateCard(card.id, (c) => (isLibraryCard(c) ? withReading(c, r) : null));
      const say = req.soft ? "" : !r.ok ? `Meta n'a pas répondu pour ${brand.name}.` : isLibraryCard(next) ? librarySay({ items: next.items, library: { ...next.library, brands: next.library.brands.filter((b) => b.name === brand.name) } }) : "";
      return { say, cardIds: [card.id], ...(next ? { card: next } : {}) };
    }
    case "variations_open": { const { action: _a, ...open } = req; void _a; return openVariations(open, deps); }
    case "variations_edit": return editVariations(req, deps);
    case "variations_read": return readVariations(req, deps);
    case "variations_generate": return generateVariations(req, deps, who);
  }
}
