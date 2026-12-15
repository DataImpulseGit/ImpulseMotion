/**
 * The real world of the Variations card (lib/mo/variations-run.ts): database,
 * relay, engine, Drive. Server only.
 *
 * `sourceFacts` answers the question everything hangs on — whose picture is
 * this? — from our own records. What the card says (a name the model wrote, a
 * link) never makes a visual « ours »: without a record, it is another brand's.
 * The picture follows the same rule (`sourcePicture`): for a visual of ours it
 * is the one of the record that proved it, never the address on the card.
 */

import { prisma } from "@/lib/prisma";
import { getMetaSystemToken } from "@/lib/meta-api";
import { fetchLargeThumbnails } from "@/lib/ads-warehouse/meta";
import { analyseTemplate } from "@/lib/creas/analysis";
import { searchAdLibrary } from "@/lib/creas/ad-library";
import { dataUriToRelayImage, fetchImageBytes, mediaFileDataUri, toDataUri } from "@/lib/creas/media";
import { clientOfAccount } from "@/lib/creas/templates";
import { brandKey } from "@/lib/competitors-core";
import type { ClientRef } from "@/lib/clients/registry";
import { isHqContextFresh } from "@/lib/hq-client-context";
import { sniffImageSize } from "@/lib/image-upgrade";
import { platformAccountInScope, type AccountScope } from "@/lib/scope";
import { checkGeneration, readQuotas, spentToday } from "@/lib/quotas";
import { publicMediaUrl, relayFalImage, relayFalModels, relayUpload } from "@/lib/studio";
import { brandBriefFromHq } from "@/lib/mo/brief";
import { assetImage, authorName, creasFolder, fileVisual } from "@/lib/mo/filing";
import { withClientAliases } from "@/lib/mo/intents";
import type { MoCreative } from "@/lib/mo/model";
import { appendMoAction, parseMoCards, placeMoCard, updateMoCard } from "@/lib/mo/thread";
import { brandLook, type VariationSource } from "@/lib/mo/variations";
import type { KnownSource, VariationDeps } from "@/lib/mo/variations-run";

const warn = (what: string) => (e: unknown) => { console.error(`[mo/variations] ${what}`, e instanceof Error ? e.message : e); return null; };
const texts = (...v: Array<string | null | undefined>) => v.map((s) => (s ?? "").trim().slice(0, 1500)).filter((s) => s.length > 1);
const PLATFORM_AD = /^(meta|google|tiktok|linkedin):([A-Za-z0-9_-]{3,40})$/;

/** Where our copy of a library / web picture is shown from (app/api/mo/[id]/source/[cardId]). */
const COPY_PATH = /^\/api\/mo\/[^/]+\/source\//;
/** A file dropped on Mo's board carries the board's id (lib/studio-assets.ts createBrandAsset): a capture as often as a logo, so nobody said it is the brand's. */
export function droppedOnBoard(paramsJson: string | null | undefined): boolean {
  try { return !!(JSON.parse(paramsJson || "{}") as { board?: unknown } | null)?.board; } catch { return true; }
}

/** The ids a visual carries, its own fields first, else its address in the application. */
export function idsOf(item: Pick<MoCreative, "adId" | "assetId" | "templateId" | "image">): { assetId?: string; ad?: { platform?: string; adId: string }; libraryId?: string; templateId?: string } {
  const asset = item.assetId ?? item.image?.match(/^\/api\/studio\/assets\/([A-Za-z0-9_-]+)\/file/)?.[1];
  if (asset) return { assetId: asset };
  const lib = item.adId?.match(/^adlib:(\d{5,25})$/)?.[1];
  if (lib) return { libraryId: lib };
  const path = item.image?.match(/^\/api\/mo\/ad-image\/(meta|google|tiktok|linkedin)\/([A-Za-z0-9_-]{3,40})/);
  const named = item.adId?.match(PLATFORM_AD);
  if (named) return { ad: { platform: named[1], adId: named[2] } };
  if (path) return { ad: { platform: path[1], adId: path[2] } };
  if (item.adId && /^[A-Za-z0-9_-]{3,40}$/.test(item.adId)) return { ad: { adId: item.adId } };
  return item.templateId ? { templateId: item.templateId } : {};
}
const adRow = (ad: { platform?: string; adId: string }) => prisma.adCatalog.findFirst({ where: { adId: ad.adId, ...(ad.platform ? { platform: ad.platform } : {}) }, select: { platform: true, accountId: true, creativeId: true, imageUrl: true, thumbnailUrl: true, title: true, body: true } });

