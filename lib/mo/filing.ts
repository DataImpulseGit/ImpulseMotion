/**
 * Where a visual made by Mo goes: a row of the client's Créas (CreativeAsset,
 * origin « mo ») and a copy in its Drive folder « Créas ». Shared by
 * generate_creatives (lib/mo/tools.ts) and the Variations card
 * (lib/mo/variations-deps.ts). Server only.
 */

import { prisma } from "@/lib/prisma";
import { ensureClientSubfolder, uploadToFolder } from "@/lib/clients/drive";
import { fetchImageBytes } from "@/lib/creas/media";
import { RELAY_URLS } from "@/lib/relay-server";
import { mediaUrl } from "@/lib/studio";

export const assetImage = (id: string) => `/api/studio/assets/${id}/file?inline=1`;
export const slug = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "crea";
const dayParis = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

/** The bytes of a relay media file (localhost first). */
export async function relayFileBytes(file: string): Promise<{ buf: Buffer; mimeType: string } | null> {
  for (const base of RELAY_URLS) {
    try {
      const res = await fetch(mediaUrl(base, file, 600), { signal: AbortSignal.timeout(base.includes("localhost") ? 5000 : 20_000) });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length) return { buf, mimeType: (res.headers.get("content-type") ?? "image/png").split(";")[0].trim() };
    } catch { /* next relay */ }
  }
  return null;
}

export interface FilingClient { clientId: string; name: string; dashboardId: string | null }
export interface FilingAuthor { userId: string; name?: string | null }
export interface Filed { assetId: string; image: string; drive: string | null; driveError: string; bytes: Buffer | null }

export async function authorName(a: FilingAuthor): Promise<string> {
  const u = await prisma.user.findUnique({ where: { id: a.userId }, select: { name: true, email: true } });
  return (u?.name ?? "").trim() || u?.email || a.name || "Consultant";
}
/** The client's Drive folder « Créas », or why there is none: a visual is never lost because Drive did not answer. */
export async function creasFolder(client: FilingClient): Promise<{ folder: { id: string; webViewLink: string | null } | null; error: string }> {
  if (!client.dashboardId) return { folder: null, error: "client sans dashboard : pas de dossier Drive" };
  try { return { folder: await ensureClientSubfolder(client.dashboardId, "creas"), error: "" }; } catch (e) { return { folder: null, error: e instanceof Error ? e.message : String(e) }; }
}

export async function fileVisual(client: FilingClient, author: { userId: string; name: string }, folder: { id: string } | null, out: { url: string | null; file: string | null; model: string; usd: number }, meta: { prompt: string; params: Record<string, unknown>; label?: string }): Promise<Filed> {
  const asset = await prisma.creativeAsset.create({ data: {
    createdById: author.userId, createdByName: author.name, alertClientId: client.clientId, clientName: client.name, prompt: meta.prompt, kind: "image", model: out.model, origin: "mo",
    paramsJson: JSON.stringify(meta.params), status: "completed", progress: 100, url: out.url, file: out.file, costUsd: out.usd,
  } });
  let drive: string | null = null; let driveError = ""; let bytes: Buffer | null = null;
  try {
    const got = (out.file ? await relayFileBytes(out.file) : null) ?? (out.url ? await fetchImageBytes(out.url, { any: true }).then((g) => (g ? { buf: g.buf, mimeType: g.mediaType as string } : null)) : null);
    bytes = got?.buf ?? null;
    // The asset id in the name: two calls with the same prompt must not overwrite each other in Drive.
    if (got && folder) drive = (await uploadToFolder(folder.id, { name: `mo-${dayParis()}-${slug(meta.label ?? meta.prompt).slice(0, 28)}-${asset.id.slice(-6)}.${got.mimeType.includes("jpeg") ? "jpg" : got.mimeType.includes("webp") ? "webp" : "png"}`, mimeType: got.mimeType, data: got.buf }))?.webViewLink ?? null;
  } catch (e) { driveError = e instanceof Error ? e.message : String(e); }
  return { assetId: asset.id, image: assetImage(asset.id), drive, driveError, bytes };
}
