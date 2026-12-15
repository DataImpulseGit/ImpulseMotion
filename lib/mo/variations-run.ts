/**
 * Variations — what happens behind the card (lib/mo/variations.ts holds the
 * rules): open it from any visual, edit it, read how another brand's picture
 * is built, and generate. Everything outside comes through `VariationDeps`
 * (wired in lib/mo/variations-deps.ts), so each refusal is tested with a fake
 * engine that must not be called.
 *
 * One door to the engine: `generateVariations`, for a request marked
 * `clicked` — set by POST /api/mo/[id]/act alone. The sentence, the model and
 * « deux autres comme ça » all end at `openVariations`, which spends nothing.
 */

import { ActError, besideCard, cardClientOf, type ActClient, type ActResult } from "@/lib/mo/act";
import type { TemplateAnalysis } from "@/lib/creas/model";
import type { QuotaCheck } from "@/lib/quotas";
import type { MoCard, MoCardSpec, MoCreative } from "@/lib/mo/model";
import { isLibraryCard, shownItems } from "@/lib/mo/library";
import {
  AXES, RESULTS_MAX, applyVariationsEdit, axisProblem, batchUsd, buildVariationPrompt, fmtUsd, isRunning, isVariationsCard, onAxes, promptLeak, samePrice, scrub, startAxes, withoutProperNames,
  type AxisKey, type VariationBrand, type VariationSource, type VariationsCard, type VariationsDoc, type VariationsEdit,
} from "@/lib/mo/variations";

/** What the server knows of a visual, for the client chosen: whose it is, what must not leave. Null = no picture to start from. */
export type SourceFacts = Pick<VariationSource, "kind" | "names" | "phrases">;
/** `image`, for a visual of ours only: where the record that proves it shows its picture, or the address Meta has just given for it. */
export type KnownSource = SourceFacts & { image?: string };
export interface BrandKit { look: VariationBrand; brief: string; /** Asset ids of the brand's own pictures (logo, products). */ pictures: string[] }
export interface MadeVisual { assetId: string; image: string; drive: string | null; /** Measured on the file. */ width?: number; height?: number }

export interface VariationDeps {
  loadCards(): Promise<MoCard[]>;
  /** Safe when two writes meet (lib/mo/thread.ts updateMoCard); null when the function answers null. */
  updateCard(cardId: string, fn: (card: MoCard) => MoCard | null): Promise<MoCard | null>;
  placeCard(spec: MoCardSpec, at: { x: number; y: number }): Promise<MoCard | null>;
  clients(): Promise<ActClient[]>;
  journal(action: { kind: "variations"; clientId?: string; cardIds: string[]; label: string }, content?: string): Promise<void>;
  /** Whose visual it is, read from the database — never from the card alone. */
  facts(item: MoCreative, client: ActClient | null): Promise<KnownSource | null>;
  /** A library picture copied to our server; null when Meta's link is dead. */
  copyPicture(url: string): Promise<string | null>;
  /** Where a copied picture is shown from. */
  pictureUrl(cardId: string): string;
  /** The source's picture as a data URI; for a visual of ours, the record's own (`verified` = `KnownSource.image`, read at the same moment). */
  picture(source: VariationSource, verified?: string): Promise<string | null>;
  brandPicture(assetId: string): Promise<string | null>;
  brand(client: ActClient): Promise<BrandKit>;
  /** The engine a batch would use and its list price; null when unknown. `ratios` = what it delivers as asked. */
  engine(withPictures: boolean): Promise<{ id: string; usd: number; ratios?: string[] } | null>;
  quota(usd: number, n: number): Promise<QuotaCheck>;
  analyse(picture: string): Promise<TemplateAnalysis>;
  /** The only paid call. */
  generate(request: { prompt: string; model: string; ratio: string; images: string[]; n: 1 }): Promise<{ urls: string[]; files: (string | null)[]; model: string; ratio: string; usd: number }>;
  /** Filed in the client's Créas and Drive. */
  file(client: ActClient, out: { url: string; file: string | null; model: string; usd: number }, meta: { ask: string; prompt: string; ratio: string; source: string }): Promise<MadeVisual>;
  /** This request is the person's click on the card's button: set by the action route alone. */
  clicked?: true;
  now?(): number;
}

