/**
 * Logo of a client: the profile picture of its Facebook Page, found through
 * its Meta ad account and copied in the database (Facebook's picture links
 * expire). Read again every 30 days; a client without one is retried daily.
 */

import { prisma } from "@/lib/prisma";
import { getMetaSystemToken, metaGraphGet } from "@/lib/meta-api";

const FOUND_TTL_MS = 30 * 86_400_000;
const NONE_TTL_MS = 86_400_000;
const MAX_BYTES = 500_000;
const MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

type Page = { id: string; name?: string; picture?: { data?: { url?: string; is_silhouette?: boolean } } };

const words = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);

/** The Page with a real picture whose name shares the most words with the client's (Meta's order otherwise). */
export function pickPage(pages: Page[], client: string): Page | null {
  const mine = new Set(words(client));
  const score = (p: Page) => words(p.name ?? "").filter((w) => mine.has(w)).length;
  const real = pages.filter((p) => p.picture?.data?.url && !p.picture.data.is_silhouette);
  return real.reduce<Page | null>((best, p) => (!best || score(p) > score(best) ? p : best), null);
}

async function download(url: string): Promise<{ mime: string; data: Buffer } | null> {
  if (!/^https:\/\/[a-z0-9.-]+\.(fbcdn\.net|fbsbx\.com|facebook\.com)\//i.test(url)) return null;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!res.ok || !MIMES.has(mime)) return null;
  const data = Buffer.from(await res.arrayBuffer());
  return data.length > 0 && data.length <= MAX_BYTES ? { mime, data } : null;
}

export async function clientLogo(dashboard: { id: string; name: string; metaAccountId: string | null }): Promise<{ mime: string; data: Uint8Array } | null> {
  const row = await prisma.clientLogo.findUnique({ where: { dashboardId: dashboard.id } });
  const kept = row?.data ? { mime: row.mime, data: row.data } : null;
  if (row && Date.now() - row.checkedAt.getTime() < (kept ? FOUND_TTL_MS : NONE_TTL_MS)) return kept;
  if (!dashboard.metaAccountId) return kept;
  let found: { mime: string; data: Buffer } | null = null;
  try {
    const res = await metaGraphGet<{ data?: Page[] }>(`/act_${dashboard.metaAccountId.replace(/^act_/, "")}/promote_pages`, getMetaSystemToken(), {
      fields: "id,name,picture.width(200).height(200){url,is_silhouette}", limit: "50",
    });
    const url = pickPage(res.data ?? [], dashboard.name)?.picture?.data?.url;
    found = url ? await download(url) : null;
  } catch (e) {
    console.warn("[client-logo]", dashboard.id, e instanceof Error ? e.message : e);
  }
  // Nothing new: the previous picture stays.
  const data = found ? { mime: found.mime, data: found.data, checkedAt: new Date() } : { checkedAt: new Date() };
  await prisma.clientLogo.upsert({ where: { dashboardId: dashboard.id }, create: { dashboardId: dashboard.id, ...data }, update: data });
  return found ?? kept;
}
