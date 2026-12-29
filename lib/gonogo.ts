/**
 * Créas Go / No go — the client approves the creatives before they go live.
 *
 * One board per client (Dashboard), in two steps. The staff put creatives
 * there (from the app, or from their own Claude through the ImpulseMotion MCP
 * server, app/api/mcp):
 *   1. stage « internal »: a consultant in charge of the client (ClientFollower)
 *      or an admin says Validée / À revoir / No go. The client sees nothing.
 *   2. Validée → stage « client »: the client gives their own verdict.
 * A new visual or « corrigée » always goes back to step 1; the client then reads
 * « en cours de correction », without the visual. What is said in step 1
 * (CreaReviewEvent.internal) is never shown to the client.
 * Each step tells the right person on Slack: lib/gonogo-notify.ts.
 *
 * Who gets in:
 *   - staff (admin, consultant): any client in their account scope (lib/scope);
 *   - a client: only a dashboard where their DashboardMember row has
 *     creaReview = true. That flag is independent of dashboardHidden, so a
 *     client can be given the Go / No go space and nothing else.
 *
 * Files live on the relay's disk (server/gonogo-media.mjs) under a name the
 * app picks (gn_<id>.<ext>); the browser reads them through
 * /api/go-no-go/<dashboardId>/media/<file>, which checks the access and
 * redirects to a short-lived signed link of the relay.
 */

import { randomBytes, createHmac } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { getAccountScope, dashboardInScope } from "@/lib/scope";
import { relayHeaders } from "@/lib/relay-headers";
import { RELAY_URLS } from "@/lib/relay-server";
import { mediaUrl } from "@/lib/studio";

export type Verdict = "ok" | "revoir" | "non";
export const VERDICTS: Verdict[] = ["ok", "revoir", "non"];
export const VERDICT_LABEL: Record<Verdict, string> = { ok: "Validée", revoir: "À revoir", non: "No go" };

export type GonogoUser = { userId: string; role?: string | null; name?: string | null; email?: string | null };
export type MediaRef = { file: string; kind: "image" | "video"; label: string };

export class GonogoError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "GonogoError";
  }
}

export const isStaffRole = (role?: string | null) => role === "admin" || role === "consultant";
const MONTH_RE = /^20\d\d-(0[1-9]|1[0-2])$/;
export const FILE_RE = /^gn_[a-z0-9]{8,40}\.(png|jpg|webp|mp4)$/;

export function currentMonth(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit" }).format(d).slice(0, 7);
}

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max) : "");

// ── Access ────────────────────────────────────────────────────────────────

/** The board of `dashboardId` if the person may open it; canManage = staff (add, edit, mark done). */
export async function gonogoAccess(user: GonogoUser, dashboardId: string) {
  const dashboard = await prisma.dashboard.findUnique({
    where: { id: dashboardId },
    select: { id: true, name: true, kind: true, metaAccountId: true, googleCustomerId: true, sources: { where: { kind: "tiktok" }, select: { kind: true, externalId: true, status: true } } },
  });
  if (!dashboard) throw new GonogoError("client introuvable", 404);
  if (isStaffRole(user.role)) {
    const scope = await getAccountScope({ userId: user.userId, role: user.role });
    if (!dashboardInScope(scope, dashboard)) throw new GonogoError("ce client n'est pas dans vos comptes", 403);
    return { dashboard, canManage: true };
  }
  const member = await prisma.dashboardMember.findUnique({
    where: { dashboardId_userId: { dashboardId, userId: user.userId } },
    select: { creaReview: true },
  });
  if (!member?.creaReview) throw new GonogoError("accès refusé", 403);
  return { dashboard, canManage: false };
}