const now = (d: VariationDeps) => d.now?.() ?? Date.now();
const short = (s: string, max = 50) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const cardOf = (cards: MoCard[], id: string): VariationsCard => { const c = cards.find((x) => x.id === id); if (!isVariationsCard(c)) throw new ActError("Cette carte de variations n'est plus sur le tableau.", 404); return c; };
const withDoc = (card: MoCard, fn: (doc: VariationsDoc) => VariationsDoc): MoCard | null => (isVariationsCard(card) ? { ...card, variations: fn(card.variations) } : null);
const sourceItem = (s: VariationSource): MoCreative => ({ name: s.name, metrics: {}, ...(s.names[0] ? { brand: s.names[s.names.length - 1] } : {}), ...(s.phrases[0] ? { note: s.phrases[0] } : {}), ...(s.image ? { image: s.image } : {}), ...(s.adId ? { adId: s.adId } : {}), ...(s.assetId ? { assetId: s.assetId } : {}), ...(s.templateId ? { templateId: s.templateId } : {}) });
const factsOnly = ({ kind, names, phrases }: SourceFacts): SourceFacts => ({ kind, names, phrases });
/** What the card shows of it: for a visual of ours, the picture that will be sent; for another brand's, a copy of the one on the card. */
async function shownPicture(known: KnownSource, written: string | undefined, deps: VariationDeps): Promise<{ image?: string; file?: string }> {
  const image = known.kind === "competitor" ? written : known.image;
  const file = image && /^https:\/\//.test(image) ? await deps.copyPicture(image).catch(() => null) : null;
  return { ...(image ? { image } : {}), ...(file ? { file } : {}) };
}
/** The form once whose visual it is, or the brand's pictures, were read again. */
async function readAgain(card: VariationsCard, known: KnownSource, kit: BrandKit, ratio: string, deps: VariationDeps): Promise<Partial<VariationsDoc>> {
  const was = card.variations.source;
  const facts = factsOnly(known);
  const price = await unitPrice(deps, facts.kind, kit.pictures.length, ratio);
  const source: VariationSource = { ...was, ...facts, phrases: [...new Set([...facts.phrases, ...was.phrases])].slice(0, 24) };
  if (facts.kind !== "competitor") {
    const shown = await shownPicture(known, undefined, deps);
    source.file = shown.file;
    source.image = shown.file ? deps.pictureUrl(card.id) : shown.image;
  }
  // What was read is cleaned of the names of THIS source for the client chosen then: read again for another.
  return { source, brand: kit.look, unitUsd: price?.usd ?? null, ...(facts.kind !== was.kind ? { reading: undefined } : {}) };
}
const clientOf = (card: VariationsCard, clients: ActClient[]): ActClient | null => (card.clientId ? cardClientOf({ clientId: card.clientId, title: "" }, clients) : null);

/** The unit price shown: the engine the click would use now. Null (button off) rather than a guess. */
async function unitPrice(deps: VariationDeps, kind: VariationSource["kind"], pictures: number, ratio: string): Promise<{ id: string; usd: number } | null> {
  const e = await deps.engine(kind !== "competitor" || pictures > 0).catch(() => null);
  // A price of zero is a price nobody knows: the agency's engine is paid.
  if (!e || !(e.usd > 0)) return null;
  if (e.ratios?.length && !e.ratios.includes(ratio)) return null;
  return e;
}

export interface OpenRequest { cardId: string; /** Place in the card's items; the ad / asset id settles it when the card moved meanwhile. */ item?: number; adId?: string; assetId?: string; clientId?: string; n?: number; style?: string; axes?: Partial<Record<AxisKey, string>>; said?: string }

const titleOf = (client: ActClient | null) => `Variations${client ? ` · ${client.name}` : ""}`;

