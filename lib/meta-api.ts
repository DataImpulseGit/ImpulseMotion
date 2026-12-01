/**
 * Meta Marketing API client
 * Docs: https://developers.facebook.com/docs/marketing-api/reference
 *
 * Reliability contract (Lot F1):
 * - every Graph call goes through `metaFetch`: bounded concurrency
 *   (META_MAX_CONCURRENCY, default 4), 25 s timeout, typed `MetaApiError`,
 *   retries ONLY when the error is retryable (rate limit / transient);
 * - fetchers NEVER swallow errors into null/[] — an error propagates so the
 *   cache layer never stores an empty payload produced by a failure;
 * - "no data" (`data: []`) is a legit result: `getAccountInsights` returns a
 *   zero-filled row flagged `hasData: false`;
 * - list endpoints paginate; the `*Paged` variants expose `truncated`.
 */

import { MetaApiError } from "@/lib/meta-errors";
import { metaAccountDigits } from "@/lib/routines/accounts";
import { assertWriteGuard } from "@/lib/routines/write-guard-check";
import type { WriteGuard } from "@/lib/routines/types";

/** Graph API version of every call of the application (one constant: a version bump is one change here). */
export const META_GRAPH_VERSION = "v22.0";
const META_API_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`;

/**
 * Returns the shared Meta System User token used server-side for all clients.
 * This token is owned by the ImpulseMotion Business Manager; per-client scoping
 * is enforced by the UserAdAccount ACL table, never by the token itself.
 */
export function getMetaSystemToken(): string {
  const tok = getMetaTokens()[0];
  if (!tok) throw new Error("META_SYSTEM_TOKEN is not configured");
  return tok;
}

/**
 * Primary token first, then the backup app's token (META_SYSTEM_TOKEN_BACKUP).
 * The backup must be issued by a SECOND Meta app for the SAME system user, so
 * both tokens see the same ad accounts (cache keys are token-agnostic). A token
 * is bound to the app that issued it: a second app means its own app-level
 * quota, and a way out when the primary token is revoked or expired (190).
 */
export function getMetaTokens(): string[] {
  const primary = process.env.META_SYSTEM_TOKEN || process.env.META_SHARED_TOKEN;
  const backup = process.env.META_SYSTEM_TOKEN_BACKUP;
  return [primary, backup].filter((t, i, all): t is string => !!t && all.indexOf(t) === i);
}

// ── Types ────────────────────────────────────────────────────────────────────

export interface MetaAdAccount {
  id: string;
  name: string;
  currency: string;
  spend_cap?: string;
}

export interface MetaCreativeInsight {
  ad_id: string;
  ad_name: string;
  adset_id: string;
  adset_name?: string;
  campaign_id: string;
  campaign_name?: string;
  reach?: string;
  frequency?: string;
  inline_link_clicks?: string;
  spend: string;
  impressions: string;
  clicks: string;
  ctr: string;
  cpc: string;
  cpm: string;
  account_currency?: string;
  actions?: Array<{ action_type: string; value: string }>;
  action_values?: Array<{ action_type: string; value: string }>;
  purchase_roas?: Array<{ action_type: string; value: string }>;
  cost_per_action_type?: Array<{ action_type: string; value: string }>;
  video_play_actions?: Array<{ action_type: string; value: string }>;
  video_thruplay_watched_actions?: Array<{ action_type: string; value: string }>;
  video_p25_watched_actions?: Array<{ action_type: string; value: string }>;
  video_p50_watched_actions?: Array<{ action_type: string; value: string }>;
  video_p75_watched_actions?: Array<{ action_type: string; value: string }>;
  video_p100_watched_actions?: Array<{ action_type: string; value: string }>;
  date_start: string;
  date_stop: string;
}

export interface MetaAdCreativeText {
  text?: string;
}

export interface MetaAd {
  id: string;
  name: string;
  status: string;
  effective_status?: string;
  created_time?: string;
  updated_time?: string;
  adset?: { id: string; name: string };
  campaign?: { id: string; name: string };
  creative?: {
    id: string;
    thumbnail_url?: string;
    image_url?: string;
    video_id?: string;
    object_type?: string;
    body?: string;
    title?: string;
    object_story_spec?: {
      link_data?: { link?: string; message?: string; name?: string; description?: string; call_to_action?: { type?: string; value?: { link?: string } } };
      video_data?: { video_id?: string; link_description?: string; title?: string; message?: string; call_to_action?: { type?: string; value?: { link?: string } } };
    };
    asset_feed_spec?: {
      bodies?: MetaAdCreativeText[];
      titles?: MetaAdCreativeText[];
      descriptions?: MetaAdCreativeText[];
      link_urls?: Array<{ website_url?: string; display_url?: string }>;
      videos?: Array<{ video_id?: string; thumbnail_url?: string }>;
    };
    /** The story ID can be used to resolve a higher-res image when image_url is absent */
    effective_object_story_id?: string;
    /** MD5 hash of the creative image — can be used with /adimages?hashes[] for full-res URL */
    image_hash?: string;
  };
}

/**
 * The video of an ad, wherever Meta keeps it: `video_id` on a plain video
 * creative, the story's video, or the first video of a flexible / Advantage+
 * creative (asset_feed_spec) — those carry no `video_id` at all.
 */
export function adVideoId(ad: Pick<MetaAd, "creative"> | undefined | null): string | null {
  return adVideoIds(ad)[0] ?? null;
}

/** Every video of an ad: a flexible creative carries one file per placement (vertical, square…). */
export function adVideoIds(ad: Pick<MetaAd, "creative"> | undefined | null): string[] {
  const c = ad?.creative;
  const ids = [c?.video_id, c?.object_story_spec?.video_data?.video_id, ...(c?.asset_feed_spec?.videos ?? []).map((v) => v.video_id)];
  return [...new Set(ids.filter((id): id is string => !!id))];
}

export interface MetaCampaign {
  id: string;
  name: string;
  status: string;
  objective?: string;
}

/** Result of a paginated read. `truncated` = more rows existed beyond `max`. */
export interface Paged<T> {
  data: T[];
  truncated: boolean;
}

export interface PagedOptions {
  /** Hard cap on rows returned (default META_DEFAULT_MAX). */
  max?: number;
  /**
   * Attribution windows to break every action down by (« 7d_click », « 1d_view »…):
   * each action then carries one figure per window next to its `value`.
   */
  attributionWindows?: readonly string[];
}

const windowsParam = (opts: PagedOptions): Record<string, string> =>
  opts.attributionWindows?.length ? { action_attribution_windows: JSON.stringify(opts.attributionWindows) } : {};

/** Generous default: complete lists for any realistic account. */
export const META_DEFAULT_MAX = 5000;

// ── Concurrency limiter (per process) ────────────────────────────────────────

function readConcurrency(): number {
  const n = parseInt(process.env.META_MAX_CONCURRENCY ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : 4;
}

const MAX_CONCURRENCY = readConcurrency();
let activeSlots = 0;
const slotWaiters: Array<() => void> = [];

async function acquireSlot(): Promise<void> {
  if (activeSlots < MAX_CONCURRENCY) {
    activeSlots++;
    return;
  }
  await new Promise<void>((resolve) => slotWaiters.push(resolve));
  activeSlots++;
}

function releaseSlot(): void {
  activeSlots = Math.max(0, activeSlots - 1);
  const next = slotWaiters.shift();
  if (next) next();
}

/** Runs `fn` inside the Graph concurrency limiter. */
export async function withMetaSlot<T>(fn: () => Promise<T>): Promise<T> {
  await acquireSlot();
  try {
    return await fn();
  } finally {
    releaseSlot();
  }
}

/** Test/observability hook. */
export function metaLimiterState(): { active: number; waiting: number; max: number } {
  return { active: activeSlots, waiting: slotWaiters.length, max: MAX_CONCURRENCY };
}

// ── Core fetch ───────────────────────────────────────────────────────────────

const REQUEST_TIMEOUT_MS = 25_000;
const MAX_ATTEMPTS = 4;
const MAX_BACKOFF_MS = 30_000;

function retryBaseMs(): number {
  const n = Number(process.env.META_RETRY_BASE_MS);
  return Number.isFinite(n) && n >= 0 ? n : 1000;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface MetaErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    fbtrace_id?: string;
    error_user_msg?: string;
  };
}

type OnceResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: MetaApiError; retryAfterMs?: number };

function parseRetryAfter(res: Response): number | undefined {
  const ra = res.headers.get("retry-after");
  if (ra) {
    const secs = Number(ra);
    if (Number.isFinite(secs) && secs > 0) return secs * 1000;
  }
  // x-business-use-case-usage: {"<bm_id>":[{"estimated_time_to_regain_access": <minutes>, ...}]}
  const usage = res.headers.get("x-business-use-case-usage");
  if (usage) {
    try {
      const parsed = JSON.parse(usage) as Record<string, Array<{ estimated_time_to_regain_access?: number }>>;
      let minutes = 0;
      for (const list of Object.values(parsed)) {
        for (const u of list ?? []) {
          if (typeof u.estimated_time_to_regain_access === "number") {
            minutes = Math.max(minutes, u.estimated_time_to_regain_access);
          }
        }
      }
      if (minutes > 0) return minutes * 60_000;
    } catch { /* ignore malformed header */ }
  }
  return undefined;
}

async function metaRequestOnce<T>(
  url: string,
  path: string,
  init: RequestInit = {},
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<OnceResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const isTimeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return {
      ok: false,
      error: new MetaApiError({
        message: isTimeout ? `Meta API timeout after ${timeoutMs} ms` : `Meta API unreachable: ${e instanceof Error ? e.message : String(e)}`,
        httpStatus: 0,
        path,
        cause: e,
      }),
    };
  }

  // Parse the body regardless of status: Meta sends error details with 400s,
  // and occasionally an `error` object with HTTP 200.
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const errObj = (body as MetaErrorBody | null)?.error;
  if (errObj && typeof errObj === "object") {
    return {
      ok: false,
      error: new MetaApiError({
        message: errObj.message ?? errObj.error_user_msg ?? `Meta API error ${res.status}`,
        code: errObj.code,
        subcode: errObj.error_subcode,
        httpStatus: res.status,
        fbtraceId: errObj.fbtrace_id,
        path,
      }),
      retryAfterMs: parseRetryAfter(res),
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      error: new MetaApiError({ message: `Meta API HTTP ${res.status}`, httpStatus: res.status, path }),
      retryAfterMs: parseRetryAfter(res),
    };
  }
  return { ok: true, value: body as T };
}

// ── Token failover (primary app → backup app) ───────────────────────────────

const TOKEN_COOLDOWN_MS = 5 * 60_000;
const MAX_TOKEN_COOLDOWN_MS = 60 * 60_000;
/** Per-instance memory of tokens that just failed, so the next calls skip them. */
const tokenDownUntil = new Map<string, number>();

function markTokenDown(token: string, retryAfterMs?: number): void {
  const wait = Math.min(Math.max(retryAfterMs ?? 0, TOKEN_COOLDOWN_MS), MAX_TOKEN_COOLDOWN_MS);
  tokenDownUntil.set(token, Date.now() + wait);
}

/** Never log a token: name it by its slot. */
function tokenLabel(token: string): string {
  return getMetaTokens().indexOf(token) === 0 ? "primary" : "backup";
}

/**
 * Tokens to try for a call, healthy ones first. Failover only applies to the
 * shared system tokens: any other token (tests, one-off probes) is used alone.
 */
function failoverOrder(accessToken: string): string[] {
  const shared = getMetaTokens();
  if (shared.length < 2 || !shared.includes(accessToken)) return [accessToken];
  const now = Date.now();
  const isDown = (t: string) => (tokenDownUntil.get(t) ?? 0) > now;
  return [...shared].sort((a, b) => Number(isDown(a)) - Number(isDown(b)));
}

async function metaFetch<T>(
  path: string,
  accessToken: string,
  params: Record<string, string> = {},
): Promise<T> {
  const targetFor = (token: string) => {
    const url = new URL(`${META_API_BASE}${path}`);
    url.searchParams.set("access_token", token);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return url.toString();
  };
  const tokens = failoverOrder(accessToken);
  let tokenIdx = 0;

  let lastError: MetaApiError | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const token = tokens[tokenIdx];
    const result = await withMetaSlot(() => metaRequestOnce<T>(targetFor(token), path));
    if (result.ok) return result.value;
    lastError = result.error;
    // A dead token (190) or a throttled app cannot recover within our backoff:
    // move to the other app's token right away, with a fresh attempt budget.
    const kind = result.error.kind;
    if ((kind === "auth" || kind === "rate_limit") && tokenIdx < tokens.length - 1) {
      markTokenDown(token, result.retryAfterMs);
      console.warn(`[meta-api] ${path} ${result.error.describe()} on ${tokenLabel(token)} token → failover to ${tokenLabel(tokens[tokenIdx + 1])}`);
      tokenIdx++;
      attempt = 0;
      continue;
    }
    // Meta announcing minutes of lockout (x-business-use-case-usage): retrying
    // within our 30 s backoff cannot succeed and only burns more quota.
    const lockedOut = (result.retryAfterMs ?? 0) > MAX_BACKOFF_MS;
    const last = attempt === MAX_ATTEMPTS || !result.error.retryable || lockedOut;
    console.warn(`[meta-api] ${path} attempt ${attempt}/${MAX_ATTEMPTS} ${result.error.describe()}${last ? "" : " → retry"}`);
    if (last) break;
    const base = retryBaseMs();
    const backoff = base * 2 ** (attempt - 1) + Math.random() * base * 0.5;
    const wait = Math.min(Math.max(backoff, result.retryAfterMs ?? 0), MAX_BACKOFF_MS);
    await sleep(wait);
  }
  throw lastError ?? new MetaApiError({ message: "Meta API unreachable", httpStatus: 0, path });
}

/**
 * Public raw GET on the Graph API (limiter + retry + typed errors). Use this
 * instead of `fetch(graph.facebook.com/...)` anywhere in the app.
 */
export function metaGraphGet<T>(
  path: string,
  accessToken: string,
  params: Record<string, string> = {},
): Promise<T> {
  return metaFetch<T>(path, accessToken, params);
}

/**
 * GET the same fields on several nodes, one request per id with bounded
 * concurrency. Replaces the multi-ID `/?ids=a,b` form, removed by Meta on
 * 2026-10-27 for every Graph version. Ids that fail are left out of the map.
 */
export async function metaGraphGetEach<T>(
  ids: string[],
  accessToken: string,
  params: Record<string, string> = {},
  concurrency = 8,
): Promise<Map<string, T>> {
  const out = new Map<string, T>();
  const queue = Array.from(new Set(ids.filter(Boolean)));
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      try { out.set(id, await metaFetch<T>(`/${id}`, accessToken, params)); } catch { /* skip this id */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return out;
}

// ── Writes (routines) ────────────────────────────────────────────────────────
//
// Contract, different from the reads above on purpose:
// - the token travels in the POST body (or in the Authorization header for the
//   re-reads), never in the URL;
// - ONE request per token: no retry, no backoff. A POST that timed out, lost
//   the network or came back 5xx may have been applied: its outcome is unknown
//   and it is reported as `MetaWriteUncertainError`, never sent again;
// - failover to the backup token only when Meta REFUSED the request (4xx with
//   an auth or rate-limit error): nothing was created by that request;
// - closed list of targets and of fields. `status=PAUSED` is written here, not
//   by the caller: there is no way to ask for another status, a budget or a bid.

const WRITE_TIMEOUT_MS = 45_000;
const READ_ONCE_TIMEOUT_MS = 15_000;

/**
 * The only writes the application knows: a creative, a paused ad, pausing an
 * ad, a video of the account's library (POST /act_X/advideos with a public
 * `file_url` Meta downloads itself: the application never sends bytes) and an
 * image of the library (POST /act_X/adimages with a public `url`, same rule:
 * Meta downloads it and answers its hash, which a dynamic creative needs).
 */
export type MetaWriteTarget =
  | { kind: "adcreative"; accountId: string }
  | { kind: "ad"; accountId: string }
  | { kind: "advideo"; accountId: string }
  | { kind: "adimage"; accountId: string }
  | { kind: "pause_ad"; adId: string };

const WRITE_FIELDS: Record<MetaWriteTarget["kind"], readonly string[]> = {
  // object_story_spec always (the Page lives there, with or without an asset feed); asset_feed_spec only for a dynamic creative.
  adcreative: ["name", "object_story_spec", "asset_feed_spec"],
  ad: ["name", "adset_id", "creative"],
  advideo: ["file_url", "name"],
  adimage: ["url"],
  pause_ad: [],
};
/** Fields of the closed list a write may leave out (every other allowed field is required). */
const WRITE_OPTIONAL: ReadonlySet<string> = new Set(["adcreative:asset_feed_spec"]);
/** Targets that can deliver: they are written PAUSED. A creative, a video and an image have no delivery status. */
const DELIVERABLE: ReadonlySet<MetaWriteTarget["kind"]> = new Set(["ad", "pause_ad"]);
const EDGE: Record<Exclude<MetaWriteTarget["kind"], "pause_ad">, string> = { ad: "ads", adcreative: "adcreatives", advideo: "advideos", adimage: "adimages" };

/** The write may or may not have been applied (timeout, network, 5xx). Never retry it blindly. */
export class MetaWriteUncertainError extends Error {
  readonly name = "MetaWriteUncertainError";
  /** Graph path of the write (no token). */
  path: string;
  constructor(path: string, reason: string) {
    super(`Issue inconnue pour l'écriture ${path} : ${reason}`);
    this.path = path;
  }
}