/** An advertiser's page that is the client itself: the same name, at most with its country or « officiel ». */
export const isOwnPage = (page: string, clientName: string): boolean => {
  const bare = (s: string) => brandKey(s).replace(/ (?:france|fr|com|officiel|officielle|official)$/, "");
  return !!bare(clientName) && bare(page) === bare(clientName);
};

type Owner = { name: string; clientId: string; aliasIds?: string[] };
export async function sourceFacts(item: MoCreative, client: Owner | null, scope: AccountScope): Promise<KnownSource | null> {
  const ids = idsOf(item);
  const mine = (id: string | null | undefined) => !!client && !!id && (client.clientId === id || !!client.aliasIds?.includes(id));
  if (ids.assetId) {
    const a = await prisma.creativeAsset.findFirst({ where: { id: ids.assetId, deletedAt: null }, select: { alertClientId: true, clientName: true, origin: true } });
    if (!a) return null;
    // Filed under no client: nobody knows whose it is, so it is not this client's.
    if (!client || mine(a.alertClientId)) return { kind: a.origin === "asset" ? "own" : "generated", names: [], phrases: [], image: assetImage(ids.assetId) };
    return { kind: "competitor", names: texts(a.clientName), phrases: [] };
  }
  if (ids.ad) {
    const ad = await adRow(ids.ad);
    if (!ad || !platformAccountInScope(scope, ad.platform, ad.accountId)) return null;
    const owner = await clientOfAccount(ad.platform, ad.accountId);
    if (owner && (!client || mine(owner.id))) return { kind: "own", names: [], phrases: [], image: `/api/mo/ad-image/${ad.platform}/${ids.ad.adId}` };
    return { kind: "competitor", names: texts(owner?.name), phrases: texts(ad.title, ad.body) };
  }
  if (ids.libraryId) {
    const page = item.name.split(" · ")[0];
    if (client && isOwnPage(page, client.name)) {
      // Said to be the client's: believed only when Meta's page for the client holds this very ad, under its name.
      const found = await searchAdLibrary({ q: client.name, country: "FR", limit: 60, active: true }).catch(() => null);
      const ad = found?.ads.find((x) => x.id === ids.libraryId && isOwnPage(x.pageName, client.name));
      // Without the picture Meta gives for it, the one on the card is nobody's word: another brand's rules.
      if (ad?.imageUrl) return { kind: "own", names: [], phrases: [], image: ad.imageUrl };
    }
    const t = await prisma.creativeTemplate.findFirst({ where: { sourceRef: `adlib:${ids.libraryId}` }, select: { brand: true, title: true, body: true } }).catch(() => null);
    return { kind: "competitor", // « Greenweez.com » is also « Greenweez » in a sentence.
    names: [...new Set(texts(page, page.replace(/\.[a-z]{2,4}$/i, ""), item.brand, t?.brand))], phrases: texts(item.note, t?.title, t?.body) };
  }
  if (ids.templateId) {
    const t = await prisma.creativeTemplate.findFirst({ where: { id: ids.templateId, deletedAt: null }, select: { source: true, brand: true, title: true, body: true, alertClientId: true, clientName: true, file: true, imageUrl: true } });
    if (!t) return null;
    if (t.source === "own" && (!client || mine(t.alertClientId))) { const image = (t.file ? publicMediaUrl(t.file, 600) : null) ?? t.imageUrl; return { kind: "own", names: [], phrases: [], ...(image ? { image } : {}) }; }
    return { kind: "competitor", names: texts(t.brand, t.source === "own" ? t.clientName : ""), phrases: texts(t.title, t.body) };
  }
  // A picture from the web: nobody vouches for it.
  return /^https:\/\//.test(item.image ?? "") || COPY_PATH.test(item.image ?? "") ? { kind: "competitor", names: texts(item.brand), phrases: texts(item.note) } : null;
}