/** The card, beside its visual, filled in. Reads, copies a picture, spends nothing. */
export async function openVariations(req: OpenRequest, deps: VariationDeps): Promise<ActResult & { card: MoCard }> {
  const [cards, clients] = await Promise.all([deps.loadCards(), deps.clients()]);
  const from = cards.find((c) => c.id === req.cardId);
  const items: MoCreative[] = from?.type === "creatives" ? from.items : from?.type === "file" && (from.image || from.assetId) ? [{ name: from.name, metrics: {}, ...(from.image ? { image: from.image } : {}), ...(from.assetId ? { assetId: from.assetId } : {}) }] : [];
  if (!from || !items.length) throw new ActError("Montre-moi d'abord le visuel à décliner.", 404);
  const byId = items.findIndex((it) => (req.adId && it.adId === req.adId) || (req.assetId && it.assetId === req.assetId));
  const item = items[byId >= 0 ? byId : req.item ?? 0];
  if (!item) throw new ActError("Ce visuel n'est plus sur la carte.", 404);
  if (!item.image) throw new ActError("Ce visuel n'a pas d'image : je n'ai rien à décliner.", 400);

  // The client named, else the card's — never for a brand looked up alone: the card then asks.
  const client = (req.clientId ? clients.find((c) => c.id === req.clientId || c.clientId === req.clientId || c.aliasIds?.includes(req.clientId!)) : null) ?? (isLibraryCard(from) && !from.clientId ? null : cardClientOf(from, clients));
  const known = await deps.facts(item, client);
  if (!known) throw new ActError("Je ne retrouve pas ce visuel.", 404);

  // Already open on the same visual and nothing made yet: that card, not a second one.
  const twin = cards.find((c): c is VariationsCard => isVariationsCard(c) && !c.items.length && !isRunning(c.variations, now(deps)) && !c.variations.run && (item.adId ? c.variations.source.adId === item.adId : !!item.assetId && c.variations.source.assetId === item.assetId) && (!client || c.clientId === client.id));
  if (twin && !req.style && !req.axes && !req.n) {
    const shown = twin.minimized ? (await deps.updateCard(twin.id, (c) => ({ ...c, minimized: false }))) ?? twin : twin;
    return { say: "La carte est déjà là : rien n'est lancé.", cardIds: [twin.id], card: shown };
  }

  const [kit, shown] = await Promise.all([client ? deps.brand(client) : null, shownPicture(known, item.image, deps)]);
  const source: VariationSource = {
    ...factsOnly(known), name: item.name, ...shown,
    ...(item.adId ? { adId: item.adId } : {}), ...(item.assetId ? { assetId: item.assetId } : {}), ...(item.templateId ? { templateId: item.templateId } : {}), ...(item.video ? { video: true as const } : {}),
  };
  const axes = startAxes({ n: req.n, style: req.style, values: req.axes }).map((a) => {
    // A value proposed from the ad itself, that says the ad again: back to a neutral start.
    const bad = a.value.trim() && axisProblem(a, source, client?.name);
    return bad ? { ...a, value: AXES[a.key].start } : a;
  });
  const price = await unitPrice(deps, source.kind, kit?.pictures.length ?? 0, "4:5");
  const doc: VariationsDoc = { source, axes, ratio: "4:5", ...(kit ? { brand: kit.look } : {}), unitUsd: price?.usd ?? null, batch: 0 };
  const spec: MoCardSpec = { type: "creatives", title: titleOf(client), subtitle: `D'après « ${short(item.name)} »`, items: [], variations: doc, ...(client ? { clientId: client.id, clientName: client.name } : {}) };
  let card = await deps.placeCard(spec, besideCard(from));
  if (!card) throw new ActError("La carte n'a pas pu être posée.", 500);
  // Meta's link dies within days: the card shows our copy, reachable through the card itself.
  if (shown.file) { const id = card.id; card = (await deps.updateCard(id, (c) => withDoc(c, (d) => ({ ...d, source: { ...d.source, image: deps.pictureUrl(id) } })))) ?? card; }
  const n = onAxes(doc).length;
  const say = !client ? "Pour quel client ? Choisis-le sur la carte, rien n'est lancé."
    : `${n} variations prêtes d'après « ${short(item.name, 40)} »${doc.unitUsd !== null ? `, ${fmtUsd(batchUsd(doc.unitUsd, n))}` : ""}. Rien n'est lancé avant ton clic sur Générer.`;
  return { say, cardIds: [card.id], card };
}