export function isMetaWriteUncertain(err: unknown): err is MetaWriteUncertainError {
  return err instanceof MetaWriteUncertainError || (!!err && typeof err === "object" && (err as { name?: string }).name === "MetaWriteUncertainError");
}

/** Log line of a write or of its checks: Meta may echo a parameter, a token is never printed. */
function describeSafely(error: MetaApiError): string {
  let text = error.describe();
  for (const token of getMetaTokens()) text = text.split(token).join("[token]");
  return text.replace(/access_token=[^\s&"']+/gi, "access_token=[masked]").slice(0, 400);
}

function writePath(target: MetaWriteTarget): string {
  if (target.kind === "pause_ad") {
    if (!/^\d{5,25}$/.test(target.adId)) throw new Error("Écriture refusée : identifiant de publicité invalide");
    return `/${target.adId}`;
  }
  // The one rule for an ad account id, shared with the creation of the routine (lib/routines/accounts.ts).
  const id = metaAccountDigits(target.accountId);
  if (!id) throw new Error("Écriture refusée : identifiant de compte invalide");
  return `/act_${id}/${EDGE[target.kind]}`;
}

/** Meta answered and refused: nothing was applied. Anything else is an unknown outcome. */
function refusedByMeta(error: MetaApiError): boolean {
  return error.httpStatus >= 200 && error.httpStatus < 500;
}

/**
 * One POST per token (the write contract above): an unknown outcome is thrown
 * as MetaWriteUncertainError and never sent again; a refusal for auth or quota
 * moves to the backup token; any other refusal is thrown as it is.
 */
async function postOnceWithFailover<T>(path: string, accessToken: string, bodyFor: (token: string) => URLSearchParams, what: string): Promise<T> {
  const tokens = failoverOrder(accessToken);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const result = await withMetaSlot(() =>
      metaRequestOnce<T>(`${META_API_BASE}${path}`, path, { method: "POST", body: bodyFor(token) }, WRITE_TIMEOUT_MS));
    if (result.ok) return result.value;
    const error = result.error;
    if (!refusedByMeta(error)) {
      console.warn(`[meta-api] POST ${path} (${what}) outcome unknown ${describeSafely(error)} → no retry`);
      throw new MetaWriteUncertainError(path, error.httpStatus === 0 ? error.message : `HTTP ${error.httpStatus}`);
    }
    if ((error.kind === "auth" || error.kind === "rate_limit") && i < tokens.length - 1) {
      markTokenDown(token, result.retryAfterMs);
      console.warn(`[meta-api] POST ${path} ${describeSafely(error)} on ${tokenLabel(token)} token → failover to ${tokenLabel(tokens[i + 1])}`);
      continue;
    }
    console.warn(`[meta-api] POST ${path} (${what}) refused ${describeSafely(error)}`);
    throw error;
  }
  throw new MetaApiError({ message: "META_SYSTEM_TOKEN is not configured", httpStatus: 0, path });
}

/**
 * POST on the Graph API for the routines (lib/meta-write.ts is the only
 * caller). Requires the WriteGuard of a live run. See the contract above.
 */
export async function metaGraphPost<T>(
  guard: WriteGuard,
  target: MetaWriteTarget,
  accessToken: string,
  fields: Record<string, string> = {},
): Promise<T> {
  assertWriteGuard(guard);
  const path = writePath(target);
  const allowed = WRITE_FIELDS[target.kind];
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed.includes(key)) throw new Error(`Écriture refusée : champ « ${key} » non autorisé pour ${target.kind}`);
    if (typeof value !== "string") throw new Error(`Écriture refusée : champ « ${key} » invalide`);
  }
  for (const key of allowed) {
    if (!fields[key] && !WRITE_OPTIONAL.has(`${target.kind}:${key}`)) throw new Error(`Écriture refusée : champ « ${key} » manquant pour ${target.kind}`);
  }
  const bodyFor = (token: string) => {
    const body = new URLSearchParams();
    for (const key of allowed) if (fields[key]) body.set(key, fields[key]);
    // A creative and a video have no delivery status; everything that can deliver is paused.
    if (DELIVERABLE.has(target.kind)) body.set("status", "PAUSED");
    body.set("access_token", token);
    return body;
  };

  return postOnceWithFailover<T>(path, accessToken, bodyFor, target.kind);
}

