/**
 * The memory of the Meta Ad Library readings (server/adlib.mjs). A reading
 * costs 15 to 20 seconds of the host's only Chromium: asking twice for the
 * same brand must not pay it twice, and a brand read this morning must show
 * at once. Pure (clock injected, no browser here), so the rules are tested
 * without Chromium:
 *
 *   - fresh for 1 hour, then served as is for up to 24 hours while a new
 *     reading runs behind;
 *   - the same search asked twice at once = one reading, shared;
 *   - one reading at a time, people waiting go before the refreshes behind;
 *   - bounded, the least recently asked leaves first;
 *   - an empty or failed reading never replaces a good one.
 */

export const FRESH_MS = 60 * 60_000;
export const STALE_MS = 24 * 60 * 60_000;
/** « Aucune pub » may be a hiccup of the page: believed for a short while only. */
export const EMPTY_MS = 10 * 60_000;
/** After a refresh that gave nothing, the good answer is kept and Meta left alone for a while. */
export const RETRY_MS = 5 * 60_000;
export const MAX_ENTRIES = 60;
/** Searches waiting for the one Chromium: beyond, better to say it than to time out. */
export const MAX_WAITING = 12;

const isEmpty = (v) => !v || !Array.isArray(v.ads) || v.ads.length === 0;

/** One job at a time; `urgent` jobs (someone is waiting) go before the background ones. */
export function createReadQueue({ maxWaiting = MAX_WAITING } = {}) {
  const urgent = [];
  const later = [];
  let running = false;
  const next = () => {
    if (running) return;
    const job = urgent.shift() ?? later.shift();
    if (!job) return;
    running = true;
    Promise.resolve().then(job.run).then(job.resolve, job.reject).finally(() => { running = false; next(); });
  };
  return {
    push(run, { background = false } = {}) {
      if (urgent.length + later.length >= maxWaiting) return { promise: Promise.reject(new Error("trop de recherches en attente, réessaie dans une minute")), hurry: () => undefined };
      const job = { run };
      const promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
      (background ? later : urgent).push(job);
      next();
      // Someone now waits for a reading that was queued as a refresh: it moves ahead.
      return { promise, hurry: () => { const i = later.indexOf(job); if (i >= 0) { later.splice(i, 1); urgent.push(job); } } };
    },
    waiting: () => urgent.length + later.length,
  };
}

export function createLibraryCache({ now = Date.now, queue = createReadQueue(), freshMs = FRESH_MS, staleMs = STALE_MS, emptyMs = EMPTY_MS, retryMs = RETRY_MS, maxEntries = MAX_ENTRIES, onError = () => undefined } = {}) {
  /** key → { value, at, retryAt } ; a Map keeps the insertion order, re-inserted on use = LRU. */
  const entries = new Map();
  /** key → { promise, hurry } */
  const inflight = new Map();

  const put = (key, entry) => {
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
  };
  const good = (key) => {
    const e = entries.get(key);
    if (!e) return null;
    if (now() - e.at >= (isEmpty(e.value) ? emptyMs : staleMs)) { entries.delete(key); return null; }
    return e;
  };
  const answer = (e, extra = {}) => ({ value: e.value, at: e.at, ageMs: Math.max(0, now() - e.at), cached: true, stale: !isEmpty(e.value) && now() - e.at >= freshMs, refreshing: false, ...extra });

  const read = (key, reader, background) => {
    const running = inflight.get(key);
    if (running) { if (!background) running.hurry(); return running.promise; }
    const job = queue.push(reader, { background });
    const promise = job.promise.then((value) => {
      const at = now();
      const kept = good(key);
      if (isEmpty(value) && kept && !isEmpty(kept.value)) { kept.retryAt = at + retryMs; return { value: kept.value, at: kept.at, kept: true }; }
      put(key, { value, at, retryAt: 0 });
      return { value, at, kept: false };
    }, (e) => {
      const kept = good(key);
      if (kept) kept.retryAt = now() + retryMs;
      throw e;
    }).finally(() => { inflight.delete(key); });
    inflight.set(key, { promise, hurry: job.hurry });
    return promise;
  };

  return {
    /**
     * The answer of a search. `force` (« Relancer ») reads again even when fresh;
     * a reading that fails gives back the last good answer (`failed`), or throws when there is none.
     */
    async get(key, reader, { force = false } = {}) {
      const hit = good(key);
      if (hit && !force) {
        put(key, hit);
        const out = answer(hit);
        if (out.stale && now() >= (hit.retryAt || 0)) {
          read(key, reader, true).catch(onError);
          out.refreshing = true;
        }
        return out;
      }
      try {
        const r = await read(key, reader, false);
        return { value: r.value, at: r.at, ageMs: Math.max(0, now() - r.at), cached: r.kept, stale: r.kept, refreshing: false, ...(r.kept ? { failed: true } : {}) };
      } catch (e) {
        const kept = good(key);
        if (!kept || isEmpty(kept.value)) throw e;
        return answer(kept, { failed: true });
      }
    },
    size: () => entries.size,
    has: (key) => !!good(key),
  };
}

const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** One key per search really made on Meta's page: how many ads are wanted and the brand filter are applied after. */
export const libraryKey = ({ q, country, active }) => `${country}|${active ? "a" : "all"}|${fold(q)}`;

/**
 * A keyword search also lists ads of other advertisers that only mention the
 * word: when the advertiser itself is there, its ads only (brandOnly);
 * otherwise everything, brand first.
 */
export function shapeLibraryAnswer(raw, { q, limit, brandOnly }) {
  const t = fold(q);
  const isBrand = (a) => { const p = fold(a.pageName); return !!p && (p.includes(t) || t.includes(p)); };
  const own = raw.ads.filter(isBrand);
  const ads = (brandOnly && own.length ? own : [...own, ...raw.ads.filter((a) => !isBrand(a))]).slice(0, Math.min(60, Math.max(1, limit)));
  return { ads, total: raw.total ?? null, brandAds: own.length, brandOnly: !!brandOnly && own.length > 0 };
}
