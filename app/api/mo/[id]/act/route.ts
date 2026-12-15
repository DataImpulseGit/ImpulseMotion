/**
 * POST /api/mo/[id]/act → one deterministic action on the board (no model):
 *   verdict | creative_metrics | open_editor | drive | competitor_ads | publish_prepare | publish_confirm | upload | sheet | monthly* | hq_confirm | hq_cancel
 *   library | library_read | variations_open | variations_edit | variations_read | variations_generate (lib/mo/creative-acts.ts)
 * (lib/mo/act.ts). Staff only, board owned by the caller. Each action is
 * journaled as a « action » line of the board. Answers { say, cardIds, card?,
 * open?, needs?, hq? } or { error } with the status the action chose
 * (428 = the client is missing: the browser asks with chips).
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireStaff } from "@/lib/auth-helpers";
import { getAccountScope } from "@/lib/scope";
import { listClientRegistry } from "@/lib/clients/registry";
import { createSheetFromRows, ensureClientSubfolder, ensureRootSubfolder, publishDeck, shareDeck, uploadToFolder } from "@/lib/clients/drive";
import { PPTX_MIME, buildMonthlyDeck, monthlyDeckName } from "@/lib/mo/monthly-deck";
import { getMetaSystemToken } from "@/lib/meta-api";
import { fetchLargeThumbnails } from "@/lib/ads-warehouse/meta";
import { fetchImageBytes, mediaFileDataUri } from "@/lib/creas/media";
import { openInEditor } from "@/lib/creas/open-editor";
import { createBrandAsset, setAssetFeedback } from "@/lib/studio-assets";
import { ActError, MO_TABLES_ROOT_FOLDER, parseActRequest, runMoAct, type ActDeps } from "@/lib/mo/act";
import { isCreativeAct, parseCreativeAct, runCreativeAct } from "@/lib/mo/creative-acts";
import { readBrand } from "@/lib/mo/library-read";
import { variationDeps } from "@/lib/mo/variations-deps";
import { appendMoAction, loadBoard, parseMoCards, placeMoCard, rewriteMoCard, updateMoCard } from "@/lib/mo/thread";
import { competitorAds, creativeMetrics, keepTemplate, metaPublishAd, metaTargets, monthlyRefresh, preparedAd, MoToolError, type MoToolContext } from "@/lib/mo/tools";
import { HqWriteError, cancelHqWrite, confirmHqWrite, hqWriteDeps, moHqRelay } from "@/lib/mo/hq-write";
import { withClientAliases } from "@/lib/mo/intents";
import { recordMoTurn } from "@/lib/mo/turns";
import { hqRules, writeMonthly } from "@/lib/mo/monthly-writer";
import { MONTHLY_WRITE_PROFILE } from "@/lib/ai-profiles";
import { relayComplete } from "@/lib/relay-chat";
import { recordAiUsage } from "@/lib/ai-usage";
import { isAgencyEmail } from "@/lib/routines/client-selection";

// Two to four visuals made at once (variations_generate): one to three minutes.
export const maxDuration = 300;

const NO_STORE = { headers: { "Cache-Control": "no-store" } };

function dataUriBytes(uri: string | null): { buf: Buffer; mimeType: string } | null {
  const m = uri?.match(/^data:(image\/[a-z]+);base64,(.+)$/);
  return m ? { buf: Buffer.from(m[2], "base64"), mimeType: m[1] } : null;
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireStaff();
  if ("error" in guard) return guard.error;
  const { id } = await params;
  const board = await loadBoard(id, guard.session.userId);
  if (!board) return NextResponse.json({ error: "not found" }, { status: 404 });
  const raw: unknown = await req.json().catch(() => null);
  const parsed = parseCreativeAct(raw) ?? parseActRequest(raw);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400, ...NO_STORE });

  const user = await prisma.user.findUnique({ where: { id: guard.session.userId }, select: { role: true, email: true, name: true } });
  const ctx: MoToolContext = { userId: guard.session.userId, boardId: board.id, role: user?.role ?? guard.session.role ?? "", email: user?.email ?? null, name: user?.name ?? null, clicked: true };
  const who = (user?.name ?? "").trim() || user?.email || "consultant";
  const session = guard.session;

  const deps: ActDeps = {
    loadCards: async () => parseMoCards((await prisma.moBoard.findUnique({ where: { id: board.id }, select: { cardsJson: true } }))?.cardsJson),
    // A monthly is typed in while Mo writes in it or Drive answers: its writes never cover one another.
    rewriteCard: (cardId, fn) => (parsed.action.startsWith("monthly") ? updateMoCard : rewriteMoCard)(board.id, cardId, fn),
    clicked: true,
    placeCard: (spec, at) => placeMoCard(board.id, spec, at),
    journal: (action, content) => appendMoAction(board.id, action, content),
    clients: async () => withClientAliases((await listClientRegistry(await getAccountScope(session))).map((c) => ({ id: c.id, clientId: c.clientId, name: c.name, dashboardId: c.dashboardId, hqSlug: c.hqSlug, aliasIds: c.aliasIds }))),
    assetFeedback: (assetId, verdict) => setAssetFeedback(assetId, { feedback: verdict }, who),
    keepTemplate: (args) => keepTemplate(ctx, args),
    creativeMetrics: (args) => creativeMetrics(ctx, args),
    metaTargets: (args) => metaTargets(ctx, args),
    metaPublishAd: (args) => metaPublishAd(ctx, args),
    preparedAd: (actionId) => preparedAd(ctx, actionId),
    competitorAds: (args) => competitorAds(ctx, args),
    openEditor: async (input) => { const r = await openInEditor(session, input); return r.ok ? { ok: true, path: r.path } : r; },
    createAsset: async (input) => { const r = await createBrandAsset({ userId: session.userId, userEmail: session.user?.email, clientId: input.clientId, image: input.image, name: input.name, board: board.id }); return r.ok ? { ok: true, assetId: r.asset.id } : r; },
    assetBytes: async (assetId) => {
      const a = await prisma.creativeAsset.findFirst({ where: { id: assetId, deletedAt: null }, select: { file: true, url: true } });
      if (!a) return null;
      if (a.file) return dataUriBytes(await mediaFileDataUri(a.file));
      const got = a.url ? await fetchImageBytes(a.url, { any: true }) : null;
      return got ? { buf: got.buf, mimeType: got.mediaType } : null;
    },
    adImageBytes: async (platform, adId) => {
      const ad = await prisma.adCatalog.findFirst({ where: { platform, adId }, select: { imageUrl: true, thumbnailUrl: true, creativeId: true } });
      const src = ad?.imageUrl || ad?.thumbnailUrl;
      let got = src ? await fetchImageBytes(src, { any: true }) : null;
      // A Meta link that expired: a fresh rendition of the creative (same repair as app/api/mo/ad-image).
      if (!got && platform === "meta" && ad?.creativeId) {
        const fresh = await fetchLargeThumbnails(getMetaSystemToken(), [ad.creativeId], Date.now() + 8000).then((m) => m.get(ad.creativeId!)).catch(() => undefined);
        got = fresh ? await fetchImageBytes(fresh) : null;
      }
      return got ? { buf: got.buf, mimeType: got.mediaType } : null;
    },
    driveUpload: async (dashboardId, folder, file) => {
      const f = await ensureClientSubfolder(dashboardId, folder);
      if (!f) throw new Error("dossier Drive du client introuvable");
      const up = await uploadToFolder(f.id, file);
      return { link: up.webViewLink };
    },
    sheetFolder: (dashboardId) => (dashboardId ? ensureClientSubfolder(dashboardId, "tables") : ensureRootSubfolder(MO_TABLES_ROOT_FOLDER.name, MO_TABLES_ROOT_FOLDER.description)),
    createSheet: (folderId, name, columns, rows, look) => createSheetFromRows(folderId, name, columns, rows, look),
    publishMonthly: async (doc, dashboardId) => {
      const t = Date.now();
      const folder = dashboardId ? await ensureClientSubfolder(dashboardId, "monthly") : await ensureRootSubfolder("Mo – Monthly", "Monthly préparés dans Mo pour des clients sans dossier Drive. Dossier ImpulseMotion.");
      if (!folder) throw new Error("dossier Drive du client introuvable");
      const tDeck = Date.now();
      const deck = await buildMonthlyDeck(doc, async (c) => (c.assetId ? deps.assetBytes(c.assetId) : c.adId && c.platform ? deps.adImageBytes(c.platform, c.adId) : null));
      const tUp = Date.now();
      const up = await publishDeck(folder.id, { name: monthlyDeckName(doc), mimeType: PPTX_MIME, data: deck.pptx, key: `${doc.clientId}:${doc.month}` });
      const tAccess = Date.now();
      // The button says it: the click that creates the deck gives it to the person who clicks, an agency address only.
      const me = (user?.email ?? "").trim().toLowerCase();
      const access = me && isAgencyEmail(me) ? await shareDeck(up.id, [me], "writer").then((r) => r[0]?.ok === true).catch(() => false) : false;
      console.log(`[mo/monthly] dossier ${tDeck - t} ms · deck ${tUp - tDeck} ms · envoi ${tAccess - tUp} ms · accès ${Date.now() - tAccess} ms${access ? "" : " (non donné)"}`);
      return { link: up.webViewLink ?? `https://docs.google.com/presentation/d/${up.id}/edit`, slides: deck.slides, missingVisuals: deck.missingVisuals, id: up.id, version: up.version, reason: up.reason, ...(access ? { access: { email: me } } : {}) };
    },
    writeMonthly: async (doc) => {
      const client = (await deps.clients()).find((c) => c.id === doc.clientId || c.clientId === doc.clientId || c.aliasIds?.includes(doc.clientId));
      const hq = { userId: guard.session.userId, boardId: board.id };
      // HQ is kept warm by the relay; cold or down, the method in short takes over rather than making the person wait.
      const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), 12_000));
      const out = await writeMonthly(doc, {
        rules: () => Promise.race([hqRules(async (input) => String((await moHqRelay<string>(hq, "skill", input)).result ?? ""), async () => (await moHqRelay<Array<{ slug: string }>>(hq, "skills", { query: "monthly" })).result ?? [], client?.hqSlug ?? null), late]),
        complete: ({ system, user: content }) => relayComplete(
          { messages: [{ role: "user", content }], systemPrompt: system, allowedServers: [], accountScope: {}, ...MONTHLY_WRITE_PROFILE },
          { maxMs: 95_000, onUsage: (usage) => void recordAiUsage(usage, { feature: "monthly_write", dashboardId: client?.dashboardId ?? null, clientName: doc.clientName, user: { id: guard.session.userId, email: user?.email ?? null, role: ctx.role } }) },
        ),
      });
      console.log(`[mo/monthly] règles ${out.ms.rules} ms (${out.rules}) · rédaction ${out.ms.model} ms · ${out.edits.length} textes, ${out.refused} refusés`);
      return out;
    },
    refreshMonthly: (doc) => monthlyRefresh(ctx, doc),
    shareMonthly: async (fileId, emails, role) => { const t = Date.now(); const r = await shareDeck(fileId, emails, role); console.log(`[mo/monthly] partage ${Date.now() - t} ms · ${r.filter((x) => x.ok).length}/${r.length}`); return r; },
    hqConfirm: (cardId, digest) => confirmHqWrite(hqWriteDeps(ctx), { cardId, clicked: { digest } }),
    hqCancel: (cardId) => cancelHqWrite(hqWriteDeps(ctx), cardId),
  };

  const creativeDeps = async () => {
    const scope = await getAccountScope(session);
    return { ...variationDeps({ userId: session.userId, boardId: board.id, email: ctx.email, name: ctx.name, role: ctx.role, scope, clients: await listClientRegistry(scope), clicked: true }), readBrand: (brand: string, opts: { country: string; past?: boolean; force?: boolean }) => readBrand(brand, opts) };
  };

  const t0 = Date.now();
  try {
    const result = isCreativeAct(parsed) ? await runCreativeAct(parsed, await creativeDeps(), who) : await runMoAct(parsed, deps, who);
    const totalMs = Date.now() - t0;
    console.log(`[mo/act] ${parsed.action} ${totalMs} ms`);
    // Measured (spec §6): an action is a turn without the model; a pending choice (which ad set) is not a finished one.
    const turnId = result.needs || (isCreativeAct(parsed) && !/_(open|generate)$/.test(parsed.action)) ? null : await recordMoTurn({ userId: guard.session.userId, boardId: board.id, path: "act", kind: parsed.action, totalMs, firstCardMs: result.cardIds.length ? totalMs : null });
    return NextResponse.json({ ...result, ...(turnId ? { turnId } : {}) }, NO_STORE);
  } catch (e) {
    const known = e instanceof ActError || e instanceof MoToolError || e instanceof HqWriteError;
    const status = known ? e.status : 500;
    const message = known ? e.message : "L'action a échoué.";
    if (status >= 500) console.error(`[mo/act] ${parsed.action} failed`, e);
    else console.log(`[mo/act] ${parsed.action} ${status} ${Date.now() - t0} ms`);
    return NextResponse.json({ error: message }, { status, ...NO_STORE });
  }
}