// ── Writes (Pilotage) ───────────────────────────────────────────────────────
//
// Same contract as metaGraphPost: one request per token, an unknown outcome is
// never sent again, failover only on a refusal. One field of one existing
// object per request, from a closed list; the value is checked here again.

/** Fields Pilotage may write, and what each accepts. */
const UPDATE_FIELDS: Record<string, (value: string) => boolean> = {
  status: (v) => v === "ACTIVE" || v === "PAUSED" || v === "DELETED",
  daily_budget: (v) => /^[1-9]\d{0,12}$/.test(v),
  lifetime_budget: (v) => /^[1-9]\d{0,12}$/.test(v),
  bid_amount: (v) => /^[1-9]\d{0,12}$/.test(v),
  spend_cap: (v) => /^[1-9]\d{0,12}$/.test(v),
  end_time: (v) => !Number.isNaN(Date.parse(v)),
  stop_time: (v) => !Number.isNaN(Date.parse(v)),
  start_time: (v) => !Number.isNaN(Date.parse(v)),
  name: (v) => v.trim().length > 0 && v.length <= 400,
  bid_strategy: (v) => ["LOWEST_COST_WITHOUT_CAP", "LOWEST_COST_WITH_BID_CAP", "COST_CAP", "LOWEST_COST_WITH_MIN_ROAS"].includes(v),
  // {"roas_average_floor": 10000} = a floor of 1.0×, as Meta counts it (×10 000).
  bid_constraints: (v) => /^\{"roas_average_floor":[1-9]\d{0,7}\}$/.test(v),
  // The whole targeting spec of an ad set, checked by lib/pilot/targeting.ts before the preview; here: a JSON object of a sane size.
  creative: (v) => /^\{"creative_id":"\d{5,25}"\}$/.test(v),
  targeting: (v) => { if (v.length > 30_000) return false; try { const t = JSON.parse(v); return !!t && typeof t === "object" && !Array.isArray(t) && !!t.geo_locations; } catch { return false; } },
};