/**
 * The source's picture. Another brand's: the copy of what the card showed, only
 * ever read to be described. Ours: it leaves for the engine, so it comes from the
 * record `sourceFacts` recognised, or from `verified` (the address Meta has just
 * given for a library ad) — never from the copy nor the address on the card,
 * which a card written by the model can pair with someone else's id.
 */
export async function sourcePicture(source: VariationSource, verified?: string): Promise<string | null> {
  if (source.kind === "competitor" && source.file) return mediaFileDataUri(source.file);
  const get = async (url: string | null | undefined) => { const g = url ? await fetchImageBytes(url, { any: true }) : null; return g ? toDataUri(g.buf, g.mediaType) : null; };
  const ids = idsOf(source);
  if (ids.assetId) {
    const a = await prisma.creativeAsset.findFirst({ where: { id: ids.assetId, deletedAt: null }, select: { file: true, url: true, kind: true } });
    return !a || a.kind !== "image" ? null : (a.file ? await mediaFileDataUri(a.file) : null) ?? (await get(a.url));
  }
  if (ids.ad) {
    const ad = await adRow(ids.ad);
    const stored = await get(ad?.imageUrl || ad?.thumbnailUrl);
    if (stored || ad?.platform !== "meta" || !ad.creativeId) return stored;
    // Expired link: a fresh rendition of the creative (same repair as app/api/mo/ad-image).
    return get((await fetchLargeThumbnails(getMetaSystemToken(), [ad.creativeId], Date.now() + 8000).catch(() => null))?.get(ad.creativeId));
  }
  if (ids.templateId) {
    const t = await prisma.creativeTemplate.findFirst({ where: { id: ids.templateId, deletedAt: null }, select: { file: true, imageUrl: true } });
    return (t?.file ? await mediaFileDataUri(t.file) : null) ?? (await get(t?.imageUrl));
  }
  return ids.libraryId && source.kind !== "competitor" ? get(verified) : null;
}

const TEXT_ENGINE = "fal-ai/nano-banana-2";
const EDIT_ENGINE = "fal-ai/nano-banana-2/edit";
const limit = <T,>(p: Promise<T>, ms: number, what: string): Promise<T> => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error(what)), ms))]);

export interface VariationContext { userId: string; boardId: string; email: string | null; name: string | null; role: string; scope: AccountScope; clients: ClientRef[]; /** The action route only. */ clicked?: true }