/** An axis, a format, or who it is for. The client changes whose visual it is: the rules are read again. */
export async function editVariations(req: { cardId: string; edit: VariationsEdit; clientId?: string }, deps: VariationDeps): Promise<ActResult> {
  const cards = await deps.loadCards();
  const card = cardOf(cards, req.cardId);
  if (isRunning(card.variations, now(deps))) throw new ActError("Les visuels sont en train de se faire : attends qu'ils arrivent.", 409);
  const clients = await deps.clients();
  let client = clientOf(card, clients);
  let patch: Partial<VariationsDoc> = {};
  if (req.clientId && req.clientId !== client?.id) {
    client = clients.find((c) => c.id === req.clientId) ?? null;
    if (!client) throw new ActError("Client inconnu.", 404);
    const [known, kit] = await Promise.all([deps.facts(sourceItem(card.variations.source), client), deps.brand(client)]);
    if (!known) throw new ActError("Je ne retrouve pas ce visuel.", 404);
    patch = await readAgain(card, known, kit, req.edit.ratio ?? card.variations.ratio, deps);
  }
  // The price was not known when the card opened: asked again with whatever is edited.
  if (client && patch.unitUsd === undefined && card.variations.unitUsd === null) patch.unitUsd = (await unitPrice(deps, card.variations.source.kind, card.variations.brand?.pictures ?? 0, req.edit.ratio ?? card.variations.ratio))?.usd ?? null;
  const chosen = client;
  const updated = await deps.updateCard(card.id, (c) => {
    if (!isVariationsCard(c) || isRunning(c.variations, now(deps))) return null;
    const doc = applyVariationsEdit({ ...c.variations, ...patch }, req.edit, now(deps));
    return { ...c, variations: doc, ...(chosen ? { clientId: chosen.id, clientName: chosen.name, title: c.clientId === chosen.id ? c.title : titleOf(chosen) } : {}) };
  });
  return { say: "", cardIds: [card.id], ...(updated ? { card: updated } : {}) };
}

/** How another brand's picture is built, in words, cleaned of what is its own. */
async function readSource(card: VariationsCard, deps: VariationDeps, clientName: string): Promise<VariationsDoc["source"] & { reading: NonNullable<VariationsDoc["reading"]> }> {
  const { source } = card.variations;
  const at = new Date(now(deps)).toISOString();
  const picture = await deps.picture(source).catch(() => null);
  const a = picture ? await deps.analyse(picture).catch(() => null) : null;
  // Its sentences read in the picture join those of the ad: none may come back.
  const phrases = a ? [...new Set([...source.phrases, ...a.textZones.map((z) => z.text).filter(Boolean), a.cta].filter(Boolean))].slice(0, 24) : source.phrases;
  const safe = { names: source.names, phrases };
  const said = (text: string | undefined, max: number) => { const s = scrub(text, safe, clientName, max); return source.names.length ? s : withoutProperNames(s); };
  const structure = said(a?.structure, 500);
  const hook = said(a?.hook, 200);
  const style = said(a?.style, 300);
  return { ...source, phrases, reading: structure || style ? { state: "done", at, ...(structure ? { structure } : {}), ...(hook ? { hook } : {}), ...(style ? { style } : {}) } : { state: "failed", at } };
}