/** What a copy (POST /{id}/copies) may carry. */
const COPY_FIELDS: Record<string, (value: string) => boolean> = {
  deep_copy: (v) => v === "true" || v === "false",
  status_option: (v) => v === "PAUSED",
  rename_options: (v) => /^\{"rename_strategy":"(DEEP_RENAME|ONLY_TOP_LEVEL_RENAME)","rename_suffix":"[^"\\]{1,80}"\}$/.test(v),
};

/**
 * POST /{objectId} with several fields at once (a strategy and its cap are one
 * write for Meta). Every field goes through the same check as metaGraphUpdate.
 */
export async function metaGraphUpdateFields(
  guard: WriteGuard,
  objectId: string,
  fields: Record<string, string>,
  accessToken: string,
): Promise<{ success?: boolean }> {
  assertWriteGuard(guard);
  if (!/^\d{5,25}$/.test(objectId)) throw new Error("Écriture refusée : identifiant d'objet invalide");
  const entries = Object.entries(fields);
  if (!entries.length || entries.length > 3) throw new Error("Écriture refusée : nombre de champs invalide");
  for (const [field, value] of entries) {
    const check = Object.prototype.hasOwnProperty.call(UPDATE_FIELDS, field) ? UPDATE_FIELDS[field] : null;
    if (!check) throw new Error(`Écriture refusée : champ « ${field} » non autorisé`);
    if (typeof value !== "string" || !check(value)) throw new Error(`Écriture refusée : valeur invalide pour « ${field} »`);
  }
  const bodyFor = (token: string) => {
    const body = new URLSearchParams();
    for (const [field, value] of entries) body.set(field, value);
    body.set("access_token", token);
    return body;
  };
  return postOnceWithFailover<{ success?: boolean }>(`/${objectId}`, accessToken, bodyFor, entries.map(([f]) => f).join("+"));
}

/**
 * POST /{objectId}/copies: a copy of a campaign, an ad set or an ad, always
 * PAUSED, under a new name. Meta answers with the ids of what it created.
 */
export async function metaGraphCopy(
  guard: WriteGuard,
  objectId: string,
  fields: Record<string, string>,
  accessToken: string,
): Promise<{ copied_campaign_id?: string; copied_adset_id?: string; copied_ad_id?: string; ad_object_ids?: Array<{ ad_object_type?: string; source_id?: string; copied_id?: string }> }> {
  assertWriteGuard(guard);
  if (!/^\d{5,25}$/.test(objectId)) throw new Error("Écriture refusée : identifiant d'objet invalide");
  for (const [field, value] of Object.entries(fields)) {
    const check = Object.prototype.hasOwnProperty.call(COPY_FIELDS, field) ? COPY_FIELDS[field] : null;
    if (!check) throw new Error(`Écriture refusée : paramètre de copie « ${field} » non autorisé`);
    if (typeof value !== "string" || !check(value)) throw new Error(`Écriture refusée : valeur invalide pour « ${field} »`);
  }
  if (fields.status_option !== "PAUSED") throw new Error("Écriture refusée : une copie est toujours créée en pause");
  const bodyFor = (token: string) => {
    const body = new URLSearchParams();
    for (const [field, value] of Object.entries(fields)) body.set(field, value);
    body.set("access_token", token);
    return body;
  };
  return postOnceWithFailover(`/${objectId}/copies`, accessToken, bodyFor, "copy");
}

/**
 * POST /{objectId} with one field (Pilotage, lib/pilot/meta.ts). Requires the
 * WriteGuard of the action being executed.
 */
export async function metaGraphUpdate(
  guard: WriteGuard,
  objectId: string,
  field: string,
  value: string,
  accessToken: string,
): Promise<{ success?: boolean }> {
  assertWriteGuard(guard);
  if (!/^\d{5,25}$/.test(objectId)) throw new Error("Écriture refusée : identifiant d'objet invalide");
  const check = Object.prototype.hasOwnProperty.call(UPDATE_FIELDS, field) ? UPDATE_FIELDS[field] : null;
  if (!check) throw new Error(`Écriture refusée : champ « ${field} » non autorisé`);
  if (typeof value !== "string" || !check(value)) throw new Error(`Écriture refusée : valeur invalide pour « ${field} »`);
  const bodyFor = (token: string) => {
    const body = new URLSearchParams();
    body.set(field, value);
    body.set("access_token", token);
    return body;
  };
  return postOnceWithFailover<{ success?: boolean }>(`/${objectId}`, accessToken, bodyFor, field);
}

/** Every page of a Graph list (limiter + retry), up to `max` rows. */
export function metaGraphGetAll<T>(path: string, accessToken: string, params: Record<string, string>, max: number = META_DEFAULT_MAX): Promise<Paged<T>> {
  return metaFetchAll<T>(path, accessToken, params, max);
}

/**
 * GET for the checks around a write (re-read of an ad set, of a created ad):
 * token in the Authorization header, one request per token, short timeout.
 * The answer is wanted now or not at all, so no backoff.
 */