export function variationDeps(ctx: VariationContext): VariationDeps {
  const refs = withClientAliases(ctx.clients.map((c) => ({ id: c.id, clientId: c.clientId, name: c.name, dashboardId: c.dashboardId, hqSlug: c.hqSlug, aliasIds: c.aliasIds })));
  return {
    ...(ctx.clicked ? { clicked: true as const } : {}),
    loadCards: async () => parseMoCards((await prisma.moBoard.findUnique({ where: { id: ctx.boardId }, select: { cardsJson: true } }))?.cardsJson),
    updateCard: (id, fn) => updateMoCard(ctx.boardId, id, fn),
    placeCard: (spec, at) => placeMoCard(ctx.boardId, spec, at),
    clients: async () => refs,
    journal: (action, content) => appendMoAction(ctx.boardId, action, content),
    facts: (item, client) => sourceFacts(item, client, ctx.scope),
    // An address taken from a card: the ad platforms' own hosts only.
    copyPicture: async (url) => { const g = await fetchImageBytes(url); return g ? (await relayUpload(toDataUri(g.buf, g.mediaType))).file : null; },
    pictureUrl: (cardId) => `/api/mo/${ctx.boardId}/source/${cardId}`,
    picture: sourcePicture,
    brandPicture: async (id) => { const a = await prisma.creativeAsset.findFirst({ where: { id, deletedAt: null, origin: "asset" }, select: { file: true, paramsJson: true } }); return a?.file && !droppedOnBoard(a.paramsJson) ? mediaFileDataUri(a.file) : null; },
    brand: async (client) => {
      const ref = ctx.clients.find((c) => c.id === client.id);
      const ids = [...new Set([client.dashboardId, ...(ref?.dashboardIds ?? [])].filter((v): v is string => !!v))];
      const [rows, filed] = await Promise.all([
        ids.length ? prisma.dashboard.findMany({ where: { id: { in: ids }, hqContextMd: { not: null } }, select: { hqContextMd: true, hqContextAt: true }, orderBy: { hqContextAt: "desc" }, take: 3 }) : [],
        prisma.creativeAsset.findMany({ where: { alertClientId: { in: [client.clientId, ...(client.aliasIds ?? [])] }, origin: "asset", kind: "image", status: "completed", deletedAt: null, file: { not: null }, NOT: { paramsJson: { contains: '"board":' } } }, select: { id: true, prompt: true, paramsJson: true }, orderBy: { createdAt: "desc" }, take: 12 }),
      ]);
      // Joined without being asked: only what was added as an element of the brand (Studio), never what was dropped on a board.
      const pictures = filed.filter((p) => !droppedOnBoard(p.paramsJson));
      const md = rows.find((d) => isHqContextFresh(d))?.hqContextMd;
      // The logo first when one is named so, then the latest pictures: two at most go with a request.
      const logo = pictures.find((p) => /\blogo/i.test(p.prompt));
      const used = [...(logo ? [logo] : []), ...pictures.filter((p) => p !== logo)].slice(0, 2).map((p) => p.id);
      return { look: { known: !!md, ...brandLook(md), pictures: used.length, images: used.map(assetImage) }, brief: brandBriefFromHq(md), pictures: used };
    },
    engine: async (withPictures) => {
      const list = (await relayFalModels().catch(warn("prix du moteur")));
      if (!list?.configured) return null;
      const wanted = list.models.find((m) => m.id === (process.env.MO_FAL_MODEL || (withPictures ? EDIT_ENGINE : TEXT_ENGINE)));
      const m = wanted && (!withPictures || wanted.refs) ? wanted : list.models.find((x) => x.id === (withPictures ? EDIT_ENGINE : TEXT_ENGINE));
      // Only Nano Banana takes 4:5 as asked (server/fal.mjs); the others would deliver something near.
      return m ? { id: m.id, usd: m.usd, ...(m.id.includes("nano-banana") ? {} : { ratios: ["1:1", "16:9", "9:16"] }) } : null;
    },
    quota: async (usd, n) => checkGeneration(await readQuotas(), await spentToday(ctx.userId), usd, n),
    // No title, text or brand given: the reader only sees the picture. Half a minute when the click waits behind it.
    analyse: (picture) => limit(analyseTemplate({ image: dataUriToRelayImage(picture, "visuel"), user: { id: ctx.userId, email: ctx.email, role: ctx.role } }), ctx.clicked ? 40_000 : 95_000, "lecture trop longue"),
    generate: (body) => limit(relayFalImage(body), 215_000, "le moteur n'a pas répondu à temps"),
    file: async (client, out, meta) => {
      const [author, { folder }] = await Promise.all([authorName(ctx), creasFolder(client)]);
      const f = await fileVisual(client, { userId: ctx.userId, name: author }, folder, out, { prompt: meta.ask, label: meta.ask, params: { ratio: meta.ratio, engine: out.model, board: ctx.boardId, promptSent: meta.prompt, variationOf: meta.source.slice(0, 120) } });
      if (f.driveError) warn("Drive")(f.driveError);
      const size = f.bytes ? sniffImageSize(f.bytes) : null;
      return { assetId: f.assetId, image: f.image, drive: f.drive, ...(size ?? {}) };
    },
  };
}