/** Run by the card itself once it is open (another brand's visual only): free, so the click does not have to wait for it. */
export async function readVariations(req: { cardId: string }, deps: VariationDeps): Promise<ActResult> {
  const card = cardOf(await deps.loadCards(), req.cardId);
  if (card.variations.source.kind !== "competitor" || card.variations.reading?.state === "done") return { say: "", cardIds: [card.id], card };
  const at = new Date(now(deps)).toISOString();
  const claimed = await deps.updateCard(card.id, (c) => (isVariationsCard(c) && !(c.variations.reading?.state === "running" && now(deps) - Date.parse(c.variations.reading.at) < 100_000) ? withDoc(c, (d) => ({ ...d, reading: { state: "running", at } })) : null));
  if (!claimed) return { say: "", cardIds: [card.id], card };
  const { reading, ...source } = await readSource(card, deps, clientOf(card, await deps.clients())?.name ?? "");
  const updated = await deps.updateCard(card.id, (c) => withDoc(c, (d) => ({ ...d, reading, source: { ...d.source, phrases: source.phrases } })));
  return { say: "", cardIds: [card.id], ...(updated ? { card: updated } : {}) };
}

/** « Format livré » : measured on the file, to the nearest 4 %. */
function deliveredOk(out: { ratio: string }, made: MadeVisual, asked: string): boolean {
  const [w, h] = asked.split(":").map(Number);
  return made.width && made.height ? Math.abs(made.width / made.height / (w / h) - 1) < 0.04 : out.ratio === asked;
}

/**
 * The click. In this order: whose click, which batch, what it costs now, what
 * would leave, the daily cap — all free — then the batch is taken (one winner
 * when the click arrives twice), and only then the engine is called.
 */
