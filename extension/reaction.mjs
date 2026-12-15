/**
 * After an action, wait for the page to REACT, not for a delay decided in
 * advance: one function for the person's tab (driver.mjs) and for the spare
 * Chromium of the relay (server/browser.mjs). No browser here: `sample` says
 * what the page script counted since the action (page.mjs mark / sample), the
 * clock is given, so the waiting is tested without waiting.
 *
 *   nothing moved after `first` ms      → the action had no visible effect: go on
 *   it moved, then nothing for `quiet`  → it has reacted: go on
 *   it never calms down                 → `cap` ms, never more
 *   another page is loading             → the loading has its own limit (`load`), then the new page settles
 */
export const PACE = Object.freeze({ first: 250, quiet: 80, cap: 1500, step: 30 });
/** Another page: an application writes itself in several goes, its silences are longer. */
export const PAGE_PACE = Object.freeze({ load: 12_000, quiet: 400, first: 400, cap: 4000 });

/**
 * @param {{ sample: () => Promise<{ changes: number, idle: number, busy?: boolean } | null>, loading: () => boolean, stopped?: () => boolean, now?: () => number, sleep?: (ms: number) => Promise<unknown>, pace?: Partial<typeof PACE>, page?: Partial<typeof PAGE_PACE> }} deps
 *   `sample` = null while the page cannot answer (it is being replaced).
 * @returns {Promise<{ why: "still" | "calm" | "cap" | "stopped", moved: boolean, ms: number }>}
 */
export async function waitReaction({ sample, loading, stopped = () => false, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pace = {}, page = {} }) {
  const p = { ...PACE, ...pace }; const n = { ...PAGE_PACE, ...page };
  const t0 = now(); let from = t0; let moved = false; let loaded = false;
  const end = (why) => ({ why, moved, ms: now() - t0 });
  for (;;) {
    if (stopped()) return end("stopped");
    if (loading()) {
      moved = true; loaded = true;
      if (now() - t0 >= n.load) return end("cap");
      from = now(); // the new page settles from the end of its loading
      await sleep(p.step);
      continue;
    }
    const s = await sample();
    const since = now() - from; const { first, quiet, cap } = loaded ? n : p;
    if (s && s.changes > 0) moved = true;
    if (s && !loading()) {
      if (s.changes > 0 && s.idle >= quiet && !s.busy) return end("calm");
      if (s.changes === 0 && since >= first) return end("still");
    }
    if (since >= cap) return end("cap");
    await sleep(p.step);
  }
}