export async function metaGraphGetOnce<T>(
  path: string,
  accessToken: string,
  params: Record<string, string> = {},
): Promise<T> {
  if (!/^\/[A-Za-z0-9_]+(\/[a-z_]+)?$/.test(path)) throw new Error("Lecture refusée : chemin invalide");
  const url = new URL(`${META_API_BASE}${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (k === "access_token") throw new Error("Lecture refusée : le jeton ne va pas dans l'adresse");
    url.searchParams.set(k, v);
  }
  const tokens = failoverOrder(accessToken);
  let lastError: MetaApiError | null = null;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const result = await withMetaSlot(() =>
      metaRequestOnce<T>(url.toString(), path, { headers: { Authorization: `Bearer ${token}` } }, READ_ONCE_TIMEOUT_MS));
    if (result.ok) return result.value;
    lastError = result.error;
    if ((result.error.kind === "auth" || result.error.kind === "rate_limit") && refusedByMeta(result.error) && i < tokens.length - 1) {
      markTokenDown(token, result.retryAfterMs);
      console.warn(`[meta-api] ${path} ${describeSafely(result.error)} on ${tokenLabel(token)} token → failover to ${tokenLabel(tokens[i + 1])}`);
      continue;
    }
    break;
  }
  throw lastError ?? new MetaApiError({ message: "Meta API unreachable", httpStatus: 0, path });
}

/** Follows Graph API cursor paging until `max` rows or no next page. */
async function metaFetchAll<T>(
  path: string,
  accessToken: string,
  params: Record<string, string>,
  max: number,
): Promise<Paged<T>> {
  const MAX_PAGES = 200;
  const out: T[] = [];
  let after: string | undefined;
  let truncated = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await metaFetch<{ data?: T[]; paging?: { cursors?: { after?: string }; next?: string } }>(
      path,
      accessToken,
      after ? { ...params, after } : params,
    );
    out.push(...(Array.isArray(data.data) ? data.data : []));
    const nextCursor = data.paging?.next ? data.paging.cursors?.after : undefined;
    if (!nextCursor) break;
    if (out.length >= max) {
      truncated = true;
      break;
    }
    after = nextCursor;
    if (page === MAX_PAGES - 1) truncated = true;
  }
  if (out.length > max) truncated = true;
  return { data: out.slice(0, max), truncated };
}

const actId = (adAccountId: string) => (adAccountId.startsWith("act_") ? adAccountId : `act_${adAccountId}`);

/** Common params for every /insights call. */
const INSIGHTS_COMMON: Record<string, string> = { use_unified_attribution_setting: "true" };

function todayUtc(): string {
  return new Date().toISOString().split("T")[0];
}
function daysAgoUtc(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().split("T")[0];
}

// ── Account profile ──────────────────────────────────────────────────────────

export interface MetaAccountProfile {
  id: string;
  name: string;
  currency: string;
  timezone_name: string;
  timezone_offset_hours_utc: number;
}

/** GET /act_X?fields=name,currency,timezone_name,timezone_offset_hours_utc */
export async function getAccountProfile(accessToken: string, adAccountId: string): Promise<MetaAccountProfile> {
  const id = actId(adAccountId);
  const data = await metaFetch<{
    id?: string; name?: string; currency?: string; timezone_name?: string; timezone_offset_hours_utc?: number;
  }>(`/${id}`, accessToken, { fields: "name,currency,timezone_name,timezone_offset_hours_utc" });
  return {
    id: data.id ?? id,
    name: data.name ?? id,
    currency: data.currency ?? "",
    timezone_name: data.timezone_name ?? "",
    timezone_offset_hours_utc: typeof data.timezone_offset_hours_utc === "number" ? data.timezone_offset_hours_utc : 0,
  };
}

// ── Campaigns / accounts / ads (lists) ───────────────────────────────────────

export async function getCampaignsPaged(
  accessToken: string,
  adAccountId: string,
  opts: PagedOptions = {},
): Promise<Paged<MetaCampaign>> {
  return metaFetchAll<MetaCampaign>(`/${actId(adAccountId)}/campaigns`, accessToken, {
    fields: "id,name,status,objective",
    limit: "500",
  }, opts.max ?? META_DEFAULT_MAX);
}

/** List campaigns for an ad account (fully paginated; `_limit` kept for signature compat). */
export async function getCampaigns(
  accessToken: string,
  adAccountId: string,
  _limit = 100,
): Promise<MetaCampaign[]> {
  void _limit;
  return (await getCampaignsPaged(accessToken, adAccountId)).data;
}

export async function getAdAccountsPaged(
  accessToken: string,
  opts: PagedOptions = {},
): Promise<Paged<MetaAdAccount>> {
  return metaFetchAll<MetaAdAccount>("/me/adaccounts", accessToken, {
    fields: "id,name,currency,spend_cap",
    limit: "500",
  }, opts.max ?? META_DEFAULT_MAX);
}

/** List ad accounts accessible to the token (fully paginated). */
export async function getAdAccounts(accessToken: string): Promise<MetaAdAccount[]> {
  return (await getAdAccountsPaged(accessToken)).data;
}

const ADS_BASIC_FIELDS =
  "id,name,status,creative{id,thumbnail_url,image_url,video_id,object_type,effective_object_story_id,image_hash}";

/** A handful of ads: also where their video is (adVideoId). */
const ADS_BY_ID_FIELDS =
  "id,name,status,creative{id,thumbnail_url,image_url,video_id,object_type,effective_object_story_id,image_hash,asset_feed_spec{videos},object_story_spec{video_data{video_id}}}";

export async function getAdsPaged(
  accessToken: string,
  adAccountId: string,
  opts: PagedOptions = {},
): Promise<Paged<MetaAd>> {
  return metaFetchAll<MetaAd>(`/${actId(adAccountId)}/ads`, accessToken, {
    fields: ADS_BASIC_FIELDS,
    limit: "200",
  }, opts.max ?? META_DEFAULT_MAX);
}

/**
 * The given ads of an account, with their creative — for a screen that shows a
 * few dozen ads of a period. Reading the whole ad list instead (getAdsPaged)
 * takes over a minute on an account with thousands of ads and is cut at 5000.
 */
export async function getAdsByIds(accessToken: string, adAccountId: string, adIds: string[]): Promise<MetaAd[]> {
  const ids = [...new Set(adIds.filter((id) => /^\d+$/.test(id)))];
  const out: MetaAd[] = [];
  const CHUNK = 50;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const page = await metaFetchAll<MetaAd>(`/${actId(adAccountId)}/ads`, accessToken, {
      fields: ADS_BY_ID_FIELDS,
      filtering: JSON.stringify([{ field: "id", operator: "IN", value: chunk }]),
      limit: "100",
    }, chunk.length);
    out.push(...page.data);
  }
  return out;
}

/** Get ads for an account with creative info (fully paginated; `_limit` kept for signature compat). */
export async function getAds(
  accessToken: string,
  adAccountId: string,
  _limit = 50,
): Promise<MetaAd[]> {
  void _limit;
  return (await getAdsPaged(accessToken, adAccountId)).data;
}

const ADS_FULL_FIELDS = [
  "id", "name", "status", "effective_status", "created_time", "updated_time",
  "adset{id,name}", "campaign{id,name}",
  "creative{id,thumbnail_url,image_url,video_id,object_type,image_hash,body,title,"
    + "object_story_spec{link_data{link,message,name,description,call_to_action},video_data{link_description,title,message,call_to_action}},"
    + "asset_feed_spec{bodies,titles,descriptions,link_urls}}",
].join(",");

/** All ads with creative copy, landing URL, adset/campaign names and dates — with `truncated`. */
export async function getAdsFullPaged(
  accessToken: string,
  adAccountId: string,
  opts: PagedOptions = {},
): Promise<Paged<MetaAd>> {
  return metaFetchAll<MetaAd>(`/${actId(adAccountId)}/ads`, accessToken, {
    fields: ADS_FULL_FIELDS,
    limit: "200",
  }, opts.max ?? META_DEFAULT_MAX);
}

/** All ads of an account with creative copy, landing URL, adset/campaign names and dates (paged). */
export async function getAdsFull(
  accessToken: string,
  adAccountId: string,
  max = META_DEFAULT_MAX,
): Promise<MetaAd[]> {
  return (await getAdsFullPaged(accessToken, adAccountId, { max })).data;
}

// ── Ad-level insights ────────────────────────────────────────────────────────

const AD_INSIGHT_FIELDS = [
  "ad_id", "ad_name", "adset_id", "adset_name", "campaign_id", "campaign_name",
  "spend", "impressions", "reach", "frequency", "clicks", "inline_link_clicks", "ctr", "cpc", "cpm",
  "account_currency",
  "actions", "action_values", "purchase_roas", "cost_per_action_type",
  "video_play_actions", "video_thruplay_watched_actions",
  "video_p25_watched_actions", "video_p50_watched_actions", "video_p75_watched_actions", "video_p100_watched_actions",
].join(",");

/** Ad-level insights for a period, paged, with `truncated`. No timeRange → last_30d. */
export async function getAdInsightsPaged(
  accessToken: string,
  adAccountId: string,
  timeRange?: { since: string; until: string },
  opts: PagedOptions = {},
): Promise<Paged<MetaCreativeInsight>> {
  const params: Record<string, string> = {
    ...INSIGHTS_COMMON,
    fields: AD_INSIGHT_FIELDS,
    level: "ad",
    limit: "500",
    ...windowsParam(opts),
  };
  if (timeRange) params.time_range = JSON.stringify({ since: timeRange.since, until: timeRange.until });
  else params.date_preset = "last_30d";
  return metaFetchAll<MetaCreativeInsight>(`/${actId(adAccountId)}/insights`, accessToken, params, opts.max ?? META_DEFAULT_MAX);
}

/** Get insights (metrics) for ads — last 30 days by default (fully paginated; `_limit` kept for compat). */
export async function getAdInsights(
  accessToken: string,
  adAccountId: string,
  timeRange?: { since: string; until: string },
  _limit = 50,
): Promise<MetaCreativeInsight[]> {
  void _limit;
  return (await getAdInsightsPaged(accessToken, adAccountId, timeRange)).data;
}

/** Ad-level insights for a period, paged (no 50-row truncation). */
export async function getAdInsightsAll(
  accessToken: string,
  adAccountId: string,
  timeRange: { since: string; until: string },
  max = META_DEFAULT_MAX,
): Promise<MetaCreativeInsight[]> {
  return (await getAdInsightsPaged(accessToken, adAccountId, timeRange, { max })).data;
}

/** Get day-by-day insights for a specific ad (for sparklines). */
export async function getAdDailyInsights(
  accessToken: string,
  adId: string,
  days = 7,
): Promise<MetaCreativeInsight[]> {
  const timeRange = JSON.stringify({ since: daysAgoUtc(days), until: todayUtc() });
  const res = await metaFetchAll<MetaCreativeInsight>(`/${adId}/insights`, accessToken, {
    ...INSIGHTS_COMMON,
    fields: "spend,impressions,clicks,ctr,actions,cost_per_action_type",
    time_increment: "1",
    time_range: timeRange,
    limit: "500",
  }, 1000);
  return res.data;
}

/** Daily ad-level rows for a period, with `truncated`. */
export async function getAdDailyInsightsBatchPaged(
  accessToken: string,
  adAccountId: string,
  timeRange: { since: string; until: string },
  opts: PagedOptions = {},
): Promise<Paged<MetaCreativeInsight>> {
  return metaFetchAll<MetaCreativeInsight>(`/${actId(adAccountId)}/insights`, accessToken, {
    ...INSIGHTS_COMMON,
    fields: "ad_id,spend,impressions,clicks,ctr,actions,action_values,purchase_roas,cost_per_action_type",
    level: "ad",
    time_increment: "1",
    limit: "500",
    time_range: JSON.stringify(timeRange),
  }, opts.max ?? 10000);
}

/**
 * Daily ad-level rows with the FULL field set (reach, link clicks, actions and
 * values, every video quartile) for the creative warehouse (lib/ads-warehouse).
 * One paged call per account and window; `truncated` when the cap is hit.
 */
export const AD_DAILY_RICH_FIELDS = [
  "ad_id", "ad_name", "adset_id", "adset_name", "campaign_id", "campaign_name",
  "spend", "impressions", "reach", "clicks", "inline_link_clicks", "account_currency",
  "actions", "action_values", "purchase_roas",
  "video_play_actions", "video_thruplay_watched_actions",
  "video_p25_watched_actions", "video_p50_watched_actions", "video_p75_watched_actions", "video_p100_watched_actions",
].join(",");

export interface MetaCreativeInsightRich extends MetaCreativeInsight {
  video_p100_watched_actions?: Array<{ action_type: string; value: string }>;
}

export async function getAdDailyInsightsRichPaged(
  accessToken: string,
  adAccountId: string,
  timeRange: { since: string; until: string },
  opts: PagedOptions = {},
): Promise<Paged<MetaCreativeInsightRich>> {
  return metaFetchAll<MetaCreativeInsightRich>(`/${actId(adAccountId)}/insights`, accessToken, {
    ...INSIGHTS_COMMON,
    fields: AD_DAILY_RICH_FIELDS,
    level: "ad",
    time_increment: "1",
    limit: "500",
    time_range: JSON.stringify(timeRange),
  }, opts.max ?? 20000);
}

/** The same daily fields at ACCOUNT level (one row per day): the account's real totals, whatever the campaign type. */
export async function getAccountDailyInsightsRich(
  accessToken: string,
  adAccountId: string,
  timeRange: { since: string; until: string },
): Promise<MetaCreativeInsightRich[]> {
  const res = await metaFetchAll<MetaCreativeInsightRich>(`/${actId(adAccountId)}/insights`, accessToken, {
    ...INSIGHTS_COMMON,
    fields: AD_DAILY_RICH_FIELDS.split(",").filter((f) => !/^(ad|adset|campaign)_/.test(f)).join(","),
    level: "account",
    time_increment: "1",
    limit: "500",
    time_range: JSON.stringify(timeRange),
  }, 1000);
  return res.data;
}

/** Daily ad-level rows for a period in ONE paged call (replaces the per-ad N+1). */
export async function getAdDailyInsightsBatch(
  accessToken: string,
  adAccountId: string,
  timeRange: { since: string; until: string },
  max = 10000,
): Promise<MetaCreativeInsight[]> {
  return (await getAdDailyInsightsBatchPaged(accessToken, adAccountId, timeRange, { max })).data;
}

// ── Video sources (best-effort media resolution, per-item failures logged) ───

/**
 * Batch-fetch video source URLs for a list of video IDs.
 * Returns a map of videoId → source URL.
 * Logs warnings for individual failures rather than silently swallowing them.
 */
export async function getVideoSources(
  accessToken: string,
  videoIds: string[]
): Promise<Map<string, string>> {
  const results = new Map<string, string>();
  if (videoIds.length === 0) return results;

  await Promise.allSettled(
    videoIds.map(async (videoId) => {
      try {
        // Primary: GET /{video_id}?fields=source,thumbnails
        const data = await metaFetch<{
          source?: string;
          thumbnails?: { data: Array<{ uri: string; is_preferred: boolean }> };
        }>(`/${videoId}`, accessToken, { fields: "source,thumbnails" });

        if (data.source) {
          results.set(videoId, data.source);
          return;
        }

        // Fallback: use the preferred thumbnail CDN URL as a last resort
        // (not a playable URL, but at least surfaced as a debugging signal)
        const preferred = data.thumbnails?.data?.find((t) => t.is_preferred);
        if (preferred?.uri) {
          console.warn(
            `[meta-api] video ${videoId}: no source URL returned, falling back to thumbnail URI`
          );
          // We do NOT set this as the video source — a thumbnail is not playable.
          // The calling code should treat a missing videoUrl entry as "video unavailable".
        } else {
          console.warn(
            `[meta-api] video ${videoId}: GET /{video_id}?fields=source returned no source field`,
            JSON.stringify(data)
          );
        }
      } catch (err) {
        console.error(
          `[meta-api] video ${videoId}: failed to fetch source URL —`,
          err instanceof Error ? err.message : err
        );
      }
    })
  );

  return results;
}

/**
 * Fetch video source URLs via the adcreatives edge as a fallback.
 * Calls GET /{ad_id}/adcreatives?fields=video_data then resolves each video_id.
 * Returns a map of videoId → source URL.
 */
export async function getVideoSourcesViaAdCreatives(
  accessToken: string,
  adIds: string[]
): Promise<Map<string, string>> {
  const videoIdToSource = new Map<string, string>();
  if (adIds.length === 0) return videoIdToSource;

  // Step 1: collect video_ids from adcreatives edge
  const adIdToVideoId = new Map<string, string>();
  await Promise.allSettled(
    adIds.map(async (adId) => {
      try {
        const data = await metaFetch<{
          data: Array<{ video_data?: { video_id?: string } }>;
        }>(`/${adId}/adcreatives`, accessToken, { fields: "video_data" });
        const videoId = data.data?.[0]?.video_data?.video_id;
        if (videoId) {
          adIdToVideoId.set(adId, videoId);
        }
      } catch (err) {
        console.error(
          `[meta-api] ad ${adId}: failed to fetch adcreatives —`,
          err instanceof Error ? err.message : err
        );
      }
    })
  );

  // Step 2: deduplicate and fetch source for each unique video_id
  const uniqueVideoIds = [...new Set(adIdToVideoId.values())];
  const sourceMap = await getVideoSources(accessToken, uniqueVideoIds);

  for (const [, videoId] of adIdToVideoId) {
    const src = sourceMap.get(videoId);
    if (src) videoIdToSource.set(videoId, src);
  }

  return videoIdToSource;
}

// ── Account-level insights ───────────────────────────────────────────────────

/** Account-level aggregated insights over a window. Used for portfolio + alerts. */
export interface MetaAccountInsight {
  account_id: string;
  spend: string;
  impressions: string;
  clicks: string;
  ctr: string;
  cpm: string;
  reach?: string;
  frequency?: string;
  actions?: Array<{ action_type: string; value: string }>;
  action_values?: Array<{ action_type: string; value: string }>;
  purchase_roas?: Array<{ action_type: string; value: string }>;
  cost_per_action_type?: Array<{ action_type: string; value: string }>;
  /** Video views (3-second views are `actions` of type video_view). */
  video_thruplay_watched_actions?: Array<{ action_type: string; value: string }>;
  video_p25_watched_actions?: Array<{ action_type: string; value: string }>;
  video_p50_watched_actions?: Array<{ action_type: string; value: string }>;
  video_p75_watched_actions?: Array<{ action_type: string; value: string }>;
  video_p100_watched_actions?: Array<{ action_type: string; value: string }>;
  date_start: string;
  date_stop: string;
  /** ISO 4217 code from `account_currency` (undefined when Meta returned no row). */
  currency?: string;
  /** false when Meta returned `data: []` for the window → zero-filled row. */
  hasData?: boolean;
}

/** Video-view fields (accounts on a video-view objective): ThruPlay and the quartiles. */
const VIDEO_INSIGHT_FIELDS = [
  "video_thruplay_watched_actions",
  "video_p25_watched_actions",
  "video_p50_watched_actions",
  "video_p75_watched_actions",
  "video_p100_watched_actions",
];

const ACCOUNT_INSIGHT_FIELDS = [
  "account_currency",
  "spend",
  "impressions",
  "clicks",
  "ctr",
  "cpm",
  "reach",
  "frequency",
  "actions",
  "action_values",
  "purchase_roas",
  "cost_per_action_type",
  ...VIDEO_INSIGHT_FIELDS,
].join(",");

type RawAccountInsight = Omit<MetaAccountInsight, "account_id" | "currency" | "hasData"> & {
  account_id?: string;
  account_currency?: string;
};

function normalizeAccountRow(row: RawAccountInsight, accountId: string): MetaAccountInsight {
  const { account_currency, ...rest } = row;
  return { ...rest, account_id: accountId, currency: account_currency, hasData: true };
}

/** Zero-filled row for a window with no delivery — NOT an error. */
export function emptyAccountInsight(
  accountId: string,
  range: { since: string; until: string },
  currency?: string,
): MetaAccountInsight {
  return {
    account_id: actId(accountId),
    spend: "0",
    impressions: "0",
    clicks: "0",
    ctr: "0",
    cpm: "0",
    reach: "0",
    frequency: "0",
    actions: [],
    action_values: [],
    purchase_roas: [],
    cost_per_action_type: [],
    date_start: range.since,
    date_stop: range.until,
    currency,
    hasData: false,
  };
}

/**
 * Account-level insights for a window. Never returns null: errors propagate
 * (typed `MetaApiError`), "no data" yields a zero-filled row (`hasData: false`).
 */
export async function getAccountInsights(
  accessToken: string,
  adAccountId: string,
  timeRange?: { since: string; until: string },
): Promise<MetaAccountInsight> {
  const accountId = actId(adAccountId);
  const params: Record<string, string> = {
    ...INSIGHTS_COMMON,
    fields: ACCOUNT_INSIGHT_FIELDS,
    level: "account",
    limit: "1",
  };
  const effectiveRange = timeRange ?? { since: daysAgoUtc(30), until: todayUtc() };
  if (timeRange) params.time_range = JSON.stringify(timeRange);
  else params.date_preset = "last_30d";

  const data = await metaFetch<{ data?: RawAccountInsight[] }>(`/${accountId}/insights`, accessToken, params);
  const row = Array.isArray(data.data) ? data.data[0] : undefined;
  if (!row) return emptyAccountInsight(accountId, effectiveRange);
  return normalizeAccountRow(row, accountId);
}

export interface MetaCampaignInsight extends MetaAccountInsight {
  campaign_id?: string;
  campaign_name?: string;
}

const CAMPAIGN_INSIGHT_FIELDS = [
  "campaign_id",
  "campaign_name",
  "account_currency",
  "spend",
  "impressions",
  "clicks",
  "ctr",
  "actions",
  "action_values",
  "purchase_roas",
  "cost_per_action_type",
  ...VIDEO_INSIGHT_FIELDS,
].join(",");

/** Campaign-level insights, paged, with `truncated`. */
export async function getCampaignInsightsPaged(
  accessToken: string,
  adAccountId: string,
  timeRange: { since: string; until: string },
  opts: PagedOptions = {},
): Promise<Paged<MetaCampaignInsight>> {
  const accountId = actId(adAccountId);
  const res = await metaFetchAll<RawAccountInsight & { campaign_id?: string; campaign_name?: string }>(
    `/${accountId}/insights`,
    accessToken,
    {
      ...INSIGHTS_COMMON,
      fields: CAMPAIGN_INSIGHT_FIELDS,
      level: "campaign",
      time_range: JSON.stringify(timeRange),
      limit: "500",
      ...windowsParam(opts),
    },
    opts.max ?? META_DEFAULT_MAX,
  );
  return { data: res.data.map((r) => normalizeAccountRow(r, accountId)), truncated: res.truncated };
}

/** Campaign-level insights for an account (fully paginated; `_limit` kept for compat). */
export async function getCampaignInsights(
  accessToken: string,
  adAccountId: string,
  timeRange: { since: string; until: string },
  _limit = 25,
): Promise<MetaCampaignInsight[]> {
  void _limit;
  return (await getCampaignInsightsPaged(accessToken, adAccountId, timeRange)).data;
}

const DAILY_INSIGHT_FIELDS = [
  "account_currency",
  "spend",
  "impressions",
  "clicks",
  "ctr",
  "actions",
  "action_values",
  "purchase_roas",
  "cost_per_action_type",
  ...VIDEO_INSIGHT_FIELDS,
].join(",");

/** Day-by-day account-level insights, paged, with `truncated`. */
export async function getAccountDailyInsightsPaged(
  accessToken: string,
  adAccountId: string,
  timeRange: { since: string; until: string },
  opts: PagedOptions = {},
): Promise<Paged<MetaAccountInsight>> {
  const accountId = actId(adAccountId);
  const res = await metaFetchAll<RawAccountInsight>(`/${accountId}/insights`, accessToken, {
    ...INSIGHTS_COMMON,
    fields: DAILY_INSIGHT_FIELDS,
    level: "account",
    time_range: JSON.stringify(timeRange),
    time_increment: "1",
    limit: "500",
    ...windowsParam(opts),
  }, opts.max ?? META_DEFAULT_MAX);
  return { data: res.data.map((r) => normalizeAccountRow(r, accountId)), truncated: res.truncated };
}

/** Day-by-day account-level insights (for dashboard time series). */
export async function getAccountDailyInsights(
  accessToken: string,
  adAccountId: string,
  timeRange: { since: string; until: string },
): Promise<MetaAccountInsight[]> {
  return (await getAccountDailyInsightsPaged(accessToken, adAccountId, timeRange)).data;
}

export interface MetaBreakdownInsight {
  spend?: string;
  clicks?: string;
  actions?: Array<{ action_type: string; value: string }>;
  age?: string;
  gender?: string;
  device_platform?: string;
  country?: string;
  date_start?: string;
  date_stop?: string;
}

/** Account-level insights split by breakdown dimensions, paged, with `truncated`. */
export async function getAccountBreakdownInsightsPaged(
  accessToken: string,
  adAccountId: string,
  timeRange: { since: string; until: string },
  breakdowns: string,
  opts: PagedOptions = {},
): Promise<Paged<MetaBreakdownInsight>> {
  return metaFetchAll<MetaBreakdownInsight>(`/${actId(adAccountId)}/insights`, accessToken, {
    ...INSIGHTS_COMMON,
    fields: "spend,clicks,actions",
    level: "account",
    breakdowns,
    time_range: JSON.stringify(timeRange),
    limit: "500",
  }, opts.max ?? META_DEFAULT_MAX);
}

/** Account-level insights split by breakdown dimensions
 *  ("age,gender", "device_platform" or "country") — for dashboard widgets.
 *  Verified response shape: one row per dimension combo with string metrics
 *  and the breakdown keys at the top level (rows with 0 actions omit `actions`). */
export async function getAccountBreakdownInsights(
  accessToken: string,
  adAccountId: string,
  timeRange: { since: string; until: string },
  breakdowns: string,
): Promise<MetaBreakdownInsight[]> {
  return (await getAccountBreakdownInsightsPaged(accessToken, adAccountId, timeRange, breakdowns)).data;
}

/** Custom conversions of an account (id → name), for readable action labels. */
export async function getCustomConversionNames(
  accessToken: string,
  adAccountId: string,
): Promise<Record<string, string>> {
  const res = await metaFetchAll<{ id: string; name?: string }>(
    `/${actId(adAccountId)}/customconversions`,
    accessToken,
    { fields: "id,name", limit: "200" },
    1000,
  );
  const out: Record<string, string> = {};
  for (const c of res.data) if (c.id && c.name) out[c.id] = c.name;
  return out;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

export function getActionValue(
  actions: Array<{ action_type: string; value: string }> | undefined,
  type: string
): number {
  return parseFloat(actions?.find((a) => a.action_type === type)?.value ?? "0");
}

/**
 * Historical default average order value. It is NO LONGER applied implicitly:
 * `computeRevenue` only estimates `purchases × aov` when an AOV is explicitly
 * configured for the account (AccountSetting.aov). Kept exported for the
 * admin UI placeholder.
 */
export const DEFAULT_AOV = 20;

/** Purchase action types that carry a tracked monetary value, most canonical first. */
const PURCHASE_VALUE_TYPES = [
  "omni_purchase",
  "purchase",
  "offsite_conversion.fb_pixel_purchase",
  "onsite_web_purchase",
];

/**
 * Conversion event configured per account (AccountSetting.conversionEvent):
 * purchase | lead | complete_registration | custom:<action_type>
 */
export type ConversionEvent = "purchase" | "lead" | "complete_registration" | `custom:${string}`;

/** Ordered action_type candidates for a conversion event (first positive wins). */
export function conversionActionTypes(conversionEvent?: string | null): string[] {
  const ev = (conversionEvent ?? "purchase").trim() || "purchase";
  if (ev.startsWith("custom:")) {
    const t = ev.slice("custom:".length).trim();
    return t ? [t] : ["omni_purchase", "purchase"];
  }
  switch (ev) {
    case "lead":
      return ["lead", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead"];
    case "complete_registration":
      return ["complete_registration", "offsite_conversion.fb_pixel_complete_registration"];
    case "purchase":
    default:
      return ["omni_purchase", "purchase"];
  }
}

/** Number of conversions for the account's conversion event (default purchase). */
export function purchasesFor(
  insight: { actions?: Array<{ action_type: string; value: string }> },
  conversionEvent: string | null | undefined = "purchase",
): number {
  for (const type of conversionActionTypes(conversionEvent)) {
    const v = getActionValue(insight.actions, type);
    if (v > 0) return v;
  }
  return 0;
}

export interface RevenueResult {
  revenue: number;
  /** true when the value is `purchases × AOV` because the account tracks no purchase value */
  estimated: boolean;
  /**
   * true when revenue cannot be known: no tracked value, no purchase_roas AND
   * no AOV configured. `revenue` is then 0 — callers needing a number get 0,
   * callers that can display "n/a" should check this flag.
   */
  unavailable?: boolean;
}

/**
 * Single source of truth for Meta revenue.
 * Prefers the tracked purchase value (`action_values`), then Meta's own
 * `purchase_roas × spend`. Only when neither exists AND an AOV (> 0) is
 * explicitly configured does it estimate `conversions × aov` (flagged
 * `estimated`). Without an AOV the result is `{ revenue: 0, estimated: true,
 * unavailable: true }` — we never invent revenue with a default basket.
 *
 * `conversionEvent` is the account's configured conversion (purchase, lead,
 * complete_registration, custom:*). Hard-coding "purchase" here used to make a
 * lead-gen account report 0 € on the client dashboard while Analyse Ads, which
 * honoured the setting, reported the estimate — same client, same window, two
 * different numbers.
 */
export function computeRevenue(
  insight: Pick<MetaCreativeInsight, "actions" | "action_values" | "purchase_roas" | "spend">,
  aov?: number | null,
  conversionEvent?: string | null,
): RevenueResult {
  for (const type of PURCHASE_VALUE_TYPES) {
    const v = getActionValue(insight.action_values, type);
    if (v > 0) return { revenue: v, estimated: false };
  }
  const spend = parseFloat(insight.spend ?? "0") || 0;
  for (const type of PURCHASE_VALUE_TYPES) {
    const r = getActionValue(insight.purchase_roas, type);
    if (r > 0 && spend > 0) return { revenue: r * spend, estimated: false };
  }
  const conversions = purchasesFor(insight, conversionEvent ?? "purchase");
  if (typeof aov === "number" && Number.isFinite(aov) && aov > 0) {
    // 0 conversions under a configured AOV is a real 0, not an unknown.
    return { revenue: conversions * aov, estimated: true };
  }
  // No tracked value and no AOV: revenue is unknowable. Reporting a plain 0
  // here is what made dashboards show "0,00x" in red instead of "—".
  return { revenue: 0, estimated: true, unavailable: true };
}

/** ROAS from computeRevenue; 0 when spend is 0 or revenue is unavailable. */
export function computeRoas(
  insight: MetaCreativeInsight,
  aov?: number | null,
  conversionEvent?: string | null,
): number {
  const { revenue } = computeRevenue(insight, aov, conversionEvent);
  const spend = parseFloat(insight.spend);
  return spend > 0 ? Math.round((revenue / spend) * 100) / 100 : 0;
}

/**
 * Cost per conversion for the account's conversion event (default purchase):
 * Meta's `cost_per_action_type` when present, else spend / conversions.
 */
export function computeCpa(
  insight: Pick<MetaCreativeInsight, "actions" | "cost_per_action_type" | "spend">,
  conversionEvent: string | null | undefined = "purchase",
): number {
  for (const type of conversionActionTypes(conversionEvent)) {
    const cost = getActionValue(insight.cost_per_action_type, type);
    if (cost > 0) return Math.round(cost * 100) / 100;
  }
  const conversions = purchasesFor(insight, conversionEvent);
  const spend = parseFloat(insight.spend ?? "0") || 0;
  return conversions > 0 && spend > 0 ? Math.round((spend / conversions) * 100) / 100 : 0;
}

/** What « Hook » counts: 3-second views, or video starts (lib/hook-mode.ts holds the app's choice). */
export type HookMode = "views3s" | "starts";

/**
 * Hook rate, % of impressions. "views3s": the 3-second views (`video_view` in
 * `actions`). "starts": the video starts (`video_play_actions`, autoplay
 * included), around 85 % on any video.
 */
export function computeHookRate(insight: MetaCreativeInsight, mode: HookMode = "views3s"): number {
  const threeSecViews = mode === "starts" ? getActionValue(insight.video_play_actions, "video_view") : getActionValue(insight.actions, "video_view");
  const impressions = parseInt(insight.impressions, 10);
  return impressions > 0
    ? Math.round((threeSecViews / impressions) * 10000) / 100
    : 0;
}

/** 3-second views (`video_view` in `actions`) over impressions, %. */
export function computeThreeSecRate(insight: MetaCreativeInsight): number {
  const views = getActionValue(insight.actions, "video_view");
  const impressions = parseInt(insight.impressions, 10);
  return impressions > 0 ? Math.round((views / impressions) * 10000) / 100 : 0;
}

export function computeHoldRate(insight: MetaCreativeInsight): number {
  const thruplay = getActionValue(
    insight.video_thruplay_watched_actions,
    "video_view"
  );
  const impressions = parseInt(insight.impressions, 10);
  return impressions > 0
    ? Math.round((thruplay / impressions) * 10000) / 100
    : 0;
}

export function computeVideoDropoff(insight: MetaCreativeInsight): {
  p25: number;
  p50: number;
  p75: number;
  p100: number;
} {
  const impressions = parseInt(insight.impressions, 10);
  if (!impressions) return { p25: 0, p50: 0, p75: 0, p100: 0 };
  const p25 = getActionValue(insight.video_p25_watched_actions, "video_view");
  const p50 = getActionValue(insight.video_p50_watched_actions, "video_view");
  const p75 = getActionValue(insight.video_p75_watched_actions, "video_view");
  const p100 = getActionValue(insight.video_p100_watched_actions, "video_view");
  return {
    p25: Math.round((p25 / impressions) * 10000) / 100,
    p50: Math.round((p50 / impressions) * 10000) / 100,
    p75: Math.round((p75 / impressions) * 10000) / 100,
    p100: Math.round((p100 / impressions) * 10000) / 100,
  };
}