export async function generateVariations(req: { cardId: string; /** The batch and the price the person had under the eyes. */ batch: number; usd: number }, deps: VariationDeps, who: string): Promise<ActResult> {
  if (deps.clicked !== true) throw new ActError("Une génération part seulement d'un clic sur « Générer ».", 403);
  const card = cardOf(await deps.loadCards(), req.cardId);
  const already = (c: MoCard): ActResult => ({ say: "C'est déjà lancé : un seul lot part.", cardIds: [c.id], card: c });
  if (isRunning(card.variations, now(deps)) || card.variations.batch !== req.batch) return already(card);
  const client = clientOf(card, await deps.clients());
  if (!client) throw new ActError("Choisis d'abord le client sur la carte.", 400);
  if (card.items.length >= RESULTS_MAX) throw new ActError(`Cette carte a déjà ${RESULTS_MAX} visuels : rouvre « Variations » sur un visuel pour continuer.`, 400);

  // Whose visual it is, read again now: a card cannot vouch for itself.
  const [found, kit] = await Promise.all([deps.facts(sourceItem(card.variations.source), client), deps.brand(client)]);
  if (!found) throw new ActError("Je ne retrouve pas ce visuel.", 404);
  // What leaves is what the person had under the eyes: its side (ours, another brand's) or the pictures joined changed, they look first.
  const side = (found.kind === "competitor") !== (card.variations.source.kind === "competitor");
  if (side || (kit.look.images ?? []).join() !== (card.variations.brand?.images ?? []).join()) {
    const patch = await readAgain(card, found, kit, card.variations.ratio, deps);
    const updated = await deps.updateCard(card.id, (c) => withDoc(c, (d) => (isRunning(d, now(deps)) ? d : { ...d, ...patch })));
    const why = !side ? `Les images de ${client.name} ont changé.` : found.kind === "competitor" ? `Je ne peux plus confirmer que ce visuel est à ${client.name} : je ne reprends que sa structure.` : `Ce visuel est bien à ${client.name} : je pars de son image.`;
    return { say: `${why} Rien n'est lancé, regarde la carte et clique à nouveau.`, cardIds: [card.id], ...(updated ? { card: updated } : {}) };
  }
  const facts = factsOnly(found);
  let doc: VariationsDoc = { ...card.variations, brand: kit.look, source: { ...card.variations.source, ...facts, phrases: [...new Set([...facts.phrases, ...card.variations.source.phrases])].slice(0, 24) } };
  const other = doc.source.kind === "competitor";
  const axes = onAxes(doc);

  const price = await unitPrice(deps, doc.source.kind, kit.pictures.length, doc.ratio);
  if (!price) throw new ActError("Je ne connais pas le prix en ce moment : rien n'est lancé. Réessaie dans une minute.", 503);
  const total = batchUsd(price.usd, axes.length);
  if (doc.unitUsd === null || !samePrice(total, req.usd)) {
    const updated = await deps.updateCard(card.id, (c) => withDoc(c, (d) => ({ ...d, unitUsd: price.usd })));
    return { say: `Le prix a changé : ${fmtUsd(total)} pour ${axes.length} visuels. Rien n'est lancé, clique à nouveau si ça te va.`, cardIds: [card.id], ...(updated ? { card: updated } : {}) };
  }
  const gate = await deps.quota(total, axes.length);
  if (!gate.ok) throw new ActError(gate.reason ?? "Plafond du jour atteint.", 429);

  if (other && doc.reading?.state !== "done") {
    const { reading, ...source } = await readSource({ ...card, variations: doc }, deps, client.name);
    doc = { ...doc, source, reading };
  } else if (other) {
    // Read for another client, or before a name was known: cleaned again with what is known now.
    const r = doc.reading!;
    doc = { ...doc, reading: { ...r, structure: scrub(r.structure, doc.source, client.name, 500), hook: scrub(r.hook, doc.source, client.name, 200), style: scrub(r.style, doc.source, client.name, 300) } };
  }
  for (const a of axes) { const bad = axisProblem(a, doc.source, client.name); if (bad) throw new ActError(`${AXES[a.key].label} : ${bad}`, 400); }

  const brandPictures = (await Promise.all(kit.pictures.slice(0, 2).map((id) => deps.brandPicture(id).catch(() => null)))).filter((x): x is string => !!x);
  const own = other ? null : await deps.picture(doc.source, found.image).catch(() => null);
  if (!other && !own) throw new ActError("L'image de départ n'est plus lisible : rien n'est lancé.", 404);
  // The brand's pictures did not load: the engine without pictures may not cost the same.
  if (other && kit.pictures.length && !brandPictures.length) {
    const bare = await unitPrice(deps, "competitor", 0, doc.ratio);
    if (!bare || !samePrice(bare.usd, price.usd)) throw new ActError("Les images de la marque ne sont pas lisibles en ce moment : rien n'est lancé.", 503);
    price.id = bare.id;
  }
  const images = [...(own ? [own] : []), ...brandPictures];
  const pictures: Array<"brand" | "source"> = [...(own ? ["source" as const] : []), ...brandPictures.map(() => "brand" as const)];
  const jobs = axes.map((axis) => ({ axis, prompt: buildVariationPrompt({ doc, axis, clientName: client.name, brief: kit.brief, brandPictures: brandPictures.length }) }));
  for (const j of jobs) { const leak = promptLeak({ prompt: j.prompt, pictures }, doc.source, client.name); if (leak) throw new ActError(`Je n'envoie pas ${leak} : reformule l'axe « ${AXES[j.axis.key].label} ». Rien n'est lancé.`, 400); }

  // Taken: whoever comes second (double click, network retry, another tab) finds the batch gone.
  const at = new Date(now(deps)).toISOString();
  const sign = (d: VariationsDoc) => JSON.stringify([onAxes(d), d.ratio]);
  const claimed = await deps.updateCard(card.id, (c) => (isVariationsCard(c) && c.clientId === client.id && c.variations.batch === req.batch && !isRunning(c.variations, now(deps)) && sign(c.variations) === sign(doc)
    ? withDoc(c, (d) => ({ ...d, source: { ...d.source, ...facts, phrases: doc.source.phrases }, ...(doc.reading ? { reading: doc.reading } : {}), brand: kit.look, batch: d.batch + 1, run: { state: "running", at, n: axes.length } })) : null));
  if (!claimed) { const c = (await deps.loadCards()).find((x) => x.id === card.id); return isVariationsCard(c) && c.variations.batch === req.batch && !isRunning(c.variations, now(deps)) ? { say: "La carte vient de changer : relis-la et clique à nouveau. Rien n'est lancé.", cardIds: [c.id], card: c } : c ? already(c) : { say: "La carte a été fermée : rien n'est lancé.", cardIds: [] }; }

  const results = await Promise.allSettled(jobs.map(async ({ axis, prompt }, i): Promise<MoCreative> => {
    const out = await deps.generate({ prompt, model: price.id, ratio: doc.ratio, images, n: 1 });
    if (!out.urls[0]) throw new Error("aucune image");
    const made = await deps.file(client, { url: out.urls[0], file: out.files[0] ?? null, model: out.model, usd: out.usd }, { ask: `${AXES[axis.key].label} : ${axis.value}`, prompt, ratio: out.ratio, source: doc.source.name });
    const asAsked = deliveredOk(out, made, doc.ratio);
    return { name: `${AXES[axis.key].label} ${req.batch ? `· ${req.batch + 1}.${i + 1}` : ""}`.trim(), image: made.image, assetId: made.assetId, note: axis.value, metrics: { Format: asAsked ? doc.ratio : made.width && made.height ? `${made.width} × ${made.height}` : out.ratio, Coût: fmtUsd(out.usd) }, ...(made.drive ? { link: made.drive } : {}) };
  }));
  const made = results.filter((r): r is PromiseFulfilledResult<MoCreative> => r.status === "fulfilled").map((r) => r.value);
  results.forEach((r) => { if (r.status === "rejected") console.error("[mo/variations]", r.reason instanceof Error ? r.reason.message : r.reason); });
  const missing = axes.filter((_, i) => results[i].status === "rejected").map((a) => AXES[a.key].label.toLowerCase());
  const wrong = made.filter((m) => m.metrics.Format !== doc.ratio).length;
  const error = [missing.length ? `${missing.length === 1 ? "Un visuel n'est pas venu" : `${missing.length} visuels ne sont pas venus`} (${missing.join(", ")}). Je ne sais pas ${missing.length === 1 ? "s'il a été compté" : "s'ils ont été comptés"}.` : "", wrong ? `${wrong === 1 ? "Un visuel n'est" : `${wrong} visuels ne sont`} pas au format ${doc.ratio}.` : ""].filter(Boolean).join(" ");
  const done = await deps.updateCard(card.id, (c) => (isVariationsCard(c) ? { ...c, at: new Date(now(deps)).toISOString(), items: [...c.items, ...made].slice(-RESULTS_MAX), variations: { ...c.variations, run: { state: made.length ? "done" : "failed", at: new Date(now(deps)).toISOString(), n: axes.length, made: made.length, ...(error ? { error } : {}) } } } : null));
  if (made.length) await deps.journal({ kind: "variations", clientId: client.id, cardIds: done ? [card.id] : [], label: `${made.length} variation${made.length > 1 ? "s" : ""} ${client.name} d'après « ${short(doc.source.name)} » (${who})` });
  const where = done ? "" : " La carte a été fermée : elles sont dans les Créas du client.";
  const say = made.length ? `${made.length === 1 ? "Un visuel est prêt" : `${made.length} visuels sont prêts`} pour ${client.name}.${missing.length ? ` ${error}` : ""}${where}` : `Aucun visuel n'est venu. Je ne sais pas si l'essai a été compté.`;
  return { say, cardIds: done ? [card.id] : [], ...(done ? { card: done } : {}) };
}

/** The visual a sentence points at on a card, else the kept one, else the first shown: which one was taken is said. */
export function pickSource(card: Extract<MoCard, { type: "creatives" }>, wanted: number | null): number {
  if (wanted !== null && card.items[wanted]) return wanted;
  const shown = shownItems(card);
  return shown.find((i) => card.items[i].verdict === "keep") ?? shown.find((i) => card.items[i].verdict !== "cut") ?? shown[0] ?? 0;
}