/** The consultants in charge of the client. */
export async function reviewersOf(dashboardId: string): Promise<Array<{ userId: string; name: string }>> {
  const rows = await prisma.clientFollower.findMany({
    where: { dashboardId, user: { role: { in: ["admin", "consultant"] } } },
    select: { userId: true, user: { select: { name: true, email: true } } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => ({ userId: r.userId, name: r.user.name || r.user.email || "—" }));
}

/** Who sends a creative to the client: a consultant in charge, or a real admin (the role in base, consultants carry « admin » in session). */
export async function canApprove(user: GonogoUser, dashboardId: string): Promise<boolean> {
  if (!isStaffRole(user.role)) return false;
  const [u, f] = await Promise.all([
    prisma.user.findUnique({ where: { id: user.userId }, select: { role: true } }),
    prisma.clientFollower.findUnique({ where: { dashboardId_userId: { dashboardId, userId: user.userId } }, select: { id: true } }),
  ]);
  return u?.role === "admin" || (!!f && u?.role === "consultant");
}

/** Number of Go / No go spaces opened to a client (client chrome nav). */
export function countClientGonogo(userId: string): Promise<number> {
  return prisma.dashboardMember.count({ where: { userId, creaReview: true } });
}

/** Boards the person may open, with counts (staff: clients of their scope). */
export async function listGonogoBoards(user: GonogoUser) {
  let dashboards: Array<{ id: string; name: string }>;
  if (isStaffRole(user.role)) {
    const scope = await getAccountScope({ userId: user.userId, role: user.role });
    const all = await prisma.dashboard.findMany({
      where: { kind: { not: "consultant" } },
      select: { id: true, name: true, metaAccountId: true, googleCustomerId: true, sources: { where: { kind: "tiktok" }, select: { kind: true, externalId: true, status: true } } },
      orderBy: { name: "asc" },
    });
    dashboards = all.filter((d) => dashboardInScope(scope, d)).map((d) => ({ id: d.id, name: d.name }));
  } else {
    const rows = await prisma.dashboardMember.findMany({
      where: { userId: user.userId, creaReview: true },
      select: { dashboard: { select: { id: true, name: true } } },
      orderBy: { dashboard: { name: "asc" } },
    });
    dashboards = rows.map((r) => r.dashboard);
  }
  const staff = isStaffRole(user.role);
  const toReview = !staff ? [] : await prisma.creaReviewItem.groupBy({
    by: ["dashboardId"],
    where: { dashboardId: { in: dashboards.map((d) => d.id) }, deletedAt: null, stage: "internal", internalVerdict: null },
    _count: { _all: true },
  });
  const counts = await prisma.creaReviewItem.groupBy({
    by: ["dashboardId", "verdict"],
    where: { stage: "client", dashboardId: { in: dashboards.map((d) => d.id) }, deletedAt: null },
    _count: { _all: true },
  });
  return dashboards.map((d) => {
    const mine = counts.filter((c) => c.dashboardId === d.id);
    const n = (v: string | null) => mine.filter((c) => c.verdict === v).reduce((s, c) => s + c._count._all, 0);
    return { id: d.id, name: d.name, total: mine.reduce((s, c) => s + c._count._all, 0), pending: n(null), ok: n("ok"), revoir: n("revoir"), non: n("non"), toReview: toReview.find((t) => t.dashboardId === d.id)?._count._all ?? 0 };
  });
}

// ── Reading ───────────────────────────────────────────────────────────────

export function parseMedia(json: string): MediaRef[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((m) => m && FILE_RE.test(m.file)).map((m) => ({ file: m.file, kind: m.kind === "video" ? "video" : "image", label: clean(m.label, 60) })) : [];
  } catch { return []; }
}
function parseLinks(json: string): string[] {
  try { const v = JSON.parse(json); return Array.isArray(v) ? v.filter((u) => typeof u === "string" && /^https:\/\//.test(u)) : []; } catch { return []; }
}

/** launchedAt: first launch date the platforms report; landingUrl: the page most of these ads lead to (the active ones first). */
export type LiveState = { status: "live" | "paused"; detail: string; launchedAt: string | null; landingUrl: string | null };

/** A web address as someone types it (« www.site.fr/page »), or null when it is not one. */
export function webUrl(v: unknown): string | null {
  const raw = clean(v, 2000);
  if (!raw || /\s/.test(raw)) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    return /^https?:$/.test(u.protocol) && !u.username && !u.password && /\.[a-z0-9-]{2,}$/i.test(u.hostname) ? u.href : null;
  } catch { return null; }
}

function mostFrequent(list: string[]): string | null {
  const n = new Map<string, number>();
  for (const x of list) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/**
 * « Live sur Meta » : an ad of the client's accounts whose name contains the
 * creative's code (word-bounded, at least 2 characters).
 */
export async function liveStates(dashboard: { metaAccountId: string | null; googleCustomerId: string | null; sources: Array<{ externalId: string; status?: string | null }> }, codes: string[]): Promise<Map<string, LiveState>> {
  const out = new Map<string, LiveState>();
  const wanted = [...new Set(codes.map((c) => c.trim()).filter((c) => c.length >= 2))];
  if (!wanted.length) return out;
  const accounts = [
    ...(dashboard.metaAccountId ? [{ platform: "meta", accountId: dashboard.metaAccountId.replace(/^act_/, "") }] : []),
    ...(dashboard.googleCustomerId ? [{ platform: "google", accountId: dashboard.googleCustomerId.replace(/-/g, "") }] : []),
    ...dashboard.sources.filter((s) => s.status !== "disabled").map((s) => ({ platform: "tiktok", accountId: s.externalId })),
  ];
  if (!accounts.length) return out;
  const ads = await prisma.adCatalog.findMany({
    where: { OR: accounts, AND: [{ OR: wanted.map((c) => ({ name: { contains: c, mode: "insensitive" as const } })) }] },
    select: { platform: true, name: true, status: true, campaignName: true, landingUrl: true, createdTime: true },
    take: 2000,
  });
  const PLATFORM: Record<string, string> = { meta: "Meta", google: "Google", tiktok: "TikTok" };
  for (const code of wanted) {
    const re = new RegExp(`(^|[^A-Za-z0-9])${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^A-Za-z0-9])`, "i");
    const mine = ads.filter((a) => re.test(a.name));
    if (!mine.length) continue;
    const active = mine.filter((a) => /^(ACTIVE|ENABLED|ENABLE|CAMPAIGN_STATUS_ENABLE|AD_STATUS_DELIVERY_OK)$/i.test(a.status ?? ""));
    const platforms = [...new Set(mine.map((a) => PLATFORM[a.platform] ?? a.platform))].join(" + ");
    const landings = (l: typeof ads) => l.flatMap((a) => webUrl(a.landingUrl) ?? []);
    const launches = mine.flatMap((a) => (a.createdTime ? [a.createdTime.getTime()] : []));
    out.set(code.toLowerCase(), {
      launchedAt: launches.length ? new Date(Math.min(...launches)).toISOString() : null,
      landingUrl: mostFrequent(landings(active)) ?? mostFrequent(landings(mine)),
      status: active.length ? "live" : "paused",
      detail: `${active.length}/${mine.length} pub(s) active(s) · ${platforms}${mine[0].campaignName ? ` · ${mine[0].campaignName}` : ""}`,
    });
  }
  return out;
}

export async function loadBoard(user: GonogoUser, dashboardId: string) {
  const { dashboard, canManage } = await gonogoAccess(user, dashboardId);
  // The client: only what the consultant let through, and nothing said before that.
  const [items, events, reviewers, approve] = await Promise.all([
    prisma.creaReviewItem.findMany({ where: { dashboardId, deletedAt: null, ...(canManage ? {} : { OR: [{ stage: "client" }, { sharedAt: { not: null } }] }) }, orderBy: [{ month: "desc" }, { position: "asc" }, { createdAt: "asc" }] }),
    prisma.creaReviewEvent.findMany({ where: { dashboardId, kind: { in: ["verdict", "comment", "fixed"] }, ...(canManage ? {} : { internal: false }) }, orderBy: { createdAt: "desc" }, take: 3000 }),
    canManage ? reviewersOf(dashboardId) : [],
    canManage && canApprove(user, dashboardId),
  ]);
  const live = await liveStates(dashboard, items.map((i) => i.code)).catch(() => new Map<string, LiveState>());
  const byItem = new Map<string, typeof events>();
  for (const e of events) {
    const k = e.itemId ?? "general";
    byItem.set(k, [...(byItem.get(k) ?? []), e]);
  }
  const ev = (e: (typeof events)[number]) => ({ id: e.id, kind: e.kind, verdict: e.verdict, comment: e.comment, done: e.done, at: e.createdAt.toISOString(), by: e.userName, byStaff: isStaffRole(e.userRole), internal: e.internal });
  return {
    dashboard: { id: dashboard.id, name: dashboard.name },
    canManage,
    canApprove: approve,
    reviewers: reviewers.map((r) => r.name),
    general: (byItem.get("general") ?? []).map(ev),
    items: items.map((i) => ({
      id: i.id, code: i.code, wave: i.wave, month: i.month, title: i.title, concept: i.concept, angle: i.angle,
      inspiLabel: i.inspiLabel, inspiLinks: parseLinks(i.inspiLinksJson),
      destinationUrl: canManage || i.stage === "client" ? i.destinationUrl : "",
      stage: i.stage === "client" ? "client" as const : "internal" as const,
      internalVerdict: canManage ? i.internalVerdict as Verdict | null : null,
      internalBy: canManage ? i.internalByName : "", internalAt: canManage ? i.internalAt?.toISOString() ?? null : null,
      media: (canManage || i.stage === "client" ? parseMedia(i.mediaJson) : []).map((m) => ({ ...m, url: `/api/go-no-go/${dashboardId}/media/${m.file}` })),
      verdict: i.verdict as Verdict | null, verdictAt: i.verdictAt?.toISOString() ?? null, verdictBy: i.verdictByName,
      teamStatus: i.teamStatus, live: live.get(i.code.trim().toLowerCase()) ?? null,
      createdBy: i.createdByName, createdAt: i.createdAt.toISOString(),
      history: (byItem.get(i.id) ?? []).map(ev),
    })),
  };
}
export type Board = Awaited<ReturnType<typeof loadBoard>>;
export type BoardItem = Board["items"][number];

// ── Writing ───────────────────────────────────────────────────────────────

const who = (u: GonogoUser) => clean(u.name, 120) || clean(u.email, 120) || "—";

/** The creative, if this person may act on it: a client never on one that is with the consultant. */
async function itemOf(user: GonogoUser, dashboardId: string, itemId: string) {
  const item = await prisma.creaReviewItem.findFirst({ where: { id: itemId, dashboardId, deletedAt: null } });
  if (!item || (!isStaffRole(user.role) && item.stage !== "client" && !item.sharedAt)) throw new GonogoError("créa introuvable", 404);
  if (!isStaffRole(user.role) && item.stage !== "client") throw new GonogoError("cette créa est en cours de correction", 409);
  return item;
}

/**
 * A verdict (and its comment) on the step the creative is in: the consultant's
 * (« ok » sends it to the client), then the client's. Empty verdict = withdrawn.
 * `stage` = the step the page was showing: refused when it changed meanwhile.
 */
export async function setVerdict(user: GonogoUser, dashboardId: string, itemId: string, verdict: string, comment?: string, stage?: string) {
  await gonogoAccess(user, dashboardId);
  const item = await itemOf(user, dashboardId, itemId);
  if (stage && stage !== item.stage) throw new GonogoError("cette créa vient de changer d'étape : rechargez la page", 409);
  const v = VERDICTS.includes(verdict as Verdict) ? (verdict as Verdict) : null;
  if (verdict && !v) throw new GonogoError("verdict : ok, revoir ou non");
  const text = clean(comment, 3000);
  if (item.stage !== "client") {
    if (!(await canApprove(user, dashboardId))) throw new GonogoError("seul un consultant en charge de ce client (ou un admin) peut donner cet avis", 403);
    const now = new Date();
    await prisma.$transaction([
      prisma.creaReviewItem.update({
        where: { id: itemId },
        data: {
          internalVerdict: v, internalAt: v ? now : null, internalByName: v ? who(user) : "", ...(v ? { teamStatus: null } : {}),
          ...(v === "ok" ? { stage: "client", sharedAt: item.sharedAt ?? now, teamStatus: item.sharedAt ? "fix" : null, verdict: null, verdictAt: null, verdictByName: "" } : {}),
        },
      }),
      prisma.creaReviewEvent.create({ data: { dashboardId, itemId, userId: user.userId, userName: who(user), userRole: user.role ?? "", kind: "verdict", verdict: v, comment: text, internal: true } }),
    ]);
    return;
  }
  await prisma.$transaction([
    prisma.creaReviewItem.update({ where: { id: itemId }, data: { verdict: v, verdictAt: v ? new Date() : null, verdictByName: v ? who(user) : "", ...(v ? { teamStatus: null } : {}) } }),
    prisma.creaReviewEvent.create({ data: { dashboardId, itemId, userId: user.userId, userName: who(user), userRole: user.role ?? "", kind: "verdict", verdict: v, comment: text } }),
  ]);
}

/** The consultant takes back a creative sent to the client by mistake. */
export async function recallItem(user: GonogoUser, dashboardId: string, itemId: string) {
  await requireManage(user, dashboardId);
  if (!(await canApprove(user, dashboardId))) throw new GonogoError("seul un consultant en charge de ce client (ou un admin) peut la reprendre", 403);
  await itemOf(user, dashboardId, itemId);
  await prisma.creaReviewItem.update({ where: { id: itemId }, data: { stage: "internal", internalVerdict: null, internalAt: null, internalByName: "" } });
}

/** A comment on a creative, or on the whole board (itemId null). */
export async function addComment(user: GonogoUser, dashboardId: string, itemId: string | null, comment: string) {
  await gonogoAccess(user, dashboardId);
  const item = itemId ? await itemOf(user, dashboardId, itemId) : null;
  const text = clean(comment, 3000);
  if (!text) throw new GonogoError("commentaire vide");
  await prisma.creaReviewEvent.create({ data: { dashboardId, itemId, userId: user.userId, userName: who(user), userRole: user.role ?? "", kind: "comment", comment: text, internal: !!item && item.stage !== "client" } });
}

async function requireManage(user: GonogoUser, dashboardId: string) {
  const a = await gonogoAccess(user, dashboardId);
  if (!a.canManage) throw new GonogoError("réservé à l'équipe", 403);
  return a;
}

/** Staff: the comment was taken into account (or not anymore). */
export async function setCommentDone(user: GonogoUser, dashboardId: string, eventId: string, done: boolean) {
  await requireManage(user, dashboardId);
  const e = await prisma.creaReviewEvent.findFirst({ where: { id: eventId, dashboardId }, select: { id: true } });
  if (!e) throw new GonogoError("commentaire introuvable", 404);
  await prisma.creaReviewEvent.update({ where: { id: eventId }, data: { done, doneAt: done ? new Date() : null } });
}

export type ItemInput = {
  title?: unknown; code?: unknown; wave?: unknown; month?: unknown; concept?: unknown; angle?: unknown;
  inspiLabel?: unknown; inspiLinks?: unknown; destinationUrl?: unknown; position?: unknown;
};

function fields(input: ItemInput, partial: boolean) {
  const out: Record<string, unknown> = {};
  const set = (k: keyof ItemInput, max: number) => { if (!partial || input[k] !== undefined) out[k] = clean(input[k], max); };
  set("title", 300); set("code", 40); set("wave", 160); set("concept", 200); set("angle", 200); set("inspiLabel", 300);
  if (!partial || input.month !== undefined) {
    const m = clean(input.month, 7) || currentMonth();
    if (!MONTH_RE.test(m)) throw new GonogoError("month : AAAA-MM");
    out.month = m;
  }
  if (!partial || input.inspiLinks !== undefined) {
    const links = Array.isArray(input.inspiLinks) ? input.inspiLinks : [];
    out.inspiLinksJson = JSON.stringify(links.filter((u): u is string => typeof u === "string" && /^https:\/\/\S{4,1000}$/.test(u)).slice(0, 10));
  }
  if (!partial || input.destinationUrl !== undefined) {
    const typed = clean(input.destinationUrl, 2001);
    const url = typed ? webUrl(typed) : "";
    if (url === null || typed.length > 2000) throw new GonogoError("URL de destination : une adresse de page web, ex. https://www.site.fr/page");
    out.destinationUrl = url;
  }
  if (input.position !== undefined && Number.isFinite(Number(input.position))) out.position = Math.round(Number(input.position));
  if (!partial && !out.title) throw new GonogoError("title requis");
  if (partial && out.title === "") delete out.title;
  return out;
}

export async function createItem(user: GonogoUser, dashboardId: string, input: ItemInput, media: MediaRef[], source: "app" | "mcp") {
  await requireManage(user, dashboardId);
  if (!media.length) throw new GonogoError("au moins un visuel");
  const data = fields(input, false);
  const last = await prisma.creaReviewItem.aggregate({ where: { dashboardId, month: data.month as string }, _max: { position: true } });
  const item = await prisma.creaReviewItem.create({
    data: {
      ...(data as { title: string; month: string }),
      dashboardId,
      position: typeof data.position === "number" ? data.position : (last._max.position ?? 0) + 1,
      mediaJson: JSON.stringify(media),
      createdById: user.userId,
      createdByName: who(user),
      source,
    },
  });
  await prisma.creaReviewEvent.create({ data: { dashboardId, itemId: item.id, userId: user.userId, userName: who(user), userRole: user.role ?? "", kind: "created", internal: true } });
  return item;
}

/**
 * Staff edit. `media` replaces the list when given, `addMedia` appends.
 * markFixed = « corrigée, à revalider ». That, or any new visual, sends the
 * creative back to the consultant: the client never gets an unchecked visual.
 */
export async function updateItem(user: GonogoUser, dashboardId: string, itemId: string, input: ItemInput, opts: { media?: MediaRef[]; addMedia?: MediaRef[]; markFixed?: boolean; note?: string } = {}) {
  await requireManage(user, dashboardId);
  const item = await itemOf(user, dashboardId, itemId);
  const toReview = !!(opts.markFixed || opts.media || opts.addMedia?.length);
  const data: Record<string, unknown> = fields(input, true);
  if (opts.media || opts.addMedia?.length) {
    const list = [...(opts.media ?? parseMedia(item.mediaJson)), ...(opts.addMedia ?? [])].slice(0, 12);
    if (!list.length) throw new GonogoError("au moins un visuel");
    data.mediaJson = JSON.stringify(list);
  }
  if (toReview) Object.assign(data, { stage: "internal", internalVerdict: null, internalAt: null, internalByName: "", teamStatus: "fix", verdict: null, verdictAt: null, verdictByName: "" });
  const updated = await prisma.creaReviewItem.update({ where: { id: itemId }, data });
  const note = clean(opts.note, 3000);
  if (toReview || note) {
    await prisma.creaReviewEvent.create({ data: { dashboardId, itemId, userId: user.userId, userName: who(user), userRole: user.role ?? "", kind: toReview ? "fixed" : "comment", comment: note, internal: toReview || item.stage !== "client" } });
  }
  return updated;
}

export async function deleteItem(user: GonogoUser, dashboardId: string, itemId: string) {
  await requireManage(user, dashboardId);
  await itemOf(user, dashboardId, itemId);
  await prisma.creaReviewItem.update({ where: { id: itemId }, data: { deletedAt: new Date() } });
}

// ── Files (relay) ─────────────────────────────────────────────────────────

const EXT: Record<string, { ext: "png" | "jpg" | "webp" | "mp4"; kind: "image" | "video" }> = {
  png: { ext: "png", kind: "image" }, jpg: { ext: "jpg", kind: "image" }, jpeg: { ext: "jpg", kind: "image" }, webp: { ext: "webp", kind: "image" },
  mp4: { ext: "mp4", kind: "video" }, mov: { ext: "mp4", kind: "video" }, m4v: { ext: "mp4", kind: "video" },
  image: { ext: "jpg", kind: "image" }, video: { ext: "mp4", kind: "video" },
};

/** gn_<random>.<ext> from a file name, a type word (image / video) or a mime type. */
export function newFileName(hint: string): { file: string; kind: "image" | "video" } {
  const h = (hint || "").toLowerCase().trim();
  const word = h.includes("/") ? h.split("/").pop()!.replace("quicktime", "mov").replace("jpeg", "jpg") : h.includes(".") ? h.split(".").pop()! : h;
  const t = EXT[word];
  if (!t) throw new GonogoError("type de fichier : png, jpg, webp, mp4 ou mov");
  return { file: `gn_${randomBytes(12).toString("hex")}.${t.ext}`, kind: t.kind };
}

/** The relay's public HTTPS address (signed links read by a browser or curl). */
export function relayPublicBase(): string {
  const base = RELAY_URLS.find((u) => u.startsWith("https://"));
  if (!base) throw new GonogoError("relay sans adresse https (RELAY_URL)", 503);
  return base.replace(/\/$/, "");
}

function uploadSignature(file: string, exp: number): string {
  const secret = process.env.RELAY_SHARED_SECRET ?? "";
  if (secret.length < 16) throw new GonogoError("RELAY_SHARED_SECRET absent", 503);
  const key = createHmac("sha256", secret).update("impulsemotion-gonogo-upload").digest();
  return createHmac("sha256", key).update(`${file}:${exp}`).digest("hex");
}

export function signedUploadUrl(file: string, ttlSeconds = 3600): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  return `${relayPublicBase()}/gonogo/upload/${file}?exp=${exp}&sig=${uploadSignature(file, exp)}`;
}

/** Short-lived signed link to read a file straight from the relay. */
export function signedReadUrl(file: string, ttlSeconds = 3600): string {
  return mediaUrl(relayPublicBase(), file, ttlSeconds);
}

async function relayCall<T>(path: string, init: { method: "GET" | "POST"; body?: unknown }, timeoutMs: number): Promise<T> {
  let last: Error | null = null;
  for (const base of RELAY_URLS) {
    try {
      const res = await fetch(`${base}${path}`, {
        method: init.method,
        headers: relayHeaders(),
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(base.includes("localhost") ? Math.min(timeoutMs, 4000) : timeoutMs),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new GonogoError(typeof json.error === "string" ? json.error : `relay ${res.status}`, res.status >= 500 ? 502 : res.status);
      return json as T;
    } catch (e) {
      if (e instanceof GonogoError) throw e;
      last = e instanceof Error ? e : new Error(String(e));
    }
  }
  throw new GonogoError(`relay injoignable${last ? ` (${last.message})` : ""}`, 502);
}

export async function fileStat(file: string): Promise<{ exists: boolean; bytes?: number; type?: string | null }> {
  if (!FILE_RE.test(file)) throw new GonogoError("fichier inconnu");
  return relayCall(`/api/gonogo/stat?name=${encodeURIComponent(file)}`, { method: "GET" }, 15_000);
}

export type MediaSource = { url?: unknown; data_base64?: unknown; upload_id?: unknown; label?: unknown; kind?: unknown; filename?: unknown };

/**
 * One media of a creative, whatever way it was given:
 *   upload_id   — a file already sent with a signed link (gonogo_upload_link);
 *   url         — a Google Drive link (read as data@) or a public https link;
 *   data_base64 — a small file inline (a few Mo).
 */
export async function ingestMedia(src: MediaSource, fallbackLabel: string): Promise<MediaRef> {
  const label = clean(src.label, 60) || fallbackLabel;
  if (typeof src.upload_id === "string" && src.upload_id) {
    const file = src.upload_id.trim();
    if (!FILE_RE.test(file)) throw new GonogoError(`upload_id inconnu : ${file}`);
    const st = await fileStat(file);
    if (!st.exists) throw new GonogoError(`le fichier ${file} n'a pas encore été envoyé sur son lien de dépôt`, 409);
    return { file, kind: file.endsWith(".mp4") ? "video" : "image", label };
  }
  const hint = clean(src.filename, 200) || clean(src.kind, 20);
  if (typeof src.url === "string" && src.url) {
    const url = src.url.trim();
    const guess = hint || (/\.(mp4|mov|m4v)(\?|$)/i.test(url) ? "video" : /\.(png|jpe?g|webp)(\?|$)/i.exec(url)?.[1] ?? "");
    // Unknown type (a Drive link says nothing): try as an image, then as a video.
    const tries = guess ? [guess] : ["image", "video"];
    let lastErr: unknown = null;
    for (const t of tries) {
      const { file, kind } = newFileName(t);
      try {
        await relayCall("/api/gonogo/fetch", { method: "POST", body: { url, name: file } }, 150_000);
        return { file, kind, label };
      } catch (e) {
        lastErr = e;
        if (!(e instanceof GonogoError) || !/est une (vidéo|image)/.test(e.message)) break;
      }
    }
    throw lastErr instanceof Error ? lastErr : new GonogoError("lien illisible");
  }
  if (typeof src.data_base64 === "string" && src.data_base64) {
    const data = src.data_base64;
    const mime = /^data:([a-z0-9.+/-]+);base64,/i.exec(data)?.[1];
    const { file, kind } = newFileName(hint || mime || "image");
    await relayCall("/api/gonogo/base64", { method: "POST", body: { name: file, data } }, 60_000);
    return { file, kind, label };
  }
  throw new GonogoError("chaque visuel : upload_id, url ou data_base64");
}
